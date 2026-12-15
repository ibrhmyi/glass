"use client";

import React, { useEffect, useRef, useState } from "react";
import type { AuditDossier, GraphNode } from "@/lib/types";

interface Props {
  dossier: AuditDossier;
}

interface SimNode extends GraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  pinned: boolean;
}

const C = {
  bg: "#0a0a0a",
  surface: "#111110",
  ink: "#ecebe6",
  text: "#b8b8b2",
  muted: "#8a8a85",
  faint: "#6f6f6a",
  rule: "#1f1f1d",
  ruleStrong: "#3a3a37",
  cluster: "#f0c674",
  wire: "#7aa2f7",
};

const MONO = '"IBM Plex Mono", ui-monospace, SFMono-Regular, monospace';

function fmtUsd(v: number): string {
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(1)}k`;
  return `$${Math.round(v)}`;
}

export function FundingConstellationCanvas({ dossier }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const simRef = useRef<SimNode[]>([]);
  const dragIdxRef = useRef<number>(-1);
  const zoomRef = useRef<number>(1);
  const [size, setSize] = useState({ w: 500, h: 360 });
  const [selected, setSelected] = useState<GraphNode | null>(null);
  const [copiedMsg, setCopiedMsg] = useState<string | null>(null);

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

  // Initialize force-directed node positions whenever dossier changes
  useEffect(() => {
    const cx = size.w / 2;
    const cy = size.h / 2;
    const nodes = dossier.graph.nodes;
    const rad = Math.min(size.w, size.h) * 0.32;
    const others = nodes.filter((n) => n.kind !== "focal");
    let oi = 0;

    simRef.current = nodes.map((n) => {
      if (n.kind === "focal") {
        return { ...n, x: cx, y: cy, vx: 0, vy: 0, pinned: true };
      }
      const angle = (oi++ / Math.max(1, others.length)) * Math.PI * 2 - Math.PI / 2;
      return {
        ...n,
        x: cx + Math.cos(angle) * rad,
        y: cy + Math.sin(angle) * rad,
        vx: 0,
        vy: 0,
        pinned: false,
      };
    });
    setSelected(null);
  }, [dossier.id, dossier.graph.nodes, size.w, size.h]);

  // 60fps damped Verlet / spring simulation + optical pulse renderer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let raf = 0;
    let tPhase = 0;

    const render = () => {
      tPhase += 0.014;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(size.w * dpr) || canvas.height !== Math.round(size.h * dpr)) {
        canvas.width = Math.round(size.w * dpr);
        canvas.height = Math.round(size.h * dpr);
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const nodes = simRef.current;
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const cx = size.w / 2;
      const cy = size.h / 2;

      // Damped spring step
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        if (a.pinned || i === dragIdxRef.current) continue;
        // Mild gravity toward center
        a.vx += (cx - a.x) * 0.0022;
        a.vy += (cy - a.y) * 0.0022;
        // Repulsion between nodes
        for (let j = 0; j < nodes.length; j++) {
          if (i === j) continue;
          const b = nodes[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const d2 = dx * dx + dy * dy + 25;
          const dist = Math.sqrt(d2);
          const rep = 1400 / d2;
          a.vx += (dx / dist) * rep;
          a.vy += (dy / dist) * rep;
        }
      }

      // Spring attraction along edges
      for (const e of dossier.graph.edges) {
        const s = byId.get(e.src);
        const d = byId.get(e.dst);
        if (!s || !d) continue;
        const dx = d.x - s.x;
        const dy = d.y - s.y;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const targetLen = Math.min(size.w, size.h) * 0.3;
        const f = (dist - targetLen) * 0.009;
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        if (!s.pinned && s !== nodes[dragIdxRef.current]) {
          s.vx += fx;
          s.vy += fy;
        }
        if (!d.pinned && d !== nodes[dragIdxRef.current]) {
          d.vx -= fx;
          d.vy -= fy;
        }
      }

      // Integrate with strong damping & bounds clamping
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.pinned || i === dragIdxRef.current) continue;
        n.vx *= 0.84;
        n.vy *= 0.84;
        n.x = Math.max(36, Math.min(size.w - 36, n.x + n.vx));
        n.y = Math.max(30, Math.min(size.h - 38, n.y + n.vy));
      }

      // Draw
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = C.bg;
      ctx.fillRect(0, 0, size.w, size.h);

      ctx.save();
      const z = zoomRef.current;
      ctx.translate(cx * (1 - z), cy * (1 - z));
      ctx.scale(z, z);

      // Subtle architectural crosshairs at center
      ctx.strokeStyle = C.rule;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, cy);
      ctx.lineTo(size.w, cy);
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, size.h);
      ctx.stroke();

      // Edges + animated photon pulse for synchronized sibling inflows
      ctx.font = `400 9.5px ${MONO}`;
      for (const e of dossier.graph.edges) {
        const s = byId.get(e.src);
        const d = byId.get(e.dst);
        if (!s || !d) continue;
        const isSync =
          e.syncDeltaMinutes !== null ||
          e.kind.includes("relay") ||
          e.kind.includes("safe") ||
          e.kind === "direct_eoa_funding";

        ctx.strokeStyle = isSync ? "rgba(240, 198, 116, 0.75)" : C.ruleStrong;
        ctx.lineWidth = isSync ? 1.5 : 1.1;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(d.x, d.y);
        ctx.stroke();

        // Travelling photon along synchronized edges
        if (isSync) {
          const u = tPhase % 1;
          const px = s.x + (d.x - s.x) * u;
          const py = s.y + (d.y - s.y) * u;
          ctx.fillStyle = C.cluster;
          ctx.beginPath();
          ctx.arc(px, py, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }

        // Edge midpoint annotation ($USDC + Δt)
        const mx = (s.x + d.x) / 2;
        const my = (s.y + d.y) / 2;
        const parts = [];
        if (e.amountUsd > 0) parts.push(fmtUsd(e.amountUsd));
        if (e.syncDeltaMinutes !== null) parts.push(`dt=${e.syncDeltaMinutes}m`);
        if (parts.length > 0) {
          const lbl = parts.join(" · ");
          ctx.fillStyle = isSync ? C.cluster : C.faint;
          ctx.fillText(lbl, mx - ctx.measureText(lbl).width / 2, my - 4);
        }
      }

      // Nodes
      for (const n of nodes) {
        if (n.kind === "focal") {
          ctx.fillStyle = C.bg;
          ctx.strokeStyle = C.ink;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(n.x, n.y, 10, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          ctx.lineWidth = 1;
          ctx.strokeStyle = "rgba(236, 235, 230, 0.45)";
          ctx.beginPath();
          ctx.arc(n.x, n.y, 15, 0, Math.PI * 2);
          ctx.stroke();
        } else if (n.kind === "hub") {
          // Architectural diamond for terminal capped hubs
          ctx.fillStyle = C.surface;
          ctx.strokeStyle = C.muted;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(n.x, n.y - 9);
          ctx.lineTo(n.x + 9, n.y);
          ctx.lineTo(n.x, n.y + 9);
          ctx.lineTo(n.x - 9, n.y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else if (n.kind === "sibling") {
          ctx.fillStyle = C.cluster;
          ctx.beginPath();
          ctx.arc(n.x, n.y, 6.5, 0, Math.PI * 2);
          ctx.fill();
        } else if (n.kind === "funder") {
          ctx.fillStyle = C.bg;
          ctx.strokeStyle = C.ink;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(n.x, n.y, 6.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.fillStyle = C.faint;
          ctx.beginPath();
          ctx.arc(n.x, n.y, 4.5, 0, Math.PI * 2);
          ctx.fill();
        }

        // Node label
        ctx.font = `400 10px ${MONO}`;
        ctx.fillStyle =
          n.kind === "sibling" ? C.cluster : n.kind === "focal" ? C.ink : C.text;
        const shortLabel = n.label.length > 26 ? `${n.label.slice(0, 24)}...` : n.label;
        ctx.fillText(shortLabel, n.x - ctx.measureText(shortLabel).width / 2, n.y + 22);
      }

      ctx.restore();
      raf = requestAnimationFrame(render);
    };

    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, [dossier, size]);

  const toWorld = (clientX: number, clientY: number, rect: DOMRect) => {
    const z = zoomRef.current;
    const cx = size.w / 2;
    const cy = size.h / 2;
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      wx: (sx - cx * (1 - z)) / z,
      wy: (sy - cy * (1 - z)) / z,
    };
  };

  const hitTest = (wx: number, wy: number): number => {
    const nodes = simRef.current;
    for (let i = 0; i < nodes.length; i++) {
      if (Math.hypot(nodes[i].x - wx, nodes[i].y - wy) <= 16) return i;
    }
    return -1;
  };

  const copyAddr = (addr: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(addr).catch(() => {});
      setCopiedMsg(`COPIED ${addr.slice(0, 10)}...`);
      setTimeout(() => setCopiedMsg(null), 1600);
    }
  };

  return (
    <div ref={wrapRef} className="gl-panel-body">
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "100%", display: "block", cursor: "grab" }}
        onPointerDown={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const { wx, wy } = toWorld(e.clientX, e.clientY, rect);
          const idx = hitTest(wx, wy);
          if (idx >= 0) {
            dragIdxRef.current = idx;
            e.currentTarget.setPointerCapture(e.pointerId);
            setSelected(simRef.current[idx]);
          } else {
            setSelected(null);
          }
        }}
        onPointerMove={(e) => {
          if (dragIdxRef.current < 0) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const { wx, wy } = toWorld(e.clientX, e.clientY, rect);
          const n = simRef.current[dragIdxRef.current];
          if (n) {
            n.x = wx;
            n.y = wy;
            n.vx = 0;
            n.vy = 0;
          }
        }}
        onPointerUp={(e) => {
          if (dragIdxRef.current >= 0) {
            dragIdxRef.current = -1;
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        onWheel={(e) => {
          e.preventDefault();
          const delta = e.deltaY > 0 ? 0.92 : 1.08;
          zoomRef.current = Math.max(0.6, Math.min(2.0, zoomRef.current * delta));
        }}
        aria-label="Interactive hub-safe Polygon funding constellation graph"
      />
      {selected && (
        <div
          className="gl-tooltip"
          style={{ left: 12, bottom: 12, pointerEvents: "auto" }}
        >
          <div style={{ color: C.muted }}>
            {selected.kind.toUpperCase()} {selected.capped ? "· HUB CAPPED" : ""}
          </div>
          <div style={{ color: C.ink, wordBreak: "break-all" }}>{selected.label}</div>
          <div style={{ marginTop: 4, display: "flex", gap: 10 }}>
            <button
              type="button"
              className="gl-btn-ghost"
              onClick={() => copyAddr(selected.id)}
              style={{ padding: "2px 6px", border: "1px solid #3a3a37" }}
            >
              {copiedMsg || "COPY ADDR"}
            </button>
            {selected.id.startsWith("0x") && selected.id.length === 42 && (
              <a
                href={`https://polygonscan.com/address/${selected.id}`}
                target="_blank"
                rel="noreferrer"
                className="gl-btn-ghost"
                style={{ padding: "2px 6px", border: "1px solid #3a3a37" }}
              >
                POLYGONSCAN
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
