"use client";

import React, { useEffect, useRef, useState } from "react";
import type { AuditDossier, PmitCloudData } from "@/lib/types";

export type CloudAxisMode = "usdc_vs_price" | "age_vs_usdc";

interface Props {
  dossier: AuditDossier;
  cloud: PmitCloudData | null;
  axisMode: CloudAxisMode;
  botView?: boolean;
  highlightedTwinWallet?: string | null;
}

interface HoveredEpisode {
  x: number;
  y: number;
  caseId: string;
  caseTitle: string;
  wallet: string;
  category: string;
  usdc: number;
  vwap: number;
  ageDays: number;
  won: boolean;
  pnl: number;
}

const C = {
  bg: "#0a0a0a",
  ink: "#ecebe6",
  text: "#b8b8b2",
  muted: "#8a8a85",
  faint: "#6f6f6a",
  ghost: "#333330",
  rule: "#1f1f1d",
  ruleStrong: "#3a3a37",
  cluster: "#f0c674",
  wire: "#7aa2f7",
  loss: "#c96b63",
};

const MONO = '"IBM Plex Mono", ui-monospace, SFMono-Regular, monospace';

function fmtUsd(v: number): string {
  const sign = v < 0 ? "-" : "";
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${sign}$${(a / 1_000_000).toFixed(2)}M`;
  if (a >= 1_000) return `${sign}$${(a / 1_000).toFixed(1)}k`;
  return `${sign}$${Math.round(a)}`;
}

export function DenominatorCloudCanvas({
  dossier,
  cloud,
  axisMode,
  botView = false,
  highlightedTwinWallet = null,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const staticBitmapRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ w: 620, h: 360 });
  const [hovered, setHovered] = useState<HoveredEpisode | null>(null);
  const [pinned, setPinned] = useState<HoveredEpisode | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r && r.width > 10 && r.height > 10) {
        setSize({ w: Math.round(r.width), h: Math.round(r.height) });
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const padL = 56;
  const padR = 20;
  const padT = 22;
  const padB = 42;
  const pw = Math.max(40, size.w - padL - padR);
  const ph = Math.max(40, size.h - padT - padB);

  const projectPoint = (logU: number, vwap: number, ageDays: number) => {
    if (axisMode === "usdc_vs_price") {
      const nx = Math.max(0, Math.min(1, (logU - 2.0) / 4.3));
      const ny = 1 - Math.max(0, Math.min(1, vwap));
      return { px: padL + nx * pw, py: padT + ny * ph };
    }
    // age_vs_usdc: X = log10(age+1) [0..2.6], Y = log10(usdc) [2..6.3]
    const logAge = Math.log10(Math.max(0, ageDays) + 1);
    const nx = Math.max(0, Math.min(1, logAge / 2.6));
    const ny = 1 - Math.max(0, Math.min(1, (logU - 2.0) / 4.3));
    return { px: padL + nx * pw, py: padT + ny * ph };
  };

  // Pre-render the 7,556 static PMIT points onto an offscreen bitmap so interactive hover stays locked at 60fps
  useEffect(() => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const off = document.createElement("canvas");
    off.width = Math.round(size.w * dpr);
    off.height = Math.round(size.h * dpr);
    const ctx = off.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, size.w, size.h);

    ctx.font = `400 10px ${MONO}`;

    if (axisMode === "usdc_vs_price") {
      // X ticks: $100 .. $1M
      for (const [lu, lbl] of [
        [2, "$100"],
        [3, "$1k"],
        [4, "$10k"],
        [5, "$100k"],
        [6, "$1M"],
      ] as const) {
        const x = Math.round(padL + ((lu - 2.0) / 4.3) * pw) + 0.5;
        ctx.strokeStyle = C.rule;
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + ph);
        ctx.stroke();
        ctx.fillStyle = C.faint;
        ctx.fillText(lbl, x - 12, size.h - 20);
      }
      ctx.fillStyle = C.muted;
      ctx.fillText("BET SIZE (USD, LOG SCALE)", padL + pw / 2 - 74, size.h - 5);
      // Y ticks: Entry Price 0c..100c
      for (const p of [0.15, 0.35, 0.65, 0.9]) {
        const y = Math.round(padT + (1 - p) * ph) + 0.5;
        ctx.strokeStyle = C.rule;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + pw, y);
        ctx.stroke();
        ctx.fillStyle = C.faint;
        ctx.fillText(`${Math.round(p * 100)}¢`, 14, y + 3);
      }
      ctx.fillStyle = C.muted;
      ctx.fillText("ENTRY", 8, 12);

      // Dashed density contour: Lookalike Loser Zone ($1k–$45k, 3c–38c)
      ctx.save();
      ctx.strokeStyle = botView ? "rgba(212, 117, 108, 0.45)" : "rgba(111, 111, 106, 0.45)";
      ctx.setLineDash([4, 4]);
      const g1 = projectPoint(3.0, 0.38, 0);
      const g2 = projectPoint(4.65, 0.03, 0);
      ctx.strokeRect(g1.px, g1.py, g2.px - g1.px, g2.py - g1.py);
      const zoneLbl = botView
        ? "5,901 LOSERS HIDDEN (WHAT ALERT BOTS HIDE)"
        : "5,901 SIMILAR BETS THAT SETTLED AT $0";
      const zlw = ctx.measureText(zoneLbl).width;
      ctx.fillStyle = "rgba(10,10,10,0.88)";
      ctx.fillRect(g1.px, Math.max(padT + 2, g1.py - 16), zlw + 8, 14);
      ctx.fillStyle = botView ? C.loss : C.muted;
      ctx.fillText(zoneLbl, g1.px + 4, Math.max(padT + 12, g1.py - 6));
      ctx.restore();
    } else {
      // X ticks: Account age 0d, 3d, 14d, 90d, 365d
      for (const [d, lbl] of [
        [0, "0d"],
        [3, "3d"],
        [14, "14d"],
        [90, "90d"],
        [365, "365d"],
      ] as const) {
        const x = Math.round(padL + (Math.log10(d + 1) / 2.6) * pw) + 0.5;
        ctx.strokeStyle = C.rule;
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + ph);
        ctx.stroke();
        ctx.fillStyle = C.faint;
        ctx.fillText(lbl, x - 8, size.h - 20);
      }
      ctx.fillStyle = C.muted;
      ctx.fillText("ACCOUNT AGE AT ENTRY (DAYS)", padL + pw / 2 - 80, size.h - 5);
      // Y ticks: $1k, $10k, $100k, $1M
      for (const [lu, lbl] of [
        [3, "$1k"],
        [4, "$10k"],
        [5, "$100k"],
        [6, "$1M"],
      ] as const) {
        const y = Math.round(padT + (1 - (lu - 2.0) / 4.3) * ph) + 0.5;
        ctx.strokeStyle = C.rule;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + pw, y);
        ctx.stroke();
        ctx.fillStyle = C.faint;
        ctx.fillText(lbl, 6, y + 3);
      }
    }

    // Draw all 7,556 real PMIT episodes in strict z-order:
    // 1. lookalike losers & cleared lookalikes (#333330)
    // 2. placebo pure-luck winners (hollow #6f6f6a rings)
    // 3. documented E1–E4 alleged standard episodes (#b8b8b2)
    if (cloud && cloud.points.length > 0) {
      const stride = cloud.stride;
      const pts = cloud.points;
      const n = Math.floor(pts.length / stride);

      // Layer 1: Lookalike losers & controls (HIDDEN in Bot View to visually expose survivorship bias!)
      if (!botView) {
        ctx.fillStyle = C.ghost;
        for (let i = 0; i < n; i++) {
          const o = i * stride;
          const cat = pts[o + 3];
          if (cat !== 0 && cat !== 1 && cat !== 4) continue;
          const { px, py } = projectPoint(pts[o] / 1000, pts[o + 1] / 1000, pts[o + 2] / 10);
          ctx.fillRect(px - 1, py - 1, 2, 2);
        }

        // Layer 2: Placebo pure-luck winners (hollow rings)
        ctx.strokeStyle = C.faint;
        ctx.lineWidth = 1;
        for (let i = 0; i < n; i++) {
          const o = i * stride;
          if (pts[o + 3] !== 2) continue;
          const { px, py } = projectPoint(pts[o] / 1000, pts[o + 1] / 1000, pts[o + 2] / 10);
          ctx.beginPath();
          ctx.arc(px, py, 2.6, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // Layer 3: Documented E1–E4 alleged positions
      ctx.fillStyle = botView ? C.cluster : C.text;
      for (let i = 0; i < n; i++) {
        const o = i * stride;
        if (pts[o + 3] !== 3) continue;
        const { px, py } = projectPoint(pts[o] / 1000, pts[o + 1] / 1000, pts[o + 2] / 10);
        ctx.fillRect(px - 1.5, py - 1.5, 3, 3);
      }
    }

    staticBitmapRef.current = off;
  }, [cloud, size, axisMode, botView]);

  // Draw dynamic overlay (optical crosshair + 5 nearest twins + hover selection)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (staticBitmapRef.current) {
      ctx.drawImage(staticBitmapRef.current, 0, 0);
    } else {
      ctx.fillStyle = C.bg;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const focalPos = projectPoint(
      Math.log10(Math.max(dossier.focal.directionalCostUsdc, 100)),
      dossier.focal.vwapPrice,
      dossier.focal.accountAgeDays
    );

    const accent =
      dossier.verdict.regime === "COORDINATED PRE-WIRE CLUSTER"
        ? C.cluster
        : dossier.verdict.regime === "POST-WIRE SPEED FLOW"
        ? C.wire
        : dossier.market.resolved && dossier.focal.wonPost === false
        ? C.loss
        : C.ink;

    // Lines to 5 nearest historical PMIT twins
    for (const tw of dossier.verdict.nearestTwins) {
      const tp = projectPoint(
        Math.log10(Math.max(tw.buyUsdc, 100)),
        tw.vwap,
        tw.accountAgeDays ?? 5
      );
      const isHiTwin =
        highlightedTwinWallet !== null && tw.wallet === highlightedTwinWallet;
      ctx.strokeStyle = isHiTwin ? C.wire : "rgba(236, 235, 230, 0.25)";
      ctx.lineWidth = isHiTwin ? 1.8 : 1;
      ctx.beginPath();
      ctx.moveTo(focalPos.px, focalPos.py);
      ctx.lineTo(tp.px, tp.py);
      ctx.stroke();

      ctx.fillStyle = isHiTwin ? C.wire : tw.won ? C.ink : C.loss;
      ctx.beginPath();
      ctx.arc(tp.px, tp.py, isHiTwin ? 5.5 : 3.6, 0, Math.PI * 2);
      ctx.fill();

      if (isHiTwin) {
        ctx.strokeStyle = C.wire;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(tp.px, tp.py, 10, 0, Math.PI * 2);
        ctx.stroke();
        ctx.font = `500 10px ${MONO}`;
        const tag = `${tw.caseId} · ${tw.won ? "WON" : "$0"}`;
        const lw = ctx.measureText(tag).width;
        const lx = Math.max(padL + 4, Math.min(padL + pw - lw - 4, tp.px - lw / 2));
        const ly = tp.py > padT + 24 ? tp.py - 14 : tp.py + 20;
        ctx.fillStyle = "rgba(10,10,10,0.88)";
        ctx.fillRect(lx - 3, ly - 10, lw + 6, 13);
        ctx.fillStyle = C.wire;
        ctx.fillText(tag, lx, ly);
      }
    }

    // Full-span dashed optical crosshair for audited wallet
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, Math.round(focalPos.py) + 0.5);
    ctx.lineTo(padL + pw, Math.round(focalPos.py) + 0.5);
    ctx.moveTo(Math.round(focalPos.px) + 0.5, padT);
    ctx.lineTo(Math.round(focalPos.px) + 0.5, padT + ph);
    ctx.stroke();
    ctx.restore();

    // Precision reticle
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(focalPos.px, focalPos.py, 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(focalPos.px, focalPos.py, 3.2, 0, Math.PI * 2);
    ctx.fill();

    // Highlight hovered/pinned cloud dot
    const active = hovered || pinned;
    if (active) {
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(active.x, active.y, 6, 0, Math.PI * 2);
      ctx.stroke();
    }
  }, [dossier, size, axisMode, cloud, hovered, pinned, botView, highlightedTwinWallet]);

  const findNearestPoint = (mx: number, my: number): HoveredEpisode | null => {
    if (!cloud || cloud.points.length === 0) return null;
    const stride = cloud.stride;
    const pts = cloud.points;
    const n = Math.floor(pts.length / stride);
    let bestIdx = -1;
    let bestD = 12;
    let bestPx = 0;
    let bestPy = 0;

    for (let i = 0; i < n; i++) {
      const o = i * stride;
      const { px, py } = projectPoint(pts[o] / 1000, pts[o + 1] / 1000, pts[o + 2] / 10);
      const d = Math.hypot(px - mx, py - my);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
        bestPx = px;
        bestPy = py;
      }
    }
    if (bestIdx === -1) return null;
    const o = bestIdx * stride;
    const logU = pts[o] / 1000;
    const vwap = pts[o + 1] / 1000;
    const ageDays = pts[o + 2] / 10;
    const catIdx = pts[o + 3];
    const won = pts[o + 4] === 1;
    const caseIdx = pts[o + 5];
    const pnl = pts[o + 6];
    const wIdx = pts[o + 7];

    return {
      x: bestPx,
      y: bestPy,
      caseId: cloud.case_ids[caseIdx] || "unknown",
      caseTitle: cloud.case_titles[caseIdx] || "PMIT Episode",
      wallet: cloud.wallets[wIdx] || "0x0000...0000",
      category: cloud.categories[catIdx] || "episode",
      usdc: Math.round(10 ** logU),
      vwap,
      ageDays,
      won,
      pnl,
    };
  };

  const shown = hovered || pinned;

  return (
    <div ref={wrapRef} className="gl-panel-body">
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "100%", display: "block", cursor: "crosshair" }}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHovered(findNearestPoint(e.clientX - r.left, e.clientY - r.top));
        }}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const hit = findNearestPoint(e.clientX - r.left, e.clientY - r.top);
          setPinned((prev) => (hit && prev?.wallet === hit.wallet ? null : hit));
        }}
        onPointerLeave={() => setHovered(null)}
        aria-label="PMIT v2.0 denominator scatter cloud of 7,556 historical prediction-market episodes"
      />
      {shown && (
        <div
          className="gl-tooltip"
          style={{
            left: Math.min(size.w - 260, Math.max(12, shown.x + 12)),
            top: Math.max(10, Math.min(size.h - 110, shown.y - 16)),
          }}
        >
          <div style={{ color: C.muted }}>
            {shown.category.toUpperCase()} · {shown.caseId}
          </div>
          <div style={{ color: C.ink }}>
            {shown.wallet} · {fmtUsd(shown.usdc)} @ {(shown.vwap * 100).toFixed(1)}c
          </div>
          <div style={{ color: shown.won ? C.ink : C.loss }}>
            AGE {shown.ageDays.toFixed(1)}d · {shown.won ? "WON" : "SETTLED $0"} (
            {shown.pnl >= 0 ? "+" : ""}
            {fmtUsd(shown.pnl)})
          </div>
        </div>
      )}
    </div>
  );
}
