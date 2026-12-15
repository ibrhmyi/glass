import { NextResponse } from "next/server";
import { getLiveScreenerSnapshot } from "@/lib/forensics/screener";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const snapshot = await getLiveScreenerSnapshot();
    return NextResponse.json(snapshot, {
      headers: {
        "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Screener failed" },
      { status: 500 }
    );
  }
}
