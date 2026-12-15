import { NextRequest, NextResponse } from "next/server";
import { decodeStatelessAuditId, runLiveAudit } from "@/lib/forensics/audit";
import { loadDossierById } from "@/lib/forensics/dossiers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const decoded = decodeURIComponent(id);
  let dossier = loadDossierById(decoded);
  if (!dossier && decodeStatelessAuditId(decoded)) {
    try {
      dossier = await runLiveAudit(decoded);
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Live dossier resolution failed" },
        { status: 422 }
      );
    }
  }
  if (!dossier) {
    return NextResponse.json({ error: `Dossier "${decoded}" not found` }, { status: 404 });
  }
  return NextResponse.json(dossier);
}
