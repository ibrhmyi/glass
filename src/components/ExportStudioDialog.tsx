"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { renderMotionFrame, renderStaticCard } from "@/lib/canvasRenderer";
import type { AuditDossier, PmitCloudData } from "@/lib/types";
import { generateXCopy, xPostLength } from "@/lib/xCopy";

interface Props {
  open: boolean;
  onClose: () => void;
  dossier: AuditDossier;
  cloud: PmitCloudData | null;
}

type CopyTab = "reply" | "flagship" | "permalink";

export function ExportStudioDialog({ open, onClose, dossier, cloud }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const [aspect, setAspect] = useState<"16:9" | "4:5">("16:9");
  const [copyTab, setCopyTab] = useState<CopyTab>("reply");
  const [compact280, setCompact280] = useState(true);
  const [copied, setCopied] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordProgress, setRecordProgress] = useState(0);

  const xCopy = useMemo(() => generateXCopy(dossier), [dossier]);

  // Manage native <dialog> showModal() lifecycle cleanly (Modern Web Guidance)
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  // Fallback light-dismiss for browsers without native <dialog closedby="any">
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg || "closedBy" in HTMLDialogElement.prototype) return;
    const isOutside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dlg.close();
    };
    dlg.addEventListener("pointerdown", onDown);
    dlg.addEventListener("pointerup", onUp);
    return () => {
      dlg.removeEventListener("pointerdown", onDown);
      dlg.removeEventListener("pointerup", onUp);
    };
  }, []);

  // Render high-DPI retina static card preview whenever open/aspect/dossier changes
  useEffect(() => {
    if (!open || recording) return;
    const c = previewCanvasRef.current;
    if (!c) return;
    renderStaticCard(c, dossier, cloud, aspect);
  }, [open, aspect, dossier, cloud, recording]);

  const activeCopyText =
    copyTab === "reply"
      ? compact280
        ? xCopy.replySniper280
        : xCopy.replySniper
      : copyTab === "flagship"
      ? compact280
        ? xCopy.dailyFlagship280
        : xCopy.dailyFlagshipMain
      : xCopy.selfReplyPermalink;

  // X's own count (CJK/emoji weigh 2, links weigh 23), not UTF-16 .length
  const activeLen = xPostLength(activeCopyText);

  const handleCopyText = async () => {
    try {
      await navigator.clipboard.writeText(activeCopyText);
      setCopied("COPY_OK");
      setTimeout(() => setCopied(null), 1800);
    } catch {
      setCopied("COPY_ERR");
    }
  };

  const handleDownloadJson = () => {
    const blob = new Blob([JSON.stringify(dossier, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `glass_dossier_${dossier.id}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const handleDownloadPng = () => {
    const c = document.createElement("canvas");
    renderStaticCard(c, dossier, cloud, aspect);
    const link = document.createElement("a");
    link.download = `glass_${dossier.id}_${aspect.replace(":", "x")}.png`;
    link.href = c.toDataURL("image/png");
    link.click();
  };

  const handleCopyPng = async () => {
    try {
      const c = document.createElement("canvas");
      renderStaticCard(c, dossier, cloud, aspect);
      if (!("ClipboardItem" in window) || !navigator.clipboard?.write) {
        handleDownloadPng(); // no image clipboard support: never fail silently
        return;
      }
      // Hand ClipboardItem a Promise and call write() synchronously: awaiting toBlob() first
      // drops the user-gesture activation in Safari, so the copy was always rejected there.
      const blobPromise = new Promise<Blob>((res, rej) =>
        c.toBlob((b) => (b ? res(b) : rej(new Error("toBlob failed"))), "image/png")
      );
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blobPromise })]);
      setCopied("PNG_COPIED");
      setTimeout(() => setCopied(null), 1800);
    } catch {
      handleDownloadPng();
    }
  };

  const handleExportMotionVideo = async () => {
    if (recording) return;
    const canvas = previewCanvasRef.current;
    if (!canvas || typeof MediaRecorder === "undefined") return;

    setRecording(true);
    setRecordProgress(0);
    canvas.width = 1280;
    canvas.height = 720;

    const mime = MediaRecorder.isTypeSupported("video/mp4;codecs=avc1")
      ? "video/mp4;codecs=avc1"
      : MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
      ? "video/webm;codecs=vp9"
      : "video/webm";

    const stream = canvas.captureStream(60);
    const rec = new MediaRecorder(stream, {
      mimeType: mime,
      videoBitsPerSecond: 6_000_000,
    });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    const donePromise = new Promise<void>((resolve) => {
      rec.onstop = () => {
        const blob = new Blob(chunks, { type: mime });
        const ext = mime.includes("mp4") ? "mp4" : "webm";
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `glass_${dossier.id}_12s_60fps.${ext}`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        resolve();
      };
    });

    rec.start();
    const totalMs = 12_000;
    const t0 = performance.now();

    await new Promise<void>((resolve) => {
      const step = (now: number) => {
        const prog = Math.min(1, (now - t0) / totalMs);
        renderMotionFrame(canvas, dossier, cloud, prog);
        setRecordProgress(Math.round(prog * 100));
        if (prog < 1) {
          requestAnimationFrame(step);
        } else {
          resolve();
        }
      };
      requestAnimationFrame(step);
    });

    rec.stop();
    await donePromise;
    setRecording(false);
    setRecordProgress(0);
    // Restore static preview
    renderStaticCard(canvas, dossier, cloud, aspect);
  };

  return (
    <dialog
      ref={dialogRef}
      className="gl-studio-dialog"
      aria-labelledby="gl-studio-heading"
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
    >
      <div className="gl-studio-header">
        <h1 id="gl-studio-heading" className="gl-studio-title">
          X REPLY-SNIPER &amp; MOTION EXPORT STUDIO
        </h1>
        <form method="dialog">
          <button type="submit" value="close" className="gl-btn" autoFocus>
            CLOSE [ESC]
          </button>
        </form>
      </div>

      <div className="gl-studio-body">
        {/* Left: Retina Card & 12s Motion Preview */}
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className="gl-btn-ghost"
                data-active={aspect === "16:9"}
                onClick={() => setAspect("16:9")}
                disabled={recording}
              >
                16:9 REPLY CARD (2400×1350)
              </button>
              <button
                type="button"
                className="gl-btn-ghost"
                data-active={aspect === "4:5"}
                onClick={() => setAspect("4:5")}
                disabled={recording}
              >
                4:5 MOBILE FEED (1600×2000)
              </button>
            </div>
          </div>

          <div
            style={{
              border: "1px solid var(--gl-rule)",
              background: "#0a0a0a",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 8,
            }}
          >
            <canvas
              ref={previewCanvasRef}
              style={{
                maxWidth: "100%",
                maxHeight: 420,
                height: "auto",
                display: "block",
              }}
            />
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
            <button type="button" className="gl-btn" onClick={handleDownloadPng} disabled={recording}>
              DOWNLOAD RETINA PNG
            </button>
            <button type="button" className="gl-btn" onClick={handleCopyPng} disabled={recording}>
              {copied === "PNG_COPIED" ? "PNG COPIED TO CLIPBOARD" : "COPY PNG TO CLIPBOARD"}
            </button>
            <button
              type="button"
              className="gl-btn"
              onClick={handleExportMotionVideo}
              disabled={recording}
            >
              {recording ? `RENDERING 12S 60FPS... ${recordProgress}%` : "EXPORT 12S 60FPS VIDEO"}
            </button>
            <button
              type="button"
              className="gl-btn-ghost"
              onClick={handleDownloadJson}
              disabled={recording}
              style={{ border: "1px solid var(--gl-rule-strong)" }}
            >
              DOWNLOAD JSON
            </button>
          </div>
          <div className="gl-micro" style={{ color: "var(--gl-faint)" }}>
            CLI H.264 1080P60 MP4: npm run bot:render -- --dossier {dossier.id}
          </div>
        </div>

        {/* Right: Algorithm-Engineered X Copy Tabs */}
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, borderBottom: "1px solid var(--gl-rule)", paddingBottom: 8 }}>
            <div style={{ display: "flex", gap: 14 }}>
              <button
                type="button"
                className="gl-tab-btn"
                aria-selected={copyTab === "reply"}
                onClick={() => setCopyTab("reply")}
              >
                1. REPLY SNIPER
              </button>
              <button
                type="button"
                className="gl-tab-btn"
                aria-selected={copyTab === "flagship"}
                onClick={() => setCopyTab("flagship")}
              >
                2. DAILY MAIN
              </button>
              <button
                type="button"
                className="gl-tab-btn"
                aria-selected={copyTab === "permalink"}
                onClick={() => setCopyTab("permalink")}
              >
                3. SELF-REPLY #2
              </button>
            </div>
            {copyTab !== "permalink" && (
              <div style={{ display: "flex", gap: 4 }}>
                <button
                  type="button"
                  className="gl-btn-ghost"
                  data-active={compact280}
                  onClick={() => setCompact280(true)}
                >
                  &le;280C
                </button>
                <button
                  type="button"
                  className="gl-btn-ghost"
                  data-active={!compact280}
                  onClick={() => setCompact280(false)}
                >
                  LONG
                </button>
              </div>
            )}
          </div>

          <div className="gl-copy-box">{activeCopyText}</div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <span
              className="gl-micro"
              style={{
                color:
                  copyTab !== "permalink" && activeLen > 280
                    ? "var(--gl-signal-cluster)"
                    : "var(--gl-faint)",
              }}
            >
              {activeLen} CHARS
              {copyTab !== "permalink"
                ? activeLen <= 280
                  ? " (STANDARD X OK)"
                  : " (X PREMIUM)"
                : " · DEEP PERMALINK"}{" "}
              · ZERO EMOJIS
            </span>
            <div style={{ display: "flex", gap: 8 }}>
              <a
                href={`https://x.com/intent/tweet?text=${encodeURIComponent(activeCopyText)}`}
                target="_blank"
                rel="noreferrer"
                className="gl-btn-ghost"
                style={{ border: "1px solid var(--gl-rule-strong)" }}
              >
                OPEN IN X ↗
              </a>
              <button type="button" className="gl-btn" onClick={handleCopyText}>
                {copied === "COPY_OK" ? "COPIED" : "COPY TEXT"}
              </button>
            </div>
          </div>

          <div
            style={{
              marginTop: "auto",
              borderTop: "1px solid var(--gl-rule)",
              paddingTop: 12,
              fontSize: 12,
              color: "var(--gl-muted)",
              lineHeight: 1.6,
            }}
          >
            <strong>Protocol rule:</strong> Main posts omit URLs to preserve native-video organic
            distribution and X API v2 media pricing ($0.015 vs $0.20 link surcharge). Drop the
            permalink in Self-Reply #2.
          </div>
        </div>
      </div>
    </dialog>
  );
}
