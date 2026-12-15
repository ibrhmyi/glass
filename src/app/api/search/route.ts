import { NextRequest, NextResponse } from "next/server";
import { loadPmitReplays } from "@/lib/forensics/dossiers";
import { classifyMarketHygiene } from "@/lib/forensics/hygiene";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GAMMA_BASE = (
  process.env.POLYMARKET_GAMMA_URL || "https://gamma-api.polymarket.com"
).replace(/\/+$/, "");

interface SearchResultItem {
  id: string;
  query: string;
  title: string;
  subtitle: string;
  source: "polymarket" | "pmit_benchmark";
  volumeUsdc?: number;
}

export async function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get("q") || "").trim();
  if (q.length < 2) {
    return NextResponse.json({ results: [] });
  }

  const results: SearchResultItem[] = [];
  const low = q.toLowerCase();

  // Always include matching PMIT benchmark cases instantaneously
  for (const r of loadPmitReplays()) {
    if (
      r.market.question.toLowerCase().includes(low) ||
      (r.shortLabel || "").toLowerCase().includes(low) ||
      (r.caseId || "").toLowerCase().includes(low)
    ) {
      results.push({
        id: r.id,
        query: r.id,
        title: r.market.question,
        subtitle: `PMIT ${r.caseGrade || "CASE"} · ${r.verdict.regime}`,
        source: "pmit_benchmark",
        volumeUsdc: r.market.volumeUsdc,
      });
    }
  }

  // Live Polymarket Gamma public-search
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2800);
    try {
      const res = await fetch(
        `${GAMMA_BASE}/public-search?q=${encodeURIComponent(q)}&limit_per_type=8`,
        {
          signal: ctrl.signal,
          headers: { "User-Agent": "curl/8.5.0", Accept: "application/json" },
        }
      );
      if (res.ok) {
        const data = (await res.json()) as {
          events?: Array<{
            slug?: string;
            title?: string;
            category?: string;
            volume?: number;
            markets?: Array<{
              conditionId?: string;
              question?: string;
              slug?: string;
              volumeNum?: number;
              volume?: number;
              closed?: boolean;
            }>;
          }>;
        };
        for (const ev of data.events || []) {
          const mkts = (ev.markets || [])
            .filter((m) => Boolean(m.conditionId))
            .sort(
              (a, b) =>
                Number(b.volumeNum ?? b.volume ?? 0) -
                Number(a.volumeNum ?? a.volume ?? 0)
            );
          const top = mkts[0];
          if (!top?.conditionId) continue;
          const hygiene = classifyMarketHygiene(top.question || ev.title || "", ev.category);
          const vol = Number(top.volumeNum ?? top.volume ?? ev.volume ?? 0) || 0;
          results.push({
            id: top.conditionId.toLowerCase(),
            query: top.conditionId.toLowerCase(),
            title: top.question || ev.title || ev.slug || top.conditionId,
            subtitle: `${top.closed ? "RESOLVED" : "LIVE"} · ${
              hygiene === "CLEAN" ? (ev.category || "MARKET").toUpperCase() : hygiene
            } · VOL $${Math.round(vol).toLocaleString("en-US")}`,
            source: "polymarket",
            volumeUsdc: vol,
          });
          if (results.length >= 10) break;
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Graceful fallback to PMIT matches only
  }

  return NextResponse.json(
    { results: results.slice(0, 10) },
    { headers: { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60" } }
  );
}
