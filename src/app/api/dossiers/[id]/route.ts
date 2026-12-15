import { NextRequest, NextResponse } from "next/server";
import { loadDossierById } from "@/lib/forensics/dossiers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const dossier = loadDossierById(id);
  if (!dossier) {
    return NextResponse.json({ error: `Dossier "${id}" not found` }, { status: 404 });
  }
  return NextResponse.json(dossier);
}
