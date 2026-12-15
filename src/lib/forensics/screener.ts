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
  wallet?: string;
  userName?: string;
  user_name?: string;
  name?: string;
  rank?: number | string;
  pnl?: number | string;
  vol?: number | string;
  volume?: number | string;
}

export async function fetchSmartMoneyLeaderboard(): Promise<Map<string, SmartTraderInfo>> {
  const arr = await withCache<SmartTraderInfo[]>(
    "screener:leaderboard:v1",
    10 * 60_000,
    async () => {
      const pullPeriod = async (period: "MONTH" | "ALL"): Promise<SmartTraderInfo[]> => {
        const urls = [
          `${DATA_BASE}/v1/leaderboard?timePeriod=${period}&orderBy=PNL&limit=50`,
          `${DATA_BASE}/v2/leaderboard?time_period=${period.toLowerCase()}&sort_by=pnl&limit=50`,
        ];
        for (const u of urls) {
          try {
            const raw = await fetchJson<RawLeaderboardRow[] | { data?: RawLeaderboardRow[] }>(
              u,
              3800
            );
            const rows = Array.isArray(raw) ? raw : raw.data || [];
            if (rows.length === 0) continue;
            return rows
              .map((r, idx): SmartTraderInfo | null => {
                const wallet = (
                  r.proxyWallet ||
                  r.proxy_wallet ||
                  r.wallet ||
                  ""
                ).toLowerCase();
                if (!wallet.startsWith("0x")) return null;
                const pnlUsd = safeNum(r.pnl);
                const volumeUsd = safeNum(r.vol ?? r.volume);
                if (pnlUsd <= 0) return null;
                const roiPct = volumeUsd > 0 ? Math.round((pnlUsd / volumeUsd) * 1000) / 10 : 0;
                const rawName = r.userName || r.user_name || r.name || null;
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
          } catch {
            // Try fallback leaderboard endpoint
          }
        }
        return [];
      };

      const [monthly, allTime] = await Promise.all([pullPeriod("MONTH"), pullPeriod("ALL")]);
      const merged = new Map<string, SmartTraderInfo>();
      for (const t of allTime) merged.set(t.wallet, t);
      // Prefer monthly rank/PnL if also in top monthly, keeping higher PnL visibility
      for (const t of monthly) {
        const prev = merged.get(t.wallet);
        if (!prev || t.pnlUsd > prev.pnlUsd) {
          merged.set(t.wallet, t);
        }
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
  name?: string;
  pseudonym?: string;
}

export async function fetchLiveWhaleSweeps(
  smartMap: Map<string, SmartTraderInfo>
): Promise<WhaleSweepItem[]> {
  return withCache<WhaleSweepItem[]>(
    "screener:sweeps:v1",
    45_000,
    async () => {
      // Pull live $10k+ AND $25k+ global Polymarket trades in parallel so we capture both high-frequency $10k+ and giant $25k-$500k sweeps!
      const [t25, t10] = await Promise.all([
        fetchJson<GlobalTradeRaw[] | { data?: GlobalTradeRaw[] }>(
          `${DATA_BASE}/trades?filterType=CASH&filterAmount=25000&limit=200&takerOnly=true`,
          4200
        ).catch(() => []),
        fetchJson<GlobalTradeRaw[] | { data?: GlobalTradeRaw[] }>(
          `${DATA_BASE}/trades?filterType=CASH&filterAmount=10000&limit=250&takerOnly=true`,
          4200
        ).catch(() => []),
      ]);

      const rawRows = [
        ...(Array.isArray(t25) ? t25 : t25.data || []),
        ...(Array.isArray(t10) ? t10 : t10.data || []),
      ];

      // Deduplicate raw fills & aggregate consecutive fills by (conditionId, wallet, side, outcome) into sweeps
      interface SweepAgg {
        conditionId: string;
        eventSlug: string;
        slug: string;
        title: string;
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
        const wallet = (r.proxyWallet || r.proxy_wallet || r.wallet || "").toLowerCase();
        const cid = (r.conditionId || r.condition_id || "").toLowerCase();
        if (!wallet.startsWith("0x") || !cid.startsWith("0x")) continue;

        const price = safeNum(r.price);
        const size = safeNum(r.size);
        const usdc = safeNum(r.usdcSize ?? r.usdc_size, size * price);
        if (price <= 0 || price >= 1 || usdc < 5000) continue;

        const ts = parseTsMs(r.timestamp);
        const side: "BUY" | "SELL" =
          String(r.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY";
        const outcome = r.outcome || "Yes";

        const dedupKey = `${cid}:${wallet}:${side}:${Math.round(ts / 1000)}:${Math.round(usdc)}`;
        if (seenFill.has(dedupKey)) continue;
        seenFill.add(dedupKey);

        const groupKey = `${cid}:${wallet}:${side}:${outcome}`;
        const prev = aggMap.get(groupKey);
        const shares = size > 0 ? size : usdc / price;
        const rawName = r.pseudonym || r.name || null;
        const cleanName =
          rawName && !rawName.startsWith("0x") && rawName.length <= 28 ? rawName : null;

        if (!prev) {
          aggMap.set(groupKey, {
            conditionId: cid,
            eventSlug: r.eventSlug || r.event_slug || r.slug || cid,
            slug: r.slug || r.eventSlug || cid,
            title: r.title || r.slug || cid,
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
        const hygieneFlag = classifyMarketHygiene(s.title);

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
          id: `${s.conditionId.slice(0, 12)}-${s.wallet.slice(0, 8)}-${s.side}`,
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

      // Sort by recency + size + smart-money priority
      items.sort((a, b) => b.latestTs - a.latestTs);
      return items.slice(0, 120);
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
  avgPrice?: number | string;
  avg_price?: number | string;
  curPrice?: number | string;
  cur_price?: number | string;
  currentValue?: number | string;
  current_value?: number | string;
  cashPnl?: number | string;
  cash_pnl?: number | string;
  redeemable?: boolean;
}

export async function fetchSmartMoneyConsensus(
  smartMap: Map<string, SmartTraderInfo>
): Promise<SmartConsensusMarket[]> {
  return withCache<SmartConsensusMarket[]>(
    "screener:consensus:v1",
    3 * 60_000,
    async () => {
      const topTraders = Array.from(smartMap.values())
        .sort((a, b) => b.pnlUsd - a.pnlUsd)
        .slice(0, 24);
      if (topTraders.length === 0) return [];

      // Fetch active open positions for top 24 highest-PnL Polymarket traders in 2 parallel waves
      const allPos: Array<{ trader: SmartTraderInfo; pos: RawPos }> = [];
      for (let i = 0; i < topTraders.length; i += 12) {
        const batch = topTraders.slice(i, i + 12);
        const results = await Promise.all(
          batch.map(async (trader) => {
            try {
              const raw = await fetchJson<RawPos[] | { data?: RawPos[] }>(
                `${DATA_BASE}/positions?user=${trader.wallet}&sizeThreshold=1000&sortBy=CURRENT&limit=20`,
                3200
              );
              const rows = Array.isArray(raw) ? raw : raw.data || [];
              return rows.map((pos) => ({ trader, pos }));
            } catch {
              return [];
            }
          })
        );
        for (const r of results) allPos.push(...r);
      }

      // Group active non-settled positions by conditionId
      const byMarket = new Map<
        string,
        {
          conditionId: string;
          eventSlug: string;
          title: string;
          yesUsd: number;
          noUsd: number;
          curYesPrice: number;
          hygieneFlag: HygieneFlag;
          traders: SmartConsensusMarket["traders"];
        }
      >();

      for (const { trader, pos } of allPos) {
        if (pos.redeemable) continue;
        const cid = (pos.conditionId || pos.condition_id || "").toLowerCase();
        if (!cid.startsWith("0x") || !pos.title) continue;
        const val = safeNum(pos.currentValue ?? pos.current_value);
        const curP = safeNum(pos.curPrice ?? pos.cur_price);
        const avgP = safeNum(pos.avgPrice ?? pos.avg_price, curP);
        // Filter out settled shells (<= 2c or >= 97c) and tiny dust
        if (val < 1500 || curP <= 0.02 || curP >= 0.97) continue;

        const outcome = pos.outcome || "Yes";
        const isYes = outcome.toLowerCase() === "yes";
        const entry = byMarket.get(cid) || {
          conditionId: cid,
          eventSlug: pos.eventSlug || pos.event_slug || pos.slug || cid,
          title: pos.title,
          yesUsd: 0,
          noUsd: 0,
          curYesPrice: isYes ? curP : 1 - curP,
          hygieneFlag: classifyMarketHygiene(pos.title),
          traders: [],
        };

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
            avgPrice: Math.round(avgP * 1000) / 1000,
            cashPnlUsd: Math.round(safeNum(pos.cashPnl ?? pos.cash_pnl)),
          });
        }
        byMarket.set(cid, entry);
      }

      const markets: SmartConsensusMarket[] = [];
      for (const m of byMarket.values()) {
        // Require >= 2 distinct top-PnL traders holding exposure in the market
        const uniqueWallets = new Set(m.traders.map((t) => t.wallet));
        if (uniqueWallets.size < 2) continue;

        const dominantOutcome = m.yesUsd >= m.noUsd ? "Yes" : "No";
        const dominantTraders = m.traders
          .filter((t) => t.outcome.toLowerCase() === dominantOutcome.toLowerCase())
          .sort((a, b) => b.currentValueUsd - a.currentValueUsd);

        if (dominantTraders.length < 2) continue;

        const domSum = dominantTraders.reduce((s, t) => s + t.currentValueUsd, 0);
        const avgEntry =
          dominantTraders.reduce((s, t) => s + t.avgPrice * t.currentValueUsd, 0) /
          Math.max(1, domSum);
        const curPrice = dominantOutcome === "Yes" ? m.curYesPrice : 1 - m.curYesPrice;
        const combinedPnl = dominantTraders.reduce((s, t) => s + t.traderPnlUsd, 0);

        markets.push({
          conditionId: m.conditionId,
          eventSlug: m.eventSlug,
          title: m.title,
          dominantOutcome,
          yesSmartUsdc: Math.round(m.yesUsd),
          noSmartUsdc: Math.round(m.noUsd),
          netSmartUsdc: Math.round(Math.abs(m.yesUsd - m.noUsd)),
          smartTraderCount: dominantTraders.length,
          combinedTraderPnlUsd: Math.round(combinedPnl),
          avgEntryPrice: Math.round(avgEntry * 1000) / 1000,
          curPrice: Math.round(curPrice * 1000) / 1000,
          priceMoveCents: Math.round((curPrice - avgEntry) * 1000) / 10,
          hygieneFlag: m.hygieneFlag,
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
        const hygieneFlag = classifyMarketHygiene(m.question, category);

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
  try {
    const smartMap = await fetchSmartMoneyLeaderboard();
    const [sweeps, consensus, spikes] = await Promise.all([
      fetchLiveWhaleSweeps(smartMap),
      fetchSmartMoneyConsensus(smartMap),
      fetchVolumeSpikes(),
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
    };
  }
}
