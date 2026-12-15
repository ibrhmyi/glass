"use client";

import React, { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { apiUrl, dataUrl } from "@/lib/config";
import { renderMotionFrame, renderStaticCard } from "@/lib/canvasRenderer";
import type { AuditDossier, PmitCloudData } from "@/lib/types";

declare global {
  interface Window {
    __GLASS_RENDER_READY__?: boolean;
    __GLASS_RENDER_FRAME__?: (progress01: number) => void;
    __GLASS_RENDER_CARD__?: (aspect: "16:9" | "4:5") => void;
  }
}

function MotionRendererInner() {
  const params = useSearchParams();
  const id = params.get("id") || "pmit-us-iran-strike-2026";
  const mode = params.get("mode") || "motion"; // "motion" | "card16x9" | "card4x5"
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState("LOADING");

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [dossierRes, cloudRes] = await Promise.all([
          fetch(apiUrl(`/dossiers/${encodeURIComponent(id)}`)),
          fetch(dataUrl("pmit_cloud.json")),
        ]);
        const dossier = (await dossierRes.json()) as AuditDossier;
        const cloud = cloudRes.ok ? ((await cloudRes.json()) as PmitCloudData) : null;
        if (!active || !canvasRef.current) return;

        // Wait for IBM Plex fonts to settle before signaling Playwright readiness
        if (document.fonts && document.fonts.ready) {
          await document.fonts.ready;
        }

        const canvas = canvasRef.current;

        window.__GLASS_RENDER_FRAME__ = (progress01: number) => {
          canvas.width = 1920;
          canvas.height = 1080;
          renderMotionFrame(canvas, dossier, cloud, progress01);
        };

        window.__GLASS_RENDER_CARD__ = (aspect: "16:9" | "4:5") => {
          renderStaticCard(canvas, dossier, cloud, aspect);
        };

        if (mode === "card16x9") {
          window.__GLASS_RENDER_CARD__("16:9");
        } else if (mode === "card4x5") {
          window.__GLASS_RENDER_CARD__("4:5");
        } else {
          window.__GLASS_RENDER_FRAME__(0);
        }

        window.__GLASS_RENDER_READY__ = true;
        setStatus("READY");
      } catch (err) {
        setStatus(`ERROR: ${err instanceof Error ? err.message : "unknown"}`);
      }
    })();

    return () => {
      active = false;
    };
  }, [id, mode]);

  return (
    <div
      style={{
        margin: 0,
        padding: 0,
        background: "#0a0a0a",
        width: "100vw",
        height: "100vh",
        overflow: "hidden",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <canvas
        ref={canvasRef}
        id="glass-render-canvas"
        width={1920}
        height={1080}
        data-status={status}
        style={{ display: "block", maxWidth: "100vw", maxHeight: "100vh" }}
      />
    </div>
  );
}

export default function MotionRenderPage() {
  return (
    <Suspense fallback={<div style={{ background: "#0a0a0a", width: "100vw", height: "100vh" }} />}>
      <MotionRendererInner />
    </Suspense>
  );
}
