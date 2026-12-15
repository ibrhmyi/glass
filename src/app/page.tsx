import React from "react";
import { GlassApp } from "@/components/GlassApp";
import { loadPmitReplays } from "@/lib/forensics/dossiers";

export const dynamic = "force-dynamic";

export default function HomePage() {
  const replays = loadPmitReplays();
  const initialDossier = replays[0];
  if (!initialDossier) {
    return (
      <main className="gl-shell" style={{ paddingTop: 48 }}>
        <p className="gl-micro">
          PMIT kernel artifacts not compiled. Run `npm run compile:kernel`.
        </p>
      </main>
    );
  }
  return <GlassApp initialDossier={initialDossier} initialReplays={replays} />;
}
