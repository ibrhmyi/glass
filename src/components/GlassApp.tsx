"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiUrl, dataUrl, permalinkUrl, withBasePath } from "@/lib/config";
import type { ScreenerSnapshot } from "@/lib/forensics/screener";
import { tapeSound } from "@/lib/sound";
import type { AuditDossier, PmitCloudData, RegimeClass } from "@/lib/types";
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

type MainTab = "sweeps" | "consensus" | "spikes" | "audit";

function fmtUsd(v: number): string {
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
}

function fmtCompactUsd(v: number): string {
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}k`;
  return `${sign}$${Math.round(abs)}`;
}

function fmtAgo(tsMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const m = Math.floor(diffSec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function fmtAgeHuman(days: number): string {
  if (days < 1) return "<1d old";
  if (days < 14) return `${Math.round(days)}d old`;
  if (days < 60) return `${Math.round(days / 7)}w old`;
  if (days < 365) return `${Math.round(days / 30)}mo old`;
  const yrs = (days / 365).toFixed(1).replace(/\.0$/, "");
  return `${yrs}y old`;
}

function fmtRelativeWire(deltaMin: number): string {
  const abs = Math.abs(deltaMin);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  const span = h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
  return deltaMin < 0 ? `${span} before news` : `${span} after news`;
}

function humanRoleLabel(role: string): string {
  if (role === "alleged_standard") return "Documented case";
  if (role === "lookalike_loser") return "Fresh-wallet loser";
  if (role === "cleared_lookalike") return "Cleared false alarm";
  if (role === "placebo_winner") return "Placebo luck";
  if (role === "control_same_side") return "Regular trader";
  if (role === "control_other_side") return "Counter-side";
  return role.replace(/_/g, " ");
}

function humanVerdict(dossier: AuditDossier): {
  tone: "cluster" | "wire" | "loss" | "neutral";
  kicker: string;
  headline: string;
  explanation: string;
} {
  const { verdict, focal, graph, wireClock, market } = dossier;
  const sizeStr = fmtUsd(focal.directionalCostUsdc);
  const cents = `${(focal.vwapPrice * 100).toFixed(1)}¢`;
  const lossPct = `${verdict.empiricalNoiseFdrPct.toFixed(0)}%`;

  if (market.resolved && focal.wonPost === false) {
    return {
      tone: "loss",
      kicker: verdict.isClearedCase ? "Resolved · Cleared" : "Resolved · $0",
      headline: `Settled at $0 (-${sizeStr})`,
      explanation: `${focal.walletShort} bet ${sizeStr} on ${focal.outcomeLabel} at ${cents}. ${lossPct} of similar PMIT bets (${verdict.lookalikeLoserCount}/${verdict.matchedUnflaggedTotal}) also went to $0.`,
    };
  }

  const regime: RegimeClass = verdict.regime;
  if (regime === "COORDINATED PRE-WIRE CLUSTER") {
    return {
      tone: "cluster",
      kicker: "Coordinated Cluster",
      headline: `${graph.siblingCount} linked wallets entered pre-news`,
      explanation: `${focal.walletShort} bought ${sizeStr} on ${focal.outcomeLabel} at ${cents} alongside ${graph.siblingCount} linked Polygon wallets before public reporting.`,
    };
  }
  if (regime === "POST-WIRE SPEED FLOW") {
    return {
      tone: "wire",
      kicker: "Post-News Flow",
      headline: `Entered ${wireClock.leadLagMinutes ?? 0}m after public news`,
      explanation: `Matching headlines broke before ${focal.walletShort} bought ${sizeStr} on ${focal.outcomeLabel} at ${cents}.`,
    };
  }
  if (regime === "FAVORITE CARRY — MARKET-IMPLIED ODDS") {
    const yieldPct = ((1 / Math.max(0.01, focal.vwapPrice) - 1) * 100).toFixed(1);
    return {
      tone: "neutral",
      kicker: "Favorite Carry",
      headline: `Heavy favorite (${cents} · ${yieldPct}% max upside)`,
      explanation: `${focal.walletShort} bought ${sizeStr} on ${focal.outcomeLabel} with 0 linked wallets.`,
    };
  }
  if (regime === "EXTREME SOLO TAIL — UNCLUSTERED") {
    return {
      tone: "neutral",
      kicker: "Solo Outlier",
      headline: `Large unclustered bet — ${lossPct} similar went to $0`,
      explanation: `${focal.walletShort} committed ${sizeStr} on ${focal.outcomeLabel} at ${cents} with 0 linked wallets (${verdict.lookalikeLoserCount}/${verdict.matchedUnflaggedTotal} matched bets lost).`,
    };
  }
  return {
    tone: "neutral",
    kicker: "Solo Flow",
    headline: `${lossPct} of similar historical bets went to $0`,
    explanation: `${focal.walletShort} bet ${sizeStr} on ${focal.outcomeLabel} at ${cents} with 0 linked wallets (${verdict.lookalikeLoserCount}/${verdict.matchedUnflaggedTotal} matched bets lost).`,
  };
}

export function GlassApp({ initialDossier, initialReplays, isPermalinkView }: Props) {
  const [activeTab, setActiveTab] = useState<MainTab>(isPermalinkView ? "audit" : "sweeps");
  const [screener, setScreener] = useState<ScreenerSnapshot | null>(null);
  const [screenerLoading, setScreenerLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Screener filters
  const [minSweepUsd, setMinSweepUsd] = useState<number>(25_000);
  const [smartMoneyOnly, setSmartMoneyOnly] = useState(false);
  const [hideFavoriteCarry, setHideFavoriteCarry] = useState(true);
  const [hideSportsCrypto, setHideSportsCrypto] = useState(true);
  const [buysOnly, setBuysOnly] = useState(true);

  // Audit state
  const [dossier, setDossier] = useState<AuditDossier>(initialDossier);
  const [hasInspected, setHasInspected] = useState(Boolean(isPermalinkView));
  const [replays] = useState<AuditDossier[]>(initialReplays);
  const [cloud, setCloud] = useState<PmitCloudData | null>(null);
  const [query, setQuery] = useState("");
  const [auditLoading, setAuditLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<
    Array<{ id: string; query: string; title: string; subtitle: string; source: string }>
  >([]);

  const [soundOn, setSoundOn] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [scrub01, setScrub01] = useState(1);
  const [axisMode, setAxisMode] = useState<CloudAxisMode>("usdc_vs_price");
  const [botView, setBotView] = useState(false);
  const [focalOnlyTape, setFocalOnlyTape] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [highlightedWallet, setHighlightedWallet] = useState<string | null>(null);
  const [highlightedTwinWallet, setHighlightedTwinWallet] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);

  const loadScreener = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    try {
      const res = await fetch(apiUrl("/screener"));
      if (res.ok) {
        const data = (await res.json()) as ScreenerSnapshot;
        setScreener(data);
        const clean25 = data.sweeps.filter(
          (s) => s.hygieneFlag === "CLEAN" && s.totalUsdc >= 25_000 && s.vwapPrice < 0.85
        );
        if (clean25.length < 3 && data.sweeps.length > 0 && !isManual) {
          setMinSweepUsd(10_000);
        }
      }
    } catch {
      // keep previous snapshot
    } finally {
      setScreenerLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadScreener(false);
    // Skip background polls while the tab is hidden; refresh once when it becomes visible again
    const id = setInterval(() => {
      if (document.visibilityState === "visible") loadScreener(false);
    }, 45_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") loadScreener(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loadScreener]);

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
    // A slower response for an older query must not overwrite results for the current one
    let current = true;
    const timer = setTimeout(() => {
      fetch(apiUrl(`/search?q=${encodeURIComponent(trimmed)}`))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (current && d?.results) setSearchResults(d.results);
        })
        .catch(() => {});
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);

  const auditSeq = useRef(0);

  const syncUrlToDossier = useCallback((id: string) => {
    if (typeof window === "undefined") return;
    try {
      const target = withBasePath(`/d/${encodeURIComponent(id)}`);
      if (window.location.pathname !== target) {
        window.history.replaceState(null, "", target);
      }
    } catch {
      // ignore
    }
  }, []);

  const runAudit = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      setSearchResults([]);
      setErrorMsg(null);
      const seq = ++auditSeq.current;

      const localReplay = replays.find((r) => r.id === trimmed || r.caseId === trimmed);
      if (localReplay) {
        setAuditLoading(false); // supersedes any in-flight network audit
        setDossier(localReplay);
        setHasInspected(true);
        setActiveTab("audit");
        setScrub01(1);
        setPlaying(false);
        setHighlightedWallet(null);
        setHighlightedTwinWallet(null);
        syncUrlToDossier(localReplay.id);
        return;
      }

      setAuditLoading(true);
      try {
        const res = await fetch(apiUrl(`/audit?q=${encodeURIComponent(trimmed)}`));
        // Gateway timeouts return HTML, not JSON: show a readable error instead of a parse error
        const json = (await res.json().catch(() => null)) as (AuditDossier & { error?: string }) | null;
        if (seq !== auditSeq.current) return; // a newer audit was started; drop this result
        if (!res.ok || !json) {
          throw new Error(
            json?.error ||
              (res.status === 504 || res.status === 502
                ? "Inspection timed out upstream. Try again in a moment."
                : `Could not inspect market (${res.status})`)
          );
        }
        const nextDossier = json as AuditDossier;
        setDossier(nextDossier);
        setHasInspected(true);
        setActiveTab("audit");
        setScrub01(1);
        setPlaying(false);
        setHighlightedWallet(null);
        setHighlightedTwinWallet(null);
        syncUrlToDossier(nextDossier.id);
      } catch (err) {
        if (seq === auditSeq.current) {
          setErrorMsg(err instanceof Error ? err.message : "Inspection failed.");
        }
      } finally {
        if (seq === auditSeq.current) setAuditLoading(false);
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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      // Leave browser/OS shortcuts alone (Cmd/Ctrl+R must still reload, Cmd+E etc.)
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "/" && !isTyping) {
        e.preventDefault();
        inputRef.current?.focus();
        return;
      }
      if (isTyping || studioOpen) return;

      if ((e.key === "e" || e.key === "E") && activeTab === "audit") {
        e.preventDefault();
        setStudioOpen(true);
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        loadScreener(true);
      } else if (e.key === " " && activeTab === "audit") {
        e.preventDefault();
        setPlaying((p) => {
          if (!p && scrub01 >= 0.99) setScrub01(0);
          return !p;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [studioOpen, activeTab, scrub01, loadScreener]);

  const filteredSweeps = useMemo(() => {
    if (!screener) return [];
    return screener.sweeps.filter((s) => {
      if (s.totalUsdc < minSweepUsd) return false;
      if (buysOnly && s.side !== "BUY") return false;
      if (smartMoneyOnly && !s.isSmartMoney) return false;
      if (hideFavoriteCarry && s.vwapPrice >= 0.85) return false;
      if (hideSportsCrypto && s.hygieneFlag !== "CLEAN") return false;
      return true;
    });
  }, [screener, minSweepUsd, buysOnly, smartMoneyOnly, hideFavoriteCarry, hideSportsCrypto]);

  const filteredConsensus = useMemo(() => {
    if (!screener) return [];
    return screener.consensus.filter((c) => !hideSportsCrypto || c.hygieneFlag === "CLEAN");
  }, [screener, hideSportsCrypto]);

  const filteredSpikes = useMemo(() => {
    if (!screener) return [];
    return screener.spikes.filter((m) => !hideSportsCrypto || m.hygieneFlag === "CLEAN");
  }, [screener, hideSportsCrypto]);

  const v = humanVerdict(dossier);
  const impliedLossPct =
    dossier.verdict.impliedLossRatePct ??
    Math.round((1 - Math.max(0.001, Math.min(0.999, dossier.focal.vwapPrice))) * 1000) / 10;
  const losingTwins = dossier.verdict.nearestTwins.filter((t) => !t.won).length;
  const focalFirstBuyMs = Date.parse(dossier.focal.firstBuyUtc) || 0;

  return (
    <div className="gl-shell">
      {/* Floating Optical-Glass Command Dock */}
      <header className="gl-dock">
        <button
          type="button"
          className="gl-brand"
          onClick={() => setActiveTab("sweeps")}
          title="Glass — Polymarket Screener"
        >
          <span className="gl-brand-prism" aria-hidden="true">
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
              <path
                d="M6 1L11 9.5H1L6 1Z"
                stroke="rgba(255,255,255,0.9)"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          GLASS
        </button>

        <div className="gl-dock-search">
          <form
            className="gl-search-box"
            onSubmit={(e) => {
              e.preventDefault();
              if (
                searchResults.length > 0 &&
                !query.startsWith("http") &&
                !query.startsWith("0x")
              ) {
                const top = searchResults[0];
                setQuery("");
                setSearchResults([]);
                runAudit(top.query);
              } else {
                runAudit(query);
              }
            }}
          >
            {auditLoading && <div className="gl-prism-sweep" aria-hidden="true" />}
            <input
              ref={inputRef}
              type="text"
              className="gl-search-input"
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
              placeholder="Search Polymarket, paste URL, or 0x wallet..."
              aria-label="Search Polymarket market or wallet"
            />
            {query.trim() ? (
              <button type="submit" className="gl-btn-primary" disabled={auditLoading}>
                {auditLoading ? "..." : "Go"}
              </button>
            ) : (
              <span className="gl-kbd">/</span>
            )}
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
                  <span className="text-ink" style={{ fontSize: 13, fontWeight: 500 }}>
                    {item.title}
                  </span>
                  <span className="mono text-muted" style={{ fontSize: 11 }}>
                    {item.subtitle}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="gl-dock-right">
          <span className="gl-live-chip">
            <span className="gl-live-dot" />
            <span>{screenerLoading ? "SYNC" : "LIVE"}</span>
            {screener?.updatedAtUtc && (
              <span className="gl-live-time" style={{ opacity: 0.7 }}>
                {screener.updatedAtUtc.slice(11, 16)}
              </span>
            )}
          </span>
          <button
            type="button"
            className="gl-btn"
            onClick={() => loadScreener(true)}
            disabled={refreshing}
            title="Refresh live tape [R]"
            aria-label="Refresh live tape"
          >
            {refreshing ? "..." : "↻"}
          </button>
        </div>
      </header>

      {errorMsg && (
        <div
          className="gl-hygiene-banner"
          style={{
            marginBottom: 14,
            borderColor: "rgba(240,128,128,0.35)",
            color: "var(--gl-signal-loss)",
            background: "rgba(240,128,128,0.06)",
          }}
          role="alert"
        >
          {errorMsg}
        </div>
      )}

      {/* Unified Glass Segmented Navigation + Contextual Filter Controls */}
      <nav className="gl-toolbar" aria-label="Screener views">
        <div className="gl-seg" role="tablist">
          <button
            type="button"
            role="tab"
            className="gl-seg-btn"
            aria-selected={activeTab === "sweeps"}
            onClick={() => setActiveTab("sweeps")}
          >
            <span>Sweeps</span>
            <span className="gl-seg-count">{screenerLoading ? "·" : filteredSweeps.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            className="gl-seg-btn"
            aria-selected={activeTab === "consensus"}
            onClick={() => setActiveTab("consensus")}
          >
            <span>Smart Money</span>
            <span className="gl-seg-count">
              {screenerLoading ? "·" : filteredConsensus.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            className="gl-seg-btn"
            aria-selected={activeTab === "spikes"}
            onClick={() => setActiveTab("spikes")}
          >
            <span>Spikes</span>
            <span className="gl-seg-count">{screenerLoading ? "·" : filteredSpikes.length}</span>
          </button>
          {hasInspected && (
            <button
              type="button"
              role="tab"
              className="gl-seg-btn"
              aria-selected={activeTab === "audit"}
              onClick={() => setActiveTab("audit")}
            >
              <span>Audit</span>
            </button>
          )}
        </div>

        {activeTab === "sweeps" && (
          <div className="gl-controls">
            <div className="gl-mini-seg" role="group" aria-label="Minimum sweep size">
              {[10_000, 25_000, 50_000, 100_000].map((amt) => (
                <button
                  key={amt}
                  type="button"
                  data-active={minSweepUsd === amt}
                  onClick={() => setMinSweepUsd(amt)}
                >
                  {fmtCompactUsd(amt)}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="gl-btn-ghost"
              data-active={buysOnly}
              onClick={() => setBuysOnly((x) => !x)}
            >
              Buys
            </button>
            <button
              type="button"
              className="gl-btn-ghost"
              data-active={hideFavoriteCarry}
              onClick={() => setHideFavoriteCarry((x) => !x)}
            >
              &lt;85¢
            </button>
            <button
              type="button"
              className="gl-btn-ghost"
              data-active={smartMoneyOnly}
              onClick={() => setSmartMoneyOnly((x) => !x)}
            >
              Smart Only
            </button>
            <button
              type="button"
              className="gl-btn-ghost"
              data-active={hideSportsCrypto}
              onClick={() => setHideSportsCrypto((x) => !x)}
            >
              No Sports
            </button>
          </div>
        )}

        {(activeTab === "consensus" || activeTab === "spikes") && (
          <div className="gl-controls">
            <button
              type="button"
              className="gl-btn-ghost"
              data-active={hideSportsCrypto}
              onClick={() => setHideSportsCrypto((x) => !x)}
            >
              No Sports
            </button>
          </div>
        )}
      </nav>

      {/* =================================================================== */}
      {/* TAB 1: LIVE WHALE SWEEPS                                            */}
      {/* =================================================================== */}
      {activeTab === "sweeps" && (
        <section className="gl-glass-panel" aria-label="Live Polymarket whale sweeps">
          {auditLoading && <div className="gl-prism-sweep" aria-hidden="true" />}
          <div tabIndex={0} role="region" aria-label="Whale sweeps" className="table-wrapper">
            <table className="gl-table gl-table-stack">
              <thead>
                <tr>
                  <th scope="col">Market</th>
                  <th scope="col">Bet</th>
                  <th scope="col" className="num">
                    Entry
                  </th>
                  <th scope="col">Trader</th>
                  <th scope="col" className="num" aria-label="Open" />
                </tr>
              </thead>
              <tbody>
                {screenerLoading ? (
                  <tr>
                    <td colSpan={5} className="text-muted mono" style={{ padding: 28 }}>
                      Streaming live Polymarket sweeps...
                    </td>
                  </tr>
                ) : filteredSweeps.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="text-muted" style={{ padding: 28 }}>
                      No sweeps match current filters.{" "}
                      <button
                        type="button"
                        className="gl-btn-ghost"
                        style={{ marginLeft: 8 }}
                        onClick={() => {
                          setMinSweepUsd(10_000);
                          setHideFavoriteCarry(false);
                          setSmartMoneyOnly(false);
                        }}
                      >
                        Show $10k+ all
                      </button>
                    </td>
                  </tr>
                ) : (
                  filteredSweeps.slice(0, 40).map((s) => (
                    <tr
                      key={s.id}
                      className="gl-row-click"
                      tabIndex={0}
                      onClick={() => runAudit(`${s.conditionId} ${s.wallet}`)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          runAudit(`${s.conditionId} ${s.wallet}`);
                        }
                      }}
                    >
                      <th scope="row" style={{ maxWidth: 420 }}>
                        <div style={{ fontWeight: 500, lineHeight: 1.35 }}>{s.title}</div>
                        <div className="mono text-muted" style={{ fontSize: 11, marginTop: 3 }}>
                          {fmtAgo(s.latestTs)} ago · {s.fillCount} {s.fillCount === 1 ? "fill" : "fills"}
                          {s.sameSideWhaleCount >= 2 && (
                            <span className="text-cluster">
                              {" "}
                              · {s.sameSideWhaleCount} whales ({fmtCompactUsd(s.sameSideTotalUsdc)})
                            </span>
                          )}
                        </div>
                      </th>
                      <td data-label="Bet" style={{ whiteSpace: "nowrap" }}>
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                          <span
                            className={`gl-pill ${
                              s.side === "BUY" && s.outcome.toLowerCase() !== "no"
                                ? "gl-pill-win"
                                : "gl-pill-loss"
                            }`}
                          >
                            {s.side} {s.outcome}
                          </span>
                          <span className="mono text-ink" style={{ fontWeight: 600 }}>
                            {fmtUsd(s.totalUsdc)}
                          </span>
                        </div>
                      </td>
                      <td data-label="Entry" className="num text-ink">
                        {(s.vwapPrice * 100).toFixed(1)}¢
                      </td>
                      <td data-label="Trader">
                        <div className="mono text-ink" style={{ fontSize: 12 }}>
                          {s.traderName || s.walletShort}
                        </div>
                        <div style={{ marginTop: 3 }}>
                          {s.isSmartMoney && s.smartMoneyPnlUsd !== null ? (
                            <span className="gl-pill gl-pill-cluster">
                              #{s.smartMoneyRank} · +{fmtCompactUsd(s.smartMoneyPnlUsd)}
                            </span>
                          ) : s.sameSideWhaleCount >= 2 ? (
                            <span className="gl-pill gl-pill-cluster">
                              Cluster · {s.sameSideWhaleCount}
                            </span>
                          ) : s.totalUsdc >= 50_000 ? (
                            <span className="gl-pill gl-pill-wire">Mega Sweep</span>
                          ) : (
                            <span className="mono text-muted" style={{ fontSize: 11 }}>
                              {Math.round(s.pmitLossRatePct)}% hist. loss
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="num gl-col-chevron">
                        <span className="gl-chevron">&rarr;</span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* =================================================================== */}
      {/* TAB 2: SMART-MONEY CONSENSUS                                        */}
      {/* =================================================================== */}
      {activeTab === "consensus" && (
        <section className="gl-glass-panel" aria-label="Smart-money consensus">
          {auditLoading && <div className="gl-prism-sweep" aria-hidden="true" />}
          <div tabIndex={0} role="region" aria-label="Smart-money consensus" className="table-wrapper">
            <table className="gl-table gl-table-stack">
              <thead>
                <tr>
                  <th scope="col">Market</th>
                  <th scope="col">Consensus</th>
                  <th scope="col">Top-PnL Traders</th>
                  <th scope="col" className="num">
                    Entry &rarr; Now
                  </th>
                  <th scope="col" className="num">
                    Move
                  </th>
                  <th scope="col" className="num" aria-label="Open" />
                </tr>
              </thead>
              <tbody>
                {screenerLoading ? (
                  <tr>
                    <td colSpan={6} className="text-muted mono" style={{ padding: 28 }}>
                      Scanning Top-50 PnL open positions...
                    </td>
                  </tr>
                ) : filteredConsensus.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-muted" style={{ padding: 28 }}>
                      No multi-trader consensus markets match this filter right now.
                    </td>
                  </tr>
                ) : (
                  filteredConsensus.map((c) => (
                    <tr
                      key={c.conditionId}
                      className="gl-row-click"
                      tabIndex={0}
                      onClick={() =>
                        runAudit(`${c.conditionId} ${c.traders[0]?.wallet || ""}`.trim())
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          runAudit(`${c.conditionId} ${c.traders[0]?.wallet || ""}`.trim());
                        }
                      }}
                    >
                      <th scope="row" style={{ maxWidth: 360 }}>
                        <div style={{ fontWeight: 500, lineHeight: 1.35 }}>{c.title}</div>
                        <div className="mono text-muted" style={{ fontSize: 11, marginTop: 3 }}>
                          Combined PnL +{fmtCompactUsd(c.combinedTraderPnlUsd)}
                        </div>
                      </th>
                      <td data-label="Consensus" style={{ whiteSpace: "nowrap" }}>
                        <span className="gl-pill gl-pill-cluster">
                          {c.dominantOutcome.toUpperCase()} · {fmtCompactUsd(c.netSmartUsdc)}
                        </span>
                      </td>
                      <td data-label="Traders">
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                          {c.traders.slice(0, 3).map((t) => (
                            <button
                              key={t.wallet}
                              type="button"
                              className="gl-btn-ghost mono"
                              style={{ padding: "3px 9px", fontSize: 11 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                runAudit(`${c.conditionId} ${t.wallet}`);
                              }}
                            >
                              #{t.rank} {t.userName || t.walletShort}
                            </button>
                          ))}
                        </div>
                      </td>
                      <td data-label="Entry" className="num">
                        <span className="text-muted">{(c.avgEntryPrice * 100).toFixed(1)}¢</span>{" "}
                        &rarr; <span className="text-ink">{(c.curPrice * 100).toFixed(1)}¢</span>
                      </td>
                      <td data-label="Move" className="num">
                        <span
                          className={
                            c.priceMoveCents <= 3
                              ? "gl-pill gl-pill-win"
                              : "gl-pill"
                          }
                        >
                          {c.priceMoveCents >= 0 ? "+" : ""}
                          {c.priceMoveCents.toFixed(1)}¢
                        </span>
                      </td>
                      <td className="num gl-col-chevron">
                        <span className="gl-chevron">&rarr;</span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* =================================================================== */}
      {/* TAB 3: 24H VOLUME SPIKES                                            */}
      {/* =================================================================== */}
      {activeTab === "spikes" && (
        <section className="gl-glass-panel" aria-label="24-hour volume spikes">
          {auditLoading && <div className="gl-prism-sweep" aria-hidden="true" />}
          <div tabIndex={0} role="region" aria-label="Volume spikes" className="table-wrapper">
            <table className="gl-table gl-table-stack">
              <thead>
                <tr>
                  <th scope="col">Market</th>
                  <th scope="col" className="num">
                    24h Vol
                  </th>
                  <th scope="col" className="num">
                    Spike
                  </th>
                  <th scope="col" className="num">
                    Yes (24h)
                  </th>
                  <th scope="col" className="num" aria-label="Open" />
                </tr>
              </thead>
              <tbody>
                {screenerLoading ? (
                  <tr>
                    <td colSpan={5} className="text-muted mono" style={{ padding: 28 }}>
                      Scanning 24h volume surges...
                    </td>
                  </tr>
                ) : filteredSpikes.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="text-muted" style={{ padding: 28 }}>
                      No volume spikes match this filter right now.
                    </td>
                  </tr>
                ) : (
                  filteredSpikes.map((m) => (
                    <tr
                      key={m.conditionId}
                      className="gl-row-click"
                      tabIndex={0}
                      onClick={() => runAudit(m.conditionId)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          runAudit(m.conditionId);
                        }
                      }}
                    >
                      <th scope="row" style={{ maxWidth: 440 }}>
                        <div style={{ fontWeight: 500, lineHeight: 1.35 }}>{m.title}</div>
                        <div className="mono text-muted" style={{ fontSize: 11, marginTop: 3 }}>
                          Total {fmtCompactUsd(m.volumeTotal)} · Liq {fmtCompactUsd(m.liquidity)}
                        </div>
                      </th>
                      <td data-label="24h Vol" className="num text-ink">
                        {fmtUsd(m.volume24hr)}
                      </td>
                      <td data-label="Spike" className="num">
                        <span
                          className={
                            m.spikeRatio >= 3 ? "gl-pill gl-pill-cluster" : "gl-pill gl-pill-wire"
                          }
                        >
                          {m.spikeRatio.toFixed(1)}&times;
                        </span>
                      </td>
                      <td data-label="Yes" className="num">
                        <span className="text-ink">{(m.yesPrice * 100).toFixed(1)}¢</span>{" "}
                        <span
                          className={
                            m.oneDayPriceChange > 0.005
                              ? "text-win"
                              : m.oneDayPriceChange < -0.005
                              ? "text-loss"
                              : "text-muted"
                          }
                          style={{ fontSize: 11.5 }}
                        >
                          {m.oneDayPriceChange >= 0 ? "+" : ""}
                          {(m.oneDayPriceChange * 100).toFixed(1)}¢
                        </span>
                      </td>
                      <td className="num gl-col-chevron">
                        <span className="gl-chevron">&rarr;</span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* =================================================================== */}
      {/* TAB 4: STREAMLINED DEEP AUDIT                                       */}
      {/* =================================================================== */}
      {activeTab === "audit" && (
        <main className="gl-report">
          <div className="gl-audit-bar">
            <button type="button" className="gl-btn" onClick={() => setActiveTab("sweeps")}>
              &larr; Sweeps
            </button>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <a
                href={`https://polymarket.com/event/${dossier.market.eventSlug}`}
                target="_blank"
                rel="noreferrer"
                className="gl-btn"
              >
                Polymarket ↗
              </a>
              <button
                type="button"
                className="gl-btn"
                onClick={() => {
                  navigator.clipboard?.writeText(permalinkUrl(dossier.id)).catch(() => {});
                  setCopiedLink(true);
                  setTimeout(() => setCopiedLink(false), 1800);
                }}
              >
                {copiedLink ? "Copied" : "Copy link"}
              </button>
              <button
                type="button"
                className="gl-btn-primary"
                onClick={() => setStudioOpen(true)}
              >
                Share X Card
              </button>
            </div>
          </div>

          {dossier.market.hygieneFlag !== "CLEAN" && (
            <div className="gl-hygiene-banner" role="status">
              High-variance sports / short-horizon crypto market.
            </div>
          )}

          <div>
            <h1 className="gl-report-question">{dossier.market.question}</h1>
            <div className="gl-report-meta">
              <span className="mono">{fmtCompactUsd(dossier.market.volumeUsdc)} vol</span>
              <span>&middot;</span>
              <a
                href={`https://polygonscan.com/address/${dossier.focal.wallet}`}
                target="_blank"
                rel="noreferrer"
                className="mono"
              >
                {dossier.focal.pseudonym
                  ? `${dossier.focal.pseudonym} (${dossier.focal.walletShort})`
                  : dossier.focal.walletShort}
              </a>
              {dossier.focal.knownPmitMatches && dossier.focal.knownPmitMatches.length > 0 && (
                <span className="gl-pill gl-pill-cluster">
                  PMIT: {dossier.focal.knownPmitMatches[0].caseTitle}
                </span>
              )}
            </div>
          </div>

          {((dossier.market.siblings && dossier.market.siblings.length > 1) ||
            (dossier.topBuyers && dossier.topBuyers.length > 1)) && (
            <div className="gl-switchers">
              {dossier.topBuyers && dossier.topBuyers.length > 1 && (
                <label className="gl-select-wrap">
                  <span>Trader</span>
                  <select
                    className="gl-select"
                    value={dossier.focal.wallet}
                    onChange={(e) => runAudit(`${dossier.market.conditionId} ${e.target.value}`)}
                  >
                    {dossier.topBuyers.map((b) => (
                      <option key={b.wallet} value={b.wallet}>
                        {b.walletShort} · {fmtUsd(b.directionalCostUsdc)} {b.outcomeLabel} @{" "}
                        {(b.vwapPrice * 100).toFixed(0)}¢
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {dossier.market.siblings && dossier.market.siblings.length > 1 && (
                <label className="gl-select-wrap">
                  <span>Contract</span>
                  <select
                    className="gl-select"
                    value={dossier.market.conditionId}
                    onChange={(e) => runAudit(e.target.value)}
                  >
                    {dossier.market.siblings.map((s) => (
                      <option key={s.conditionId} value={s.conditionId}>
                        {s.question.slice(0, 52)}
                        {s.yesPrice !== null ? ` (${(s.yesPrice * 100).toFixed(0)}¢)` : ""}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          {/* Unified Glass Verdict Hero */}
          <section className="gl-verdict-hero" data-tone={v.tone} aria-label="Verdict">
            <div className="gl-verdict-top">
              <div className="gl-verdict-kicker">{v.kicker}</div>
              <h2 className="gl-verdict-headline">{v.headline}</h2>
              <p className="gl-verdict-body">{v.explanation}</p>
            </div>
            <div className="gl-verdict-stats">
              <div className="gl-vstat">
                <span className="gl-vstat-label">Historical Loss Rate</span>
                <span
                  className={`gl-vstat-val ${
                    dossier.verdict.empiricalNoiseFdrPct >= 75 ? "text-loss" : ""
                  }`}
                >
                  {dossier.verdict.empiricalNoiseFdrPct.toFixed(0)}%
                </span>
                <span className="gl-vstat-sub">
                  {dossier.verdict.lookalikeLoserCount}/{dossier.verdict.matchedUnflaggedTotal}{" "}
                  (odds {impliedLossPct.toFixed(0)}%)
                </span>
              </div>
              <div className="gl-vstat">
                <span className="gl-vstat-label">Net Position</span>
                <span className="gl-vstat-val">
                  {fmtUsd(dossier.focal.directionalCostUsdc)} {dossier.focal.outcomeLabel}
                </span>
                <span className="gl-vstat-sub">
                  {(dossier.focal.vwapPrice * 100).toFixed(1)}¢ ·{" "}
                  {Math.round(dossier.focal.takerShare * 100)}% taker
                </span>
              </div>
              <div className="gl-vstat">
                <span className="gl-vstat-label">Wallet Profile</span>
                <span className="gl-vstat-val">{fmtAgeHuman(dossier.focal.accountAgeDays)}</span>
                <span className="gl-vstat-sub">
                  {dossier.focal.nPriorMarkets} other markets
                </span>
              </div>
              <div className="gl-vstat">
                <span className="gl-vstat-label">Cluster &amp; News</span>
                <span
                  className={`gl-vstat-val ${
                    dossier.graph.siblingCount > 0 ? "text-cluster" : ""
                  }`}
                >
                  {dossier.graph.siblingCount} linked
                </span>
                <span className="gl-vstat-sub">
                  {dossier.wireClock.status === "POST_WIRE" && dossier.wireClock.leadLagMinutes !== null
                    ? `+${dossier.wireClock.leadLagMinutes}m post-news`
                    : dossier.wireClock.status === "PRE_WIRE" && dossier.wireClock.leadLagMinutes !== null
                    ? fmtRelativeWire(dossier.wireClock.leadLagMinutes)
                    : "No 4h news spike"}
                </span>
              </div>
            </div>
          </section>

          {/* Visual 1: Order Flow & News Clock */}
          <section className="gl-glass-panel" aria-label="Order flow and news clock">
            <div className="gl-panel-head">
              <h3 className="gl-panel-title">Order Flow &amp; News Clock</h3>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                <button
                  type="button"
                  className="gl-btn-ghost"
                  data-active={focalOnlyTape}
                  onClick={() => setFocalOnlyTape((x) => !x)}
                >
                  {focalOnlyTape ? "Focal" : "All"}
                </button>
                <button
                  type="button"
                  className="gl-btn-ghost"
                  data-active={soundOn}
                  onClick={toggleSound}
                >
                  Sound {soundOn ? "On" : "Off"}
                </button>
                <button
                  type="button"
                  className="gl-btn"
                  onClick={() => {
                    if (!playing && scrub01 >= 0.99) setScrub01(0);
                    setPlaying((p) => !p);
                  }}
                >
                  {playing ? "Pause" : "Replay"}
                </button>
              </div>
            </div>
            <div className="gl-panel-legend">
              <span>
                <span className="text-ink">&bull;</span> Wallet
              </span>
              {dossier.graph.siblingCount > 0 && (
                <span>
                  <span className="text-cluster">&bull;</span> Linked
                </span>
              )}
              <span>
                <span style={{ color: "var(--gl-faint)" }}>&bull;</span> Market
              </span>
              <span>
                <span className="text-wire">&#9478;</span> News
              </span>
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
            {dossier.wireClock.headlines.length > 0 && (
              <div className="gl-news-list">
                {dossier.wireClock.headlines.slice(0, 3).map((h, i) => {
                  const delta =
                    focalFirstBuyMs > 0 ? Math.round((focalFirstBuyMs - h.ts) / 60_000) : null;
                  return (
                    <div key={i} style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      <span className="mono text-muted" style={{ fontSize: 11 }}>
                        {h.utc.slice(5, 16).replace("T", " ")} UTC
                      </span>
                      {delta !== null && (
                        <span
                          className={`mono ${delta > 0 ? "text-wire" : "text-cluster"}`}
                          style={{ fontSize: 11 }}
                        >
                          ({fmtRelativeWire(delta)})
                        </span>
                      )}
                      {h.url ? (
                        <a href={h.url} target="_blank" rel="noreferrer">
                          {h.title}
                        </a>
                      ) : (
                        <span className="text-ink">{h.title}</span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Visual 2 & 3 */}
          <div className="gl-two-col">
            <section className="gl-glass-panel" aria-label="Historical base rate">
              <div className="gl-panel-head">
                <h3 className="gl-panel-title">Historical Base Rate (7,556 Bets)</h3>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  <button
                    type="button"
                    className="gl-btn-ghost"
                    data-active={botView}
                    onClick={() => setBotView((x) => !x)}
                  >
                    {botView ? "Show Losers" : "Bot View"}
                  </button>
                  <button
                    type="button"
                    className="gl-btn-ghost"
                    data-active={axisMode === "usdc_vs_price"}
                    onClick={() => setAxisMode("usdc_vs_price")}
                  >
                    Size &times; Odds
                  </button>
                  <button
                    type="button"
                    className="gl-btn-ghost"
                    data-active={axisMode === "age_vs_usdc"}
                    onClick={() => setAxisMode("age_vs_usdc")}
                  >
                    Age &times; Size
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
            </section>

            <section className="gl-glass-panel" aria-label="Polygon funding network">
              <div className="gl-panel-head">
                <h3 className="gl-panel-title">Polygon Funding Graph</h3>
                <span className="mono text-muted" style={{ fontSize: 11 }}>
                  {dossier.graph.siblingCount > 0
                    ? `${dossier.graph.siblingCount} linked`
                    : "Isolated"}
                </span>
              </div>
              <FundingConstellationCanvas
                dossier={dossier}
                highlightedWallet={highlightedWallet}
                onSelectWallet={(w) => runAudit(`${dossier.market.conditionId} ${w}`)}
              />
            </section>
          </div>

          {/* 5 Closest Historical Matches */}
          <section className="gl-glass-panel" aria-label="Closest historical bets">
            <div className="gl-panel-head">
              <h3 className="gl-panel-title">
                Closest Historical Bets ({losingTwins}/5 lost)
              </h3>
            </div>
            <div tabIndex={0} role="region" aria-label="Closest historical bets" className="table-wrapper">
              <table className="gl-table gl-table-stack">
                <thead>
                  <tr>
                    <th scope="col">Case</th>
                    <th scope="col">Type</th>
                    <th scope="col" className="num">
                      Size &amp; Entry
                    </th>
                    <th scope="col" className="num">
                      Result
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
                    >
                      <th scope="row">
                        <div>{tw.caseTitle}</div>
                        <div className="mono text-muted" style={{ fontSize: 11, marginTop: 2 }}>
                          {tw.wallet}
                          {tw.accountAgeDays !== null ? ` · ${fmtAgeHuman(tw.accountAgeDays)}` : ""}
                        </div>
                      </th>
                      <td data-label="Type" className="text-muted">
                        {humanRoleLabel(tw.role)}
                      </td>
                      <td data-label="Size" className="num">
                        {fmtUsd(tw.buyUsdc)} @ {(tw.vwap * 100).toFixed(1)}¢
                      </td>
                      <td
                        data-label="Result"
                        className={`num ${tw.won ? "text-win" : "text-loss"}`}
                      >
                        {tw.won ? `+${fmtUsd(tw.pnlUsdc)}` : fmtUsd(tw.pnlUsdc)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <details id="deep-forensics" className="gl-drawer">
            <summary>
              <span>Order-Flow Hygiene &amp; PMIT v3 Methodology</span>
              <span className="mono" style={{ fontSize: 11 }}>
                +
              </span>
            </summary>
            <div className="gl-drawer-body">
              {dossier.market.flowMetrics && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  <span className="gl-pill">
                    YES {fmtCompactUsd(dossier.market.flowMetrics.yesBuyUsdc)} / NO{" "}
                    {fmtCompactUsd(dossier.market.flowMetrics.noBuyUsdc)}
                  </span>
                  <span className="gl-pill">
                    Arb stripped {fmtCompactUsd(dossier.market.flowMetrics.fullSetStrippedUsdc)}
                  </span>
                  <span className="gl-pill">
                    Wash {dossier.market.flowMetrics.washSharePct.toFixed(1)}%
                  </span>
                </div>
              )}
              <div style={{ fontSize: 12.5, color: "var(--gl-muted)", lineHeight: 1.6 }}>
                Calibrated on PMIT v3.0 (72.7M fills, 5,901 lookalike losers, 11,690 matched
                controls, 1,450 Polygon funded wallets). Statistical screening only.
              </div>
            </div>
          </details>
        </main>
      )}

      <footer className="gl-footer">
        Live Polymarket · PMIT v3 · Statistical screening only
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
