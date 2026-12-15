"use client";

import React, { useEffect, useRef, useState } from "react";
import { tapeSound } from "@/lib/sound";
import type { AuditDossier, TapeFill } from "@/lib/types";

interface Props {
  dossier: AuditDossier;
  playing: boolean;
  onPlayingChange: (playing: boolean) => void;
  scrub01: number;
  onScrubChange: (v: number) => void;
  focalOnly?: boolean;
  onHoverWallet?: (wallet: string | null) => void;
  onSelectWallet?: (wallet: string) => void;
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
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(1)}k`;
  return `$${Math.round(v)}`;
}

function fmtUtcShort(ts: number): string {
  const d = new Date(ts);
  return d.toISOString().slice(5, 16).replace("T", " ") + "Z";
}

export function MicrostructureTapeCanvas({
  dossier,
  playing,
  onPlayingChange,
  scrub01,
  onScrubChange,
  focalOnly = false,
  onHoverWallet,
  onSelectWallet,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 960, h: 320 });
  const [hover, setHover] = useState<{
    x: number;
    y: number;
    fill?: TapeFill;
    ts: number;
    price: number;
  } | null>(null);
  const draggingRef = useRef(false);
  const downPosRef = useRef<{ x: number; y: number } | null>(null);
  const prevScrubRef = useRef(scrub01);

  // Measure container with ResizeObserver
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

  // 4-second 60fps replay loop when playing=true
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let startTime = 0;
    const durationMs = 4000;
    const startVal = scrub01 >= 0.99 ? 0 : scrub01;
    prevScrubRef.current = startVal;

    const tick = (now: number) => {
      if (!startTime) startTime = now;
      const elapsed = now - startTime;
      const next = Math.min(1, startVal + (elapsed / durationMs) * (1 - startVal * 0.8));

      // Trigger subtle WebAudio glass micro-ticks on fills crossed by the optical prism beam
      const { tape } = dossier;
      const span = Math.max(1, tape.endTs - tape.startTs);
      const prevTs = tape.startTs + prevScrubRef.current * span;
      const curTs = tape.startTs + next * span;
      for (const fl of tape.fills) {
        if (fl.ts > prevTs && fl.ts <= curTs) {
          tapeSound.tick(fl.price, fl.usdc, fl.role);
        }
      }
      prevScrubRef.current = next;
      onScrubChange(next);

      if (next < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        onPlayingChange(false);
      }
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, dossier, onPlayingChange, onScrubChange]);

  // Render high-DPI 60fps canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, size.w, size.h);

    const { tape } = dossier;
    const padL = 48;
    const padR = 20;
    const padT = 18;
    const padB = 28;
    const pw = Math.max(40, size.w - padL - padR);
    const ph = Math.max(40, size.h - padT - padB);
    const priceH = ph * 0.74;
    const volTop = padT + priceH + 8;
    const volH = ph - priceH - 8;

    const span = Math.max(1, tape.endTs - tape.startTs);
    const toX = (ts: number) => padL + ((ts - tape.startTs) / span) * pw;
    const toY = (p: number) => padT + (1 - Math.max(0, Math.min(1, p))) * priceH;
    const beamX = padL + scrub01 * pw;

    // Horizontal probability grid (0¢, 25¢, 50¢, 75¢, 100¢)
    ctx.font = `400 10px ${MONO}`;
    for (const p of [0, 0.25, 0.5, 0.75, 1]) {
      const y = Math.round(toY(p)) + 0.5;
      ctx.strokeStyle = C.rule;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.fillStyle = C.faint;
      ctx.fillText(`${Math.round(p * 100)}¢`, 10, y + 3);
    }
    ctx.fillStyle = C.faint;
    ctx.fillText("VOL", 12, volTop + volH - 4);

    // Time axis ticks (3 on compact viewports, 5 on desktop)
    const nTicks = size.w < 520 ? 2 : 4;
    for (let i = 0; i <= nTicks; i++) {
      const frac = i / nTicks;
      const tx = padL + frac * pw;
      const ts = tape.startTs + frac * span;
      ctx.fillStyle = C.faint;
      const lbl = fmtUtcShort(ts);
      const off = i === nTicks ? -ctx.measureText(lbl).width : i === 0 ? 0 : -ctx.measureText(lbl).width / 2;
      ctx.fillText(lbl, tx + off, size.h - 8);
    }

    // Hairline divider above volume histogram
    ctx.strokeStyle = C.ruleStrong;
    ctx.beginPath();
    ctx.moveTo(padL, Math.round(volTop) - 0.5);
    ctx.lineTo(padL + pw, Math.round(volTop) - 0.5);
    ctx.stroke();

    // Volume bars
    const maxVol = Math.max(1, ...tape.priceSeries.map((pt) => pt.volume));
    const barW = Math.max(2, pw / Math.max(1, tape.priceSeries.length) - 2);
    for (const pt of tape.priceSeries) {
      const x = toX(pt.ts);
      const active = x <= beamX + 1;
      const bh = (pt.volume / maxVol) * volH;
      ctx.fillStyle = active ? C.ruleStrong : C.rule;
      ctx.fillRect(x, volTop + volH - bh, barW, bh);
    }

    // Full ghost price curve (dimmed beyond beamX)
    if (tape.priceSeries.length > 1) {
      ctx.strokeStyle = C.ghost;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      tape.priceSeries.forEach((pt, idx) => {
        const x = toX(pt.ts);
        const y = toY(pt.price);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      // Active crisp bone-white probability line up to beamX
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      let started = false;
      for (const pt of tape.priceSeries) {
        const x = toX(pt.ts);
        if (x > beamX + 2) break;
        const y = toY(pt.price);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // Wire-news vertical cutoff line (#7aa2f7)
    if (tape.wireTs && tape.wireTs >= tape.startTs && tape.wireTs <= tape.endTs) {
      const wx = Math.round(toX(tape.wireTs)) + 0.5;
      ctx.save();
      ctx.strokeStyle = C.wire;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(wx, padT);
      ctx.lineTo(wx, volTop + volH);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = C.wire;
      ctx.font = `500 10px ${MONO}`;
      const wireTitle = dossier.wireClock.headlines[0]?.title || "WIRE NEWS ANCHOR";
      const tag = `WIRE · ${wireTitle.slice(0, 38)}${wireTitle.length > 38 ? "..." : ""}`;
      const tagW = ctx.measureText(tag).width;
      const drawX = wx + 8 + tagW < padL + pw ? wx + 8 : Math.max(padL + 4, wx - tagW - 8);
      ctx.fillText(tag, drawX, padT + 11);
    }

    // Connect sibling fills with faint dashed cluster hairlines
    const focalFills = tape.fills.filter((f) => f.role === "focal" && toX(f.ts) <= beamX + 1);
    const sibFills = tape.fills.filter((f) => f.role === "sibling" && toX(f.ts) <= beamX + 1);
    if (focalFills.length > 0 && sibFills.length > 0) {
      const anchor = focalFills[0];
      ctx.save();
      ctx.strokeStyle = "rgba(240, 198, 116, 0.35)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      for (const sf of sibFills.slice(0, 10)) {
        ctx.beginPath();
        ctx.moveTo(toX(anchor.ts), toY(anchor.price));
        ctx.lineTo(toX(sf.ts), toY(sf.price));
        ctx.stroke();
      }
      ctx.restore();
    }

    // Draw fills
    for (const fl of tape.fills) {
      if (focalOnly && fl.role === "other") continue;
      const fx = toX(fl.ts);
      const revealed = fx <= beamX + 1;
      const fy = toY(fl.price);
      const r = Math.max(2.6, Math.min(10.5, Math.log10(Math.max(fl.usdc, 100)) * 2.0));

      if (!revealed) {
        ctx.fillStyle = "rgba(51, 51, 48, 0.35)";
        ctx.beginPath();
        ctx.arc(fx, fy, r * 0.65, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }

      if (fl.role === "other") {
        ctx.fillStyle = "rgba(111, 111, 106, 0.45)";
        ctx.beginPath();
        ctx.arc(fx, fy, r * 0.72, 0, Math.PI * 2);
        ctx.fill();
      } else if (fl.role === "sibling") {
        ctx.fillStyle = "rgba(240, 198, 116, 0.25)";
        ctx.strokeStyle = C.cluster;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(fx, fy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        const focalColor =
          dossier.verdict.regime === "COORDINATED PRE-WIRE CLUSTER"
            ? C.cluster
            : dossier.market.resolved && dossier.focal.wonPost === false
            ? C.loss
            : C.ink;
        ctx.fillStyle = focalColor;
        ctx.beginPath();
        ctx.arc(fx, fy, r * 0.75, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = focalColor;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(fx, fy, r * 1.4, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Optical Prism Refraction Beam at beamX (iyildiz.me .beam motif)
    if (scrub01 < 0.998 || playing) {
      const grad = ctx.createLinearGradient(beamX - 28, 0, beamX + 28, 0);
      grad.addColorStop(0, "rgba(70, 200, 255, 0)");
      grad.addColorStop(0.32, "rgba(70, 200, 255, 0.14)");
      grad.addColorStop(0.5, "rgba(255, 255, 255, 0.85)");
      grad.addColorStop(0.68, "rgba(255, 215, 80, 0.14)");
      grad.addColorStop(1, "rgba(255, 215, 80, 0)");
      ctx.save();
      ctx.globalCompositeOperation = "screen";
      ctx.fillStyle = grad;
      ctx.fillRect(beamX - 28, padT, 56, volTop + volH - padT);
      ctx.restore();
    }

    // Hover crosshair
    if (hover) {
      ctx.strokeStyle = C.ruleStrong;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hover.x, padT);
      ctx.lineTo(hover.x, volTop + volH);
      ctx.stroke();
    }
  }, [dossier, size, scrub01, playing, hover, focalOnly]);

  const handlePointer = (e: React.PointerEvent<HTMLCanvasElement>, isDrag: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const padL = 48;
    const padR = 20;
    const padT = 18;
    const padB = 28;
    const pw = Math.max(40, size.w - padL - padR);
    const ph = Math.max(40, size.h - padT - padB);
    const priceH = ph * 0.74;
    const normX = Math.max(0, Math.min(1, (x - padL) / pw));

    if (isDrag) {
      onPlayingChange(false);
      onScrubChange(normX);
    }

    const { tape } = dossier;
    const span = Math.max(1, tape.endTs - tape.startTs);
    const ts = tape.startTs + normX * span;

    // Nearest fill hit test
    let bestFill: TapeFill | undefined;
    let bestDist = 18;
    for (const fl of tape.fills) {
      const fx = padL + ((fl.ts - tape.startTs) / span) * pw;
      const fy = padT + (1 - fl.price) * priceH;
      const d = Math.hypot(fx - x, fy - y);
      if (d < bestDist) {
        bestDist = d;
        bestFill = fl;
      }
    }

    // Interpolate curve price at ts
    let curvePrice = dossier.focal.vwapPrice;
    for (const pt of tape.priceSeries) {
      if (pt.ts <= ts) curvePrice = pt.price;
      else break;
    }

    onHoverWallet?.(bestFill ? bestFill.wallet : null);
    setHover({
      x: Math.max(padL, Math.min(padL + pw, x)),
      y,
      fill: bestFill,
      ts,
      price: bestFill ? bestFill.price : curvePrice,
    });
  };

  return (
    <div ref={wrapRef} className="gl-panel-body gl-panel-body-hero">
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "100%", display: "block", cursor: "crosshair" }}
        onPointerDown={(e) => {
          draggingRef.current = true;
          downPosRef.current = { x: e.clientX, y: e.clientY };
          e.currentTarget.setPointerCapture(e.pointerId);
          handlePointer(e, true);
        }}
        onPointerMove={(e) => handlePointer(e, draggingRef.current)}
        onPointerUp={(e) => {
          const start = downPosRef.current;
          const moved = start ? Math.hypot(e.clientX - start.x, e.clientY - start.y) : 99;
          draggingRef.current = false;
          downPosRef.current = null;
          e.currentTarget.releasePointerCapture(e.pointerId);
          if (
            moved < 5 &&
            hover?.fill &&
            hover.fill.wallet.toLowerCase() !== dossier.focal.wallet.toLowerCase() &&
            onSelectWallet
          ) {
            onSelectWallet(hover.fill.wallet);
          }
        }}
        onPointerLeave={() => {
          draggingRef.current = false;
          onHoverWallet?.(null);
          setHover(null);
        }}
        aria-label="Interactive microstructure order-flow tape and wire clock timeline"
      />
      {hover && (
        <div
          className="gl-tooltip"
          style={{
            left: Math.min(size.w - 260, Math.max(12, hover.x + 14)),
            top: Math.max(10, Math.min(size.h - 90, hover.y - 12)),
          }}
        >
          <div style={{ color: C.muted }}>{fmtUtcShort(hover.ts)}</div>
          <div>
            YES {(hover.price * 100).toFixed(1)}c
            {hover.fill ? ` · ${fmtUsd(hover.fill.usdc)} ${hover.fill.side}` : ""}
          </div>
          {hover.fill && (
            <div
              style={{
                color:
                  hover.fill.role === "focal"
                    ? C.ink
                    : hover.fill.role === "sibling"
                    ? C.cluster
                    : C.muted,
              }}
            >
              {hover.fill.role.toUpperCase()} · {hover.fill.wallet.slice(0, 6)}...
              {hover.fill.wallet.slice(-4)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
