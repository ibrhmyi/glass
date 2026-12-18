import type {
  HygieneFlag,
  MarketFlowMetrics,
  MarketInfo,
  SiblingRung,
  TapeData,
  TapeFill,
  TapePricePoint,
} from "../types";
import { withCache } from "./cache";
import { analyzeDateLadder, classifyMarketHygiene, type LadderSibling } from "./hygiene";
import type { CoDirectionalBuyer } from "./polygon";

const GAMMA_BASE = (
  process.env.POLYMARKET_GAMMA_URL || "https://gamma-api.polymarket.com"
).replace(/\/+$/, "");
const DATA_BASE = (
  process.env.POLYMARKET_DATA_URL || "https://data-api.polymarket.com"
).replace(/\/+$/, "");

export interface ParsedAuditQuery {
  kind: "url_event" | "url_market" | "condition_id" | "wallet" | "slug";
  value: string;
  focalWallet?: string;
}

export function parseAuditQuery(rawInput: string): ParsedAuditQuery {
  const trimmed = rawInput.trim();
  // Support combined "market + 0xwallet" separated by whitespace or comma
  const parts = trimmed.split(/[\s,]+/).filter(Boolean);
  let mainPart = trimmed;
  let explicitWallet: string | undefined;

  if (parts.length >= 2) {
    const walletPart = parts.find((p) => /^0x[0-9a-fA-F]{40}$/.test(p));
    // Keep every remaining word: "fed rate cut 0xabc..." must not collapse to just "fed"
    const rest = parts.filter((p) => p !== walletPart);
    if (walletPart && rest.length > 0) {
      mainPart = rest.join(" ");
      explicitWallet = walletPart.toLowerCase();
    }
  }

  if (/^0x[0-9a-fA-F]{40}$/.test(mainPart)) {
    return { kind: "wallet", value: mainPart.toLowerCase(), focalWallet: mainPart.toLowerCase() };
  }
  if (/^0x[0-9a-fA-F]{64}$/.test(mainPart)) {
    return { kind: "condition_id", value: mainPart.toLowerCase(), focalWallet: explicitWallet };
  }

  // Polymarket URL parsing
  try {
    const u = new URL(mainPart.startsWith("http") ? mainPart : `https://${mainPart}`);
    const host = u.hostname.toLowerCase();
    if (host === "polymarket.com" || host.endsWith(".polymarket.com")) {
      const segs = u.pathname.split("/").filter(Boolean);
      const qWallet = u.searchParams.get("wallet") || u.searchParams.get("user");
      if (qWallet && /^0x[0-9a-fA-F]{40}$/.test(qWallet) && !explicitWallet) {
        explicitWallet = qWallet.toLowerCase();
      }
      // /event/<event-slug>/<market-slug> links one specific market inside the event:
      // audit that market, not the event's highest-volume one
      if (segs[0] === "event" && segs[1] && segs[2]) {
        return { kind: "url_market", value: segs[2].toLowerCase(), focalWallet: explicitWallet };
      }
      if (segs[0] === "event" && segs[1]) {
        return { kind: "url_event", value: segs[1], focalWallet: explicitWallet };
      }
      if (segs[0] === "market" && segs[1]) {
        return { kind: "url_market", value: segs[1], focalWallet: explicitWallet };
      }
      if (segs[0] === "profile" && segs[1] && /^0x[0-9a-fA-F]{40}$/.test(segs[1])) {
        return { kind: "wallet", value: segs[1].toLowerCase(), focalWallet: segs[1].toLowerCase() };
      }
    }
  } catch {
    // Not a URL — treat as slug
  }

  // Typed words ("fed rate cut march") -> Gamma's hyphenated slug form ("fed-rate-cut-march")
  const slug = mainPart
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return { kind: "slug", value: slug || mainPart.toLowerCase(), focalWallet: explicitWallet };
}

async function fetchJson<T>(url: string, timeoutMs = 3500): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        "User-Agent": "curl/8.5.0",
        Accept: "application/json",
      },
    });
    if (!res.ok) {
      throw new Error(`Polymarket API ${res.status} for ${url}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface GammaMarketRaw {
  conditionId?: string;
  question?: string;
  slug?: string;
  endDate?: string;
  closed?: boolean;
  resolved?: boolean;
  volume?: string | number;
  volumeNum?: number;
  volume24hr?: number;
  outcomes?: string | string[];
  outcomePrices?: string | string[];
  category?: string;
  events?: Array<{ slug?: string; title?: string; category?: string; tags?: Array<{ slug?: string; label?: string }> }>;
}

export interface GammaEventRaw {
  slug?: string;
  title?: string;
  category?: string;
  volume?: number;
  volume24hr?: number;
  tags?: Array<{ slug?: string; label?: string }>;
  markets?: GammaMarketRaw[];
}

export interface RawTrade {
  proxyWallet?: string;
  proxy_wallet?: string;
  wallet?: string;
  user?: string;
  maker?: string;
  taker?: string;
  side?: string;
  price?: number | string;
  size?: number | string;
  usdcSize?: number | string;
  usdc_size?: number | string;
  amount?: number | string;
  timestamp?: number | string;
  createdAt?: string;
  created_at?: string;
  outcome?: string;
  outcomeIndex?: number | string;
  outcome_index?: number | string;
  conditionId?: string;
  condition_id?: string;
  transactionHash?: string;
  transaction_hash?: string;
  isTaker?: boolean;
  is_taker?: boolean;
  type?: string;
}

export interface GammaProfileRaw {
  proxyWallet?: string;
  createdAt?: string;
  pseudonym?: string;
  name?: string;
}

/**
 * Epoch seconds/ms or ISO string -> epoch ms. Returns NaN when the field is
 * missing or unparseable: callers must not invent a time (stamping Date.now()
 * would move an old fill after the public wire and flip the verdict regime).
 */
export function parseTimestampMs(raw: number | string | undefined | null): number {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return NaN;
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    const num = Number(raw);
    if (Number.isFinite(num)) {
      if (num <= 0) return NaN;
      return num > 1e12 ? num : num * 1000;
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return NaN;
}

function parseJsonArrayField(raw: string | string[] | undefined): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      return [];
    }
  }
  return [];
}

function extractMarketOutcome(m: GammaMarketRaw): { resolved: boolean; outcome: string | null } {
  const closed = Boolean(m.closed || m.resolved);
  const outcomes = parseJsonArrayField(m.outcomes);
  const prices = parseJsonArrayField(m.outcomePrices).map(Number);
  if (closed && outcomes.length > 0 && prices.length === outcomes.length) {
    const winIdx = prices.findIndex((p) => p >= 0.95);
    if (winIdx >= 0) return { resolved: true, outcome: outcomes[winIdx] };
  }
  return { resolved: closed, outcome: null };
}

export async function resolveMarketFromGamma(
  query: ParsedAuditQuery
): Promise<{ market: MarketInfo; siblings: LadderSibling[] }> {
  const cacheKey = `gamma:resolve:${query.kind}:${query.value}`;
  return withCache(cacheKey, 120_000, async () => {
    let rawMarket: GammaMarketRaw | undefined;
    let eventSlug = query.value;
    let eventCategory = "";
    let eventTags: string[] = [];
    let siblingMarkets: GammaMarketRaw[] = [];

    if (query.kind === "condition_id") {
      const list = await fetchJson<GammaMarketRaw[]>(
        `${GAMMA_BASE}/markets?condition_ids=${encodeURIComponent(query.value)}`
      );
      rawMarket = list?.[0];
      if (rawMarket?.events?.[0]?.slug) {
        eventSlug = rawMarket.events[0].slug;
        try {
          const evs = await fetchJson<GammaEventRaw[]>(
            `${GAMMA_BASE}/events?slug=${encodeURIComponent(eventSlug)}`
          );
          const ev = evs?.[0];
          if (ev) {
            siblingMarkets = ev.markets || [];
            eventCategory = ev.category || "";
            eventTags = (ev.tags || []).map((t) => t.slug || t.label || "").filter(Boolean);
          }
        } catch {
          // Sibling lookup optional
        }
      }
    } else if (query.kind === "url_event" || query.kind === "slug") {
      const evs = await fetchJson<GammaEventRaw[]>(
        `${GAMMA_BASE}/events?slug=${encodeURIComponent(query.value)}`
      );
      const ev = evs?.[0];
      if (ev && ev.markets && ev.markets.length > 0) {
        eventSlug = ev.slug || query.value;
        eventCategory = ev.category || "";
        eventTags = (ev.tags || []).map((t) => t.slug || t.label || "").filter(Boolean);
        siblingMarkets = ev.markets;
        // Pick highest-volume active market in event
        rawMarket = [...ev.markets].sort(
          (a, b) => Number(b.volumeNum ?? b.volume ?? 0) - Number(a.volumeNum ?? a.volume ?? 0)
        )[0];
      } else {
        const list = await fetchJson<GammaMarketRaw[]>(
          `${GAMMA_BASE}/markets?slug=${encodeURIComponent(query.value)}`
        );
        rawMarket = list?.[0];
      }
    } else if (query.kind === "url_market") {
      const list = await fetchJson<GammaMarketRaw[]>(
        `${GAMMA_BASE}/markets?slug=${encodeURIComponent(query.value)}`
      );
      rawMarket = list?.[0];
    }

    if (!rawMarket || !rawMarket.conditionId) {
      throw new Error(`No Polymarket contract found for "${query.value}"`);
    }

    const cid = rawMarket.conditionId.toLowerCase();
    const question = rawMarket.question || rawMarket.slug || cid;
    const category = rawMarket.category || eventCategory || "general";
    const hygieneFlag: HygieneFlag = classifyMarketHygiene(
      question,
      category,
      eventTags,
      rawMarket.events?.[0]?.slug || eventSlug || rawMarket.slug
    );
    const { resolved, outcome } = extractMarketOutcome(rawMarket);
    const siblings: LadderSibling[] = siblingMarkets
      .filter((s) => Boolean(s.conditionId))
      .map((s) => ({
        conditionId: (s.conditionId as string).toLowerCase(),
        question: s.question || "",
        endDateMs: s.endDate ? Date.parse(s.endDate) : null,
      }));
    const ladder = analyzeDateLadder(cid, siblings);
    const siblingRungs: SiblingRung[] = siblingMarkets
      .filter((s) => Boolean(s.conditionId) && !s.closed)
      .map((s) => {
        const prices = parseJsonArrayField(s.outcomePrices).map(Number);
        const yp = Number.isFinite(prices[0]) ? Math.round(prices[0] * 1000) / 1000 : null;
        return {
          conditionId: (s.conditionId as string).toLowerCase(),
          question: s.question || s.slug || "",
          yesPrice: yp,
          volumeUsdc: Math.round((Number(s.volumeNum ?? s.volume ?? 0) || 0) * 100) / 100,
        };
      })
      .sort((a, b) => b.volumeUsdc - a.volumeUsdc)
      .slice(0, 8);

    return {
      market: {
        conditionId: cid,
        question,
        eventSlug: rawMarket.events?.[0]?.slug || eventSlug,
        slug: rawMarket.slug || eventSlug,
        category,
        volumeUsdc: Number(rawMarket.volumeNum ?? rawMarket.volume ?? 0) || 0,
        resolved,
        outcome,
        hygieneFlag,
        ladderRungs: ladder.ladderRungs,
        isShortestSufficient: ladder.isShortestSufficient,
        endDateUtc: rawMarket.endDate || null,
        siblings: siblingRungs.length > 1 ? siblingRungs : undefined,
      },
      siblings,
    };
  });
}

export async function fetchMarketTrades(conditionId: string): Promise<RawTrade[]> {
  const cid = conditionId.toLowerCase();
  return withCache(`data:trades:${cid}`, 60_000, async () => {
    const out: RawTrade[] = [];
    let cursor: string | null = null;
    // Cap at 2 pages (2,000 fills) to guarantee < 3.5s latency
    for (let page = 0; page < 2; page++) {
      const qs = new URLSearchParams({
        condition: cid,
        limit: "1000",
        taker_only: "false",
        filter_amount: "0",
      });
      if (cursor) qs.set("cursor", cursor);
      const res = await fetchJson<{
        data?: RawTrade[];
        pagination?: { has_more?: boolean; next_cursor?: string };
      }>(`${DATA_BASE}/v2/trades?${qs.toString()}`, 3200);
      const rows = Array.isArray(res) ? (res as unknown as RawTrade[]) : res.data || [];
      out.push(...rows);
      if (!res.pagination?.has_more || !res.pagination?.next_cursor) break;
      cursor = res.pagination.next_cursor;
    }
    return out;
  });
}

export async function fetchUserMarketTrades(
  conditionId: string,
  wallet: string
): Promise<RawTrade[]> {
  const cid = conditionId.toLowerCase();
  const addr = wallet.toLowerCase();
  return withCache(`data:user_market_trades:${cid}:${addr}`, 60_000, async () => {
    try {
      const qs = new URLSearchParams({
        condition: cid,
        user: addr,
        limit: "500",
        taker_only: "false",
      });
      const res = await fetchJson<{ data?: RawTrade[] } | RawTrade[]>(
        `${DATA_BASE}/v2/trades?${qs.toString()}`,
        3000
      );
      return Array.isArray(res) ? res : res.data || [];
    } catch {
      return [];
    }
  });
}

export async function fetchWalletActivity(wallet: string): Promise<RawTrade[]> {
  const addr = wallet.toLowerCase();
  return withCache(`data:activity:${addr}`, 90_000, async () => {
    const qs = new URLSearchParams({
      user: addr,
      limit: "500",
      start: "1",
    });
    const res = await fetchJson<{ data?: RawTrade[] }>(
      `${DATA_BASE}/v2/activity?${qs.toString()}`,
      3200
    );
    return Array.isArray(res) ? (res as unknown as RawTrade[]) : res.data || [];
  });
}

export async function fetchGammaProfile(wallet: string): Promise<GammaProfileRaw | null> {
  const addr = wallet.toLowerCase();
  return withCache(`gamma:profile:${addr}`, 300_000, async () => {
    try {
      return await fetchJson<GammaProfileRaw>(
        `${GAMMA_BASE}/public-profile?address=${encodeURIComponent(addr)}`,
        2400
      );
    } catch {
      return null;
    }
  });
}

export async function fetchActiveNonSportsEvents(limit = 45): Promise<GammaEventRaw[]> {
  return withCache(`gamma:active_events:${limit}`, 120_000, async () => {
    const list = await fetchJson<GammaEventRaw[]>(
      `${GAMMA_BASE}/events?active=true&closed=false&limit=${limit}&order=volume24hr&ascending=false`,
      4200
    );
    return (list || []).filter((ev) => {
      const tags = (ev.tags || []).map((t) => t.slug || t.label || "");
      const q1 = ev.title || "";
      const q2 = ev.markets?.[0]?.question || "";
      return (
        classifyMarketHygiene(q1, ev.category, tags) === "CLEAN" &&
        classifyMarketHygiene(q2, ev.category, tags) === "CLEAN"
      );
    });
  });
}

export interface RawPosition {
  title?: string;
  outcome?: string;
  currentValue?: number | string;
  current_value?: number | string;
  cashPnl?: number | string;
  cash_pnl?: number | string;
  initialValue?: number | string;
  conditionId?: string;
  condition_id?: string;
}

export async function fetchWalletPositions(wallet: string): Promise<RawPosition[]> {
  const addr = wallet.toLowerCase();
  return withCache(`data:positions:v2:${addr}`, 90_000, async () => {
    const urls = [
      `${DATA_BASE}/v2/positions?user=${encodeURIComponent(addr)}&status=OPEN&limit=50`,
      `${DATA_BASE}/positions?user=${encodeURIComponent(addr)}&sizeThreshold=10&limit=30`,
    ];
    for (const url of urls) {
      try {
        const res = await fetchJson<RawPosition[] | { data?: RawPosition[] }>(url, 2600);
        const rows = Array.isArray(res) ? res : res.data || [];
        if (rows.length > 0) return rows;
      } catch {
        // try fallback
      }
    }
    return [];
  });
}

/**
 * Ranks directional positions by empirical anomaly/conviction appeal rather than raw dollars alone,
 * preventing 92c-99.9c bond-carry yield farmers from crowding out asymmetric directional sweeps.
 */
export function scorePositionAnomaly(pos: EconWalletPosition): number {
  const sizeTerm = Math.log10(Math.max(pos.directionalCostUsdc, 100)) * 18;
  // Asymmetric odds (3c..68c) carry far higher signal-to-noise than 92c..99.9c bond carry
  const oddsTerm =
    pos.vwapPrice >= 0.9
      ? -38
      : pos.vwapPrice >= 0.8
      ? -18
      : pos.vwapPrice <= 0.4
      ? 22
      : pos.vwapPrice <= 0.68
      ? 12
      : 0;
  const rebuyTerm = pos.signalRebuy15x ? 14 : 0;
  const takerTerm = pos.takerShare >= 0.85 ? 6 : 0;
  return Math.round((sizeTerm + oddsTerm + rebuyTerm + takerTerm) * 10) / 10;
}

export interface EconWalletPosition {
  wallet: string;
  outcomeLabel: string;
  outcomeIndex: number;
  directionalShares: number;
  directionalCostUsdc: number;
  fullSetStrippedShares: number;
  vwapPrice: number;
  firstPrice: number;
  maxPricePaid: number;
  firstBuyTsMs: number;
  lastBuyTsMs: number;
  takerShare: number;
  fillSizeCvRatio: number;
  signalRebuy15x: boolean;
  nBuyFills: number;
  fills: Array<{ ts: number; price: number; usdc: number; side: "BUY" | "SELL" }>;
}

/**
 * Economic-view order-flow reconstruction (PMIT econ_view discipline):
 * Strips full-set split/merge/complementary-side hedging (YES + NO arbitrage)
 * so market makers buying both sides are never misclassified as directional whales.
 */
export function reconstructEconPositions(trades: RawTrade[]): EconWalletPosition[] {
  interface SideAgg {
    outcomeLabel: string;
    buyShares: number;
    sellShares: number;
    buyCost: number;
    takerCount: number;
    totalCount: number;
    firstPrice: number;
    maxPrice: number;
    firstTs: number;
    lastTs: number;
    fillUsdcs: number[];
    fills: Array<{ ts: number; price: number; usdc: number; side: "BUY" | "SELL" }>;
  }

  const byWallet = new Map<string, Map<number, SideAgg>>();

  for (const t of trades) {
    const wallet = (
      t.proxy_wallet ||
      t.proxyWallet ||
      t.wallet ||
      t.user ||
      t.taker ||
      ""
    ).toLowerCase();
    if (!wallet || !wallet.startsWith("0x")) continue;
    const price = Number(t.price ?? 0);
    const size = Number(t.size ?? 0);
    const usdc = Number(
      t.usdc_size ??
        t.usdcSize ??
        (size > 0 && price > 0 ? size * price : t.amount ?? 0)
    );
    if (!Number.isFinite(price) || price <= 0 || price >= 1 || !Number.isFinite(usdc) || usdc <= 0) {
      continue;
    }
    const shares = size > 0 ? size : usdc / price;
    const ts = parseTimestampMs(t.timestamp ?? t.created_at ?? t.createdAt);
    const side: "BUY" | "SELL" = String(t.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY";
    const rawOutcomeIdx = t.outcome_index ?? t.outcomeIndex;
    const outcomeIndex =
      rawOutcomeIdx !== undefined && rawOutcomeIdx !== null
        ? Number(rawOutcomeIdx)
        : String(t.outcome || "YES").toUpperCase() === "NO"
        ? 1
        : 0;
    const outcomeLabel = t.outcome || (outcomeIndex === 0 ? "YES" : "NO");

    let wMap = byWallet.get(wallet);
    if (!wMap) {
      wMap = new Map();
      byWallet.set(wallet, wMap);
    }
    let agg = wMap.get(outcomeIndex);
    if (!agg) {
      agg = {
        outcomeLabel,
        buyShares: 0,
        sellShares: 0,
        buyCost: 0,
        takerCount: 0,
        totalCount: 0,
        // Entry stats are seeded by BUY fills only: a later SELL price must never
        // count as "max price paid" or as the entry price for the 1.5x rebuy signal.
        firstPrice: 0,
        maxPrice: 0,
        firstTs: Number.POSITIVE_INFINITY,
        lastTs: Number.NEGATIVE_INFINITY,
        fillUsdcs: [],
        fills: [],
      };
      wMap.set(outcomeIndex, agg);
    }

    agg.totalCount++;
    if (t.is_taker !== false && t.isTaker !== false) agg.takerCount++;
    if (side === "BUY") {
      agg.buyShares += shares;
      agg.buyCost += usdc;
      agg.fillUsdcs.push(usdc);
      if (Number.isFinite(ts)) {
        if (ts < agg.firstTs) {
          agg.firstTs = ts;
          agg.firstPrice = price;
        }
        if (ts > agg.lastTs) agg.lastTs = ts;
      } else if (agg.firstPrice === 0) {
        agg.firstPrice = price;
      }
      if (price > agg.maxPrice) agg.maxPrice = price;
    } else {
      agg.sellShares += shares;
    }
    // Untimed fills still count toward shares/cost but cannot be placed on the tape
    if (Number.isFinite(ts)) {
      agg.fills.push({ ts, price, usdc: Math.round(usdc * 100) / 100, side });
    }
  }

  const results: EconWalletPosition[] = [];

  for (const [wallet, sideMap] of byWallet.entries()) {
    const s0 = sideMap.get(0);
    const s1 = sideMap.get(1);
    const net0 = s0 ? Math.max(0, s0.buyShares - s0.sellShares) : 0;
    const net1 = s1 ? Math.max(0, s1.buyShares - s1.sellShares) : 0;

    // Strip full-set complementary arbitrage (min(net0, net1))
    const fullSetStripped = Math.min(net0, net1);
    const dir0 = net0 - fullSetStripped;
    const dir1 = net1 - fullSetStripped;

    const dominantIdx = dir0 >= dir1 ? 0 : 1;
    const dominantShares = dominantIdx === 0 ? dir0 : dir1;
    const agg = sideMap.get(dominantIdx);
    if (!agg || dominantShares <= 0 || agg.buyShares <= 0) continue;
    // A position whose buys carry no timestamp cannot be placed against the wire clock
    if (!Number.isFinite(agg.firstTs)) continue;

    const rawVwap = agg.buyCost / agg.buyShares;
    const directionalCost = dominantShares * rawVwap;
    if (directionalCost < 100) continue;

    const meanFill = agg.fillUsdcs.reduce((a, b) => a + b, 0) / Math.max(1, agg.fillUsdcs.length);
    const variance =
      agg.fillUsdcs.reduce((s, x) => s + (x - meanFill) ** 2, 0) /
      Math.max(1, agg.fillUsdcs.length);
    const cv = meanFill > 0 ? Math.sqrt(variance) / meanFill : 0;

    // Signal A: averaged UP at >= 1.5x initial entry price without selling > 10%
    const soldFraction = agg.sellShares / Math.max(1, agg.buyShares);
    const signalRebuy15x =
      agg.fillUsdcs.length >= 2 &&
      agg.firstPrice > 0 &&
      agg.maxPrice >= agg.firstPrice * 1.5 &&
      soldFraction <= 0.1;

    results.push({
      wallet,
      outcomeLabel: agg.outcomeLabel,
      outcomeIndex: dominantIdx,
      directionalShares: Math.round(dominantShares * 100) / 100,
      directionalCostUsdc: Math.round(directionalCost * 100) / 100,
      fullSetStrippedShares: Math.round(fullSetStripped * 100) / 100,
      vwapPrice: Math.round(rawVwap * 10000) / 10000,
      firstPrice: Math.round(agg.firstPrice * 10000) / 10000,
      maxPricePaid: Math.round(agg.maxPrice * 10000) / 10000,
      firstBuyTsMs: agg.firstTs,
      lastBuyTsMs: agg.lastTs,
      takerShare: Math.round((agg.takerCount / Math.max(1, agg.totalCount)) * 1000) / 1000,
      fillSizeCvRatio: Math.round(cv * 1000) / 1000,
      signalRebuy15x,
      nBuyFills: agg.fillUsdcs.length,
      fills: agg.fills.sort((a, b) => a.ts - b.ts),
    });
  }

  return results.sort((a, b) => b.directionalCostUsdc - a.directionalCostUsdc);
}

export function buildTapeFromPositions(
  positions: EconWalletPosition[],
  focal: EconWalletPosition,
  siblingWallets: Set<string>,
  wireTs: number | null
): TapeData {
  // Always plot contract YES probability (convert NO fills via yesPrice = 1 - price, matching PMIT v3 step3_tape.py)
  const toYesProb = (price: number, outcomeIndex: number) =>
    Math.max(0.005, Math.min(0.995, outcomeIndex === 0 ? price : 1 - price));

  const fills: TapeFill[] = [];
  for (const pos of positions.slice(0, 60)) {
    const role: TapeFill["role"] =
      pos.wallet === focal.wallet
        ? "focal"
        : siblingWallets.has(pos.wallet)
        ? "sibling"
        : "other";
    const selected = role === "other" ? pos.fills.slice(0, 4) : pos.fills.slice(0, 25);
    for (const fl of selected) {
      fills.push({
        ts: fl.ts,
        price: Math.round(toYesProb(fl.price, pos.outcomeIndex) * 10000) / 10000,
        usdc: fl.usdc,
        wallet: pos.wallet,
        role,
        side: fl.side,
      });
    }
  }
  fills.sort((a, b) => a.ts - b.ts);

  const minTs = fills.length > 0 ? fills[0].ts : Date.now() - 24 * 3600_000;
  const maxTs = fills.length > 0 ? fills[fills.length - 1].ts : Date.now();
  const span = Math.max(3600_000, maxTs - minTs);
  const startTs = minTs - Math.round(span * 0.08);
  const endTs = Math.max(maxTs + Math.round(span * 0.08), wireTs ? wireTs + 1800_000 : 0);

  const nBuckets = 56;
  const step = (endTs - startTs) / nBuckets;
  const priceSeries: TapePricePoint[] = [];
  let lastP = toYesProb(focal.firstPrice || 0.5, focal.outcomeIndex);

  for (let i = 0; i < nBuckets; i++) {
    const bStart = Math.round(startTs + i * step);
    const bEnd = Math.round(startTs + (i + 1) * step);
    const inBucket = fills.filter((f) => f.ts >= bStart && f.ts < bEnd);
    const vol = inBucket.reduce((s, f) => s + f.usdc, 0);
    if (inBucket.length > 0) {
      const vwap =
        inBucket.reduce((s, f) => s + f.price * f.usdc, 0) / Math.max(1, vol);
      lastP = vwap;
    }
    priceSeries.push({
      ts: bStart,
      price: Math.round(lastP * 10000) / 10000,
      volume: Math.round(vol * 100) / 100,
    });
  }

  return { startTs, endTs, wireTs, priceSeries, fills };
}

/**
 * PMIT v3 step3_tape.py wash-trade & order-flow imbalance analyzer:
 * Detects same-tx opposite-direction self-crosses and rapid <=90s reciprocal round-trips
 * without deleting fills, plus market-wide YES vs NO directional flow balance.
 */
export function computeMarketFlowMetrics(
  trades: RawTrade[],
  positions: EconWalletPosition[]
): MarketFlowMetrics {
  const txWalletDirs = new Map<string, Set<number>>();
  const parsed: Array<{ ts: number; tx: string; w: string; dir: number; sz: number }> = [];

  for (const t of trades) {
    const w = (t.proxy_wallet || t.proxyWallet || t.wallet || t.user || "").toLowerCase();
    if (!w.startsWith("0x")) continue;
    const tx = (t.transaction_hash || t.transactionHash || "").toLowerCase();
    const ts = parseTimestampMs(t.timestamp ?? t.created_at ?? t.createdAt);
    const sz = Number(t.size ?? 0) || 0;
    const sideBuy = String(t.side || "BUY").toUpperCase() === "BUY";
    const rawIdx = t.outcome_index ?? t.outcomeIndex;
    const isYes =
      rawIdx !== undefined && rawIdx !== null
        ? Number(rawIdx) === 0
        : String(t.outcome || "YES").toUpperCase() !== "NO";
    const dir = sideBuy === isYes ? 1 : -1;

    if (tx) {
      const k = `${tx}:${w}`;
      let s = txWalletDirs.get(k);
      if (!s) {
        s = new Set();
        txWalletDirs.set(k, s);
      }
      s.add(dir);
    }
    parsed.push({ ts, tx, w, dir, sz });
  }

  // Untimed fills sort last and never pair as a <=90s round trip (NaN comparisons are false)
  parsed.sort((a, b) => (Number.isFinite(a.ts) ? a.ts : Infinity) - (Number.isFinite(b.ts) ? b.ts : Infinity));
  const lastByWallet = new Map<string, { ts: number; dir: number; sz: number }>();
  let washFlaggedFills = 0;

  for (const r of parsed) {
    const selfCross = r.tx ? (txWalletDirs.get(`${r.tx}:${r.w}`)?.size ?? 0) > 1 : false;
    if (selfCross) {
      washFlaggedFills++;
      continue;
    }
    const prev = lastByWallet.get(r.w);
    if (
      prev &&
      r.ts - prev.ts <= 90_000 &&
      prev.dir === -r.dir &&
      Math.abs(prev.sz - r.sz) <= 0.02 * Math.max(r.sz, 1e-9)
    ) {
      washFlaggedFills++;
    }
    lastByWallet.set(r.w, { ts: r.ts, dir: r.dir, sz: r.sz });
  }

  let yesBuyUsdc = 0;
  let noBuyUsdc = 0;
  let fullSetStrippedUsdc = 0;
  for (const p of positions) {
    if (p.outcomeIndex === 0) yesBuyUsdc += p.directionalCostUsdc;
    else noBuyUsdc += p.directionalCostUsdc;
    fullSetStrippedUsdc += p.fullSetStrippedShares; // $1 per full YES+NO set
  }

  const totalFlow = yesBuyUsdc + noBuyUsdc;
  const netFlowImbalance =
    totalFlow > 0 ? Math.round(((yesBuyUsdc - noBuyUsdc) / totalFlow) * 1000) / 1000 : 0;

  return {
    yesBuyUsdc: Math.round(yesBuyUsdc * 100) / 100,
    noBuyUsdc: Math.round(noBuyUsdc * 100) / 100,
    netFlowImbalance,
    uniqueBuyers: positions.length,
    fullSetStrippedUsdc: Math.round(fullSetStrippedUsdc * 100) / 100,
    washFlaggedFills,
    washSharePct:
      parsed.length > 0
        ? Math.round((washFlaggedFills / parsed.length) * 1000) / 10
        : 0,
  };
}

export function extractCoDirectionalBuyers(
  positions: EconWalletPosition[],
  focal: EconWalletPosition
): CoDirectionalBuyer[] {
  return positions
    .filter(
      (p) => p.wallet !== focal.wallet && p.outcomeIndex === focal.outcomeIndex
    )
    .slice(0, 10)
    .map((p) => ({
      wallet: p.wallet,
      directionalCostUsdc: p.directionalCostUsdc,
      firstBuyTsMs: p.firstBuyTsMs,
    }));
}
