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

async function queryGoogleNewsRss(query: string): Promise<WireHeadline[]> {
  try {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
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

async function queryGdeltDoc(query: string): Promise<WireHeadline[]> {
  try {
    const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(query)}&mode=ArtList&maxrecords=12&format=json&sort=DateDesc`;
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

export async function checkWireClock(
  question: string,
  firstBuyTsMs: number
): Promise<WireClock> {
  const keywords = extractQueryKeywords(question);
  if (keywords.length === 0) {
    return {
      wireTs: null,
      wireUtc: null,
      leadLagMinutes: null,
      status: "NO_WIRE_MATCH",
      headlines: [],
    };
  }
  const query = keywords.slice(0, 4).join(" ");
  const cacheKey = `wire:${query.toLowerCase()}`;

  const allHeadlines = await withCache<WireHeadline[]>(
    cacheKey,
    5 * 60_000,
    async () => {
      const [rss, gdelt] = await Promise.all([
        queryGoogleNewsRss(query),
        queryGdeltDoc(query),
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

  // Filter headlines inside [firstBuy - 24h, firstBuy + 6h]
  const winStart = firstBuyTsMs - 24 * 3600_000;
  const winEnd = firstBuyTsMs + 6 * 3600_000;
  const keyLower = keywords.map((k) => k.toLowerCase());

  const matched = allHeadlines.filter((h) => {
    if (h.ts < winStart || h.ts > winEnd) return false;
    const tLow = h.title.toLowerCase();
    const hits = keyLower.filter((k) => tLow.includes(k)).length;
    return hits >= Math.min(2, keyLower.length);
  });

  if (matched.length === 0) {
    // Still return up to 3 closest relevant headlines for context without misflagging POST_WIRE
    const contextOnly = allHeadlines
      .filter((h) => keyLower.some((k) => h.title.toLowerCase().includes(k)))
      .slice(-3);
    return {
      wireTs: null,
      wireUtc: null,
      leadLagMinutes: null,
      status: "NO_WIRE_MATCH",
      headlines: contextOnly,
    };
  }

  // Breaking wire window: headline published 0..240m (4h) BEFORE firstBuy -> POST_WIRE latency arbitrage
  const preBuyBreaking = matched.filter(
    (h) => h.ts <= firstBuyTsMs && firstBuyTsMs - h.ts <= 4 * 3600_000
  );
  if (preBuyBreaking.length > 0) {
    const earliest = preBuyBreaking[0];
    const lagMinutes = Math.round((firstBuyTsMs - earliest.ts) / 60_000);
    return {
      wireTs: earliest.ts,
      wireUtc: earliest.utc,
      leadLagMinutes: lagMinutes,
      status: "POST_WIRE",
      headlines: matched.slice(0, 5),
    };
  }

  // Headlines breaking AFTER firstBuy -> PRE_WIRE
  const postBuy = matched.filter((h) => h.ts > firstBuyTsMs);
  if (postBuy.length > 0) {
    const anchor = postBuy[0];
    const leadLagMinutes = Math.round((firstBuyTsMs - anchor.ts) / 60_000);
    return {
      wireTs: anchor.ts,
      wireUtc: anchor.utc,
      leadLagMinutes,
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
