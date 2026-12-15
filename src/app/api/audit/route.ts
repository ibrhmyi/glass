import { NextRequest, NextResponse } from "next/server";
import { runLiveAudit } from "@/lib/forensics/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q") || req.nextUrl.searchParams.get("id") || "";
  if (!q.trim()) {
    return NextResponse.json(
      { error: "Provide ?q=<polymarket_url | condition_id | 0x_wallet | dossier_id>" },
      { status: 400 }
    );
  }
  try {
    const dossier = await runLiveAudit(q);
    return NextResponse.json(dossier, {
      headers: {
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120",
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Audit failed";
    return NextResponse.json({ error: message }, { status: 422 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { query?: string; q?: string };
    const q = (body.query || body.q || "").trim();
    if (!q) {
      return NextResponse.json({ error: "Missing query" }, { status: 400 });
    }
    const dossier = await runLiveAudit(q);
    return NextResponse.json(dossier);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Audit failed";
    return NextResponse.json({ error: message }, { status: 422 });
  }
}
