import { lookupKnownPmitWallet, queryPmitKernel } from "../kernel";
import type { HygieneFlag } from "../types";
import { withCache } from "./cache";
import { classifyMarketHygiene } from "./hygiene";

const GAMMA_BASE = (
  process.env.POLYMARKET_GAMMA_URL || "https://gamma-api.polymarket.com"
).replace(/\/+$/, "");
const DATA_BASE = (
  process.env.POLYMARKET_DATA_URL || "https://data-api.polymarket.com"
).replace(/\/+$/, "");

export interface SmartTraderInfo {
  wallet: string;
  userName: string | null;
  rank: number;
  pnlUsd: number;
  volumeUsd: number;
  roiPct: number;
  period: "MONTH" | "ALL";
}

export interface WhaleSweepItem {
  id: string;
  conditionId: string;
  eventSlug: string;
  slug: string;
  title: string;
  wallet: string;
  walletShort: string;
  traderName: string | null;
  side: "BUY" | "SELL";
  outcome: string;
  totalUsdc: number;
  vwapPrice: number;
  fillCount: number;
  latestTs: number;
  hygieneFlag: HygieneFlag;
  isSmartMoney: boolean;
  smartMoneyRank: number | null;
  smartMoneyPnlUsd: number | null;
  pmitKnownCase: string | null;
  sameSideWhaleCount: number;
  sameSideTotalUsdc: number;
  pmitLossRatePct: number;
  signalTag: "SMART_MONEY" | "WHALE_CLUSTER" | "MEGA_SWEEP" | "LARGE_SWEEP" | "FAVORITE_CARRY";
}

export interface SmartConsensusMarket {
  conditionId: string;
  eventSlug: string;
  title: string;
  dominantOutcome: string;
  yesSmartUsdc: number;
  noSmartUsdc: number;
  netSmartUsdc: number;
  smartTraderCount: number;
  combinedTraderPnlUsd: number;
  avgEntryPrice: number;
  curPrice: number;
  priceMoveCents: number; // (curPrice - avgEntryPrice) * 100
  hygieneFlag: HygieneFlag;
  traders: Array<{
    wallet: string;
    walletShort: string;
    userName: string | null;
    rank: number;
    traderPnlUsd: number;
    outcome: string;
    currentValueUsd: number;
    avgPrice: number;
    cashPnlUsd: number;
  }>;
}

export interface VolumeSpikeMarket {
  conditionId: string;
  eventSlug: string;
  slug: string;
  title: string;
  category: string;
  yesPrice: number;
  oneDayPriceChange: number;
  volume24hr: number;
  volumeTotal: number;
  liquidity: number;
  spikeRatio: number;
  hygieneFlag: HygieneFlag;
}

export interface ScreenerSnapshot {
  updatedAtUtc: string;
  liveNetworkReachable: boolean;
  stats: {
    sweeps25kCount: number;
    sweeps10kCount: number;
    smartMoneySweepsCount: number;
    consensusMarketsCount: number;
    volumeSpikesCount: number;
    trackedSmartTraders: number;
  };
  sweeps: WhaleSweepItem[];
  consensus: SmartConsensusMarket[];
  spikes: VolumeSpikeMarket[];
  note?: string;
  diagnostics?: string[];
}

function truncAddr(addr: string): string {
  const a = (addr || "").toLowerCase();
  return a.length >= 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a;
}

function safeNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseTsMs(v: unknown): number {
  if (typeof v === "number") return v > 1e12 ? v : v * 1000;
  if (typeof v === "string") {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n > 1e12 ? n : n * 1000;
    const p = Date.parse(v);
    if (Number.isFinite(p)) return p;
  }
  return Date.now();
}

async function fetchJson<T>(url: string, timeoutMs = 4000): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { "User-Agent": "curl/8.5.0", Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

interface RawLeaderboardRow {
  proxyWallet?: string;
  proxy_wallet?: string;
  user_id?: string;
  userId?: string;
  user?: string;
  wallet?: string;
  userName?: string;
  user_name?: string;
  x_username?: string;
  name?: string;
  rank?: number | string;
  pnl?: number | string;
  profit?: number | string;
  vol?: number | string;
  volume?: number | string;
}

export async function fetchSmartMoneyLeaderboard(
  diag?: string[]
): Promise<Map<string, SmartTraderInfo>> {
  const arr = await withCache<SmartTraderInfo[]>(
    "screener:leaderboard:v2",
    10 * 60_000,
    async () => {
      const pullPeriod = async (period: "MONTH" | "ALL"): Promise<SmartTraderInfo[]> => {
        const pLower = period.toLowerCase();
        const urls = [
          `${DATA_BASE}/v2/leaderboard?time_period=${pLower}&category=overall&sort_by=PNL&limit=50`,
          `${DATA_BASE}/v2/leaderboard?time_period=${pLower}&limit=50`,
          `${DATA_BASE}/v1/leaderboard?category=OVERALL&timePeriod=${period}&orderBy=PNL&limit=50`,
        ];
        for (const u of urls) {
          try {
            const raw = await fetchJson<RawLeaderboardRow[] | { data?: RawLeaderboardRow[] }>(
              u,
              4200
            );
            const rows = Array.isArray(raw) ? raw : raw.data || [];
            if (rows.length === 0) {
              diag?.push(`leaderboard ${period} empty from ${u.split("?")[0]}`);
              continue;
            }
            const parsed = rows
              .map((r, idx): SmartTraderInfo | null => {
                const wallet = (
                  r.proxy_wallet ||
                  r.proxyWallet ||
                  r.user_id ||
                  r.userId ||
                  r.user ||
                  r.wallet ||
                  ""
                ).toLowerCase();
                if (!wallet.startsWith("0x")) return null;
                const pnlUsd = safeNum(r.pnl ?? r.profit);
                const volumeUsd = safeNum(r.volume ?? r.vol);
                if (pnlUsd <= 0) return null;
                const roiPct = volumeUsd > 0 ? Math.round((pnlUsd / volumeUsd) * 1000) / 10 : 0;
                const rawName = r.user_name || r.userName || r.x_username || r.name || null;
                const cleanName =
                  rawName && !rawName.startsWith("0x") && rawName.length <= 28 ? rawName : null;
                return {
                  wallet,
                  userName: cleanName,
                  rank: safeNum(r.rank, idx + 1),
                  pnlUsd: Math.round(pnlUsd),
                  volumeUsd: Math.round(volumeUsd),
                  roiPct,
                  period,
                };
              })
              .filter((x): x is SmartTraderInfo => x !== null);
            if (parsed.length > 0) return parsed;
            diag?.push(
              `leaderboard ${period} unparsed keys=${Object.keys(rows[0] || {}).join(",")}`
            );
          } catch (err) {
            diag?.push(
              `leaderboard ${period} err(${u.split("?")[0]}): ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }
        return [];
      };

      const [monthly, allTime] = await Promise.all([pullPeriod("MONTH"), pullPeriod("ALL")]);
      const merged = new Map<string, SmartTraderInfo>();
      for (const t of allTime) merged.set(t.wallet, t);
      // Always tag active monthly leaderboard traders as period="MONTH" so consensus queries active traders first!
      for (const t of monthly) {
        const prev = merged.get(t.wallet);
        merged.set(t.wallet, {
          ...t,
          pnlUsd: prev && prev.pnlUsd > t.pnlUsd ? prev.pnlUsd : t.pnlUsd,
          period: "MONTH",
        });
      }
      return Array.from(merged.values()).sort((a, b) => b.pnlUsd - a.pnlUsd);
    },
    true
  );

  const map = new Map<string, SmartTraderInfo>();
  for (const t of arr) map.set(t.wallet, t);
  return map;
}

interface GlobalTradeRaw {
  proxyWallet?: string;
  proxy_wallet?: string;
  user?: string;
  wallet?: string;
  side?: string;
  size?: number | string;
  price?: number | string;
  usdcSize?: number | string;
  usdc_size?: number | string;
  timestamp?: number | string;
  conditionId?: string;
  condition_id?: string;
  title?: string;
  slug?: string;
  eventSlug?: string;
  event_slug?: string;
  outcome?: string;
  outcomeIndex?: number | string;
  outcome_index?: number | string;
  transactionHash?: string;
  transaction_hash?: string;
  name?: string;
  pseudonym?: string;
}

interface GammaMetaBasic {
  conditionId: string;
  title: string;
  slug: string;
  eventSlug: string;
  category: string;
  closed?: boolean;
  yesPrice?: number;
}

async function fetchGammaMetaBatch(cids: string[]): Promise<Map<string, GammaMetaBasic>> {
  const out = new Map<string, GammaMetaBasic>();
  const uniq = Array.from(new Set(cids.map((c) => c.toLowerCase()).filter((c) => c.startsWith("0x")))).slice(0, 60);
  if (uniq.length === 0) return out;
  // Query in chunks of 25 so URLs stay short and reliable
  for (let i = 0; i < uniq.length; i += 25) {
    const chunk = uniq.slice(i, i + 25);
    try {
      const qs = chunk.map((c) => `condition_ids=${encodeURIComponent(c)}`).join("&");
      const rows = await fetchJson<
        Array<{
          conditionId?: string;
          question?: string;
          slug?: string;
          category?: string;
          closed?: boolean;
          outcomePrices?: string | string[];
          events?: Array<{ slug?: string; category?: string }>;
        }>
      >(`${GAMMA_BASE}/markets?${qs}&limit=50`, 3500);
      for (const m of rows || []) {
        if (!m.conditionId || !m.question) continue;
        const cid = m.conditionId.toLowerCase();
        let yesPrice: number | undefined;
        try {
          const arr = Array.isArray(m.outcomePrices)
            ? m.outcomePrices
            : typeof m.outcomePrices === "string"
            ? JSON.parse(m.outcomePrices)
            : [];
          const p = Number(arr[0]);
          if (Number.isFinite(p)) yesPrice = p;
        } catch {
          // ignore
        }
        out.set(cid, {
          conditionId: cid,
          title: m.question,
          slug: m.slug || cid,
          eventSlug: m.events?.[0]?.slug || m.slug || cid,
          category: m.category || m.events?.[0]?.category || "general",
          closed: Boolean(m.closed),
          yesPrice,
        });
      }
    } catch {
      // Non-fatal metadata enrichment
    }
  }
  return out;
}

async function fetchTradesSafe(url: string, label: string, diag?: string[]): Promise<GlobalTradeRaw[]> {
  try {
    const res = await fetchJson<GlobalTradeRaw[] | { data?: GlobalTradeRaw[] }>(url, 4200);
    return Array.isArray(res) ? res : res.data || [];
  } catch (err) {
    diag?.push(`trades(${label}) err: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

export async function fetchLiveWhaleSweeps(
  smartMap: Map<string, SmartTraderInfo>,
  spikes: VolumeSpikeMarket[],
  diag?: string[]
): Promise<WhaleSweepItem[]> {
  return withCache<WhaleSweepItem[]>(
    "screener:sweeps:v2",
    45_000,
    async () => {
      const metaMap = new Map<string, GammaMetaBasic>();
      for (const sp of spikes) {
        metaMap.set(sp.conditionId.toLowerCase(), {
          conditionId: sp.conditionId.toLowerCase(),
          title: sp.title,
          slug: sp.slug,
          eventSlug: sp.eventSlug,
          category: sp.category,
        });
      }

      // Top active clean markets for targeted non-sports whale sweep coverage
      const topCleanCids = spikes
        .filter((s) => s.hygieneFlag === "CLEAN")
        .slice(0, 16)
        .map((s) => s.conditionId);

      // Run global v2/trades whale sweeps + targeted top-16 active clean markets sweeps in parallel
      const [g25, g10, targetedBatch] = await Promise.all([
        fetchTradesSafe(
          `${DATA_BASE}/v2/trades?filter_type=CASH&filter_amount=25000&taker_only=true&limit=250`,
          "v2-global-25k",
          diag
        ).then((rows) =>
          rows.length > 0
            ? rows
            : fetchTradesSafe(
                `${DATA_BASE}/v2/trades?filter_amount=25000&taker_only=true&limit=250`,
                "v2-global-25k-fb",
                diag
              )
        ),
        fetchTradesSafe(
          `${DATA_BASE}/v2/trades?filter_type=CASH&filter_amount=10000&taker_only=true&limit=300`,
          "v2-global-10k",
          diag
        ).then((rows) =>
          rows.length > 0
            ? rows
            : fetchTradesSafe(
                `${DATA_BASE}/v2/trades?filter_amount=10000&taker_only=true&limit=300`,
                "v2-global-10k-fb",
                diag
              )
        ),
        topCleanCids.length > 0
          ? fetchTradesSafe(
              `${DATA_BASE}/v2/trades?condition=${topCleanCids.join(",")}&taker_only=true&filter_amount=5000&limit=500`,
              "v2-targeted-clean",
              diag
            )
          : Promise.resolve([]),
      ]);

      let rawRows = [...g25, ...g10, ...targetedBatch];

      // If comma-separated condition batch wasn't supported and global returned empty, query top 10 active clean markets individually in parallel
      if (rawRows.length < 15 && topCleanCids.length > 0) {
        const perMarket = await Promise.all(
          topCleanCids.slice(0, 10).map((cid) =>
            fetchTradesSafe(
              `${DATA_BASE}/v2/trades?condition=${cid}&taker_only=true&filter_amount=2500&limit=150`,
              `v2-m-${cid.slice(0, 8)}`,
              diag
            )
          )
        );
        for (const batch of perMarket) rawRows.push(...batch);
      }

      // Enrich missing titles from Gamma in one batch call
      const missingCids = new Set<string>();
      for (const r of rawRows) {
        const cid = (r.condition_id || r.conditionId || "").toLowerCase();
        if (cid.startsWith("0x") && !r.title && !metaMap.has(cid)) {
          missingCids.add(cid);
        }
      }
      if (missingCids.size > 0) {
        const extra = await fetchGammaMetaBatch(Array.from(missingCids));
        for (const [k, v] of extra.entries()) metaMap.set(k, v);
      }

      // Deduplicate raw fills & aggregate consecutive fills by (conditionId, wallet, side, outcome) into sweeps
      interface SweepAgg {
        conditionId: string;
        eventSlug: string;
        slug: string;
        title: string;
        category: string;
        wallet: string;
        traderName: string | null;
        side: "BUY" | "SELL";
        outcome: string;
        totalUsdc: number;
        totalShares: number;
        fillCount: number;
        latestTs: number;
      }

      const seenFill = new Set<string>();
      const aggMap = new Map<string, SweepAgg>();

      for (const r of rawRows) {
        const wallet = (
          r.proxy_wallet ||
          r.proxyWallet ||
          r.user ||
          r.wallet ||
          ""
        ).toLowerCase();
        const cid = (r.condition_id || r.conditionId || "").toLowerCase();
        if (!wallet.startsWith("0x") || !cid.startsWith("0x")) continue;

        const price = safeNum(r.price);
        const size = safeNum(r.size);
        const usdc = safeNum(r.usdc_size ?? r.usdcSize, size * price);
        if (price <= 0 || price >= 1 || usdc < 2500) continue;

        const ts = parseTsMs(r.timestamp);
        const side: "BUY" | "SELL" =
          String(r.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY";
        const idxRaw = r.outcome_index ?? r.outcomeIndex;
        const outcome =
          r.outcome ||
          (idxRaw !== undefined && Number(idxRaw) === 1 ? "No" : "Yes");

        // Global 25k/10k and targeted queries overlap; prefer the tx hash when the API provides it
        const txHash = String(r.transaction_hash || r.transactionHash || "").toLowerCase();
        const dedupKey = txHash
          ? `${txHash}:${wallet}:${side}:${outcome}:${Math.round(usdc * 100)}`
          : `${cid}:${wallet}:${side}:${outcome}:${Math.round(ts / 1000)}:${Math.round(usdc)}`;
        if (seenFill.has(dedupKey)) continue;
        seenFill.add(dedupKey);

        const meta = metaMap.get(cid);
        const title = r.title || meta?.title || r.slug || cid;
        const slug = r.slug || meta?.slug || cid;
        const eventSlug = r.event_slug || r.eventSlug || meta?.eventSlug || slug;
        const category = meta?.category || "general";

        const groupKey = `${cid}:${wallet}:${side}:${outcome}`;
        const prev = aggMap.get(groupKey);
        const shares = size > 0 ? size : usdc / price;
        const rawName = r.pseudonym || r.name || null;
        const cleanName =
          rawName && !rawName.startsWith("0x") && rawName.length <= 28 ? rawName : null;

        if (!prev) {
          aggMap.set(groupKey, {
            conditionId: cid,
            eventSlug,
            slug,
            title,
            category,
            wallet,
            traderName: cleanName,
            side,
            outcome,
            totalUsdc: usdc,
            totalShares: shares,
            fillCount: 1,
            latestTs: ts,
          });
        } else {
          prev.totalUsdc += usdc;
          prev.totalShares += shares;
          prev.fillCount++;
          if (ts > prev.latestTs) prev.latestTs = ts;
          if (!prev.traderName && cleanName) prev.traderName = cleanName;
        }
      }

      const sweepsArr = Array.from(aggMap.values()).filter((s) => s.totalUsdc >= 10_000);

      // Count co-directional whale clustering per (conditionId, side, outcome)
      const clusterCounts = new Map<string, { wallets: Set<string>; usdc: number }>();
      for (const s of sweepsArr) {
        if (s.side !== "BUY") continue;
        const ck = `${s.conditionId}:${s.outcome}`;
        const cur = clusterCounts.get(ck) || { wallets: new Set<string>(), usdc: 0 };
        cur.wallets.add(s.wallet);
        cur.usdc += s.totalUsdc;
        clusterCounts.set(ck, cur);
      }

      const items: WhaleSweepItem[] = sweepsArr.map((s) => {
        const vwap = Math.min(0.999, Math.max(0.001, s.totalUsdc / Math.max(1e-6, s.totalShares)));
        const smart = smartMap.get(s.wallet);
        const pmitHits = lookupKnownPmitWallet(s.wallet);
        const ck = `${s.conditionId}:${s.outcome}`;
        const cluster = clusterCounts.get(ck);
        const sameSideWhaleCount = s.side === "BUY" ? cluster?.wallets.size ?? 1 : 1;
        const sameSideTotalUsdc = s.side === "BUY" ? Math.round(cluster?.usdc ?? s.totalUsdc) : Math.round(s.totalUsdc);
        const hygieneFlag = classifyMarketHygiene(s.title, s.category, undefined, s.eventSlug || s.slug);

        const kRes = queryPmitKernel({
          directionalCostUsdc: s.totalUsdc,
          vwapPrice: vwap,
          accountAgeDays: smart ? 180 : 14,
          nPriorMarkets: smart ? 25 : 3,
          takerShare: 1,
          focalShareOfLifetimeVolume: smart ? 0.15 : 0.65,
          marketVolumeUsdc: 2_000_000,
        });

        let signalTag: WhaleSweepItem["signalTag"] = "LARGE_SWEEP";
        if (smart) signalTag = "SMART_MONEY";
        else if (s.side === "BUY" && sameSideWhaleCount >= 2 && vwap < 0.85) signalTag = "WHALE_CLUSTER";
        else if (vwap >= 0.85) signalTag = "FAVORITE_CARRY";
        else if (s.totalUsdc >= 50_000) signalTag = "MEGA_SWEEP";

        return {
          // Unique per (market, wallet, side, outcome): the old 12/8-char prefix id collided when
          // one wallet swept both YES and NO in a market, duplicating React keys in the sweeps table
          id: `${s.conditionId}-${s.wallet}-${s.side}-${s.outcome}`.toLowerCase(),
          conditionId: s.conditionId,
          eventSlug: s.eventSlug,
          slug: s.slug,
          title: s.title,
          wallet: s.wallet,
          walletShort: truncAddr(s.wallet),
          traderName: smart?.userName || s.traderName,
          side: s.side,
          outcome: s.outcome,
          totalUsdc: Math.round(s.totalUsdc),
          vwapPrice: Math.round(vwap * 10000) / 10000,
          fillCount: s.fillCount,
          latestTs: s.latestTs,
          hygieneFlag,
          isSmartMoney: Boolean(smart),
          smartMoneyRank: smart?.rank ?? null,
          smartMoneyPnlUsd: smart?.pnlUsd ?? null,
          pmitKnownCase: pmitHits[0]?.caseTitle ?? null,
          sameSideWhaleCount,
          sameSideTotalUsdc,
          pmitLossRatePct: kRes.empiricalNoiseFdrPct,
          signalTag,
        };
      });

      items.sort((a, b) => b.latestTs - a.latestTs);
      return items.slice(0, 140);
    },
    false
  );
}

interface RawPos {
  conditionId?: string;
  condition_id?: string;
  title?: string;
  eventSlug?: string;
  event_slug?: string;
  slug?: string;
  outcome?: string;
  outcome_index?: number | string;
  size?: number | string;
  current_size?: number | string;
  price?: number | string;
  avgPrice?: number | string;
  avg_price?: number | string;
  curPrice?: number | string;
  cur_price?: number | string;
  currentValue?: number | string;
  current_value?: number | string;
  initial_value?: number | string;
  cashPnl?: number | string;
  cash_pnl?: number | string;
  redeemable?: boolean;
}

export async function fetchSmartMoneyConsensus(
  smartMap: Map<string, SmartTraderInfo>,
  diag?: string[]
): Promise<SmartConsensusMarket[]> {
  return withCache<SmartConsensusMarket[]>(
    "screener:consensus:v3",
    3 * 60_000,
    async () => {
      // Prioritize active MONTHLY top-PnL traders (who actually hold live open positions today!) + top ALL-TIME traders
      const allSorted = Array.from(smartMap.values());
      const monthlyActive = allSorted
        .filter((t) => t.period === "MONTH")
        .sort((a, b) => b.pnlUsd - a.pnlUsd)
        .slice(0, 26);
      const allTimeExtra = allSorted
        .filter((t) => t.period !== "MONTH")
        .sort((a, b) => b.pnlUsd - a.pnlUsd)
        .slice(0, 8);
      const topTraders = [...monthlyActive, ...allTimeExtra];
      if (topTraders.length === 0) return [];

      const allPos: Array<{ trader: SmartTraderInfo; pos: RawPos }> = [];
      for (let i = 0; i < topTraders.length; i += 17) {
        const batch = topTraders.slice(i, i + 17);
        const results = await Promise.all(
          batch.map(async (trader) => {
            const urls = [
              `${DATA_BASE}/v2/positions?user=${trader.wallet}&status=OPEN&limit=50`,
              `${DATA_BASE}/positions?user=${trader.wallet}&sizeThreshold=500&sortBy=CURRENT&limit=50`,
            ];
            for (const u of urls) {
              try {
                const raw = await fetchJson<RawPos[] | { data?: RawPos[] }>(u, 3200);
                const rows = Array.isArray(raw) ? raw : raw.data || [];
                if (rows.length > 0) return rows.map((pos) => ({ trader, pos }));
              } catch (err) {
                if (i === 0 && batch[0].wallet === trader.wallet) {
                  diag?.push(
                    `positions err(${u.split("?")[0]}): ${err instanceof Error ? err.message : String(err)}`
                  );
                }
              }
            }
            return [];
          })
        );
        for (const r of results) allPos.push(...r);
      }

      if (allPos.length === 0) {
        diag?.push(`consensus: 0 positions across ${topTraders.length} top traders`);
        return [];
      }

      // STEP 1: Group active positions by conditionId FIRST (before fetching Gamma titles!)
      const byMarket = new Map<
        string,
        {
          conditionId: string;
          eventSlug: string;
          title: string | null;
          yesUsd: number;
          noUsd: number;
          curYesPrice: number;
          // sideIdx 0 = first outcome ("Yes", "Up", candidate A), 1 = second
          traders: Array<SmartConsensusMarket["traders"][number] & { sideIdx: 0 | 1 }>;
          labels: [string, string];
        }
      >();

      for (const { trader, pos } of allPos) {
        if (pos.redeemable) continue;
        const cid = (pos.condition_id || pos.conditionId || "").toLowerCase();
        if (!cid.startsWith("0x")) continue;

        const size = safeNum(pos.current_size ?? pos.size);
        const avgP = safeNum(pos.avg_price ?? pos.avgPrice);
        let val = safeNum(pos.current_value ?? pos.currentValue);
        let curP = safeNum(pos.cur_price ?? pos.curPrice ?? pos.price);
        if (curP <= 0 && size > 0 && val > 0) curP = Math.min(0.999, val / size);
        if (curP <= 0) curP = avgP;
        if (val <= 0 && size > 0 && curP > 0) val = size * curP;

        if (val < 1000 || curP <= 0.02 || curP >= 0.97) continue;

        const outcome =
          pos.outcome ||
          (pos.outcome_index !== undefined && Number(pos.outcome_index) === 1 ? "No" : "Yes");
        // Side comes from outcome_index when the API gives it: label-matching "yes" sent every
        // non-Yes/No market ("Up"/"Down", candidate names) entirely to the NO bucket.
        const idx = pos.outcome_index;
        const sideIdx: 0 | 1 =
          idx !== undefined && idx !== null && String(idx) !== ""
            ? Number(idx) === 1
              ? 1
              : 0
            : outcome.toLowerCase() === "no"
            ? 1
            : 0;
        const isYes = sideIdx === 0;
        const entry = byMarket.get(cid) || {
          conditionId: cid,
          eventSlug: pos.event_slug || pos.eventSlug || pos.slug || cid,
          title: pos.title || null,
          yesUsd: 0,
          noUsd: 0,
          curYesPrice: isYes ? curP : 1 - curP,
          traders: [],
          labels: ["Yes", "No"] as [string, string],
        };
        entry.labels[sideIdx] = outcome;

        if (isYes) entry.yesUsd += val;
        else entry.noUsd += val;

        if (!entry.traders.some((t) => t.wallet === trader.wallet && t.outcome === outcome)) {
          entry.traders.push({
            wallet: trader.wallet,
            walletShort: truncAddr(trader.wallet),
            userName: trader.userName,
            rank: trader.rank,
            traderPnlUsd: trader.pnlUsd,
            outcome,
            currentValueUsd: Math.round(val),
            avgPrice: Math.round((avgP > 0 ? avgP : curP) * 1000) / 1000,
            cashPnlUsd: Math.round(safeNum(pos.cash_pnl ?? pos.cashPnl)),
            sideIdx,
          });
        }
        byMarket.set(cid, entry);
      }

      // STEP 2: Keep candidate markets with >= 2 distinct top traders on the same side
      const candidates = Array.from(byMarket.values())
        .filter((m) => {
          const dom = m.yesUsd >= m.noUsd ? 0 : 1;
          const domCount = new Set(
            m.traders.filter((t) => t.sideIdx === dom).map((t) => t.wallet)
          ).size;
          return domCount >= 2;
        })
        .sort(
          (a, b) =>
            b.traders.length * Math.log10(Math.max(b.yesUsd + b.noUsd, 1000)) -
            a.traders.length * Math.log10(Math.max(a.yesUsd + a.noUsd, 1000))
        )
        .slice(0, 45);

      if (candidates.length === 0) {
        diag?.push(
          `consensus: ${allPos.length} pos across ${byMarket.size} markets, sample keys=${Object.keys(allPos[0]?.pos || {}).join(",")}`
        );
        return [];
      }

      // STEP 3: Batch-enrich ONLY the consensus candidates from Gamma for titles, slugs, closed status & categories
      const metaMap = await fetchGammaMetaBatch(candidates.map((c) => c.conditionId));

      const markets: SmartConsensusMarket[] = [];
      for (const m of candidates) {
        const meta = metaMap.get(m.conditionId);
        if (meta?.closed) continue;
        const title = m.title || meta?.title;
        if (!title) continue;

        const domIdx: 0 | 1 = m.yesUsd >= m.noUsd ? 0 : 1;
        const dominantOutcome = m.labels[domIdx];
        const dominantTraders = m.traders
          .filter((t) => t.sideIdx === domIdx)
          .sort((a, b) => b.currentValueUsd - a.currentValueUsd)
          .map(({ sideIdx: _s, ...t }) => t);

        if (dominantTraders.length < 2) continue;

        const domSum = dominantTraders.reduce((s, t) => s + t.currentValueUsd, 0);
        const avgEntry =
          dominantTraders.reduce((s, t) => s + t.avgPrice * t.currentValueUsd, 0) /
          Math.max(1, domSum);
        const yesP = meta?.yesPrice ?? m.curYesPrice;
        const curPrice = domIdx === 0 ? yesP : 1 - yesP;
        if (curPrice <= 0.02 || curPrice >= 0.98) continue;

        const combinedPnl = dominantTraders.reduce((s, t) => s + t.traderPnlUsd, 0);
        const eventSlug = meta?.eventSlug || m.eventSlug;
        const hygieneFlag = classifyMarketHygiene(title, meta?.category, undefined, eventSlug);

        markets.push({
          conditionId: m.conditionId,
          eventSlug,
          title,
          dominantOutcome,
          yesSmartUsdc: Math.round(m.yesUsd),
          noSmartUsdc: Math.round(m.noUsd),
          netSmartUsdc: Math.round(Math.abs(m.yesUsd - m.noUsd)),
          smartTraderCount: dominantTraders.length,
          combinedTraderPnlUsd: Math.round(combinedPnl),
          avgEntryPrice: Math.round(avgEntry * 1000) / 1000,
          curPrice: Math.round(curPrice * 1000) / 1000,
          priceMoveCents: Math.round((curPrice - avgEntry) * 1000) / 10,
          hygieneFlag,
          traders: dominantTraders.slice(0, 6),
        });
      }

      markets.sort(
        (a, b) =>
          b.smartTraderCount * Math.log10(Math.max(b.netSmartUsdc, 1000)) -
          a.smartTraderCount * Math.log10(Math.max(a.netSmartUsdc, 1000))
      );
      return markets.slice(0, 30);
    },
    true
  );
}

interface GammaSpikeMarketRaw {
  conditionId?: string;
  question?: string;
  slug?: string;
  category?: string;
  closed?: boolean;
  volume24hr?: number | string;
  volume1wk?: number | string;
  volumeNum?: number | string;
  volume?: number | string;
  liquidityNum?: number | string;
  liquidity?: number | string;
  oneDayPriceChange?: number | string;
  outcomePrices?: string | string[];
  events?: Array<{ slug?: string; category?: string }>;
}

export async function fetchVolumeSpikes(): Promise<VolumeSpikeMarket[]> {
  return withCache<VolumeSpikeMarket[]>(
    "screener:spikes:v1",
    90_000,
    async () => {
      const rows = await fetchJson<GammaSpikeMarketRaw[]>(
        `${GAMMA_BASE}/markets?active=true&closed=false&limit=100&order=volume24hr&ascending=false`,
        4200
      );
      const out: VolumeSpikeMarket[] = [];
      for (const m of rows || []) {
        if (!m.conditionId || m.closed || !m.question) continue;
        const v24 = safeNum(m.volume24hr);
        if (v24 < 50_000) continue;

        let yesPrice = 0.5;
        try {
          const arr = Array.isArray(m.outcomePrices)
            ? m.outcomePrices
            : typeof m.outcomePrices === "string"
            ? JSON.parse(m.outcomePrices)
            : [];
          const p = Number(arr[0]);
          if (Number.isFinite(p)) yesPrice = p;
        } catch {
          // keep default
        }
        // Skip essentially resolved contracts
        if (yesPrice <= 0.02 || yesPrice >= 0.98) continue;

        const v1wk = safeNum(m.volume1wk);
        const vTotal = safeNum(m.volumeNum ?? m.volume, v24);
        const liq = safeNum(m.liquidityNum ?? m.liquidity);
        const dailyBaseline = Math.max(v1wk / 7, liq * 0.35, 30_000);
        const spikeRatio = Math.round((v24 / dailyBaseline) * 10) / 10;
        const change = Math.round(safeNum(m.oneDayPriceChange) * 1000) / 1000;
        const category = m.category || m.events?.[0]?.category || "general";
        const hygieneFlag = classifyMarketHygiene(
          m.question,
          category,
          undefined,
          m.events?.[0]?.slug || m.slug
        );

        out.push({
          conditionId: m.conditionId.toLowerCase(),
          eventSlug: m.events?.[0]?.slug || m.slug || m.conditionId.toLowerCase(),
          slug: m.slug || m.conditionId.toLowerCase(),
          title: m.question,
          category,
          yesPrice: Math.round(yesPrice * 1000) / 1000,
          oneDayPriceChange: change,
          volume24hr: Math.round(v24),
          volumeTotal: Math.round(vTotal),
          liquidity: Math.round(liq),
          spikeRatio,
          hygieneFlag,
        });
      }

      // Rank by combination of volume spike ratio, 24h price move, and 24h volume
      out.sort((a, b) => {
        const sa = a.spikeRatio * (1 + Math.abs(a.oneDayPriceChange) * 8) * Math.log10(a.volume24hr);
        const sb = b.spikeRatio * (1 + Math.abs(b.oneDayPriceChange) * 8) * Math.log10(b.volume24hr);
        return sb - sa;
      });
      return out.slice(0, 40);
    },
    true
  );
}

export async function getLiveScreenerSnapshot(): Promise<ScreenerSnapshot> {
  const diag: string[] = [];
  try {
    const [smartMap, spikes] = await Promise.all([
      fetchSmartMoneyLeaderboard(diag),
      fetchVolumeSpikes(),
    ]);
    const [sweeps, consensus] = await Promise.all([
      fetchLiveWhaleSweeps(smartMap, spikes, diag),
      fetchSmartMoneyConsensus(smartMap, diag),
    ]);

    const cleanSweeps = sweeps.filter((s) => s.hygieneFlag === "CLEAN");

    return {
      updatedAtUtc: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      liveNetworkReachable: sweeps.length > 0 || spikes.length > 0 || consensus.length > 0,
      stats: {
        sweeps25kCount: cleanSweeps.filter((s) => s.totalUsdc >= 25_000).length,
        sweeps10kCount: cleanSweeps.length,
        smartMoneySweepsCount: sweeps.filter((s) => s.isSmartMoney).length,
        consensusMarketsCount: consensus.filter((c) => c.hygieneFlag === "CLEAN").length,
        volumeSpikesCount: spikes.filter((s) => s.hygieneFlag === "CLEAN").length,
        trackedSmartTraders: smartMap.size,
      },
      sweeps,
      consensus,
      spikes,
      diagnostics: diag.length > 0 ? diag.slice(0, 12) : undefined,
    };
  } catch (err) {
    return {
      updatedAtUtc: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      liveNetworkReachable: false,
      stats: {
        sweeps25kCount: 0,
        sweeps10kCount: 0,
        smartMoneySweepsCount: 0,
        consensusMarketsCount: 0,
        volumeSpikesCount: 0,
        trackedSmartTraders: 0,
      },
      sweeps: [],
      consensus: [],
      spikes: [],
      note: err instanceof Error ? err.message : "Polymarket API unreachable",
      diagnostics: diag.length > 0 ? diag.slice(0, 12) : undefined,
    };
  }
}
