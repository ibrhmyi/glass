import crypto from "node:crypto";
import type { AuditDossier, FocalPosition, MarketInfo, RadarEntry } from "../types";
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
  extractCoDirectionalBuyers,
  fetchActiveNonSportsEvents,
  fetchGammaProfile,
  fetchMarketTrades,
  fetchWalletActivity,
  parseAuditQuery,
  reconstructEconPositions,
  resolveMarketFromGamma,
  type RawTrade,
} from "./polymarket";
import { tracePolygonFundingConstellation } from "./polygon";
import { computeEditorialViralityScore, synthesizeVerdict } from "./verdict";
import { checkWireClock } from "./wireClock";

function truncAddr(addr: string): string {
  const a = addr.toLowerCase();
  return a.length >= 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a;
}

function makeAuditId(slug: string, wallet: string): string {
  const cleanSlug = slug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const wShort = wallet.toLowerCase().replace(/^0x/, "").slice(0, 6);
  const hash = crypto
    .createHash("sha256")
    .update(`${slug}:${wallet}`)
    .digest("hex")
    .slice(0, 4);
  return `${cleanSlug || "audit"}-${wShort}-${hash}`;
}

function summarizeWalletHistory(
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
    const ts =
      typeof rawTs === "number"
        ? rawTs > 1e12
          ? rawTs
          : rawTs * 1000
        : rawTs
        ? Date.parse(String(rawTs)) || focalFirstBuyMs
        : focalFirstBuyMs;
    if (ts > 0 && ts < earliestTs) earliestTs = ts;

    const usdc = Number(row.usdc_size ?? row.usdcSize ?? row.amount ?? 0) || 0;
    const type = String(row.type || "TRADE").toUpperCase();
    if (cid && cid !== focalCid) {
      if (ts < focalFirstBuyMs) priorMarkets.add(cid);
      if (type === "TRADE" && String(row.side || "BUY").toUpperCase() === "BUY") {
        totalLifetimeUsdc += usdc;
        marketBuys.set(cid, (marketBuys.get(cid) || 0) + usdc);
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

  const parsed = parseAuditQuery(trimmed);
  const cacheKey = `audit:v1:${parsed.kind}:${parsed.value}:${parsed.focalWallet || "auto"}`;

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
        const tradeRows = activity
          .filter(
            (a) =>
              Boolean(a.condition_id || a.conditionId) &&
              String(a.type || "TRADE").toUpperCase() === "TRADE"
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

      // Stage 2: Pull trades & reconstruct economic-view positions
      const rawTrades = await fetchMarketTrades(market.conditionId);
      const positions = reconstructEconPositions(rawTrades);
      if (positions.length === 0) {
        throw new Error(`No directional fills reconstructed for "${market.question}"`);
      }

      const focalPos = explicitFocalWallet
        ? positions.find((p) => p.wallet === explicitFocalWallet) || positions[0]
        : positions[0];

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

      // Stage 3, 4, 5 in parallel: Wallet History + Profile + Hub-Safe Polygon Graph + Public Wire Clock
      const coBuyers = extractCoDirectionalBuyers(positions, focalPos);

      const [activity, profile, graph, wireClock] = await Promise.all([
        fetchWalletActivity(focalPos.wallet).catch(() => [] as RawTrade[]),
        fetchGammaProfile(focalPos.wallet).catch(() => null),
        tracePolygonFundingConstellation(
          focalPos.wallet,
          focalPos.directionalCostUsdc,
          focalPos.firstBuyTsMs,
          coBuyers
        ),
        checkWireClock(market.question, focalPos.firstBuyTsMs),
      ]);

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

      const id = makeAuditId(market.slug || market.eventSlug, focal.wallet);
      const result: AuditDossier = {
        id,
        source: market.resolved ? "resolved_receipt" : "live_audit",
        auditedAtUtc: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        latencyMs: Math.round(performance.now() - t0),
        market,
        focal,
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

export async function scanLiveRadar(maxCandidates = 12): Promise<{
  entries: RadarEntry[];
  topDossier: AuditDossier | null;
  liveNetworkReachable: boolean;
  note?: string;
}> {
  try {
    const events = await fetchActiveNonSportsEvents(24);
    const candidateCids: Array<{ cid: string; slug: string }> = [];
    for (const ev of events) {
      const topMkt = [...(ev.markets || [])]
        .filter((m) => Boolean(m.conditionId) && !m.closed)
        .sort((a, b) => Number(b.volume24hr ?? b.volumeNum ?? 0) - Number(a.volume24hr ?? a.volumeNum ?? 0))[0];
      if (topMkt?.conditionId) {
        candidateCids.push({
          cid: topMkt.conditionId.toLowerCase(),
          slug: topMkt.slug || ev.slug || topMkt.conditionId.slice(0, 12),
        });
      }
      if (candidateCids.length >= maxCandidates) break;
    }

    const audited: AuditDossier[] = [];
    // Run in small parallel batches of 4 to stay fast and polite
    for (let i = 0; i < candidateCids.length; i += 4) {
      const batch = candidateCids.slice(i, i + 4);
      const results = await Promise.all(
        batch.map((c) => runLiveAudit(c.cid).catch(() => null))
      );
      for (const r of results) {
        if (r && r.focal.directionalCostUsdc >= 5000 && r.market.hygieneFlag === "CLEAN") {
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
