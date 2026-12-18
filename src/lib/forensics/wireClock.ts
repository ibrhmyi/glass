import type { WireClock, WireHeadline } from "../types";
import { withCache } from "./cache";

const STOPWORDS = new Set([
  "will", "the", "a", "an", "in", "on", "at", "by", "to", "for", "of", "or", "and",
  "be", "is", "are", "was", "were", "before", "after", "during", "this", "that",
  "from", "with", "into", "over", "under", "about", "what", "who", "when", "where",
  "which", "win", "make", "have", "has", "had", "does", "do", "did", "hit", "reach",
  "more", "than", "less", "least", "most", "new", "next", "first", "last", "year",
  "month", "day", "week", "2024", "2025", "2026", "2027", "january", "february",
  "march", "april", "may", "june", "july", "august", "september", "october",
  "november", "december", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep",
  "oct", "nov", "dec", "yes", "no", "market", "polymarket", "price", "above", "below",
]);

export function extractQueryKeywords(question: string): string[] {
  const cleaned = question
    .replace(/['’]s\b/g, "")
    .replace(/[^a-zA-Z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w.toLowerCase()));

  // Prefer proper nouns / capitalized terms first, then remaining distinctive tokens
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const w of cleaned) {
    const low = w.toLowerCase();
    if (!seen.has(low) && /^[A-Z]/.test(w)) {
      seen.add(low);
      ordered.push(w);
    }
  }
  for (const w of cleaned) {
    const low = w.toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      ordered.push(w);
    }
  }
  return ordered.slice(0, 5);
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: ctrl.signal,
      headers: {
        "User-Agent": "GlassForensics/1.0 (+https://iyildiz.me/glass)",
        Accept: "application/json, application/rss+xml, application/xml, text/xml",
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export interface WireWindow {
  startMs: number;
  endMs: number;
}

function ymd(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function gdeltStamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

async function queryGoogleNewsRss(query: string, win: WireWindow): Promise<WireHeadline[]> {
  try {
    // after:/before: are day-granular and exclusive on "before"; pad by a day on each side
    const q = `${query} after:${ymd(win.startMs - 86_400_000)} before:${ymd(win.endMs + 86_400_000)}`;
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
    const res = await fetchWithTimeout(url, 2200);
    if (!res.ok) return [];
    const xml = await res.text();
    const items: WireHeadline[] = [];
    const itemRe = /<item>([\s\S]*?)<\/item>/g;
    let m: RegExpExecArray | null;
    while ((m = itemRe.exec(xml)) !== null && items.length < 15) {
      const block = m[1];
      const titleM = /<title>([\s\S]*?)<\/title>/.exec(block);
      const dateM = /<pubDate>([\s\S]*?)<\/pubDate>/.exec(block);
      const srcM = /<source[^>]*>([\s\S]*?)<\/source>/.exec(block);
      const linkM = /<link>([\s\S]*?)<\/link>/.exec(block);
      if (!titleM || !dateM) continue;
      const ts = Date.parse(dateM[1].trim());
      if (!Number.isFinite(ts)) continue;
      const rawTitle = decodeXmlEntities(titleM[1]);
      const source = srcM ? decodeXmlEntities(srcM[1]) : "Google News Wire";
      const cleanTitle = rawTitle.replace(/\s+-\s+[^-]+$/, "").trim();
      items.push({
        ts,
        utc: new Date(ts).toISOString().replace(/\.\d{3}Z$/, "Z"),
        title: cleanTitle || rawTitle,
        source,
        url: linkM ? linkM[1].trim() : undefined,
      });
    }
    return items;
  } catch {
    return [];
  }
}

async function queryGdeltDoc(query: string, win: WireWindow): Promise<WireHeadline[]> {
  try {
    // Without an explicit window GDELT returns only the newest articles, so any entry older
    // than the last few hours could never match. Ask for the audit window directly.
    const url =
      `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(query)}` +
      `&mode=ArtList&maxrecords=25&format=json&sort=DateAsc` +
      `&startdatetime=${gdeltStamp(win.startMs)}&enddatetime=${gdeltStamp(win.endMs)}`;
    const res = await fetchWithTimeout(url, 2200);
    if (!res.ok) return [];
    const data = (await res.json()) as {
      articles?: Array<{ title?: string; seendate?: string; domain?: string; url?: string }>;
    };
    const out: WireHeadline[] = [];
    for (const a of data.articles || []) {
      if (!a.title || !a.seendate) continue;
      // GDELT seendate format: YYYYMMDDTHHMMSSZ
      const sm = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(a.seendate.trim());
      if (!sm) continue;
      const iso = `${sm[1]}-${sm[2]}-${sm[3]}T${sm[4]}:${sm[5]}:${sm[6]}Z`;
      const ts = Date.parse(iso);
      if (!Number.isFinite(ts)) continue;
      out.push({
        ts,
        utc: iso,
        title: a.title.trim(),
        source: a.domain || "GDELT Wire",
        url: a.url,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Word-start, case-insensitive keyword hit: "Iran" matches "Iranian" and "Iran's"
 * but not "Tirana"; "Maduro" does not match inside an unrelated longer token.
 */
function keywordMatchers(keywords: string[]): RegExp[] {
  return keywords.map(
    (k) => new RegExp(`(^|[^a-z0-9])${k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i")
  );
}

function countHits(title: string, matchers: RegExp[]): number {
  return matchers.filter((re) => re.test(title)).length;
}

/**
 * Pure wire-timing classifier over already-fetched headlines.
 * - POST_WIRE: matching headline 0..4h BEFORE the first buy (latency arbitrage)
 * - PRE_WIRE: first matching headline AFTER the first buy (within +6h)
 * - BACKGROUND_CONTEXT: only older (4h..24h) matching coverage
 */
export function classifyWireTiming(
  headlines: WireHeadline[],
  keywords: string[],
  firstBuyTsMs: number
): WireClock {
  const sorted = [...headlines].sort((a, b) => a.ts - b.ts);
  const matchers = keywordMatchers(keywords);
  const need = Math.min(2, matchers.length);

  const winStart = firstBuyTsMs - 24 * 3600_000;
  const winEnd = firstBuyTsMs + 6 * 3600_000;
  const matched = sorted.filter(
    (h) => h.ts >= winStart && h.ts <= winEnd && need > 0 && countHits(h.title, matchers) >= need
  );

  if (matched.length === 0) {
    // Still return up to 3 closest relevant headlines for context without misflagging POST_WIRE
    const contextOnly = sorted.filter((h) => countHits(h.title, matchers) > 0).slice(-3);
    return {
      wireTs: null,
      wireUtc: null,
      leadLagMinutes: null,
      status: "NO_WIRE_MATCH",
      headlines: contextOnly,
    };
  }

  const preBuyBreaking = matched.filter(
    (h) => h.ts <= firstBuyTsMs && firstBuyTsMs - h.ts <= 4 * 3600_000
  );
  if (preBuyBreaking.length > 0) {
    const earliest = preBuyBreaking[0];
    return {
      wireTs: earliest.ts,
      wireUtc: earliest.utc,
      leadLagMinutes: Math.round((firstBuyTsMs - earliest.ts) / 60_000),
      status: "POST_WIRE",
      headlines: matched.slice(0, 5),
    };
  }

  const postBuy = matched.filter((h) => h.ts > firstBuyTsMs);
  if (postBuy.length > 0) {
    const anchor = postBuy[0];
    return {
      wireTs: anchor.ts,
      wireUtc: anchor.utc,
      leadLagMinutes: Math.round((firstBuyTsMs - anchor.ts) / 60_000),
      status: "PRE_WIRE",
      headlines: matched.slice(0, 5),
    };
  }

  // Older pre-buy coverage (> 4h before entry) is ongoing background context, not breaking-wire latency
  const bgAnchor = matched[matched.length - 1];
  return {
    wireTs: bgAnchor.ts,
    wireUtc: bgAnchor.utc,
    leadLagMinutes: Math.round((firstBuyTsMs - bgAnchor.ts) / 60_000),
    status: "BACKGROUND_CONTEXT",
    headlines: matched.slice(0, 5),
  };
}

export async function checkWireClock(
  question: string,
  firstBuyTsMs: number
): Promise<WireClock> {
  const keywords = extractQueryKeywords(question);
  if (keywords.length === 0 || !Number.isFinite(firstBuyTsMs)) {
    return {
      wireTs: null,
      wireUtc: null,
      leadLagMinutes: null,
      status: "NO_WIRE_MATCH",
      headlines: [],
    };
  }
  const query = keywords.slice(0, 4).join(" ");
  const win: WireWindow = {
    startMs: firstBuyTsMs - 24 * 3600_000,
    endMs: Math.min(Date.now(), firstBuyTsMs + 6 * 3600_000),
  };
  // Bucket by hour so nearby audits share a fetch but different entries get their own window
  const cacheKey = `wire:${query.toLowerCase()}:${Math.floor(firstBuyTsMs / 3600_000)}`;

  const allHeadlines = await withCache<WireHeadline[]>(
    cacheKey,
    5 * 60_000,
    async () => {
      const [rss, gdelt] = await Promise.all([
        queryGoogleNewsRss(query, win),
        queryGdeltDoc(query, win),
      ]);
      const merged = [...rss, ...gdelt];
      const seen = new Set<string>();
      const dedup: WireHeadline[] = [];
      for (const h of merged) {
        const key = h.title.toLowerCase().slice(0, 64);
        if (!seen.has(key)) {
          seen.add(key);
          dedup.push(h);
        }
      }
      dedup.sort((a, b) => a.ts - b.ts);
      return dedup;
    },
    true
  );

  return classifyWireTiming(allHeadlines, keywords, firstBuyTsMs);
}
