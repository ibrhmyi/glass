import React from "react";
import { notFound } from "next/navigation";
import { GlassApp } from "@/components/GlassApp";
import { decodeStatelessAuditId, runLiveAudit } from "@/lib/forensics/audit";
import { loadDossierById, loadPmitReplays } from "@/lib/forensics/dossiers";

export const dynamic = "force-dynamic";

export default async function DossierPermalinkPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const decoded = decodeURIComponent(id);
  const replays = loadPmitReplays();
  let dossier = loadDossierById(decoded);

  if (!dossier && decodeStatelessAuditId(decoded)) {
    try {
      dossier = await runLiveAudit(decoded);
    } catch {
      dossier = null;
    }
  }

  if (!dossier) {
    notFound();
  }
  return <GlassApp initialDossier={dossier} initialReplays={replays} isPermalinkView />;
}
