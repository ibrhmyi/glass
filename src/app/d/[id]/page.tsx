import type { Metadata } from "next";
import React from "react";
import { notFound } from "next/navigation";
import { GlassApp } from "@/components/GlassApp";
import { decodeStatelessAuditId, runLiveAudit } from "@/lib/forensics/audit";
import { loadDossierById, loadPmitReplays } from "@/lib/forensics/dossiers";

export const dynamic = "force-dynamic";

async function resolveDossier(rawId: string) {
  const decoded = decodeURIComponent(rawId);
  let dossier = loadDossierById(decoded);
  if (!dossier && decodeStatelessAuditId(decoded)) {
    try {
      dossier = await runLiveAudit(decoded);
    } catch {
      dossier = null;
    }
  }
  return dossier;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const dossier = await resolveDossier(id);
  if (!dossier) {
    return { title: "Audit Not Found — GLASS" };
  }
  const usd = `$${Math.round(dossier.focal.directionalCostUsdc).toLocaleString("en-US")}`;
  const cents = `${(dossier.focal.vwapPrice * 100).toFixed(1)}¢`;
  const title = `${usd} ${dossier.focal.outcomeLabel} @ ${cents} — ${dossier.market.question} | GLASS`;
  const description = `${dossier.verdict.empiricalNoiseFdrPct.toFixed(0)}% of similar historical PMIT bets went to $0 · ${dossier.graph.siblingCount} linked wallets · ${dossier.focal.walletShort}`;
  return {
    title,
    description,
    openGraph: { title, description, type: "article" },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function DossierPermalinkPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const replays = loadPmitReplays();
  const dossier = await resolveDossier(id);
  if (!dossier) {
    notFound();
  }
  return <GlassApp initialDossier={dossier} initialReplays={replays} isPermalinkView />;
}
