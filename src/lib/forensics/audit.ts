import { lookupKnownPmitWallet } from "../kernel";
import type {
  AuditDossier,
  FocalPosition,
  MarketInfo,
  RadarEntry,
  TopBuyerSummary,
  WalletPortfolioContext,
} from "../types";
import { withCache } from "./cache";
import {
  loadDossierById,
  loadPmitReplays,
  loadTrackedPositions,
  saveDossier,
  saveTrackedPositions,
} from "./dossiers";
import {
  buildTapeFromPositions,
  computeMarketFlowMetrics,
  extractCoDirectionalBuyers,
  fetchActiveNonSportsEvents,
  fetchGammaProfile,
  fetchMarketTrades,
  fetchUserMarketTrades,
  fetchWalletActivity,
  fetchWalletPositions,
  parseAuditQuery,
  reconstructEconPositions,
  resolveMarketFromGamma,
  scorePositionAnomaly,
  type RawPosition,
  type RawTrade,
} from "./polymarket";
import { tracePolygonFundingConstellation } from "./polygon";
import { computeEditorialViralityScore, synthesizeVerdict } from "./verdict";
import { checkWireClock } from "./wireClock";

function truncAddr(addr: string): string {
  const a = addr.toLowerCase();
  return a.length >= 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a;
}

/**
 * Encodes a self-describing, serverless-stateless audit ID (`live--<cid>--<wallet>`)
 * so any permalink `/glass/d/<id>` works permanently on cold Vercel Lambdas with zero DB.
 */
function makeStatelessAuditId(conditionId: string, wallet: string): string {
  const cid = conditionId.toLowerCase().replace(/^0x/, "");
  const w = wallet.toLowerCase().replace(/^0x/, "");
  return `live--${cid}--${w}`;
}

export function decodeStatelessAuditId(
  id: string
): { conditionId: string; wallet: string } | null {
  const m = /^live--([0-9a-f]{64})--([0-9a-f]{40})$/i.exec(id.trim());
  if (!m) return null;
  return {
    conditionId: `0x${m[1].toLowerCase()}`,
    wallet: `0x${m[2].toLowerCase()}`,
  };
}

function summarizeWalletPortfolio(
  rawPositions: RawPosition[],
  activity: RawTrade[],
  focalConditionId: string,
  focalCostUsdc: number
): WalletPortfolioContext {
  const focalCid = focalConditionId.toLowerCase();
  let totalValue = 0;
  let totalPnl = 0;
  const others: WalletPortfolioContext["topOtherMarkets"] = [];

  for (const p of rawPositions || []) {
    const val = Number(p.currentValue ?? p.current_value ?? p.initialValue ?? 0) || 0;
    const pnl = Number(p.cashPnl ?? p.cash_pnl ?? 0) || 0;
    totalValue += val;
    totalPnl += pnl;
    const cid = (p.conditionId || p.condition_id || "").toLowerCase();
    if (cid !== focalCid && val >= 50 && p.title) {
      others.push({
        title: p.title,
        outcome: p.outcome || "YES",
        currentValueUsdc: Math.round(val * 100) / 100,
        pnlUsdc: Math.round(pnl * 100) / 100,
      });
    }
  }
  others.sort((a, b) => b.currentValueUsdc - a.currentValueUsdc);

  // Compute lifetime volume & prior redeemed winnings directly from activity so portfolio is NEVER empty
  let lifetimeVol = focalCostUsdc;
  let priorRedeemed = 0;
  for (const row of activity || []) {
    const usdc = Number(row.usdc_size ?? row.usdcSize ?? row.amount ?? 0) || 0;
    const type = String(row.type || "TRADE").toUpperCase();
    if (type === "TRADE") lifetimeVol += usdc;
    else if (type === "REDEEM") priorRedeemed += usdc;
  }

  return {
    openPositionsCount: Math.max(1, (rawPositions || []).length),
    totalPortfolioValueUsdc: Math.round(Math.max(totalValue, focalCostUsdc) * 100) / 100,
    totalUnrealizedPnlUsdc: Math.round(totalPnl * 100) / 100,
    lifetimeVolumeUsdc: Math.round(lifetimeVol * 100) / 100,
    priorRedeemedUsdc: Math.round(priorRedeemed * 100) / 100,
    topOtherMarkets: others.slice(0, 4),
  };
}

export function summarizeWalletHistory(
  activity: RawTrade[],
  focalConditionId: string,
  focalFirstBuyMs: number,
  focalCostUsdc: number,
  profileCreatedAt?: string | null
): {
  accountAgeDays: number;
  nPriorMarkets: number;
  focalShareOfLifetimeVolume: number;
  priorWinRateExclMarket: number | null;
} {
  const focalCid = focalConditionId.toLowerCase();
  const priorMarkets = new Set<string>();
  let totalLifetimeUsdc = focalCostUsdc;
  let earliestTs = focalFirstBuyMs;
  const marketBuys = new Map<string, number>();
  const marketRedeems = new Map<string, number>();

  for (const row of activity) {
    const cid = (row.condition_id || row.conditionId || "").toLowerCase();
    const rawTs = row.timestamp ?? row.created_at ?? row.createdAt;
    // Untimed rows stay NaN: they count toward lifetime volume but never as "prior"
    let ts = Number.NaN;
    if (typeof rawTs === "number" && Number.isFinite(rawTs) && rawTs > 0) {
      ts = rawTs > 1e12 ? rawTs : rawTs * 1000;
    } else if (typeof rawTs === "string" && rawTs.trim()) {
      const asNum = Number(rawTs);
      if (Number.isFinite(asNum) && asNum > 0) {
        ts = asNum > 1e12 ? asNum : asNum * 1000;
      } else {
        const parsed = Date.parse(rawTs);
        if (Number.isFinite(parsed)) ts = parsed;
      }
    }
    const isPrior = Number.isFinite(ts) && ts < focalFirstBuyMs;
    if (isPrior && ts < earliestTs) earliestTs = ts;

    const usdc = Number(row.usdc_size ?? row.usdcSize ?? row.amount ?? 0) || 0;
    const type = String(row.type || "TRADE").toUpperCase();
    if (cid && cid !== focalCid) {
      if (isPrior) priorMarkets.add(cid);
      if (type === "TRADE" && String(row.side || "BUY").toUpperCase() === "BUY") {
        totalLifetimeUsdc += usdc;
        // Win rate is "prior": only bets placed before the focal entry
        if (isPrior) marketBuys.set(cid, (marketBuys.get(cid) || 0) + usdc);
      } else if (type === "REDEEM") {
        marketRedeems.set(cid, (marketRedeems.get(cid) || 0) + usdc);
      }
    }
  }

  if (profileCreatedAt) {
    const pTs = Date.parse(profileCreatedAt);
    if (Number.isFinite(pTs) && pTs < earliestTs) earliestTs = pTs;
  }

  const accountAgeDays = Math.max(
    0,
    Math.round(((focalFirstBuyMs - earliestTs) / 86_400_000) * 100) / 100
  );
  const focalShare = Math.min(
    1,
    Math.round((focalCostUsdc / Math.max(1, totalLifetimeUsdc)) * 1000) / 1000
  );

  // PMIT Amendment A63: report NULL rather than imputing fake zeros when no prior resolved history
  let priorWinRate: number | null = null;
  if (marketBuys.size >= 2) {
    let wins = 0;
    for (const [cid, cost] of marketBuys.entries()) {
      if ((marketRedeems.get(cid) || 0) > cost * 0.5) wins++;
    }
    priorWinRate = Math.round((wins / marketBuys.size) * 1000) / 1000;
  }

  return {
    accountAgeDays,
    // Never fall back to markets traded AFTER the entry: that turned fresh wallets into
    // "veterans" (look-ahead) and skewed both the k-NN twins and the posted copy.
    nPriorMarkets: priorMarkets.size,
    focalShareOfLifetimeVolume: focalShare,
    priorWinRateExclMarket: priorWinRate,
  };
}

export async function runLiveAudit(rawInput: string): Promise<AuditDossier> {
  const t0 = performance.now();
  const trimmed = rawInput.trim();

  // Check if input directly references a saved dossier or PMIT replay ID
  const savedHit = loadDossierById(trimmed);
  if (savedHit) return savedHit;

  // Support stateless live permalink IDs (`live--<cid>--<wallet>`)
  const stateless = decodeStatelessAuditId(trimmed);
  const effectiveQuery = stateless
    ? `${stateless.conditionId} ${stateless.wallet}`
    : trimmed;

  const parsed = parseAuditQuery(effectiveQuery);
  const cacheKey = `audit:v2:${parsed.kind}:${parsed.value}:${parsed.focalWallet || "auto"}`;

  const dossier = await withCache<AuditDossier>(
    cacheKey,
    120_000,
    async () => {
      let market: MarketInfo;
      let explicitFocalWallet = parsed.focalWallet;

      // Stage 1: Market & Wallet resolution
      if (parsed.kind === "wallet") {
        const activity = await fetchWalletActivity(parsed.value);
        // Find largest/most recent trade conditionId for this wallet
        // Largest BUY: a large SELL is usually an exit, and auditing that market would
        // find no remaining directional position for this wallet.
        const tradeRows = activity
          .filter(
            (a) =>
              Boolean(a.condition_id || a.conditionId) &&
              String(a.type || "TRADE").toUpperCase() === "TRADE" &&
              String(a.side || "BUY").toUpperCase() === "BUY"
          )
          .sort(
            (a, b) =>
              (Number(b.usdc_size ?? b.usdcSize ?? b.amount ?? 0) || 0) -
              (Number(a.usdc_size ?? a.usdcSize ?? a.amount ?? 0) || 0)
          );
        const topCid = tradeRows[0]?.condition_id || tradeRows[0]?.conditionId;
        if (!topCid) {
          throw new Error(`No Polymarket trade activity found for wallet ${truncAddr(parsed.value)}`);
        }
        const resolved = await resolveMarketFromGamma({
          kind: "condition_id",
          value: topCid.toLowerCase(),
          focalWallet: parsed.value,
        });
        market = resolved.market;
        explicitFocalWallet = parsed.value;
      } else {
        const resolved = await resolveMarketFromGamma(parsed);
        market = resolved.market;
      }

      // Stage 2: Pull trades & merge focal wallet's own fills so active markets never truncate the inspected trader
      const [marketTrades, focalMarketTrades] = await Promise.all([
        fetchMarketTrades(market.conditionId),
        explicitFocalWallet
          ? fetchUserMarketTrades(market.conditionId, explicitFocalWallet)
          : Promise.resolve([]),
      ]);
      const seenTradeKey = new Set<string>();
      const rawTrades: RawTrade[] = [];
      for (const t of [...marketTrades, ...focalMarketTrades]) {
        const w = (t.proxy_wallet || t.proxyWallet || t.wallet || t.user || "").toLowerCase();
        const tx = (t.transaction_hash || t.transactionHash || "").toLowerCase();
        const key = `${tx}|${w}|${t.timestamp}|${t.price}|${t.size}|${t.side}`;
        if (seenTradeKey.has(key)) continue;
        seenTradeKey.add(key);
        rawTrades.push(t);
      }
      const positions = reconstructEconPositions(rawTrades);
      if (positions.length === 0) {
        throw new Error(`No directional fills reconstructed for "${market.question}"`);
      }
      market = {
        ...market,
        flowMetrics: computeMarketFlowMetrics(rawTrades, positions),
      };

      // Rank directional buyers by empirical anomaly score (penalizing 90c+ bond carry)
      const rankedPositions = [...positions]
        .map((p) => ({ pos: p, score: scorePositionAnomaly(p) }))
        .sort((a, b) => b.score - a.score);

      const topBuyers: TopBuyerSummary[] = rankedPositions.slice(0, 8).map(({ pos, score }) => ({
        wallet: pos.wallet,
        walletShort: truncAddr(pos.wallet),
        outcomeLabel: pos.outcomeLabel,
        directionalCostUsdc: pos.directionalCostUsdc,
        vwapPrice: pos.vwapPrice,
        takerShare: pos.takerShare,
        nBuyFills: pos.nBuyFills,
        signalRebuy15x: pos.signalRebuy15x,
        anomalyRankScore: score,
        firstBuyUtc: new Date(pos.firstBuyTsMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
      }));

      // Never silently swap in a different wallet: a dossier (or a live--<cid>--<wallet>
      // permalink) that names one address but shows another is a misattribution.
      const explicitPos = explicitFocalWallet
        ? positions.find((p) => p.wallet === explicitFocalWallet.toLowerCase())
        : undefined;
      if (explicitFocalWallet && !explicitPos) {
        throw new Error(
          `${truncAddr(explicitFocalWallet)} has no net directional position >= $100 in "${market.question}" ` +
            `(fully exited, hedged YES+NO, or fills not yet indexed).`
        );
      }
      const focalPos = explicitPos || rankedPositions[0].pos;

      // Compute 60-minute copy-trading follower shockwave after focal's first buy
      const followWinEnd = focalPos.firstBuyTsMs + 60 * 60_000;
      const followers = positions.filter(
        (p) =>
          p.wallet !== focalPos.wallet &&
          p.outcomeIndex === focalPos.outcomeIndex &&
          p.firstBuyTsMs > focalPos.firstBuyTsMs &&
          p.firstBuyTsMs <= followWinEnd
      );
      const followerBuyUsdc60m = Math.round(
        followers.reduce((s, f) => s + f.directionalCostUsdc, 0) * 100
      ) / 100;

      // Stage 3, 4, 5 in parallel: Wallet History + Positions + Profile + Hub-Safe Polygon Graph + Wire Clock
      const coBuyers = extractCoDirectionalBuyers(positions, focalPos);

      const [activity, rawPositions, profile, graph, wireClock] = await Promise.all([
        fetchWalletActivity(focalPos.wallet).catch(() => [] as RawTrade[]),
        fetchWalletPositions(focalPos.wallet).catch(() => [] as RawPosition[]),
        fetchGammaProfile(focalPos.wallet).catch(() => null),
        tracePolygonFundingConstellation(
          focalPos.wallet,
          focalPos.directionalCostUsdc,
          focalPos.firstBuyTsMs,
          coBuyers
        ),
        checkWireClock(market.question, focalPos.firstBuyTsMs),
      ]);

      const walletPortfolio = summarizeWalletPortfolio(
        rawPositions,
        activity,
        market.conditionId,
        focalPos.directionalCostUsdc
      );

      // Enrich fallback collateral hub label when activity proves bet was funded from prior Polymarket redemptions
      if (
        (walletPortfolio.priorRedeemedUsdc ?? 0) >= focalPos.directionalCostUsdc * 0.5 &&
        graph.edges.length === 1 &&
        graph.edges[0].kind === "prior_collateral_balance"
      ) {
        const hubNode = graph.nodes.find((n) => n.kind === "hub");
        if (hubNode) {
          hubNode.label = "PRIOR REDEEMED WINNINGS [POLYMARKET]";
        }
        graph.edges[0].kind = "prior_redeemed_winnings";
      }

      const knownPmitMatches = lookupKnownPmitWallet(focalPos.wallet);

      const hist = summarizeWalletHistory(
        activity,
        market.conditionId,
        focalPos.firstBuyTsMs,
        focalPos.directionalCostUsdc,
        profile?.createdAt
      );

      // Governance rule: ONLY keep pseudonymous user-set Gamma handles that look non-PII (never scrape real names)
      const safePseudonym =
        profile?.pseudonym && /^[A-Za-z0-9_.-]{3,28}$/.test(profile.pseudonym)
          ? profile.pseudonym
          : null;

      let wonPost: boolean | null = null;
      let pnlUsdcPost: number | null = null;
      if (market.resolved && market.outcome) {
        wonPost =
          market.outcome.trim().toLowerCase() === focalPos.outcomeLabel.trim().toLowerCase();
        pnlUsdcPost = wonPost
          ? Math.round((focalPos.directionalShares - focalPos.directionalCostUsdc) * 100) / 100
          : Math.round(-focalPos.directionalCostUsdc * 100) / 100;
      }

      const focal: FocalPosition = {
        wallet: focalPos.wallet,
        walletShort: truncAddr(focalPos.wallet),
        pseudonym: safePseudonym,
        outcomeLabel: focalPos.outcomeLabel,
        directionalCostUsdc: focalPos.directionalCostUsdc,
        directionalShares: focalPos.directionalShares,
        vwapPrice: focalPos.vwapPrice,
        firstPrice: focalPos.firstPrice,
        maxPricePaid: focalPos.maxPricePaid,
        accountAgeDays: hist.accountAgeDays,
        nPriorMarkets: hist.nPriorMarkets,
        focalShareOfLifetimeVolume: hist.focalShareOfLifetimeVolume,
        priorWinRateExclMarket: hist.priorWinRateExclMarket,
        takerShare: focalPos.takerShare,
        fillSizeCvRatio: focalPos.fillSizeCvRatio,
        signalRebuy15x: focalPos.signalRebuy15x,
        nFollowerWallets60m: followers.length,
        followerBuyUsdc60m,
        firstBuyUtc: new Date(focalPos.firstBuyTsMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
        wonPost,
        pnlUsdcPost,
        knownPmitMatches: knownPmitMatches.length > 0 ? knownPmitMatches : undefined,
      };

      const { verdict, globalBenchmarks } = synthesizeVerdict({
        market,
        focal,
        graph,
        wireClock,
      });

      const siblingWallets = new Set(
        graph.nodes.filter((n) => n.kind === "sibling").map((n) => n.id.toLowerCase())
      );
      const tape = buildTapeFromPositions(positions, focalPos, siblingWallets, wireClock.wireTs);

      const sameSideCosts = positions
        .filter((p) => p.outcomeIndex === focalPos.outcomeIndex)
        .map((p) => p.directionalCostUsdc)
        .sort((a, b) => a - b);
      const marketMedianCostUsdc =
        sameSideCosts.length > 0
          ? sameSideCosts[Math.floor(sameSideCosts.length / 2)]
          : 1200;

      const id = makeStatelessAuditId(market.conditionId, focal.wallet);
      const result: AuditDossier = {
        id,
        source: market.resolved ? "resolved_receipt" : "live_audit",
        auditedAtUtc: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        latencyMs: Math.round(performance.now() - t0),
        market,
        focal,
        topBuyers,
        walletPortfolio,
        wireClock,
        verdict,
        benchmarks: {
          marketMedianCostUsdc: Math.round(marketMedianCostUsdc * 100) / 100,
          ...globalBenchmarks,
        },
        tape,
        graph,
      };

      saveDossier(result);
      return result;
    },
    true
  );

  return {
    ...dossier,
    latencyMs: Math.round(performance.now() - t0),
  };
}

export async function scanLiveRadar(maxCandidates = 18): Promise<{
  entries: RadarEntry[];
  topDossier: AuditDossier | null;
  liveNetworkReachable: boolean;
  note?: string;
}> {
  try {
    const events = await fetchActiveNonSportsEvents(80);
    const candidateCids: Array<{ cid: string; slug: string }> = [];

    const parseYesPrice = (raw: string | string[] | undefined): number | null => {
      try {
        const arr = Array.isArray(raw) ? raw : typeof raw === "string" ? JSON.parse(raw) : [];
        const p = Number(arr[0]);
        return Number.isFinite(p) ? p : null;
      } catch {
        return null;
      }
    };

    for (const ev of events) {
      // Pick the highest-volume active market with live non-trivial odds (3c..92c) rather than settled 99.9c shells
      const viable = (ev.markets || [])
        .filter((m) => {
          if (!m.conditionId || m.closed) return false;
          const yp = parseYesPrice(m.outcomePrices);
          return yp === null || (yp >= 0.03 && yp <= 0.92);
        })
        .sort(
          (a, b) =>
            Number(b.volume24hr ?? b.volumeNum ?? 0) -
            Number(a.volume24hr ?? a.volumeNum ?? 0)
        );
      const topMkt = viable[0];
      if (topMkt?.conditionId) {
        candidateCids.push({
          cid: topMkt.conditionId.toLowerCase(),
          slug: topMkt.slug || ev.slug || topMkt.conditionId.slice(0, 12),
        });
      }
      if (candidateCids.length >= maxCandidates) break;
    }

    const audited: AuditDossier[] = [];
    // Run in parallel batches of 6 to stay fast on Vercel Serverless
    for (let i = 0; i < candidateCids.length; i += 6) {
      const batch = candidateCids.slice(i, i + 6);
      const results = await Promise.all(
        batch.map((c) => runLiveAudit(c.cid).catch(() => null))
      );
      for (const r of results) {
        if (
          r &&
          r.focal.directionalCostUsdc >= 1500 &&
          r.market.hygieneFlag === "CLEAN" &&
          r.focal.vwapPrice < 0.92
        ) {
          audited.push(r);
        }
      }
    }

    const entries: RadarEntry[] = audited
      .map((d) => ({
        id: d.id,
        conditionId: d.market.conditionId,
        eventSlug: d.market.eventSlug,
        question: d.market.question,
        category: d.market.category,
        volumeUsdc: d.market.volumeUsdc,
        wallet: d.focal.wallet,
        walletShort: d.focal.walletShort,
        directionalCostUsdc: d.focal.directionalCostUsdc,
        vwapPrice: d.focal.vwapPrice,
        accountAgeDays: d.focal.accountAgeDays,
        regime: d.verdict.regime,
        empiricalNoiseFdrPct: d.verdict.empiricalNoiseFdrPct,
        siblingCount: d.graph.siblingCount,
        viralityScore: computeEditorialViralityScore({
          regime: d.verdict.regime,
          directionalCostUsdc: d.focal.directionalCostUsdc,
          vwapPrice: d.focal.vwapPrice,
          accountAgeDays: d.focal.accountAgeDays,
          marketVolumeUsdc: d.market.volumeUsdc,
          siblingCount: d.graph.siblingCount,
          empiricalNoiseFdrPct: d.verdict.empiricalNoiseFdrPct,
          resolved: d.market.resolved,
          wonPost: d.focal.wonPost,
        }),
        scannedAtUtc: d.auditedAtUtc,
        resolved: d.market.resolved,
        wonPost: d.focal.wonPost,
        pnlUsdcPost: d.focal.pnlUsdcPost,
      }))
      .sort((a, b) => b.viralityScore - a.viralityScore);

    if (entries.length > 0) {
      // Merge into tracked_positions.json
      const prev = loadTrackedPositions();
      const map = new Map<string, RadarEntry>();
      for (const p of prev) map.set(`${p.conditionId}:${p.wallet}`, p);
      for (const e of entries) map.set(`${e.conditionId}:${e.wallet}`, e);
      saveTrackedPositions(Array.from(map.values()));
    }

    const topDossier =
      entries.length > 0
        ? audited.find((d) => d.id === entries[0].id) || audited[0]
        : null;

    return { entries, topDossier, liveNetworkReachable: true };
  } catch (err) {
    // Graceful fallback if Polymarket API is unreachable on this host (e.g., local ISP DNS block)
    const tracked = loadTrackedPositions();
    const replays = loadPmitReplays();
    const fallbackEntries: RadarEntry[] =
      tracked.length > 0
        ? tracked
        : replays.map((d) => ({
            id: d.id,
            conditionId: d.market.conditionId,
            eventSlug: d.market.eventSlug,
            question: d.market.question,
            category: d.market.category,
            volumeUsdc: d.market.volumeUsdc,
            wallet: d.focal.wallet,
            walletShort: d.focal.walletShort,
            directionalCostUsdc: d.focal.directionalCostUsdc,
            vwapPrice: d.focal.vwapPrice,
            accountAgeDays: d.focal.accountAgeDays,
            regime: d.verdict.regime,
            empiricalNoiseFdrPct: d.verdict.empiricalNoiseFdrPct,
            siblingCount: d.graph.siblingCount,
            viralityScore: computeEditorialViralityScore({
              regime: d.verdict.regime,
              directionalCostUsdc: d.focal.directionalCostUsdc,
              vwapPrice: d.focal.vwapPrice,
              accountAgeDays: d.focal.accountAgeDays,
              marketVolumeUsdc: d.market.volumeUsdc,
              siblingCount: d.graph.siblingCount,
              empiricalNoiseFdrPct: d.verdict.empiricalNoiseFdrPct,
              resolved: d.market.resolved,
              wonPost: d.focal.wonPost,
            }),
            scannedAtUtc: d.auditedAtUtc,
            resolved: d.market.resolved,
            wonPost: d.focal.wonPost,
            pnlUsdcPost: d.focal.pnlUsdcPost,
          }));

      fallbackEntries.sort((a, b) => b.viralityScore - a.viralityScore);

    return {
      entries: fallbackEntries,
      topDossier:
        replays.find((r) => r.id === fallbackEntries[0]?.id) || replays[0] || null,
      liveNetworkReachable: false,
      note: err instanceof Error ? err.message : "Polymarket API unreachable from host network",
    };
  }
}
