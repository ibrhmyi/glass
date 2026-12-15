import React from "react";
import { notFound } from "next/navigation";
import { GlassApp } from "@/components/GlassApp";
import { loadDossierById, loadPmitReplays } from "@/lib/forensics/dossiers";

export const dynamic = "force-dynamic";

export default async function DossierPermalinkPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const replays = loadPmitReplays();
  const dossier = loadDossierById(decodeURIComponent(id));
  if (!dossier) {
    notFound();
  }
  return <GlassApp initialDossier={dossier} initialReplays={replays} />;
}
