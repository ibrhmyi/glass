import { NextResponse } from "next/server";
import { scanLiveRadar } from "@/lib/forensics/audit";
import { loadPmitReplays, loadTrackedPositions } from "@/lib/forensics/dossiers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const radar = await scanLiveRadar(10);
    const replays = loadPmitReplays();
    const tracked = loadTrackedPositions();
    const receipts = [
      ...tracked.filter((t) => t.resolved),
      ...replays
        .filter((r) => r.verdict.postMortemReceipt)
        .map((r) => ({
          id: r.id,
          conditionId: r.market.conditionId,
          eventSlug: r.market.eventSlug,
          question: r.market.question,
          category: r.market.category,
          volumeUsdc: r.market.volumeUsdc,
          wallet: r.focal.wallet,
          walletShort: r.focal.walletShort,
          directionalCostUsdc: r.focal.directionalCostUsdc,
          vwapPrice: r.focal.vwapPrice,
          accountAgeDays: r.focal.accountAgeDays,
          regime: r.verdict.regime,
          empiricalNoiseFdrPct: r.verdict.empiricalNoiseFdrPct,
          siblingCount: r.graph.siblingCount,
          viralityScore: 90,
          scannedAtUtc: r.auditedAtUtc,
          resolved: true,
          wonPost: r.focal.wonPost,
          pnlUsdcPost: r.focal.pnlUsdcPost,
        })),
    ];

    return NextResponse.json(
      {
        liveNetworkReachable: radar.liveNetworkReachable,
        note: radar.note ?? null,
        anomalies: radar.entries.slice(0, 12),
        receipts: receipts.slice(0, 12),
        replays: replays.map((r) => ({
          id: r.id,
          shortLabel: r.shortLabel || r.id,
          caseId: r.caseId,
          caseGrade: r.caseGrade,
          investigationOutcome: r.investigationOutcome,
          question: r.market.question,
          walletShort: r.focal.walletShort,
          directionalCostUsdc: r.focal.directionalCostUsdc,
          vwapPrice: r.focal.vwapPrice,
          regime: r.verdict.regime,
          empiricalNoiseFdrPct: r.verdict.empiricalNoiseFdrPct,
          wonPost: r.focal.wonPost,
          pnlUsdcPost: r.focal.pnlUsdcPost,
        })),
      },
      {
        headers: {
          "Cache-Control": "public, s-maxage=90, stale-while-revalidate=180",
        },
      }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Radar scan failed" },
      { status: 500 }
    );
  }
}
