"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  apiUrl,
  dataUrl,
  permalinkUrl,
  PMIT_CORPUS_TAG,
  PMIT_VERSION_LABEL,
  PUBLIC_ORIGIN,
  withBasePath,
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

interface Props {
  initialDossier: AuditDossier;
  initialReplays: AuditDossier[];
  isPermalinkView?: boolean;
}

type FeedTab = "anomalies" | "receipts" | "benchmarks";

function fmtUsd(v: number): string {
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
  return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
}

function fmtDeltaMin(deltaMin: number): string {
  const abs = Math.abs(deltaMin);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  const dur = h > 0 ? `${h}h ${m}m` : `${m}m`;
  return deltaMin < 0 ? `${dur} PRE-WIRE` : `+${dur} POST-WIRE`;
}

export function GlassApp({ initialDossier, initialReplays, isPermalinkView }: Props) {
  const [dossier, setDossier] = useState<AuditDossier>(initialDossier);
  const [replays] = useState<AuditDossier[]>(initialReplays);
  const [cloud, setCloud] = useState<PmitCloudData | null>(null);
  const [feedTab, setFeedTab] = useState<FeedTab>("anomalies");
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
  const [highlightedWallet, setHighlightedWallet] = useState<string | null>(null);
  const [highlightedTwinWallet, setHighlightedTwinWallet] = useState<string | null>(null);
  const [botView, setBotView] = useState(false);
  const [focalOnlyTape, setFocalOnlyTape] = useState(false);
  const [buyerSideFilter, setBuyerSideFilter] = useState<"ALL" | "YES" | "NO">("ALL");
  const [searchResults, setSearchResults] = useState<
    Array<{ id: string; query: string; title: string; subtitle: string; source: string }>
  >([]);

  const inputRef = useRef<HTMLInputElement>(null);
  const userInteractedRef = useRef(false);

  // Debounced Gamma + PMIT keyword autocomplete when user types non-URL/non-0x text
  useEffect(() => {
    const trimmed = query.trim();
    if (
      trimmed.length < 2 ||
      trimmed.startsWith("http") ||
      trimmed.startsWith("0x") ||
      trimmed.includes("polymarket.com")
    ) {
      setSearchResults([]);
      return;
    }
    const timer = setTimeout(() => {
      fetch(apiUrl(`/search?q=${encodeURIComponent(trimmed)}`))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.results) setSearchResults(d.results);
        })
        .catch(() => {});
    }, 240);
    return () => clearTimeout(timer);
  }, [query]);

  // Keep browser address bar synced with active dossier permalink
  const syncUrlToDossier = useCallback((id: string) => {
    if (typeof window === "undefined") return;
    try {
      const target = withBasePath(`/d/${encodeURIComponent(id)}`);
      if (window.location.pathname !== target) {
        window.history.replaceState(null, "", target);
      }
    } catch {
      // Ignore history errors in restricted contexts
    }
  }, []);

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

  // Load Live 24h Non-Sports Radar & Resolved Receipts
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
          const liveList = data.anomalies || [];
          setAnomalies(liveList);
          setReceipts(data.receipts || []);
          const isLive = Boolean(data.liveNetworkReachable && liveList.length > 0);
          setRadarStatus(isLive ? "LIVE" : "PMIT_FALLBACK");
          if (!isLive) {
            setFeedTab("benchmarks");
          } else if (!isPermalinkView && !userInteractedRef.current) {
            // Auto-load #1 live Polymarket anomaly on initial homepage open so visitors immediately see live telemetry!
            const top = liveList[0];
            if (top && !top.id.startsWith("pmit-")) {
              fetch(apiUrl(`/audit?q=${encodeURIComponent(`${top.conditionId} ${top.wallet}`)}`))
                .then((res) => (res.ok ? res.json() : null))
                .then((liveDossier: AuditDossier | null) => {
                  if (active && liveDossier && !userInteractedRef.current) {
                    setDossier(liveDossier);
                    setScrub01(0);
                    setPlaying(true);
                  }
                })
                .catch(() => {});
            }
          }
        }
      )
      .catch(() => {
        if (active) {
          setRadarStatus("PMIT_FALLBACK");
          setFeedTab("benchmarks");
        }
      });
    return () => {
      active = false;
    };
  }, [isPermalinkView]);

  const runAudit = useCallback(
    async (raw: string, shouldSyncUrl = true) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      userInteractedRef.current = true;
      const localReplay = replays.find((r) => r.id === trimmed || r.caseId === trimmed);
      if (localReplay) {
        setDossier(localReplay);
        setScrub01(1);
        setPlaying(false);
        setErrorMsg(null);
        setHighlightedWallet(null);
        setHighlightedTwinWallet(null);
        setSearchResults([]);
        if (shouldSyncUrl) syncUrlToDossier(localReplay.id);
        return;
      }

      setLoading(true);
      setErrorMsg(null);
      setSearchResults([]);
      try {
        const res = await fetch(apiUrl(`/audit?q=${encodeURIComponent(trimmed)}`));
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json.error || `Audit failed (${res.status})`);
        }
        const nextDossier = json as AuditDossier;
        setDossier(nextDossier);
        setScrub01(0);
        setPlaying(true);
        setHighlightedWallet(null);
        setHighlightedTwinWallet(null);
        if (shouldSyncUrl) syncUrlToDossier(nextDossier.id);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Could not complete live audit");
      } finally {
        setLoading(false);
      }
    },
    [replays, syncUrlToDossier]
  );

  const toggleSound = useCallback(() => {
    setSoundOn((prev) => {
      const next = !prev;
      tapeSound.setEnabled(next);
      return next;
    });
  }, []);

  // Keyboard precision shortcuts: /, 1/2/3, 0, Space, E, M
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
  const impliedLossPct =
    dossier.verdict.impliedLossRatePct ??
    Math.round((1 - Math.max(0.001, Math.min(0.999, dossier.focal.vwapPrice))) * 1000) / 10;

  const activeFeedList: Array<{
    id: string;
    auditQuery: string;
    topTag: string;
    title: string;
    meta: string;
    accent?: "cluster" | "loss" | "default";
  }> =
    feedTab === "benchmarks"
      ? replays.map((r) => ({
          id: r.id,
          auditQuery: r.id,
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
      : (feedTab === "anomalies" ? anomalies : receipts).map((e) => {
          const isReplay = e.id.startsWith("pmit-");
          return {
            id: e.id,
            // Stateless conditionId + wallet query works across cold Vercel Lambdas
            auditQuery: isReplay ? e.id : `${e.conditionId} ${e.wallet}`,
            topTag: `${e.regime.split(" ")[0]} · LOSS ${e.empiricalNoiseFdrPct.toFixed(0)}%${
              e.siblingCount > 0 ? ` · ${e.siblingCount} SIB` : ""
            }`,
            title: e.question,
            meta: `${e.walletShort} · ${fmtUsd(e.directionalCostUsdc)} @ ${(e.vwapPrice * 100).toFixed(1)}c · ${e.accountAgeDays.toFixed(0)}d`,
            accent:
              e.regime === "COORDINATED PRE-WIRE CLUSTER"
                ? "cluster"
                : e.resolved && e.wonPost === false
                ? "loss"
                : "default",
          };
        });

  const focalFirstBuyMs = Date.parse(dossier.focal.firstBuyUtc) || 0;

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
            {PMIT_VERSION_LABEL} · {PMIT_CORPUS_TAG}
          </span>
        </div>
        <div className="gl-topbar-right">
          <span className="gl-micro">
            {radarStatus === "LIVE"
              ? `24H NON-SPORTS RADAR: LIVE (${anomalies.length})`
              : radarStatus === "SCANNING"
              ? "24H NON-SPORTS RADAR: SCANNING..."
              : "PMIT BENCHMARK MODE"}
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
            placeholder='Search any topic ("Iran", "Fed", "Anthropic") or paste Polymarket URL / 0x wallet... [/]'
            aria-label="Search Polymarket topics or paste URL, condition ID, or Polygon wallet address"
          />
          <button type="submit" className="gl-btn" disabled={loading || !query.trim()}>
            {loading ? "AUDITING..." : "AUDIT"}
          </button>
        </form>
        {searchResults.length > 0 && (
          <div className="gl-search-dropdown" role="listbox" aria-label="Search results">
            {searchResults.map((item) => (
              <button
                key={item.id}
                type="button"
                className="gl-search-item"
                onClick={() => {
                  setQuery("");
                  setSearchResults([]);
                  runAudit(item.query);
                }}
              >
                <span className="text-ink" style={{ fontSize: 12, fontWeight: 500 }}>
                  {item.title}
                </span>
                <span className="gl-micro">{item.subtitle}</span>
              </button>
            ))}
          </div>
        )}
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
          <a
            href={`https://polymarket.com/event/${dossier.market.eventSlug}`}
            target="_blank"
            rel="noreferrer"
            className="gl-btn-ghost"
          >
            POLYMARKET ↗
          </a>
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
        {activeFeedList.length === 0 && feedTab === "anomalies" ? (
          <div className="gl-picker-item" style={{ maxWidth: "none", borderRight: "none" }}>
            <span className="gl-micro">
              {radarStatus === "SCANNING"
                ? "SCANNING ACTIVE NON-SPORTS POLYMARKET ORDER FLOW..."
                : "NO LIVE ANOMALIES MATCHED FILTER — SWITCH TO PMIT BENCHMARK CASES OR PASTE ANY URL ABOVE"}
            </span>
          </div>
        ) : (
          activeFeedList.map((item) => (
            <button
              key={item.id}
              type="button"
              className="gl-picker-item"
              data-active={dossier.id === item.id}
              onClick={() => runAudit(item.auditQuery)}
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
          ))
        )}
      </div>

      {/* Market Hygiene Banner (Sports / Short-Horizon Crypto / Meme Placebo Warning) */}
      {dossier.market.hygieneFlag !== "CLEAN" && (
        <div className="gl-hygiene-banner" role="status">
          HIGH-VARIANCE PLACEBO / NON-CORE REGIME ({dossier.market.hygieneFlag}) — PMIT excludes
          sports, short-horizon crypto candles, and weather/meme trivia from anomaly radar, using
          them strictly as pure-luck placebos (176 placebo fresh-wallet winners in PMIT).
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
            {dossier.focal.knownPmitMatches && dossier.focal.knownPmitMatches.length > 0 && (
              <span className="gl-tag gl-tag-cluster">
                PMIT REGISTRY MATCH:{" "}
                {dossier.focal.knownPmitMatches.map((m) => `${m.caseId} (${m.grade})`).join(", ")}
              </span>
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
            FOCAL WALLET:{" "}
            <a
              href={`https://polygonscan.com/address/${dossier.focal.wallet}`}
              target="_blank"
              rel="noreferrer"
            >
              {dossier.focal.walletShort}
            </a>
            {dossier.focal.pseudonym ? ` (${dossier.focal.pseudonym})` : ""}
          </div>
          <div>
            FIRST ENTRY: {dossier.focal.firstBuyUtc} · AGE {dossier.focal.accountAgeDays.toFixed(1)}D
          </div>
        </div>
      </section>

      {/* Event Sibling Rungs Switcher (Multi-Market Events / Date Ladders) */}
      {dossier.market.siblings && dossier.market.siblings.length > 1 && (
        <section className="gl-substrip" aria-label="Event sibling markets and ladder rungs">
          <span className="gl-micro" style={{ marginInlineEnd: 4 }}>
            EVENT SIBLING RUNGS ({dossier.market.siblings.length}):
          </span>
          {dossier.market.siblings.map((s) => (
            <button
              key={s.conditionId}
              type="button"
              className="gl-buyer-pill"
              data-active={
                s.conditionId.toLowerCase() === dossier.market.conditionId.toLowerCase()
              }
              onClick={() => runAudit(s.conditionId)}
              title={s.question}
            >
              {s.question.length > 36 ? `${s.question.slice(0, 34)}...` : s.question}
              {s.yesPrice !== null ? ` · ${(s.yesPrice * 100).toFixed(0)}c` : ""}
            </button>
          ))}
        </section>
      )}

      {/* Top Market Directional Buyers Switcher (Live Audits) */}
      {dossier.topBuyers && dossier.topBuyers.length > 1 && (
        <section className="gl-substrip" aria-label="Switch focal wallet on this market">
          <span className="gl-micro" style={{ marginInlineEnd: 4 }}>
            TOP DIRECTIONAL BUYERS:
          </span>
          {(["ALL", "YES", "NO"] as const).map((side) => (
            <button
              key={side}
              type="button"
              className="gl-btn-ghost"
              data-active={buyerSideFilter === side}
              onClick={() => setBuyerSideFilter(side)}
              style={{ padding: "2px 6px", fontSize: 10 }}
            >
              {side}
            </button>
          ))}
          {dossier.topBuyers
            .filter(
              (b) =>
                buyerSideFilter === "ALL" ||
                b.outcomeLabel.toUpperCase() === buyerSideFilter
            )
            .map((b) => (
              <button
                key={b.wallet}
                type="button"
                className="gl-buyer-pill"
                data-active={b.wallet.toLowerCase() === dossier.focal.wallet.toLowerCase()}
                onMouseEnter={() => setHighlightedWallet(b.wallet)}
                onMouseLeave={() => setHighlightedWallet(null)}
                onClick={() => runAudit(`${dossier.market.conditionId} ${b.wallet}`)}
              >
                {b.walletShort} · {fmtUsd(b.directionalCostUsdc)} {b.outcomeLabel} @{" "}
                {(b.vwapPrice * 100).toFixed(0)}c{b.signalRebuy15x ? " [REBUY 1.5X]" : ""}
              </button>
            ))}
        </section>
      )}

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
            style={{ fontSize: "clamp(14px, 1.45vw, 17px)", letterSpacing: "0.03em" }}
          >
            {dossier.verdict.regime}
          </span>
          <span className="gl-stat-sub">
            {dossier.verdict.tailPercentile.toFixed(1)}TH PMIT TAIL · {losingTwins}/5 TWINS &rarr; $0
          </span>
        </div>

        <div className="gl-stat-cell">
          <span className="gl-micro">PMIT LOSS BASE RATE (VS IMPLIED)</span>
          <span
            className={`gl-stat-value ${
              dossier.verdict.empiricalNoiseFdrPct >= 75 ? "text-loss" : ""
            }`}
          >
            {dossier.verdict.empiricalNoiseFdrPct.toFixed(1)}%{" "}
            <span style={{ fontSize: 13, color: "var(--gl-muted)", fontWeight: 400 }}>
              (IMP {impliedLossPct.toFixed(1)}%)
            </span>
          </span>
          <span className="gl-stat-sub">
            {dossier.verdict.lookalikeLoserCount} OF {dossier.verdict.matchedUnflaggedTotal} MATCHED
            ({dossier.verdict.stratumKey}) &rarr; $0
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
              : dossier.wireClock.status === "BACKGROUND_CONTEXT"
              ? "CONTEXT"
              : "NO WIRE"}
          </span>
          <span className="gl-stat-sub">
            {dossier.graph.cappedHubs} CAPPED HUB(S)
            {dossier.wireClock.leadLagMinutes !== null
              ? dossier.wireClock.status === "BACKGROUND_CONTEXT"
                ? ` · BG NEWS ${Math.round(dossier.wireClock.leadLagMinutes / 60)}H PRIOR`
                : ` · ${fmtDeltaMin(dossier.wireClock.leadLagMinutes)}`
              : ""}
          </span>
        </div>
      </section>

      {/* Empirical Narrative Verdict */}
      <section className="gl-verdict-prose">
        <strong>Empirical summary:</strong> {dossier.verdict.summary}
      </section>

      {/* PMIT v3 Order-Flow Imbalance & Wash-Trade Hygiene Strip */}
      {dossier.market.flowMetrics && (
        <section className="gl-substrip" aria-label="Order-book flow imbalance and wash-trade hygiene">
          <span className="gl-micro text-ink">ORDER-FLOW HYGIENE (PMIT V3):</span>
          <span className="gl-tag tabular">
            YES FLOW {fmtUsd(dossier.market.flowMetrics.yesBuyUsdc)} vs NO{" "}
            {fmtUsd(dossier.market.flowMetrics.noBuyUsdc)}
          </span>
          <span className="gl-tag tabular">
            NET IMBALANCE {dossier.market.flowMetrics.netFlowImbalance >= 0 ? "+" : ""}
            {Math.round(dossier.market.flowMetrics.netFlowImbalance * 100)}%
          </span>
          <span className="gl-tag tabular">
            {dossier.market.flowMetrics.uniqueBuyers} NET DIRECTIONAL BUYERS
          </span>
          <span className="gl-tag tabular">
            FULL-SET ARB STRIPPED {fmtUsd(dossier.market.flowMetrics.fullSetStrippedUsdc)}
          </span>
          <span
            className={`gl-tag tabular ${
              dossier.market.flowMetrics.washSharePct >= 5 ? "gl-tag-cluster" : ""
            }`}
          >
            WASH / RECIPROCAL FILLS {dossier.market.flowMetrics.washSharePct.toFixed(1)}% (
            {dossier.market.flowMetrics.washFlaggedFills})
          </span>
        </section>
      )}

      {/* Wallet Open Portfolio & Burner Concentration Strip */}
      {dossier.walletPortfolio && (
        <section className="gl-substrip" aria-label="Wallet open portfolio context">
          <span className="gl-micro text-ink">
            WALLET PROFILE ({dossier.focal.walletShort}):
          </span>
          <span className="gl-tag tabular">
            {dossier.walletPortfolio.openPositionsCount} OPEN POS
          </span>
          <span className="gl-tag tabular">
            CONCENTRATION {Math.round(dossier.focal.focalShareOfLifetimeVolume * 100)}% OF LIFETIME
          </span>
          {dossier.walletPortfolio.lifetimeVolumeUsdc !== undefined && (
            <span className="gl-tag tabular">
              LIFETIME VOL {fmtUsd(dossier.walletPortfolio.lifetimeVolumeUsdc)}
            </span>
          )}
          {(dossier.walletPortfolio.priorRedeemedUsdc ?? 0) > 0 && (
            <span className="gl-tag tabular">
              REDEEMED {fmtUsd(dossier.walletPortfolio.priorRedeemedUsdc ?? 0)}
            </span>
          )}
          {dossier.walletPortfolio.totalUnrealizedPnlUsdc !== 0 && (
            <span
              className={`gl-tag tabular ${
                dossier.walletPortfolio.totalUnrealizedPnlUsdc < 0 ? "gl-tag-loss" : ""
              }`}
            >
              OPEN PNL {dossier.walletPortfolio.totalUnrealizedPnlUsdc >= 0 ? "+" : ""}
              {fmtUsd(dossier.walletPortfolio.totalUnrealizedPnlUsdc)}
            </span>
          )}
          {dossier.walletPortfolio.topOtherMarkets.slice(0, 2).map((m, idx) => (
            <span key={idx} className="gl-micro truncate-1" style={{ maxWidth: 260 }}>
              ALSO: {m.title.slice(0, 34)} ({fmtUsd(m.currentValueUsdc)} {m.outcome})
            </span>
          ))}
        </section>
      )}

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
                className="gl-btn-ghost"
                data-active={focalOnlyTape}
                onClick={() => setFocalOnlyTape((v) => !v)}
              >
                {focalOnlyTape ? "FOCAL ONLY" : "ALL FILLS"}
              </button>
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
            focalOnly={focalOnlyTape}
            onHoverWallet={setHighlightedWallet}
            onSelectWallet={(w) => runAudit(`${dossier.market.conditionId} ${w}`)}
          />
          {/* Timestamped Wire-Clock Headlines Strip */}
          {dossier.wireClock.headlines.length > 0 && (
            <div className="gl-wire-bar" aria-label="Timestamped public wire headlines">
              <span className="text-wire">WIRE CLOCK HEADLINES:</span>
              {dossier.wireClock.headlines.slice(0, 3).map((h, i) => {
                const delta =
                  focalFirstBuyMs > 0 ? Math.round((focalFirstBuyMs - h.ts) / 60_000) : null;
                return (
                  <span key={i} className="truncate-1" style={{ maxWidth: 420 }}>
                    <span style={{ color: "var(--gl-muted)" }}>{h.utc.slice(5, 16)}Z</span>{" "}
                    {delta !== null && (
                      <span className={delta > 0 ? "text-wire" : "text-cluster"}>
                        [{fmtDeltaMin(delta)}]
                      </span>
                    )}{" "}
                    {h.url ? (
                      <a href={h.url} target="_blank" rel="noreferrer">
                        {h.title}
                      </a>
                    ) : (
                      <span className="text-ink">{h.title}</span>
                    )}{" "}
                    <span style={{ color: "var(--gl-faint)" }}>({h.source})</span>
                  </span>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* CANVAS B (55%) + CANVAS C (45%) Split */}
      {(soloCanvas === 0 || soloCanvas === 2 || soloCanvas === 3) && (
        <section className="gl-canvas-split" data-solo={soloCanvas}>
          {(soloCanvas === 0 || soloCanvas === 2) && (
            <div className="gl-panel" aria-label="PMIT Denominator scatter cloud">
              <div className="gl-panel-head">
                <span className="gl-micro text-ink">
                  02 // THE DENOMINATOR (
                  {cloud ? cloud.counts.total.toLocaleString("en-US") : "7,556"} PMIT EPISODES)
                </span>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  <button
                    type="button"
                    className="gl-btn-ghost"
                    data-active={botView}
                    onClick={() => setBotView((v) => !v)}
                    title="Toggle off 5,901 lookalike losers to see what numerator-only alert bots hide"
                  >
                    {botView ? "BOT VIEW (LOSERS HIDDEN)" : "COMPARE BOT VIEW"}
                  </button>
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
                botView={botView}
                highlightedTwinWallet={highlightedTwinWallet}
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
              <FundingConstellationCanvas
                dossier={dossier}
                highlightedWallet={highlightedWallet}
                onSelectWallet={(w) => runAudit(`${dossier.market.conditionId} ${w}`)}
              />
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
                  <th scope="row">Taker Share / Rebuy &ge;1.5x</th>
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
                  <tr
                    key={`${tw.id}-${tw.wallet}`}
                    className="gl-twin-row"
                    data-active={highlightedTwinWallet === tw.wallet}
                    onMouseEnter={() => setHighlightedTwinWallet(tw.wallet)}
                    onMouseLeave={() => setHighlightedTwinWallet(null)}
                    onClick={() =>
                      setHighlightedTwinWallet((prev) =>
                        prev === tw.wallet ? null : tw.wallet
                      )
                    }
                  >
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

      {/* PMIT v3.0 Calibration Proof Strip — Why Glass Rejects Black-Box "AI Insider Scores" */}
      <section className="gl-proof-strip" aria-label="PMIT v3.0 validation proof">
        <div className="gl-proof-cell">
          <span className="gl-micro text-ink">WHY ZERO BLACK-BOX &ldquo;AI INSIDER SCORES&rdquo;</span>
          <span style={{ fontSize: 12, color: "var(--gl-text)", lineHeight: 1.55 }}>
            In PMIT v3.0&rsquo;s clean sourced-cutoff validation (n=58 held-out markets, 6h
            pre-news), supervised ML models underperform the raw market price baseline. Glass shows
            empirical denominators, Polygon funding topology, and wire timestamps instead.
          </span>
        </div>
        <div className="gl-proof-cell">
          <span className="gl-micro">SOURCED VALIDATION AUC (PMIT V3)</span>
          <span className="gl-micro text-ink tabular" style={{ fontSize: 14 }}>
            0.735 MKT vs 0.680 LR / 0.647 GBDT
          </span>
          <span className="gl-micro">LOCKED HOLDOUT &ge; 2026-09-01 UNTOUCHED</span>
        </div>
        <div className="gl-proof-cell">
          <span className="gl-micro">POLYGON FUNDING &amp; NEWS PROVENANCE</span>
          <span className="gl-micro text-ink tabular" style={{ fontSize: 14 }}>
            1,450 WALLETS · 237.9K TRANSFERS
          </span>
          <span className="gl-micro">971 SOURCED CUTOFFS · 504 WAYBACK CDX</span>
        </div>
        <div className="gl-proof-cell">
          <span className="gl-micro">NEGATIVE CONTROLS &amp; V4 PIPELINE</span>
          <span className="gl-micro text-ink tabular" style={{ fontSize: 14 }}>
            11,690 CONTROLS · 3,785 PLACEBOS
          </span>
          <span className="gl-micro">303.4K PIT SNAPSHOTS · PMIT V4 SCHEMA READY</span>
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
