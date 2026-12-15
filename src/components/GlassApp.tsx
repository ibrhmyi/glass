"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  apiUrl,
  dataUrl,
  permalinkUrl,
  PMIT_CORPUS_TAG,
  PMIT_VERSION_LABEL,
  PUBLIC_ORIGIN,
} from "@/lib/config";
import { tapeSound } from "@/lib/sound";
import type { AuditDossier, PmitCloudData, RadarEntry } from "@/lib/types";
import {
  DenominatorCloudCanvas,
  type CloudAxisMode,
} from "./canvases/DenominatorCloudCanvas";
import { FundingConstellationCanvas } from "./canvases/FundingConstellationCanvas";
import { MicrostructureTapeCanvas } from "./canvases/MicrostructureTapeCanvas";
import { ExportStudioDialog } from "./ExportStudioDialog";

interface ReplaySummary {
  id: string;
  shortLabel: string;
  caseId?: string;
  caseGrade?: string;
  investigationOutcome?: string;
  question: string;
  walletShort: string;
  directionalCostUsdc: number;
  vwapPrice: number;
  regime: string;
  empiricalNoiseFdrPct: number;
  wonPost: boolean | null;
  pnlUsdcPost: number | null;
}

interface Props {
  initialDossier: AuditDossier;
  initialReplays: AuditDossier[];
}

type FeedTab = "anomalies" | "receipts" | "benchmarks";

function fmtUsd(v: number): string {
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
  return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
}

export function GlassApp({ initialDossier, initialReplays }: Props) {
  const [dossier, setDossier] = useState<AuditDossier>(initialDossier);
  const [replays] = useState<AuditDossier[]>(initialReplays);
  const [cloud, setCloud] = useState<PmitCloudData | null>(null);
  const [feedTab, setFeedTab] = useState<FeedTab>("benchmarks");
  const [anomalies, setAnomalies] = useState<RadarEntry[]>([]);
  const [receipts, setReceipts] = useState<RadarEntry[]>([]);
  const [radarStatus, setRadarStatus] = useState<"SCANNING" | "LIVE" | "PMIT_FALLBACK">("SCANNING");

  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [soundOn, setSoundOn] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [scrub01, setScrub01] = useState(1);
  const [axisMode, setAxisMode] = useState<CloudAxisMode>("usdc_vs_price");
  const [soloCanvas, setSoloCanvas] = useState<0 | 1 | 2 | 3>(0);
  const [studioOpen, setStudioOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);

  // Load 7,556-point PMIT denominator cloud asynchronously
  useEffect(() => {
    let active = true;
    fetch(dataUrl("pmit_cloud.json"))
      .then((r) => (r.ok ? r.json() : null))
      .then((data: PmitCloudData | null) => {
        if (active && data) setCloud(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Load Live 24h Radar & Resolved Receipts
  useEffect(() => {
    let active = true;
    fetch(apiUrl("/radar"))
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            liveNetworkReachable?: boolean;
            anomalies?: RadarEntry[];
            receipts?: RadarEntry[];
          } | null
        ) => {
          if (!active || !data) return;
          setAnomalies(data.anomalies || []);
          setReceipts(data.receipts || []);
          setRadarStatus(data.liveNetworkReachable ? "LIVE" : "PMIT_FALLBACK");
        }
      )
      .catch(() => {
        if (active) setRadarStatus("PMIT_FALLBACK");
      });
    return () => {
      active = false;
    };
  }, []);

  const runAudit = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      // Fast local switch if matching a compiled PMIT replay
      const localReplay = replays.find((r) => r.id === trimmed || r.caseId === trimmed);
      if (localReplay) {
        setDossier(localReplay);
        setScrub01(1);
        setPlaying(false);
        setErrorMsg(null);
        return;
      }

      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetch(apiUrl(`/audit?q=${encodeURIComponent(trimmed)}`));
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json.error || `Audit failed (${res.status})`);
        }
        setDossier(json as AuditDossier);
        setScrub01(0);
        setPlaying(true);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Could not complete live audit");
      } finally {
        setLoading(false);
      }
    },
    [replays]
  );

  const toggleSound = useCallback(() => {
    setSoundOn((prev) => {
      const next = !prev;
      tapeSound.setEnabled(next);
      return next;
    });
  }, []);

  // Keyboard precision shortcuts: /, 1/2/3, Space, E, M
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);

      if (e.key === "/" && !isTyping) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        return;
      }
      if (isTyping || studioOpen) return;

      if (e.key === "e" || e.key === "E") {
        e.preventDefault();
        setStudioOpen(true);
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        toggleSound();
      } else if (e.key === " ") {
        e.preventDefault();
        setPlaying((p) => {
          if (!p && scrub01 >= 0.99) setScrub01(0);
          return !p;
        });
      } else if (e.key === "1") {
        setSoloCanvas((s) => (s === 1 ? 0 : 1));
      } else if (e.key === "2") {
        setSoloCanvas((s) => (s === 2 ? 0 : 2));
      } else if (e.key === "3") {
        setSoloCanvas((s) => (s === 3 ? 0 : 3));
      } else if (e.key === "0") {
        setSoloCanvas(0);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [studioOpen, toggleSound, scrub01]);

  const regimeTagClass =
    dossier.verdict.regime === "COORDINATED PRE-WIRE CLUSTER"
      ? "gl-tag gl-tag-cluster"
      : dossier.verdict.regime === "POST-WIRE SPEED FLOW"
      ? "gl-tag gl-tag-wire"
      : dossier.market.resolved && dossier.focal.wonPost === false
      ? "gl-tag gl-tag-loss"
      : "gl-tag";

  const losingTwins = dossier.verdict.nearestTwins.filter((t) => !t.won).length;

  const activeFeedList: Array<{
    id: string;
    topTag: string;
    title: string;
    meta: string;
    accent?: "cluster" | "loss" | "default";
  }> =
    feedTab === "benchmarks"
      ? replays.map((r) => ({
          id: r.id,
          topTag: `${r.caseGrade || "PMIT"} · ${r.shortLabel || r.caseId}`,
          title: r.market.question,
          meta: `${fmtUsd(r.focal.directionalCostUsdc)} @ ${(r.focal.vwapPrice * 100).toFixed(1)}c · ${
            r.focal.wonPost ? `+${fmtUsd(r.focal.pnlUsdcPost ?? 0)}` : "SETTLED $0"
          }`,
          accent:
            r.verdict.regime === "COORDINATED PRE-WIRE CLUSTER"
              ? "cluster"
              : r.focal.wonPost === false
              ? "loss"
              : "default",
        }))
      : (feedTab === "anomalies" ? anomalies : receipts).map((e) => ({
          id: e.id,
          topTag: `${e.regime.split(" ")[0]} · FDR ${e.empiricalNoiseFdrPct.toFixed(0)}%`,
          title: e.question,
          meta: `${e.walletShort} · ${fmtUsd(e.directionalCostUsdc)} @ ${(e.vwapPrice * 100).toFixed(1)}c`,
          accent:
            e.regime === "COORDINATED PRE-WIRE CLUSTER"
              ? "cluster"
              : e.resolved && e.wonPost === false
              ? "loss"
              : "default",
        }));

  return (
    <div className="gl-shell">
      {/* Top Architectural Hairline Bar */}
      <header className="gl-topbar">
        <div className="gl-topbar-left">
          <a href={PUBLIC_ORIGIN} className="gl-micro">
            &larr; IYILDIZ.ME
          </a>
          <span className="gl-divider-v" aria-hidden="true" />
          <span className="gl-brand">GLASS</span>
          <span className="gl-micro">
            CALIBRATED ON {PMIT_VERSION_LABEL} · {PMIT_CORPUS_TAG}
          </span>
        </div>
        <div className="gl-topbar-right">
          <span className="gl-micro">
            {radarStatus === "LIVE"
              ? "24H NON-SPORTS SCAN: LIVE"
              : radarStatus === "SCANNING"
              ? "24H NON-SPORTS SCAN..."
              : "24H SCAN · PMIT KERNEL READY"}
          </span>
          <button type="button" className="gl-btn-ghost" onClick={toggleSound}>
            SOUND: {soundOn ? "ON" : "OFF"} [M]
          </button>
          <button
            type="button"
            className="gl-btn"
            onClick={() => setStudioOpen(true)}
          >
            EXPORT FOR X [E]
          </button>
        </div>
      </header>

      {/* Command Input Strip */}
      <section className="gl-command-strip" aria-label="Live forensic audit search">
        {loading && <div className="gl-prism-sweep" aria-hidden="true" />}
        <form
          className="gl-command-form"
          onSubmit={(e) => {
            e.preventDefault();
            runAudit(query);
          }}
        >
          <span className="gl-prompt-glyph" aria-hidden="true">
            &gt;
          </span>
          <input
            ref={inputRef}
            type="text"
            className="gl-command-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData("text").trim();
              if (
                pasted.includes("polymarket.com") ||
                /^0x[0-9a-fA-F]{40}$/.test(pasted) ||
                /^0x[0-9a-fA-F]{64}$/.test(pasted)
              ) {
                setQuery(pasted);
                setTimeout(() => runAudit(pasted), 30);
              }
            }}
            placeholder="Paste Polymarket URL, condition ID, or 0x wallet... (press / to focus)"
            aria-label="Polymarket URL, condition ID, or Polygon wallet address"
          />
          <button type="submit" className="gl-btn" disabled={loading || !query.trim()}>
            {loading ? "AUDITING..." : "AUDIT"}
          </button>
        </form>
        {errorMsg && (
          <div
            className="gl-micro text-loss"
            style={{ marginTop: 8, letterSpacing: "0.05em" }}
            role="alert"
          >
            AUDIT NOTICE: {errorMsg}
          </div>
        )}
      </section>

      {/* Horizontal Hairline Tabs */}
      <nav className="gl-tabs-bar" aria-label="Dossier feed selector">
        <div className="gl-tabs-group" role="tablist">
          <button
            type="button"
            role="tab"
            className="gl-tab-btn"
            aria-selected={feedTab === "anomalies"}
            onClick={() => setFeedTab("anomalies")}
          >
            LIVE 24H ANOMALIES ({anomalies.length})
          </button>
          <button
            type="button"
            role="tab"
            className="gl-tab-btn"
            aria-selected={feedTab === "receipts"}
            onClick={() => setFeedTab("receipts")}
          >
            RESOLVED RECEIPTS ({receipts.length})
          </button>
          <button
            type="button"
            role="tab"
            className="gl-tab-btn"
            aria-selected={feedTab === "benchmarks"}
            onClick={() => setFeedTab("benchmarks")}
          >
            PMIT BENCHMARK CASES ({replays.length})
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {dossier.latencyMs !== undefined && (
            <span className="gl-micro tabular">{dossier.latencyMs}MS</span>
          )}
          <button
            type="button"
            className="gl-btn-ghost"
            onClick={() => {
              navigator.clipboard?.writeText(permalinkUrl(dossier.id)).catch(() => {});
              setCopiedLink(true);
              setTimeout(() => setCopiedLink(false), 1600);
            }}
          >
            {copiedLink ? "PERMALINK COPIED" : "COPY PERMALINK"}
          </button>
        </div>
      </nav>

      {/* Compact Horizontal Dossier Picker */}
      <div className="gl-picker-strip" role="list" aria-label="Available forensic dossiers">
        {activeFeedList.map((item) => (
          <button
            key={item.id}
            type="button"
            className="gl-picker-item"
            data-active={dossier.id === item.id}
            onClick={() => runAudit(item.id)}
          >
            <div
              className={`gl-micro truncate-1 ${
                item.accent === "cluster"
                  ? "text-cluster"
                  : item.accent === "loss"
                  ? "text-loss"
                  : ""
              }`}
            >
              {item.topTag}
            </div>
            <div
              className="truncate-1 text-ink"
              style={{ fontSize: 12, marginTop: 3, fontWeight: 500 }}
            >
              {item.title}
            </div>
            <div className="gl-micro tabular truncate-1" style={{ marginTop: 3 }}>
              {item.meta}
            </div>
          </button>
        ))}
      </div>

      {/* Market Hygiene Banner (Sports / Short-Horizon Crypto Placebo Warning) */}
      {dossier.market.hygieneFlag !== "CLEAN" && (
        <div className="gl-hygiene-banner" role="status">
          HIGH-VARIANCE PLACEBO / SPORTS REGIME ({dossier.market.hygieneFlag}) — PMIT excludes
          in-play sports and short-horizon crypto candles from anomaly radar, using them strictly as
          pure-luck placebos (176 placebo fresh-wallet winners in PMIT v2.0).
        </div>
      )}

      {/* Active Dossier Header */}
      <section className="gl-dossier-header">
        <div>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <span className={regimeTagClass}>{dossier.verdict.regime}</span>
            {dossier.verdict.postMortemReceipt && (
              <span
                className={
                  dossier.focal.wonPost === false ? "gl-tag gl-tag-loss" : "gl-tag"
                }
              >
                POST-MORTEM RECEIPT ·{" "}
                {dossier.focal.wonPost === false
                  ? "SETTLED $0"
                  : dossier.focal.wonPost === true
                  ? `SETTLED $1 (+${fmtUsd(dossier.focal.pnlUsdcPost ?? 0)})`
                  : "RESOLVED"}
              </span>
            )}
            {dossier.verdict.isClearedCase && (
              <span className="gl-tag">PMIT CLEARED ANALYST CASE</span>
            )}
            <span className="gl-micro tabular">
              {dossier.market.category.toUpperCase()} · VOL {fmtUsd(dossier.market.volumeUsdc)}
              {dossier.market.ladderRungs > 1
                ? ` · ${dossier.market.ladderRungs}-RUNG LADDER`
                : ""}
            </span>
          </div>
          <h1 className="gl-dossier-title">{dossier.market.question}</h1>
        </div>

        <div className="gl-micro tabular" style={{ textAlign: "end" }}>
          <div className="text-ink">
            FOCAL WALLET: {dossier.focal.walletShort}
            {dossier.focal.pseudonym ? ` (${dossier.focal.pseudonym})` : ""}
          </div>
          <div>
            FIRST ENTRY: {dossier.focal.firstBuyUtc} · AGE {dossier.focal.accountAgeDays.toFixed(1)}D
          </div>
        </div>
      </section>

      {/* 4-Column Empirical Strip (article-stats hairline grid) */}
      <section className="gl-stats-grid" aria-label="Empirical forensic metrics">
        <div className="gl-stat-cell">
          <span className="gl-micro">EMPIRICAL REGIME</span>
          <span
            className={`gl-stat-value ${
              dossier.verdict.regime === "COORDINATED PRE-WIRE CLUSTER"
                ? "text-cluster"
                : dossier.verdict.regime === "POST-WIRE SPEED FLOW"
                ? "text-wire"
                : dossier.market.resolved && dossier.focal.wonPost === false
                ? "text-loss"
                : ""
            }`}
            style={{ fontSize: "clamp(15px, 1.5vw, 18px)", letterSpacing: "0.03em" }}
          >
            {dossier.verdict.regime}
          </span>
          <span className="gl-stat-sub">
            {dossier.verdict.tailPercentile.toFixed(1)}TH PMIT TAIL · {losingTwins}/5 TWINS &rarr; $0
          </span>
        </div>

        <div className="gl-stat-cell">
          <span className="gl-micro">PMIT FALSE-ALARM BASE RATE</span>
          <span
            className={`gl-stat-value ${
              dossier.verdict.empiricalNoiseFdrPct >= 75 ? "text-loss" : ""
            }`}
          >
            {dossier.verdict.empiricalNoiseFdrPct.toFixed(1)}%
          </span>
          <span className="gl-stat-sub">
            {dossier.verdict.lookalikeLoserCount} OF {dossier.verdict.matchedUnflaggedTotal} MATCHED
            UNFLAGGED &rarr; $0
          </span>
        </div>

        <div className="gl-stat-cell">
          <span className="gl-micro">NET EXPOSURE &amp; VWAP</span>
          <span className="gl-stat-value">
            {fmtUsd(dossier.focal.directionalCostUsdc)} @{" "}
            {(dossier.focal.vwapPrice * 100).toFixed(1)}c
          </span>
          <span className="gl-stat-sub">
            {dossier.focal.outcomeLabel} · {Math.round(dossier.focal.takerShare * 100)}% TAKER ·{" "}
            {dossier.focal.nPriorMarkets} PRIOR MKTS
          </span>
        </div>

        <div className="gl-stat-cell">
          <span className="gl-micro">CLUSTER &amp; WIRE CLOCK</span>
          <span
            className={`gl-stat-value ${
              dossier.graph.siblingCount > 0 ? "text-cluster" : ""
            }`}
          >
            {dossier.graph.siblingCount} SIBLING{dossier.graph.siblingCount === 1 ? "" : "S"} ·{" "}
            {dossier.wireClock.status === "PRE_WIRE"
              ? "PRE-WIRE"
              : dossier.wireClock.status === "POST_WIRE"
              ? "POST-WIRE"
              : "NO WIRE"}
          </span>
          <span className="gl-stat-sub">
            {dossier.graph.cappedHubs} CAPPED HUB(S)
            {dossier.wireClock.leadLagMinutes !== null
              ? ` · WIRE Δ ${dossier.wireClock.leadLagMinutes > 0 ? "+" : ""}${dossier.wireClock.leadLagMinutes}M`
              : ""}
          </span>
        </div>
      </section>

      {/* Empirical Narrative Verdict */}
      <section className="gl-verdict-prose">
        <strong>Empirical summary:</strong> {dossier.verdict.summary}
      </section>

      {/* CANVAS A (Hero): Microstructure & Wire-Clock Tape */}
      {(soloCanvas === 0 || soloCanvas === 1) && (
        <section className="gl-canvas-section gl-panel" aria-label="Microstructure order-flow tape">
          <div className="gl-panel-head">
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span className="gl-micro text-ink">
                01 // MICROSTRUCTURE &amp; WIRE-CLOCK TAPE
              </span>
              <span className="gl-micro">
                {dossier.tape.fills.length} FILLS · DRAG TO SCRUB PRISM BEAM
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button
                type="button"
                className="gl-btn"
                onClick={() => {
                  if (!playing && scrub01 >= 0.99) setScrub01(0);
                  setPlaying((p) => !p);
                }}
              >
                {playing ? "PAUSE [SPACE]" : "PLAY TAPE [SPACE]"}
              </button>
              <button
                type="button"
                className="gl-btn-ghost"
                data-active={soloCanvas === 1}
                onClick={() => setSoloCanvas((s) => (s === 1 ? 0 : 1))}
              >
                {soloCanvas === 1 ? "EXIT SOLO [1]" : "SOLO [1]"}
              </button>
            </div>
          </div>
          <MicrostructureTapeCanvas
            dossier={dossier}
            playing={playing}
            onPlayingChange={setPlaying}
            scrub01={scrub01}
            onScrubChange={setScrub01}
          />
        </section>
      )}

      {/* CANVAS B (55%) + CANVAS C (45%) Split */}
      {(soloCanvas === 0 || soloCanvas === 2 || soloCanvas === 3) && (
        <section className="gl-canvas-split" data-solo={soloCanvas}>
          {(soloCanvas === 0 || soloCanvas === 2) && (
            <div className="gl-panel" aria-label="PMIT Denominator scatter cloud">
              <div className="gl-panel-head">
                <span className="gl-micro text-ink">
                  02 // THE DENOMINATOR ({cloud ? cloud.counts.total.toLocaleString("en-US") : "7,556"} PMIT EPISODES)
                </span>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="gl-btn-ghost"
                    data-active={axisMode === "usdc_vs_price"}
                    onClick={() => setAxisMode("usdc_vs_price")}
                  >
                    SIZE × PRICE
                  </button>
                  <button
                    type="button"
                    className="gl-btn-ghost"
                    data-active={axisMode === "age_vs_usdc"}
                    onClick={() => setAxisMode("age_vs_usdc")}
                  >
                    AGE × SIZE
                  </button>
                  <button
                    type="button"
                    className="gl-btn-ghost"
                    data-active={soloCanvas === 2}
                    onClick={() => setSoloCanvas((s) => (s === 2 ? 0 : 2))}
                  >
                    {soloCanvas === 2 ? "EXIT [2]" : "SOLO [2]"}
                  </button>
                </div>
              </div>
              <DenominatorCloudCanvas
                dossier={dossier}
                cloud={cloud}
                axisMode={axisMode}
              />
            </div>
          )}

          {(soloCanvas === 0 || soloCanvas === 3) && (
            <div
              className={`gl-panel ${soloCanvas === 0 ? "gl-panel-bordered" : ""}`}
              aria-label="Hub-safe Polygon funding constellation"
            >
              <div className="gl-panel-head">
                <span className="gl-micro text-ink">
                  03 // HUB-SAFE POLYGON CONSTELLATION (CHAIN 137)
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="gl-micro">
                    {dossier.graph.nodes.length}N / {dossier.graph.edges.length}E
                  </span>
                  <button
                    type="button"
                    className="gl-btn-ghost"
                    data-active={soloCanvas === 3}
                    onClick={() => setSoloCanvas((s) => (s === 3 ? 0 : 3))}
                  >
                    {soloCanvas === 3 ? "EXIT [3]" : "SOLO [3]"}
                  </button>
                </div>
              </div>
              <FundingConstellationCanvas dossier={dossier} />
            </div>
          )}
        </section>
      )}

      {/* Forensic Ledger Comparison & 5 Closest PMIT Twins */}
      <section className="gl-ledger-grid" aria-label="Forensic benchmark ledger and historical twins">
        <div className="gl-ledger-col">
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="gl-bench-caption"
            className="table-wrapper"
          >
            <table className="gl-table gl-table-stack">
              <caption id="gl-bench-caption">
                FORENSIC FEATURE VECTOR VS. PMIT BENCHMARKS
              </caption>
              <thead>
                <tr>
                  <th scope="col">FEATURE</th>
                  <th scope="col" className="num">
                    AUDITED WALLET
                  </th>
                  <th scope="col" className="num">
                    MKT MEDIAN
                  </th>
                  <th scope="col" className="num">
                    PMIT E1–E4 MED
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Net Directional Buy</th>
                  <td data-label="Audited" className="num text-ink">
                    {fmtUsd(dossier.focal.directionalCostUsdc)}
                  </td>
                  <td data-label="Mkt Median" className="num">
                    {fmtUsd(dossier.benchmarks.marketMedianCostUsdc)}
                  </td>
                  <td data-label="PMIT E1-E4" className="num">
                    {fmtUsd(dossier.benchmarks.pmitAllegedCaseWeightedMedianUsdc)}
                  </td>
                </tr>
                <tr>
                  <th scope="row">Account Age at First Buy</th>
                  <td data-label="Audited" className="num text-ink">
                    {dossier.focal.accountAgeDays.toFixed(1)}d
                  </td>
                  <td data-label="Mkt Median" className="num">
                    --
                  </td>
                  <td data-label="PMIT E1-E4" className="num">
                    {dossier.benchmarks.pmitAllegedCaseWeightedMedianAgeDays.toFixed(1)}d
                  </td>
                </tr>
                <tr>
                  <th scope="row">Prior Markets / Win Rate</th>
                  <td data-label="Audited" className="num text-ink">
                    {dossier.focal.nPriorMarkets} ·{" "}
                    {dossier.focal.priorWinRateExclMarket === null
                      ? "NULL (A63)"
                      : `${Math.round(dossier.focal.priorWinRateExclMarket * 100)}%`}
                  </td>
                  <td data-label="Mkt Median" className="num">
                    --
                  </td>
                  <td data-label="PMIT E1-E4" className="num">
                    A63 NO-IMPUTE
                  </td>
                </tr>
                <tr>
                  <th scope="row">Taker Share / Rebuy ≥1.5x</th>
                  <td data-label="Audited" className="num text-ink">
                    {Math.round(dossier.focal.takerShare * 100)}% ·{" "}
                    {dossier.focal.signalRebuy15x ? "YES" : "NO"}
                  </td>
                  <td data-label="Mkt Median" className="num">
                    --
                  </td>
                  <td data-label="PMIT E1-E4" className="num">
                    {fmtUsd(dossier.benchmarks.pmitLookalikeLoserMedianUsdc)} LOSER MED
                  </td>
                </tr>
                <tr>
                  <th scope="row">60m Copy-Trade Shockwave</th>
                  <td data-label="Audited" className="num text-ink">
                    {dossier.focal.nFollowerWallets60m} wallets (
                    {fmtUsd(dossier.focal.followerBuyUsdc60m)})
                  </td>
                  <td data-label="Mkt Median" className="num">
                    --
                  </td>
                  <td data-label="PMIT E1-E4" className="num">
                    PLACEBO: {dossier.verdict.placeboLuckMatches}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div className="gl-ledger-col">
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="gl-twins-caption"
            className="table-wrapper"
          >
            <table className="gl-table gl-table-stack">
              <caption id="gl-twins-caption">
                5 NEAREST HISTORICAL PMIT TWINS ({losingTwins}/5 SETTLED AT $0)
              </caption>
              <thead>
                <tr>
                  <th scope="col">PMIT CASE / ROLE</th>
                  <th scope="col">WALLET</th>
                  <th scope="col" className="num">
                    SIZE @ VWAP
                  </th>
                  <th scope="col" className="num">
                    OUTCOME
                  </th>
                </tr>
              </thead>
              <tbody>
                {dossier.verdict.nearestTwins.map((tw) => (
                  <tr key={`${tw.id}-${tw.wallet}`}>
                    <th scope="row">
                      <div className="text-ink">{tw.caseId}</div>
                      <div className="gl-micro" style={{ fontSize: 10 }}>
                        {tw.role.replace(/_/g, " ")} · L2 {tw.distance.toFixed(2)}
                      </div>
                    </th>
                    <td data-label="Wallet">{tw.wallet}</td>
                    <td data-label="Size @ VWAP" className="num">
                      {fmtUsd(tw.buyUsdc)} @ {(tw.vwap * 100).toFixed(1)}c
                    </td>
                    <td
                      data-label="Outcome"
                      className={`num ${tw.won ? "text-ink" : "text-loss"}`}
                    >
                      {tw.won
                        ? `WON (+${fmtUsd(tw.pnlUsdc)})`
                        : `$0 (${fmtUsd(tw.pnlUsdc)})`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Keyboard Precision Footer */}
      <footer className="gl-kbd-footer">
        <div>
          KEYS: [/] AUDIT INPUT · [SPACE] PLAY TAPE · [1/2/3] SOLO CANVAS · [E] X STUDIO · [M] SOUND
        </div>
        <div>
          GLASS // EMPIRICAL STATISTICAL CLASSIFICATION ONLY — ZERO PERSONAL IDENTITIES
        </div>
      </footer>

      <ExportStudioDialog
        open={studioOpen}
        onClose={() => setStudioOpen(false)}
        dossier={dossier}
        cloud={cloud}
      />
    </div>
  );
}
