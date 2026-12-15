import { displayBrandUrl, PMIT_VERSION_LABEL } from "./config";
import type { AuditDossier, PmitCloudData } from "./types";

const COLORS = {
  bg: "#0a0a0a",
  surface: "#111110",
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

const MONO = '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
const SANS = '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, sans-serif';

function fmtUsd(v: number): string {
  const abs = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
  return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && cur) {
      lines.push(cur);
      cur = w;
      if (lines.length >= maxLines - 1) break;
    } else {
      cur = test;
    }
  }
  if (cur) {
    let finalLine = cur;
    if (lines.length === maxLines - 1 && words.length > 0) {
      while (ctx.measureText(finalLine + "...").width > maxWidth && finalLine.length > 4) {
        finalLine = finalLine.slice(0, -1);
      }
      if (finalLine !== cur) finalLine += "...";
    }
    lines.push(finalLine);
  }
  return lines.slice(0, maxLines);
}

function accentForDossier(d: AuditDossier): string {
  if (d.verdict.regime === "COORDINATED PRE-WIRE CLUSTER") return COLORS.cluster;
  if (d.verdict.regime === "POST-WIRE SPEED FLOW") return COLORS.wire;
  if (d.market.resolved && d.focal.wonPost === false) return COLORS.loss;
  return COLORS.ink;
}

function drawMiniTape(
  ctx: CanvasRenderingContext2D,
  dossier: AuditDossier,
  x: number,
  y: number,
  w: number,
  h: number,
  reveal01 = 1
): void {
  const { tape } = dossier;
  const padL = 56;
  const padR = 24;
  const padT = 36;
  const padB = 40;
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const volH = ph * 0.22;
  const priceH = ph * 0.74;

  // Frame hairlines
  ctx.strokeStyle = COLORS.rule;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y, w, h);

  // Header label
  ctx.fillStyle = COLORS.muted;
  ctx.font = `500 ${Math.round(w * 0.015)}px ${MONO}`;
  ctx.fillText("01 // MICROSTRUCTURE TAPE & WIRE CLOCK", x + 16, y + 24);

  const span = Math.max(1, tape.endTs - tape.startTs);
  const toX = (ts: number) => x + padL + ((ts - tape.startTs) / span) * pw;
  const toY = (p: number) => y + padT + (1 - Math.max(0, Math.min(1, p))) * priceH;
  const cutX = x + padL + reveal01 * pw;

  // Horizontal probability grid (25c, 50c, 75c)
  ctx.font = `400 ${Math.round(w * 0.013)}px ${MONO}`;
  for (const pct of [0.25, 0.5, 0.75]) {
    const gy = toY(pct);
    ctx.strokeStyle = COLORS.rule;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + padL, gy);
    ctx.lineTo(x + padL + pw, gy);
    ctx.stroke();
    ctx.fillStyle = COLORS.faint;
    ctx.fillText(`${Math.round(pct * 100)}c`, x + 14, gy + 4);
  }

  // Divider between price and volume
  const volTop = y + padT + priceH + 8;
  ctx.strokeStyle = COLORS.rule;
  ctx.beginPath();
  ctx.moveTo(x + padL, volTop);
  ctx.lineTo(x + padL + pw, volTop);
  ctx.stroke();

  // Volume bars
  const maxVol = Math.max(1, ...tape.priceSeries.map((p) => p.volume));
  const barW = Math.max(2, pw / Math.max(1, tape.priceSeries.length) - 2);
  for (const pt of tape.priceSeries) {
    const px = toX(pt.ts);
    if (px > cutX) break;
    const bh = (pt.volume / maxVol) * volH;
    ctx.fillStyle = COLORS.ghost;
    ctx.fillRect(px, volTop + volH - bh, barW, bh);
  }

  // Price curve
  ctx.strokeStyle = COLORS.ink;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  let started = false;
  for (const pt of tape.priceSeries) {
    const px = toX(pt.ts);
    if (px > cutX) break;
    const py = toY(pt.price);
    if (!started) {
      ctx.moveTo(px, py);
      started = true;
    } else {
      ctx.lineTo(px, py);
    }
  }
  ctx.stroke();

  // Wire news vertical cutoff line
  if (tape.wireTs && tape.wireTs >= tape.startTs && tape.wireTs <= tape.endTs) {
    const wx = toX(tape.wireTs);
    if (wx <= cutX) {
      ctx.save();
      ctx.strokeStyle = COLORS.wire;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(wx, y + padT);
      ctx.lineTo(wx, volTop + volH);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = COLORS.wire;
      ctx.font = `500 ${Math.round(w * 0.013)}px ${MONO}`;
      ctx.fillText("WIRE", Math.min(x + w - 58, wx + 6), y + padT + 14);
    }
  }

  // Fill bubbles
  for (const fl of tape.fills) {
    const fx = toX(fl.ts);
    if (fx > cutX) continue;
    const fy = toY(fl.price);
    const r = Math.max(3, Math.min(13, Math.log10(Math.max(fl.usdc, 100)) * 2.3));
    if (fl.role === "other") {
      ctx.fillStyle = "rgba(111, 111, 106, 0.45)";
      ctx.beginPath();
      ctx.arc(fx, fy, r * 0.7, 0, Math.PI * 2);
      ctx.fill();
    } else if (fl.role === "sibling") {
      ctx.strokeStyle = COLORS.cluster;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(fx, fy, r, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      // Focal fill pulse
      const focalColor =
        dossier.verdict.regime === "COORDINATED PRE-WIRE CLUSTER"
          ? COLORS.cluster
          : COLORS.ink;
      ctx.fillStyle = focalColor;
      ctx.beginPath();
      ctx.arc(fx, fy, r * 0.85, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = focalColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(fx, fy, r * 1.45, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // Optical prism scanline during animation
  if (reveal01 < 0.999) {
    const grad = ctx.createLinearGradient(cutX - 42, 0, cutX + 42, 0);
    grad.addColorStop(0, "rgba(70, 200, 255, 0)");
    grad.addColorStop(0.32, "rgba(70, 200, 255, 0.16)");
    grad.addColorStop(0.5, "rgba(255, 255, 255, 0.88)");
    grad.addColorStop(0.68, "rgba(255, 215, 80, 0.16)");
    grad.addColorStop(1, "rgba(255, 215, 80, 0)");
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    ctx.fillStyle = grad;
    ctx.fillRect(cutX - 42, y + 2, 84, h - 4);
    ctx.restore();
  }
}

function drawMiniCloud(
  ctx: CanvasRenderingContext2D,
  dossier: AuditDossier,
  cloud: PmitCloudData | null,
  x: number,
  y: number,
  w: number,
  h: number,
  lock01 = 1
): void {
  const padL = 52;
  const padR = 22;
  const padT = 36;
  const padB = 34;
  const pw = w - padL - padR;
  const ph = h - padT - padB;

  ctx.strokeStyle = COLORS.rule;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y, w, h);

  ctx.fillStyle = COLORS.muted;
  ctx.font = `500 ${Math.round(w * 0.018)}px ${MONO}`;
  ctx.fillText("02 // PMIT DENOMINATOR CLOUD (7,556 EPISODES)", x + 16, y + 24);

  // X = log10(usdc) [2..6.3], Y = vwap [0..1]
  const toX = (logU: number) =>
    x + padL + Math.max(0, Math.min(1, (logU - 2.0) / 4.3)) * pw;
  const toY = (vwap: number) =>
    y + padT + (1 - Math.max(0, Math.min(1, vwap))) * ph;

  // Grid ticks
  ctx.font = `400 ${Math.round(w * 0.015)}px ${MONO}`;
  for (const [lu, lbl] of [
    [3, "$1k"],
    [4, "$10k"],
    [5, "$100k"],
    [6, "$1M"],
  ] as const) {
    const gx = toX(lu);
    ctx.strokeStyle = COLORS.rule;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(gx, y + padT);
    ctx.lineTo(gx, y + padT + ph);
    ctx.stroke();
    ctx.fillStyle = COLORS.faint;
    ctx.fillText(lbl, gx - 14, y + h - 12);
  }

  // Render real PMIT points
  if (cloud && cloud.points.length > 0) {
    const stride = cloud.stride;
    const pts = cloud.points;
    const total = Math.floor(pts.length / stride);
    const drawCount = Math.floor(total * Math.min(1, lock01 * 1.4));
    for (let i = 0; i < drawCount; i++) {
      const off = i * stride;
      const logU = pts[off] / 1000;
      const vwap = pts[off + 1] / 1000;
      const cat = pts[off + 3];
      const px = toX(logU);
      const py = toY(vwap);
      if (cat === 0 || cat === 1) {
        ctx.fillStyle = COLORS.ghost;
        ctx.fillRect(px - 1, py - 1, 2.2, 2.2);
      } else if (cat === 2) {
        ctx.strokeStyle = COLORS.faint;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(px, py, 2.6, 0, Math.PI * 2);
        ctx.stroke();
      } else if (cat === 3) {
        ctx.fillStyle = COLORS.text;
        ctx.fillRect(px - 1.5, py - 1.5, 3, 3);
      }
    }
  }

  // Focal wallet animated optical crosshair
  const fx = toX(Math.log10(Math.max(dossier.focal.directionalCostUsdc, 100)));
  const fy = toY(dossier.focal.vwapPrice);

  if (lock01 > 0.25) {
    const k = Math.min(1, (lock01 - 0.25) / 0.55);
    const accent = accentForDossier(dossier);

    // Connect nearest PMIT twins
    ctx.strokeStyle = "rgba(236,235,230,0.22)";
    ctx.lineWidth = 1;
    for (const tw of dossier.verdict.nearestTwins) {
      const tx = toX(Math.log10(Math.max(tw.buyUsdc, 100)));
      const ty = toY(tw.vwap);
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx + (tx - fx) * k, fy + (ty - fy) * k);
      ctx.stroke();
      ctx.fillStyle = tw.won ? COLORS.ink : COLORS.loss;
      ctx.beginPath();
      ctx.arc(tx, ty, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Full-span dashed crosshair
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(x + padL, fy);
    ctx.lineTo(x + padL + pw * k, fy);
    ctx.moveTo(fx, y + padT);
    ctx.lineTo(fx, y + padT + ph * k);
    ctx.stroke();
    ctx.restore();

    // Target reticle
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(fx, fy, 11 + (1 - k) * 18, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(fx, fy, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawMiniGraph(
  ctx: CanvasRenderingContext2D,
  dossier: AuditDossier,
  x: number,
  y: number,
  w: number,
  h: number,
  settle01 = 1
): void {
  ctx.strokeStyle = COLORS.rule;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y, w, h);

  ctx.fillStyle = COLORS.muted;
  ctx.font = `500 ${Math.round(w * 0.022)}px ${MONO}`;
  ctx.fillText("03 // POLYGON FUNDING TOPOLOGY", x + 16, y + 24);

  const cx = x + w / 2;
  const cy = y + h / 2 + 10;
  const nodes = dossier.graph.nodes;
  const edges = dossier.graph.edges;

  // Deterministic radial layout anchored around focal wallet at center
  const pos = new Map<string, { nx: number; ny: number }>();
  const focal = nodes.find((n) => n.kind === "focal") || nodes[0];
  const others = nodes.filter((n) => n !== focal);
  const radX = w * 0.33 * (0.4 + 0.6 * settle01);
  const radY = h * 0.31 * (0.4 + 0.6 * settle01);

  if (focal) pos.set(focal.id, { nx: cx, ny: cy });
  others.forEach((n, idx) => {
    const angle = (idx / Math.max(1, others.length)) * Math.PI * 2 - Math.PI / 2;
    pos.set(n.id, {
      nx: cx + Math.cos(angle) * radX,
      ny: cy + Math.sin(angle) * radY,
    });
  });

  // Edges
  for (const e of edges) {
    const p1 = pos.get(e.src);
    const p2 = pos.get(e.dst);
    if (!p1 || !p2) continue;
    const isSync = e.syncDeltaMinutes !== null || e.kind.includes("relay") || e.kind.includes("safe");
    ctx.strokeStyle = isSync ? COLORS.cluster : COLORS.ruleStrong;
    ctx.lineWidth = isSync ? 2.2 : 1.5;
    ctx.beginPath();
    ctx.moveTo(p1.nx, p1.ny);
    ctx.lineTo(p2.nx, p2.ny);
    ctx.stroke();
  }

  // Nodes
  for (const n of nodes) {
    const p = pos.get(n.id);
    if (!p) continue;
    if (n.kind === "focal") {
      ctx.fillStyle = COLORS.bg;
      ctx.strokeStyle = COLORS.ink;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(p.nx, p.ny, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p.nx, p.ny, 18, 0, Math.PI * 2);
      ctx.lineWidth = 1;
      ctx.stroke();
    } else if (n.kind === "hub") {
      // Diamond/octagon terminal capped hub
      ctx.fillStyle = COLORS.surface;
      ctx.strokeStyle = COLORS.muted;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(p.nx, p.ny - 11);
      ctx.lineTo(p.nx + 11, p.ny);
      ctx.lineTo(p.nx, p.ny + 11);
      ctx.lineTo(p.nx - 11, p.ny);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (n.kind === "sibling") {
      ctx.fillStyle = COLORS.cluster;
      ctx.beginPath();
      ctx.arc(p.nx, p.ny, 8, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = COLORS.faint;
      ctx.beginPath();
      ctx.arc(p.nx, p.ny, 6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Radial collision-free label placement (above top half, below bottom half)
    const placeAbove = n.kind !== "focal" && p.ny < cy - 10;
    const labelY = placeAbove ? p.ny - 15 : p.ny + 26;
    ctx.font = `400 ${Math.round(w * 0.0165)}px ${MONO}`;
    const shortLbl = n.label.length > 22 ? `${n.label.slice(0, 20)}...` : n.label;
    const lw = ctx.measureText(shortLbl).width;
    const lx = Math.max(x + 8, Math.min(x + w - lw - 8, p.nx - lw / 2));
    ctx.fillStyle = "rgba(10,10,10,0.82)";
    ctx.fillRect(lx - 3, labelY - 12, lw + 6, 16);
    ctx.fillStyle = n.kind === "sibling" ? COLORS.cluster : COLORS.text;
    ctx.fillText(shortLbl, lx, labelY);
  }
}

/**
 * Deterministic Retina PNG Static Card Renderer (`16:9` 2400x1350 or `4:5` 1600x2000).
 * Pure HTML5 Canvas 2D — sharp hairlines, zero blur, zero emojis.
 */
export function renderStaticCard(
  canvas: HTMLCanvasElement,
  dossier: AuditDossier,
  cloud: PmitCloudData | null,
  aspect: "16:9" | "4:5"
): void {
  const W = aspect === "16:9" ? 2400 : 1600;
  const H = aspect === "16:9" ? 1350 : 2000;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, W, H);

  const pad = aspect === "16:9" ? 68 : 60;
  const accent = accentForDossier(dossier);

  // Top hairline bar
  ctx.fillStyle = COLORS.ink;
  ctx.font = `600 26px ${MONO}`;
  ctx.fillText("GLASS // ORDER-FLOW FORENSICS", pad, pad + 18);

  ctx.fillStyle = COLORS.muted;
  ctx.font = `400 20px ${MONO}`;
  const rightMeta = `CALIBRATED ON ${PMIT_VERSION_LABEL} (72.7M FILLS / 1,450 FUNDED WALLETS)`;
  ctx.fillText(rightMeta, W - pad - ctx.measureText(rightMeta).width, pad + 16);

  ctx.strokeStyle = COLORS.ruleStrong;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pad, pad + 38);
  ctx.lineTo(W - pad, pad + 38);
  ctx.stroke();

  // Market Question + Regime Badge
  ctx.fillStyle = accent;
  ctx.font = `600 22px ${MONO}`;
  const regimeLabel = dossier.verdict.postMortemReceipt
    ? `POST-MORTEM RECEIPT // ${dossier.verdict.regime}`
    : dossier.verdict.regime;
  ctx.fillText(regimeLabel, pad, pad + 82);

  ctx.fillStyle = COLORS.ink;
  ctx.font = `500 ${aspect === "16:9" ? 44 : 42}px ${SANS}`;
  const titleLines = wrapLines(ctx, dossier.market.question, W - pad * 2, 2);
  let yCursor = pad + 138;
  for (const line of titleLines) {
    ctx.fillText(line, pad, yCursor);
    yCursor += aspect === "16:9" ? 54 : 52;
  }

  // 3 Huge Tabular Metrics Strip
  yCursor += 14;
  ctx.strokeStyle = COLORS.rule;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pad, yCursor);
  ctx.lineTo(W - pad, yCursor);
  ctx.stroke();

  const metricsY = yCursor + 36;
  const colW = (W - pad * 2) / 3;
  const metrics = [
    {
      label: "NET SIZE @ VWAP",
      value: `${fmtUsd(dossier.focal.directionalCostUsdc)} @ ${(dossier.focal.vwapPrice * 100).toFixed(1)}c`,
      sub: `${dossier.focal.walletShort} · ${dossier.focal.nPriorMarkets} PRIOR MKTS · ${Math.round(dossier.focal.takerShare * 100)}% TAKER`,
      color: COLORS.ink,
    },
    {
      label: "PMIT LOSS BASE RATE (VS IMPLIED)",
      value: `${dossier.verdict.empiricalNoiseFdrPct.toFixed(1)}%`,
      sub: `${dossier.verdict.lookalikeLoserCount}/${dossier.verdict.matchedUnflaggedTotal} UNFLAGGED -> $0 · IMPLIED ${((1 - dossier.focal.vwapPrice) * 100).toFixed(1)}%`,
      color: dossier.verdict.empiricalNoiseFdrPct >= 75 ? COLORS.loss : COLORS.ink,
    },
    {
      label: "POLYGON CLUSTER & WIRE CLOCK",
      value: `${dossier.graph.siblingCount} SIBLING${dossier.graph.siblingCount === 1 ? "" : "S"} · ${dossier.wireClock.status.replace("_", "-")}`,
      sub:
        dossier.market.resolved && dossier.focal.wonPost !== null
          ? `SETTLED ${dossier.focal.wonPost ? "$1.00" : "$0.00"} (${fmtUsd(dossier.focal.pnlUsdcPost ?? 0)})`
          : `${dossier.graph.cappedHubs} CAPPED HUB(S) · ${dossier.verdict.nearestTwins.filter((t) => !t.won).length}/5 TWINS -> $0`,
      color: dossier.graph.siblingCount > 0 ? COLORS.cluster : COLORS.ink,
    },
  ];

  metrics.forEach((m, idx) => {
    const mx = pad + idx * colW;
    if (idx > 0) {
      ctx.strokeStyle = COLORS.rule;
      ctx.beginPath();
      ctx.moveTo(mx - 20, yCursor);
      ctx.lineTo(mx - 20, yCursor + 150);
      ctx.stroke();
    }
    ctx.fillStyle = COLORS.muted;
    ctx.font = `500 18px ${MONO}`;
    ctx.fillText(m.label, mx, metricsY);
    ctx.fillStyle = m.color;
    ctx.font = `600 ${aspect === "16:9" ? 48 : 38}px ${MONO}`;
    ctx.fillText(m.value, mx, metricsY + 56);
    ctx.fillStyle = COLORS.text;
    ctx.font = `400 17px ${MONO}`;
    ctx.fillText(m.sub, mx, metricsY + 92);
  });

  const vizTop = yCursor + 168;
  const vizBottom = H - pad - 54;
  const vizH = vizBottom - vizTop;

  if (aspect === "16:9") {
    const leftW = Math.round((W - pad * 2) * 0.56);
    const rightW = W - pad * 2 - leftW - 24;
    drawMiniTape(ctx, dossier, pad, vizTop, leftW, vizH, 1);
    const cloudH = Math.round(vizH * 0.56);
    const graphH = vizH - cloudH - 20;
    drawMiniCloud(ctx, dossier, cloud, pad + leftW + 24, vizTop, rightW, cloudH, 1);
    drawMiniGraph(ctx, dossier, pad + leftW + 24, vizTop + cloudH + 20, rightW, graphH, 1);
  } else {
    // 4:5 Mobile Feed Stopper — stacked vertically for thumb-stopping readability
    const tapeH = Math.round(vizH * 0.34);
    const cloudH = Math.round(vizH * 0.35);
    const graphH = vizH - tapeH - cloudH - 40;
    drawMiniTape(ctx, dossier, pad, vizTop, W - pad * 2, tapeH, 1);
    drawMiniCloud(ctx, dossier, cloud, pad, vizTop + tapeH + 20, W - pad * 2, cloudH, 1);
    drawMiniGraph(ctx, dossier, pad, vizTop + tapeH + cloudH + 40, W - pad * 2, graphH, 1);
  }

  // Footer signature
  ctx.strokeStyle = COLORS.rule;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(pad, H - pad - 34);
  ctx.lineTo(W - pad, H - pad - 34);
  ctx.stroke();

  ctx.fillStyle = COLORS.faint;
  ctx.font = `400 18px ${MONO}`;
  ctx.fillText(
    "EMPIRICAL BASE-RATE AUDIT — NOT AN ACCUSATION OF WRONGDOING",
    pad,
    H - pad - 4
  );
  const sig = displayBrandUrl();
  ctx.fillStyle = COLORS.ink;
  ctx.font = `500 20px ${MONO}`;
  ctx.fillText(sig, W - pad - ctx.measureText(sig).width, H - pad - 4);
}

/**
 * Deterministic 12-Second 60fps Motion Frame Renderer (`progress01 ∈ [0, 1]`).
 * - 0.00–0.333 (0–4s): Optical prism scanline sweeps Microstructure Tape as fills detonate
 * - 0.333–0.667 (4–8s): PMIT Denominator Cloud builds & optical crosshair locks onto nearest twins
 * - 0.667–1.000 (8–12s): Polygon Funding Constellation snaps in + empirical verdict stamps cleanly (2.2s final hold)
 */
export function renderMotionFrame(
  canvas: HTMLCanvasElement,
  dossier: AuditDossier,
  cloud: PmitCloudData | null,
  progress01: number
): void {
  const W = canvas.width || 1920;
  const H = canvas.height || 1080;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const p = Math.max(0, Math.min(1, progress01));
  const easeOut = (t: number) => 1 - (1 - Math.max(0, Math.min(1, t))) ** 3;

  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, W, H);

  const pad = Math.round(W * 0.038);
  const accent = accentForDossier(dossier);

  // Header bar (always visible)
  ctx.fillStyle = COLORS.ink;
  ctx.font = `600 ${Math.round(W * 0.013)}px ${MONO}`;
  ctx.fillText("GLASS // LIVE ORDER-FLOW FORENSICS", pad, pad + 14);

  const phaseTag =
    p < 0.333
      ? "PHASE 01 / 03 · ORDER-BOOK TAPE & WIRE CLOCK"
      : p < 0.667
      ? "PHASE 02 / 03 · PMIT V2.0 DENOMINATOR (7,556 EPISODES)"
      : "PHASE 03 / 03 · POLYGON TOPOLOGY & EMPIRICAL VERDICT";
  ctx.fillStyle = COLORS.muted;
  ctx.font = `400 ${Math.round(W * 0.011)}px ${MONO}`;
  ctx.fillText(phaseTag, W - pad - ctx.measureText(phaseTag).width, pad + 14);

  ctx.strokeStyle = COLORS.ruleStrong;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(pad, pad + 28);
  ctx.lineTo(W - pad, pad + 28);
  ctx.stroke();

  // Market question headline
  ctx.fillStyle = COLORS.ink;
  ctx.font = `500 ${Math.round(W * 0.022)}px ${SANS}`;
  const lines = wrapLines(ctx, dossier.market.question, W - pad * 2, 1);
  ctx.fillText(lines[0] || dossier.market.question, pad, pad + 72);

  // Wallet & size micro-line
  ctx.fillStyle = COLORS.text;
  ctx.font = `400 ${Math.round(W * 0.0125)}px ${MONO}`;
  ctx.fillText(
    `${dossier.focal.walletShort}  ·  ${fmtUsd(dossier.focal.directionalCostUsdc)} ${dossier.focal.outcomeLabel} @ ${(dossier.focal.vwapPrice * 100).toFixed(1)}c  ·  AGE ${dossier.focal.accountAgeDays.toFixed(1)}D  ·  ${dossier.focal.nPriorMarkets} PRIOR MKTS`,
    pad,
    pad + 104
  );

  const stageTop = pad + 128;
  const stageBottom = H - pad - 44;
  const stageH = stageBottom - stageTop;
  const stageW = W - pad * 2;

  if (p < 0.34) {
    // PHASE 1: Full-width hero Microstructure Tape with prism beam sweep
    const t1 = easeOut(p / 0.31);
    drawMiniTape(ctx, dossier, pad, stageTop, stageW, stageH, Math.min(1, t1));
  } else if (p < 0.67) {
    // PHASE 2: Split view — Tape on left (38%), Denominator Cloud expanding on right (60%)
    const t2 = easeOut((p - 0.34) / 0.28);
    const leftW = Math.round(stageW * 0.38);
    const rightW = stageW - leftW - 22;
    drawMiniTape(ctx, dossier, pad, stageTop, leftW, stageH, 1);
    drawMiniCloud(ctx, dossier, cloud, pad + leftW + 22, stageTop, rightW, stageH, t2);
  } else {
    // PHASE 3: Final 3-panel composition + Verdict Stamp (holds last 2.2s cleanly!)
    const t3 = easeOut((p - 0.67) / 0.14);
    const bannerH = Math.round(stageH * 0.27);
    const bottomH = stageH - bannerH - 18;
    const colW = Math.round((stageW - 36) / 3);

    // Top Empirical Verdict Stamp Banner
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.fillStyle = COLORS.surface;
    ctx.fillRect(pad, stageTop, stageW, bannerH);
    ctx.strokeRect(pad, stageTop, stageW, bannerH);

    ctx.save();
    ctx.globalAlpha = Math.min(1, 0.25 + 0.75 * t3);
    ctx.fillStyle = accent;
    ctx.font = `600 ${Math.round(W * 0.015)}px ${MONO}`;
    ctx.fillText(
      dossier.verdict.postMortemReceipt
        ? `POST-MORTEM RECEIPT // ${dossier.verdict.regime}`
        : `EMPIRICAL CLASSIFICATION // ${dossier.verdict.regime}`,
      pad + 26,
      stageTop + 42
    );

    // 3 big tabular numbers inside verdict stamp
    const stampCols = [
      {
        k: "PMIT NOISE BASE RATE",
        v: `${dossier.verdict.empiricalNoiseFdrPct.toFixed(1)}%`,
        s: `${dossier.verdict.lookalikeLoserCount}/${dossier.verdict.matchedUnflaggedTotal} UNFLAGGED -> $0`,
        c: dossier.verdict.empiricalNoiseFdrPct >= 75 ? COLORS.loss : COLORS.ink,
      },
      {
        k: "NET DIRECTIONAL POSITION",
        v: `${fmtUsd(dossier.focal.directionalCostUsdc)} @ ${(dossier.focal.vwapPrice * 100).toFixed(1)}c`,
        s: `${dossier.verdict.tailPercentile.toFixed(1)}TH PMIT TAIL · ${dossier.verdict.nearestTwins.filter((t) => !t.won).length}/5 TWINS -> $0`,
        c: COLORS.ink,
      },
      {
        k: "POLYGON TOPOLOGY",
        v: `${dossier.graph.siblingCount} SIBLING${dossier.graph.siblingCount === 1 ? "" : "S"}`,
        s: `${dossier.graph.cappedHubs} CAPPED HUB(S) · ${dossier.wireClock.status.replace("_", "-")}`,
        c: dossier.graph.siblingCount > 0 ? COLORS.cluster : COLORS.ink,
      },
    ];

    stampCols.forEach((sc, i) => {
      const sx = pad + 26 + i * ((stageW - 52) / 3);
      ctx.fillStyle = COLORS.muted;
      ctx.font = `500 ${Math.round(W * 0.0095)}px ${MONO}`;
      ctx.fillText(sc.k, sx, stageTop + 84);
      ctx.fillStyle = sc.c;
      ctx.font = `600 ${Math.round(W * 0.025)}px ${MONO}`;
      ctx.fillText(sc.v, sx, stageTop + 132);
      ctx.fillStyle = COLORS.text;
      ctx.font = `400 ${Math.round(W * 0.0095)}px ${MONO}`;
      ctx.fillText(sc.s, sx, stageTop + 162);
    });
    ctx.restore();

    // Bottom 3 linked canvases in crisp architectural triptych
    const botY = stageTop + bannerH + 18;
    drawMiniTape(ctx, dossier, pad, botY, colW, bottomH, 1);
    drawMiniCloud(ctx, dossier, cloud, pad + colW + 18, botY, colW, bottomH, 1);
    drawMiniGraph(ctx, dossier, pad + (colW + 18) * 2, botY, stageW - (colW + 18) * 2, bottomH, t3);
  }

  // Bottom progress hairline & signature
  ctx.fillStyle = COLORS.rule;
  ctx.fillRect(pad, H - pad - 24, stageW, 2);
  ctx.fillStyle = accent;
  ctx.fillRect(pad, H - pad - 24, stageW * p, 2);

  ctx.fillStyle = COLORS.faint;
  ctx.font = `400 ${Math.round(W * 0.0095)}px ${MONO}`;
  ctx.fillText(
    `${PMIT_VERSION_LABEL} EMPIRICAL BENCHMARK · ZERO PERSONAL IDENTITIES · NOT AN ACCUSATION`,
    pad,
    H - pad - 2
  );
  const sig = displayBrandUrl();
  ctx.fillStyle = COLORS.ink;
  ctx.font = `500 ${Math.round(W * 0.011)}px ${MONO}`;
  ctx.fillText(sig, W - pad - ctx.measureText(sig).width, H - pad - 2);
}
