import React from "react";
import { GlassApp } from "@/components/GlassApp";
import { loadPmitReplays } from "@/lib/forensics/dossiers";

export const dynamic = "force-dynamic";

export default function HomePage() {
  const replays = loadPmitReplays();
  // Default to the iconic coordinated US-Iran strike cluster so first-time visitors immediately see
  // a rich multi-wallet Polygon graph, pre-news price move, and historical denominator in action.
  const initialDossier =
    replays.find((r) => r.id === "pmit-us-iran-strike-2026") || replays[0];
  if (!initialDossier) {
    return (
      <main className="gl-shell" style={{ paddingTop: 48 }}>
        <p className="text-muted">
          Historical benchmark data not compiled. Run `npm run compile:kernel`.
        </p>
      </main>
    );
  }
  return <GlassApp initialDossier={initialDossier} initialReplays={replays} />;
}
