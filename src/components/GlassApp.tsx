"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  apiUrl,
  dataUrl,
  permalinkUrl,
  PUBLIC_ORIGIN,
  withBasePath,
} from "@/lib/config";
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
  if (abs >= 10_000) return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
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
  if (diffSec < 60) return `${diffSec}s ago`;
  const m = Math.floor(diffSec / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function fmtAgeHuman(days: number): string {
  if (days < 1) return "under 1 day old";
  if (days < 14) return `${Math.round(days)} days old`;
  if (days < 60) return `${Math.round(days / 7)} weeks old`;
  if (days < 365) return `${Math.round(days / 30)} months old`;
  const yrs = (days / 365).toFixed(1).replace(/\.0$/, "");
  return `${yrs} ${yrs === "1" ? "year" : "years"} old`;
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
  if (role === "placebo_winner") return "Pure-luck placebo";
  if (role === "control_same_side") return "Regular trader";
  if (role === "control_other_side") return "Regular trader (other side)";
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
  const ageStr = fmtAgeHuman(focal.accountAgeDays);

  if (market.resolved && focal.wonPost === false) {
    return {
      tone: "loss",
      kicker: verdict.isClearedCase ? "Resolved · Cleared false alarm" : "Resolved · Settled at $0",
      headline: `Lost ${sizeStr} — settled at $0`,
      explanation: `Wallet ${focal.walletShort} (${ageStr}, ${focal.nPriorMarkets} prior markets) bet ${sizeStr} on ${focal.outcomeLabel} at ${cents} and lost everything. Historically, ${lossPct} of similar bets (${verdict.lookalikeLoserCount} of ${verdict.matchedUnflaggedTotal}) also went to $0.`,
    };
  }

  const regime: RegimeClass = verdict.regime;
  if (regime === "COORDINATED PRE-WIRE CLUSTER") {
    return {
      tone: "cluster",
      kicker: "High signal · Coordinated cluster",
      headline: `Coordinated pre-news cluster (${graph.siblingCount} linked wallets)`,
      explanation: `${focal.walletShort} bet ${sizeStr} on ${focal.outcomeLabel} at ${cents} alongside ${graph.siblingCount} linked Polygon wallets before public reporting.${
        market.resolved && focal.wonPost
          ? ` Settled at $1 (+${fmtUsd(focal.pnlUsdcPost ?? 0)}).`
          : ""
      }`,
    };
  }
  if (regime === "POST-WIRE SPEED FLOW") {
    return {
      tone: "wire",
      kicker: "News-driven trade",
      headline: `Traded ${wireClock.leadLagMinutes ?? 0} minutes after public news broke`,
      explanation: `Public headlines matching this market were already live before ${focal.walletShort} bought ${sizeStr} on ${focal.outcomeLabel} at ${cents}. Consistent with fast news-reaction trading.`,
    };
  }
  if (regime === "FAVORITE CARRY — MARKET-IMPLIED ODDS") {
    const yieldPct = ((1 / Math.max(0.01, focal.vwapPrice) - 1) * 100).toFixed(1);
    return {
      tone: "neutral",
      kicker: "Consensus favorite carry",
      headline: `Heavy favorite bet (${cents} for ${yieldPct}% max upside)`,
      explanation: `${focal.walletShort} (${ageStr}, ${focal.nPriorMarkets} prior markets) bought a heavy favorite with 0 linked wallets.`,
    };
  }
  if (regime === "EXTREME SOLO TAIL — UNCLUSTERED") {
    return {
      tone: "neutral",
      kicker: "Large solo conviction",
      headline: `Unusually large solo bet — no linked wallets found`,
      explanation: `${focal.walletShort} (${ageStr}, ${focal.nPriorMarkets} prior markets) committed ${sizeStr} on ${focal.outcomeLabel} at ${cents}. Historically, ${lossPct} of similar solo bets (${verdict.lookalikeLoserCount} of ${verdict.matchedUnflaggedTotal}) went to $0.`,
    };
  }
  return {
    tone: "neutral",
    kicker: "Ordinary solo flow",
    headline: `Solo bet — ${lossPct} of similar historical bets went to $0`,
    explanation: `${focal.walletShort} (${ageStr}, ${focal.nPriorMarkets} prior markets) bet ${sizeStr} on ${focal.outcomeLabel} at ${cents} with 0 linked wallets (${verdict.lookalikeLoserCount} of ${verdict.matchedUnflaggedTotal} matched historical bets lost).`,
  };
}

export function GlassApp({ initialDossier, initialReplays, isPermalinkView }: Props) {
  const [activeTab, setActiveTab] = useState<MainTab>(isPermalinkView ? "audit" : "sweeps");
  const [screener, setScreener] = useState<ScreenerSnapshot | null>(null);
  const [screenerLoading, setScreenerLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Screener filters (real trading defaults!)
  const [minSweepUsd, setMinSweepUsd] = useState<number>(25_000);
  const [smartMoneyOnly, setSmartMoneyOnly] = useState(false);
  const [hideFavoriteCarry, setHideFavoriteCarry] = useState(true);
  const [hideSportsCrypto, setHideSportsCrypto] = useState(true);
  const [buysOnly, setBuysOnly] = useState(true);

  // Deep audit state
  const [dossier, setDossier] = useState<AuditDossier>(initialDossier);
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
        // Auto-relax $25k filter to $10k if live $25k clean sweeps are empty right now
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

  // Fetch screener on mount + auto-refresh every 45s
  useEffect(() => {
    loadScreener(false);
    const id = setInterval(() => loadScreener(false), 45_000);
    return () => clearInterval(id);
  }, [loadScreener]);

  // Load 7,556-point PMIT historical cloud lazily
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

  // Debounced live Gamma + PMIT search autocomplete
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
    }, 220);
    return () => clearTimeout(timer);
  }, [query]);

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

      const localReplay = replays.find((r) => r.id === trimmed || r.caseId === trimmed);
      if (localReplay) {
        setDossier(localReplay);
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
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json.error || `Could not audit this market (${res.status})`);
        }
        const nextDossier = json as AuditDossier;
        setDossier(nextDossier);
        setActiveTab("audit");
        setScrub01(1);
        setPlaying(false);
        setHighlightedWallet(null);
        setHighlightedTwinWallet(null);
        syncUrlToDossier(nextDossier.id);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Audit failed.");
      } finally {
        setAuditLoading(false);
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

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (e.key === "/" && !isTyping) {
        e.preventDefault();
        inputRef.current?.focus();
        return;
      }
      if (isTyping || studioOpen) return;

      if (e.key === "e" || e.key === "E") {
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

  // Filtered live sweeps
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

  // Filtered smart-money consensus markets
  const filteredConsensus = useMemo(() => {
    if (!screener) return [];
    return screener.consensus.filter((c) => !hideSportsCrypto || c.hygieneFlag === "CLEAN");
  }, [screener, hideSportsCrypto]);

  // Filtered volume spikes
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
      {/* Minimal Top Bar */}
      <header className="gl-topbar">
        <div className="gl-topbar-left">
          <a href={PUBLIC_ORIGIN} className="text-muted" style={{ fontSize: 13 }}>
            &larr; iyildiz.me
          </a>
          <span className="gl-divider-v" aria-hidden="true" />
          <button
            type="button"
            className="gl-brand"
            onClick={() => setActiveTab("sweeps")}
            title="Return to live screener"
          >
            GLASS
          </button>
          <span className="text-muted" style={{ fontSize: 12.5 }}>
            Polymarket Smart-Money &amp; Unusual Flow Screener
          </span>
        </div>

        <div className="gl-topbar-right">
          <span className="mono text-muted" style={{ fontSize: 11.5 }}>
            <span className="gl-live-dot" />
            {screener?.liveNetworkReachable
              ? `LIVE · ${screener.updatedAtUtc.slice(11, 19)} UTC`
              : screenerLoading
              ? "CONNECTING..."
              : "OFFLINE FALLBACK"}
          </span>
          <button
            type="button"
            className="gl-btn"
            onClick={() => loadScreener(true)}
            disabled={refreshing}
          >
            {refreshing ? "Refreshing..." : "Refresh"}
          </button>
          <button type="button" className="gl-btn-primary" onClick={() => setStudioOpen(true)}>
            Export X Card
          </button>
        </div>
      </header>

      {/* Universal Quick-Search Bar (Always Accessible) */}
      <div className="gl-search-wrap" style={{ marginTop: 18 }}>
        <form
          className="gl-search-box"
          onSubmit={(e) => {
            e.preventDefault();
            if (searchResults.length > 0 && !query.startsWith("http") && !query.startsWith("0x")) {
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
            placeholder='Inspect any Polymarket URL, 0x wallet, or search ("Fed", "Iran", "Anthropic")... [/]'
            aria-label="Inspect Polymarket market or wallet"
          />
          <button type="submit" className="gl-btn-primary" disabled={auditLoading || !query.trim()}>
            {auditLoading ? "Inspecting..." : "Inspect"}
          </button>
        </form>

        {searchResults.length > 0 && (
          <div className="gl-search-dropdown" role="listbox" aria-label="Search matches">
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
                <span className="text-ink" style={{ fontSize: 13.5, fontWeight: 500 }}>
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

      {errorMsg && (
        <div className="text-loss" style={{ marginTop: 10, fontSize: 13 }} role="alert">
          {errorMsg}
        </div>
      )}

      {/* 4 Live Signal Pulse Counters (Click any card to jump to that screener tab) */}
      <section className="gl-pulse-grid" aria-label="Live Polymarket signal summary">
        <button
          type="button"
          className="gl-pulse-card"
          data-active={activeTab === "sweeps"}
          onClick={() => setActiveTab("sweeps")}
        >
          <span className="gl-pulse-label">$25k+ Live Sweeps (Core)</span>
          <span className="gl-pulse-num">
            {screenerLoading ? "—" : screener?.stats.sweeps25kCount ?? 0}
          </span>
          <span className="mono text-muted" style={{ fontSize: 11 }}>
            {screener ? `${screener.stats.sweeps10kCount} sweeps ≥ $10k` : "Loading whale tape..."}
          </span>
        </button>

        <button
          type="button"
          className="gl-pulse-card"
          data-active={activeTab === "consensus"}
          onClick={() => setActiveTab("consensus")}
        >
          <span className="gl-pulse-label">Smart-Money Consensus</span>
          <span className="gl-pulse-num text-cluster">
            {screenerLoading ? "—" : screener?.stats.consensusMarketsCount ?? 0}
          </span>
          <span className="mono text-muted" style={{ fontSize: 11 }}>
            Markets with &ge;2 top-PnL traders
          </span>
        </button>

        <button
          type="button"
          className="gl-pulse-card"
          data-active={activeTab === "spikes"}
          onClick={() => setActiveTab("spikes")}
        >
          <span className="gl-pulse-label">24h Volume Spikes</span>
          <span className="gl-pulse-num text-wire">
            {screenerLoading ? "—" : screener?.stats.volumeSpikesCount ?? 0}
          </span>
          <span className="mono text-muted" style={{ fontSize: 11 }}>
            Abnormal flow &amp; repricing
          </span>
        </button>

        <button
          type="button"
          className="gl-pulse-card"
          data-active={activeTab === "audit"}
          onClick={() => setActiveTab("audit")}
        >
          <span className="gl-pulse-label">Top-PnL Traders Indexed</span>
          <span className="gl-pulse-num">
            {screenerLoading ? "—" : screener?.stats.trackedSmartTraders ?? 0}
          </span>
          <span className="mono text-muted" style={{ fontSize: 11 }}>
            Leaderboard + PMIT v3 registry
          </span>
        </button>
      </section>

      {/* Main 4-Tab Workspace Navigation */}
      <nav className="gl-screener-nav" aria-label="Screener views">
        <div className="gl-tabs-group" role="tablist">
          <button
            type="button"
            role="tab"
            className="gl-tab-btn"
            aria-selected={activeTab === "sweeps"}
            onClick={() => setActiveTab("sweeps")}
          >
            Whale Sweeps ({filteredSweeps.length})
          </button>
          <button
            type="button"
            role="tab"
            className="gl-tab-btn"
            aria-selected={activeTab === "consensus"}
            onClick={() => setActiveTab("consensus")}
          >
            Smart-Money Consensus ({filteredConsensus.length})
          </button>
          <button
            type="button"
            role="tab"
            className="gl-tab-btn"
            aria-selected={activeTab === "spikes"}
            onClick={() => setActiveTab("spikes")}
          >
            Volume Spikes ({filteredSpikes.length})
          </button>
          <button
            type="button"
            role="tab"
            className="gl-tab-btn"
            aria-selected={activeTab === "audit"}
            onClick={() => setActiveTab("audit")}
          >
            Deep Audit
          </button>
        </div>

        {activeTab !== "audit" && (
          <div className="gl-filter-group">
            <button
              type="button"
              className="gl-btn-ghost"
              data-active={hideSportsCrypto}
              onClick={() => setHideSportsCrypto((x) => !x)}
            >
              {hideSportsCrypto ? "Hiding sports & crypto" : "Showing all categories"}
            </button>
          </div>
        )}
      </nav>

      {/* =================================================================== */}
      {/* TAB 1: LIVE WHALE SWEEPS ($10K / $25K / $50K / $100K+)              */}
      {/* =================================================================== */}
      {activeTab === "sweeps" && (
        <section aria-label="Live Polymarket whale sweeps">
          <div className="gl-filter-bar">
            <div className="gl-filter-group">
              <span className="text-muted" style={{ fontSize: 12, marginRight: 4 }}>
                Min size:
              </span>
              {[10_000, 25_000, 50_000, 100_000].map((amt) => (
                <button
                  key={amt}
                  type="button"
                  className="gl-btn-ghost mono"
                  data-active={minSweepUsd === amt}
                  onClick={() => setMinSweepUsd(amt)}
                >
                  {fmtCompactUsd(amt)}+
                </button>
              ))}
            </div>

            <div className="gl-filter-group">
              <button
                type="button"
                className="gl-btn-ghost"
                data-active={buysOnly}
                onClick={() => setBuysOnly((x) => !x)}
              >
                Buys only
              </button>
              <button
                type="button"
                className="gl-btn-ghost"
                data-active={hideFavoriteCarry}
                onClick={() => setHideFavoriteCarry((x) => !x)}
              >
                Hide 85¢+ carry
              </button>
              <button
                type="button"
                className="gl-btn-ghost"
                data-active={smartMoneyOnly}
                onClick={() => setSmartMoneyOnly((x) => !x)}
              >
                Top-PnL Smart Money only
              </button>
            </div>
          </div>

          <div className="gl-section-block">
            <div tabIndex={0} role="region" aria-label="Live whale sweeps table" className="table-wrapper">
              <table className="gl-table gl-table-stack">
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">Market</th>
                    <th scope="col">Side &amp; Size</th>
                    <th scope="col" className="num">
                      Entry
                    </th>
                    <th scope="col">Trader &amp; Track Record</th>
                    <th scope="col">Signal</th>
                    <th scope="col" className="num">
                      Audit
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {screenerLoading ? (
                    <tr>
                      <td colSpan={7} className="text-muted" style={{ padding: 24 }}>
                        Pulling live $10k–$500k+ Polymarket trades and matching against Top-100 PnL leaderboard...
                      </td>
                    </tr>
                  ) : filteredSweeps.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="text-muted" style={{ padding: 24 }}>
                        No sweeps match the current filters right now. Try lowering Min size to{" "}
                        <button
                          type="button"
                          className="gl-btn-ghost"
                          onClick={() => {
                            setMinSweepUsd(10_000);
                            setHideFavoriteCarry(false);
                            setSmartMoneyOnly(false);
                          }}
                        >
                          $10k+ (all odds)
                        </button>{" "}
                        or toggling sports/crypto.
                      </td>
                    </tr>
                  ) : (
                    filteredSweeps.slice(0, 45).map((s) => (
                      <tr key={s.id} className="gl-row-click">
                        <td data-label="Time" className="mono text-muted" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
                          {fmtAgo(s.latestTs)}
                        </td>
                        <th scope="row" style={{ maxWidth: 340 }}>
                          <div style={{ fontWeight: 500, lineHeight: 1.35 }}>{s.title}</div>
                          <div className="mono text-muted" style={{ fontSize: 11, marginTop: 2 }}>
                            {s.fillCount} {s.fillCount === 1 ? "fill" : "fills"}
                            {s.sameSideWhaleCount >= 2
                              ? ` · ${s.sameSideWhaleCount} whales (${fmtCompactUsd(s.sameSideTotalUsdc)} same side)`
                              : ""}
                          </div>
                        </th>
                        <td data-label="Side & Size" style={{ whiteSpace: "nowrap" }}>
                          <span
                            className={`mono ${s.side === "BUY" ? "text-win" : "text-loss"}`}
                            style={{ fontWeight: 500 }}
                          >
                            {s.side} {s.outcome}
                          </span>{" "}
                          <span className="mono text-ink" style={{ fontWeight: 600 }}>
                            {fmtUsd(s.totalUsdc)}
                          </span>
                        </td>
                        <td data-label="Entry" className="num">
                          {(s.vwapPrice * 100).toFixed(1)}¢
                        </td>
                        <td data-label="Trader">
                          <div className="mono text-ink" style={{ fontSize: 12 }}>
                            {s.traderName ? `${s.traderName} (${s.walletShort})` : s.walletShort}
                          </div>
                          {s.isSmartMoney && s.smartMoneyPnlUsd !== null ? (
                            <div className="mono text-cluster" style={{ fontSize: 11 }}>
                              Rank #{s.smartMoneyRank} · +{fmtCompactUsd(s.smartMoneyPnlUsd)} PnL
                            </div>
                          ) : s.pmitKnownCase ? (
                            <div className="mono text-cluster" style={{ fontSize: 11 }}>
                              PMIT flagged: {s.pmitKnownCase}
                            </div>
                          ) : (
                            <div className="mono text-muted" style={{ fontSize: 11 }}>
                              PMIT base rate: {Math.round(s.pmitLossRatePct)}% lose
                            </div>
                          )}
                        </td>
                        <td data-label="Signal">
                          {s.signalTag === "SMART_MONEY" ? (
                            <span className="gl-pill gl-pill-cluster">Smart Money</span>
                          ) : s.signalTag === "WHALE_CLUSTER" ? (
                            <span className="gl-pill gl-pill-cluster">
                              Cluster ({s.sameSideWhaleCount})
                            </span>
                          ) : s.signalTag === "MEGA_SWEEP" ? (
                            <span className="gl-pill gl-pill-wire">Mega Sweep</span>
                          ) : s.signalTag === "FAVORITE_CARRY" ? (
                            <span className="gl-pill">Carry 85¢+</span>
                          ) : (
                            <span className="gl-pill">Large Sweep</span>
                          )}
                        </td>
                        <td data-label="Audit" className="num">
                          <button
                            type="button"
                            className="gl-btn"
                            onClick={() => runAudit(`${s.conditionId} ${s.wallet}`)}
                            disabled={auditLoading}
                          >
                            Inspect
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* =================================================================== */}
      {/* TAB 2: SMART-MONEY CONSENSUS (TOP-PNL TRADERS PILING INTO SAME SIDE)*/}
      {/* =================================================================== */}
      {activeTab === "consensus" && (
        <section aria-label="Smart-money consensus markets">
          <p className="text-muted" style={{ margin: "0 0 14px", fontSize: 13 }}>
            Active Polymarket markets where <strong>2 or more Top-50 highest-PnL traders</strong>{" "}
            hold open positions on the <strong>same side right now</strong>. Compare their average
            entry price against the current price to see if you are still early.
          </p>

          <div className="gl-section-block">
            <div tabIndex={0} role="region" aria-label="Smart-money consensus table" className="table-wrapper">
              <table className="gl-table gl-table-stack">
                <thead>
                  <tr>
                    <th scope="col">Market</th>
                    <th scope="col">Smart-Money Side</th>
                    <th scope="col">Top-PnL Traders In</th>
                    <th scope="col" className="num">
                      Avg Entry &rarr; Now
                    </th>
                    <th scope="col" className="num">
                      Move
                    </th>
                    <th scope="col" className="num">
                      Audit
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {screenerLoading ? (
                    <tr>
                      <td colSpan={6} className="text-muted" style={{ padding: 24 }}>
                        Scanning live open positions across Top-50 profitable Polymarket traders...
                      </td>
                    </tr>
                  ) : filteredConsensus.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="text-muted" style={{ padding: 24 }}>
                        No multi-trader consensus markets matched this filter right now. Try turning
                        off &ldquo;Hiding sports &amp; crypto&rdquo; above.
                      </td>
                    </tr>
                  ) : (
                    filteredConsensus.map((c) => (
                      <tr key={c.conditionId} className="gl-row-click">
                        <th scope="row" style={{ maxWidth: 340 }}>
                          <div style={{ fontWeight: 500, lineHeight: 1.35 }}>{c.title}</div>
                          <div className="mono text-muted" style={{ fontSize: 11, marginTop: 3 }}>
                            Combined trader PnL: +{fmtCompactUsd(c.combinedTraderPnlUsd)}
                          </div>
                        </th>
                        <td data-label="Smart-Money Side" style={{ whiteSpace: "nowrap" }}>
                          <span className="gl-pill gl-pill-cluster">
                            {c.dominantOutcome.toUpperCase()} · {fmtCompactUsd(c.netSmartUsdc)} net
                          </span>
                        </td>
                        <td data-label="Top-PnL Traders">
                          <div className="text-ink" style={{ fontSize: 12.5, fontWeight: 500 }}>
                            {c.smartTraderCount} top traders aligned
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
                            {c.traders.slice(0, 3).map((t) => (
                              <button
                                key={t.wallet}
                                type="button"
                                className="gl-btn-ghost mono"
                                style={{ padding: "2px 6px", fontSize: 11 }}
                                onClick={() => runAudit(`${c.conditionId} ${t.wallet}`)}
                                title={`Rank #${t.rank} · +${fmtCompactUsd(t.traderPnlUsd)} PnL`}
                              >
                                #{t.rank} {t.userName || t.walletShort} ({fmtCompactUsd(t.currentValueUsd)} @{" "}
                                {(t.avgPrice * 100).toFixed(0)}¢)
                              </button>
                            ))}
                          </div>
                        </td>
                        <td data-label="Avg Entry -> Now" className="num">
                          <span className="text-muted">{(c.avgEntryPrice * 100).toFixed(1)}¢</span>{" "}
                          &rarr; <span className="text-ink">{(c.curPrice * 100).toFixed(1)}¢</span>
                        </td>
                        <td data-label="Move" className="num">
                          <span
                            className={
                              c.priceMoveCents <= 2
                                ? "gl-pill gl-pill-win"
                                : c.priceMoveCents >= 10
                                ? "gl-pill"
                                : "text-muted"
                            }
                          >
                            {c.priceMoveCents >= 0 ? "+" : ""}
                            {c.priceMoveCents.toFixed(1)}¢
                          </span>
                        </td>
                        <td data-label="Audit" className="num">
                          <button
                            type="button"
                            className="gl-btn"
                            onClick={() =>
                              runAudit(
                                `${c.conditionId} ${c.traders[0]?.wallet || ""}`.trim()
                              )
                            }
                            disabled={auditLoading}
                          >
                            Inspect
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* =================================================================== */}
      {/* TAB 3: SUDDEN 24H VOLUME SPIKES & REPRICING                         */}
      {/* =================================================================== */}
      {activeTab === "spikes" && (
        <section aria-label="24-hour volume spikes">
          <p className="text-muted" style={{ margin: "0 0 14px", fontSize: 13 }}>
            Active Polymarket markets ranked by <strong>24h volume acceleration</strong> relative to
            their weekly baseline and liquidity, paired with 24h price change.
          </p>

          <div className="gl-section-block">
            <div tabIndex={0} role="region" aria-label="Volume spikes table" className="table-wrapper">
              <table className="gl-table gl-table-stack">
                <thead>
                  <tr>
                    <th scope="col">Market</th>
                    <th scope="col" className="num">
                      24h Volume
                    </th>
                    <th scope="col" className="num">
                      Spike Ratio
                    </th>
                    <th scope="col" className="num">
                      Yes Price (24h &Delta;)
                    </th>
                    <th scope="col" className="num">
                      Liquidity
                    </th>
                    <th scope="col" className="num">
                      Audit
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {screenerLoading ? (
                    <tr>
                      <td colSpan={6} className="text-muted" style={{ padding: 24 }}>
                        Scanning active Polymarket markets for abnormal 24h volume surges...
                      </td>
                    </tr>
                  ) : filteredSpikes.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="text-muted" style={{ padding: 24 }}>
                        No volume spikes matched this filter right now.
                      </td>
                    </tr>
                  ) : (
                    filteredSpikes.map((m) => (
                      <tr key={m.conditionId} className="gl-row-click">
                        <th scope="row" style={{ maxWidth: 380 }}>
                          <div style={{ fontWeight: 500, lineHeight: 1.35 }}>{m.title}</div>
                          <div className="mono text-muted" style={{ fontSize: 11, marginTop: 2 }}>
                            {m.category} · Total vol {fmtCompactUsd(m.volumeTotal)}
                          </div>
                        </th>
                        <td data-label="24h Volume" className="num text-ink">
                          {fmtUsd(m.volume24hr)}
                        </td>
                        <td data-label="Spike Ratio" className="num">
                          <span
                            className={
                              m.spikeRatio >= 3 ? "gl-pill gl-pill-cluster" : "gl-pill gl-pill-wire"
                            }
                          >
                            {m.spikeRatio.toFixed(1)}&times;
                          </span>
                        </td>
                        <td data-label="Yes Price (24h Δ)" className="num">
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
                            ({m.oneDayPriceChange >= 0 ? "+" : ""}
                            {(m.oneDayPriceChange * 100).toFixed(1)}¢)
                          </span>
                        </td>
                        <td data-label="Liquidity" className="num text-muted">
                          {fmtCompactUsd(m.liquidity)}
                        </td>
                        <td data-label="Audit" className="num">
                          <button
                            type="button"
                            className="gl-btn"
                            onClick={() => runAudit(m.conditionId)}
                            disabled={auditLoading}
                          >
                            Inspect
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* =================================================================== */}
      {/* TAB 4: DEEP FORENSIC AUDIT & X CARD INSPECTOR                       */}
      {/* =================================================================== */}
      {activeTab === "audit" && (
        <main className="gl-report" style={{ paddingTop: 6 }}>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              marginBottom: 18,
            }}
          >
            <button
              type="button"
              className="gl-btn"
              onClick={() => setActiveTab("sweeps")}
            >
              &larr; Back to Live Screener
            </button>

            <label className="gl-select-wrap">
              <span>PMIT Landmark Cases:</span>
              <select
                className="gl-select"
                value={replays.some((r) => r.id === dossier.id) ? dossier.id : ""}
                onChange={(e) => {
                  if (e.target.value) runAudit(e.target.value);
                }}
              >
                <option value="">Jump to a documented case...</option>
                {replays.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.shortLabel || r.caseId} — {fmtUsd(r.focal.directionalCostUsdc)} @{" "}
                    {(r.focal.vwapPrice * 100).toFixed(0)}¢
                  </option>
                ))}
              </select>
            </label>
          </div>

          {dossier.market.hygieneFlag !== "CLEAN" && (
            <div className="gl-hygiene-banner" role="status">
              <strong>Note:</strong> Sports, short-horizon crypto price markets, and weather/tweet
              trivia are high-variance luck markets.
            </div>
          )}

          {/* Market Title + Action Links */}
          <div className="gl-report-head">
            <div>
              <h2 className="gl-report-question">{dossier.market.question}</h2>
              <div className="gl-report-meta">
                <span className="mono">{fmtUsd(dossier.market.volumeUsdc)} volume</span>
                <span>&middot;</span>
                <span>
                  Wallet{" "}
                  <a
                    href={`https://polygonscan.com/address/${dossier.focal.wallet}`}
                    target="_blank"
                    rel="noreferrer"
                    className="mono"
                  >
                    {dossier.focal.walletShort}
                  </a>
                  {dossier.focal.pseudonym ? ` (${dossier.focal.pseudonym})` : ""}
                </span>
                {dossier.focal.knownPmitMatches && dossier.focal.knownPmitMatches.length > 0 && (
                  <span className="gl-pill gl-pill-cluster">
                    Previously flagged in {dossier.focal.knownPmitMatches[0].caseTitle}
                  </span>
                )}
              </div>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <a
                href={`https://polymarket.com/event/${dossier.market.eventSlug}`}
                target="_blank"
                rel="noreferrer"
                className="gl-btn"
              >
                View on Polymarket ↗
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
                {copiedLink ? "Link copied" : "Copy link"}
              </button>
              <button type="button" className="gl-btn-primary" onClick={() => setStudioOpen(true)}>
                Share X Card
              </button>
            </div>
          </div>

          {/* Compact Dropdown Switchers */}
          {((dossier.market.siblings && dossier.market.siblings.length > 1) ||
            (dossier.topBuyers && dossier.topBuyers.length > 1)) && (
            <div className="gl-switchers">
              {dossier.topBuyers && dossier.topBuyers.length > 1 && (
                <label className="gl-select-wrap">
                  <span>Inspect trader:</span>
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
                  <span>Contract in event:</span>
                  <select
                    className="gl-select"
                    value={dossier.market.conditionId}
                    onChange={(e) => runAudit(e.target.value)}
                  >
                    {dossier.market.siblings.map((s) => (
                      <option key={s.conditionId} value={s.conditionId}>
                        {s.question.slice(0, 56)}
                        {s.yesPrice !== null ? ` (${(s.yesPrice * 100).toFixed(0)}¢)` : ""}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          {/* Plain-English Verdict */}
          <section className="gl-verdict-box" data-tone={v.tone} aria-label="Forensic verdict">
            <div className="gl-verdict-kicker">{v.kicker}</div>
            <h3 className="gl-verdict-headline">{v.headline}</h3>
            <p className="gl-verdict-body">{v.explanation}</p>
          </section>

          {/* 3 Answer Cards */}
          <section className="gl-answers-grid" aria-label="Key forensic findings">
            <div className="gl-answer-card">
              <span className="gl-answer-q">Historical loss rate for similar bets</span>
              <span
                className={`gl-answer-big ${
                  dossier.verdict.empiricalNoiseFdrPct >= 75 ? "text-loss" : ""
                }`}
              >
                {dossier.verdict.empiricalNoiseFdrPct.toFixed(0)}% went to $0
              </span>
              <span className="gl-answer-explain">
                <strong>
                  {dossier.verdict.lookalikeLoserCount} of {dossier.verdict.matchedUnflaggedTotal}
                </strong>{" "}
                similar historical bets lost everything (market odds implied{" "}
                {impliedLossPct.toFixed(0)}%).
              </span>
            </div>

            <div className="gl-answer-card">
              <span className="gl-answer-q">Trader &amp; conviction</span>
              <span className="gl-answer-big">
                {fmtUsd(dossier.focal.directionalCostUsdc)} on {dossier.focal.outcomeLabel}
              </span>
              <span className="gl-answer-explain">
                Paid <span className="mono">{(dossier.focal.vwapPrice * 100).toFixed(1)}¢</span>{" "}
                &middot; {fmtAgeHuman(dossier.focal.accountAgeDays)} &middot;{" "}
                {dossier.focal.nPriorMarkets} prior markets
                {dossier.walletPortfolio?.lifetimeVolumeUsdc
                  ? ` (${Math.round(dossier.focal.focalShareOfLifetimeVolume * 100)}% of ${fmtUsd(
                      dossier.walletPortfolio.lifetimeVolumeUsdc
                    )} lifetime vol)`
                  : ""}
                .
              </span>
            </div>

            <div className="gl-answer-card">
              <span className="gl-answer-q">Linked wallets &amp; news timing</span>
              <span
                className={`gl-answer-big ${
                  dossier.graph.siblingCount > 0 ? "text-cluster" : ""
                }`}
              >
                {dossier.graph.siblingCount === 0
                  ? "0 linked wallets"
                  : `${dossier.graph.siblingCount} linked wallets`}
              </span>
              <span className="gl-answer-explain">
                {dossier.wireClock.status === "POST_WIRE" && dossier.wireClock.leadLagMinutes !== null
                  ? `Bought ${dossier.wireClock.leadLagMinutes}m after public news.`
                  : dossier.wireClock.status === "PRE_WIRE" && dossier.wireClock.leadLagMinutes !== null
                  ? `Bought ${fmtRelativeWire(dossier.wireClock.leadLagMinutes)}.`
                  : "No breaking news trigger inside 4h window."}
              </span>
            </div>
          </section>

          {/* Visual 1: Price, Trades & News Timeline */}
          <section className="gl-section-block" aria-label="Order-flow and news timeline">
            <div className="gl-panel-head">
              <div>
                <h3 className="gl-panel-title">1. Price, Trades &amp; News Clock</h3>
                <p className="gl-panel-desc">
                  Drag to scrub the timeline, or click any bubble to inspect that trader.
                </p>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                <button
                  type="button"
                  className="gl-btn-ghost"
                  data-active={focalOnlyTape}
                  onClick={() => setFocalOnlyTape((x) => !x)}
                >
                  {focalOnlyTape ? "Focal only" : "All traders"}
                </button>
                <button
                  type="button"
                  className="gl-btn-ghost"
                  data-active={soundOn}
                  onClick={toggleSound}
                >
                  Sound: {soundOn ? "On" : "Off"}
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
                <span className="text-ink">&bull;</span> This wallet
              </span>
              {dossier.graph.siblingCount > 0 && (
                <span>
                  <span className="text-cluster">&bull;</span> Linked wallets
                </span>
              )}
              <span>
                <span style={{ color: "var(--gl-faint)" }}>&bull;</span> Other market buyers
              </span>
              <span>
                <span className="text-wire">&#9478;</span> Public news timestamp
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
              <div className="gl-news-list" aria-label="Related public news headlines">
                <div style={{ fontSize: 11.5, color: "var(--gl-muted)", fontWeight: 500 }}>
                  Timestamped news around this trade:
                </div>
                {dossier.wireClock.headlines.slice(0, 3).map((h, i) => {
                  const delta =
                    focalFirstBuyMs > 0 ? Math.round((focalFirstBuyMs - h.ts) / 60_000) : null;
                  return (
                    <div key={i} style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      <span className="mono text-muted" style={{ fontSize: 11.5 }}>
                        {h.utc.slice(5, 16).replace("T", " ")} UTC
                      </span>
                      {delta !== null && (
                        <span
                          className={`mono ${delta > 0 ? "text-wire" : "text-cluster"}`}
                          style={{ fontSize: 11.5 }}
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
                      <span className="text-muted">&mdash; {h.source}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Visual 2 & 3 */}
          <div className="gl-two-col">
            <section className="gl-section-block" aria-label="Historical bet comparison">
              <div className="gl-panel-head">
                <div>
                  <h3 className="gl-panel-title">2. Where This Bet Sits Historically</h3>
                  <p className="gl-panel-desc">
                    Compared against 7,556 real historical bets (5,901 settled at $0).
                  </p>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  <button
                    type="button"
                    className="gl-btn-ghost"
                    data-active={botView}
                    onClick={() => setBotView((x) => !x)}
                  >
                    {botView ? "Show all 5,901 losers" : "Hide losers (bot view)"}
                  </button>
                  <button
                    type="button"
                    className="gl-btn-ghost"
                    data-active={axisMode === "usdc_vs_price"}
                    onClick={() => setAxisMode("usdc_vs_price")}
                  >
                    Size &times; Price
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

              <div className="gl-panel-legend">
                <span>
                  <span style={{ color: "var(--gl-faint)" }}>&#9632;</span> Settled $0 (5,901)
                </span>
                <span>
                  <span style={{ color: "var(--gl-muted)" }}>&#9675;</span> Placebos (176)
                </span>
                <span>
                  <span className="text-ink">&#9632;</span> Documented cases
                </span>
                <span>
                  <span className="text-cluster">+</span> This bet
                </span>
              </div>

              <DenominatorCloudCanvas
                dossier={dossier}
                cloud={cloud}
                axisMode={axisMode}
                botView={botView}
                highlightedTwinWallet={highlightedTwinWallet}
              />
            </section>

            <section className="gl-section-block" aria-label="Polygon wallet funding network">
              <div className="gl-panel-head">
                <div>
                  <h3 className="gl-panel-title">3. Polygon Funding Network</h3>
                  <p className="gl-panel-desc">
                    {dossier.graph.siblingCount > 0
                      ? `${dossier.graph.siblingCount} wallets share a funding path or relay cohort.`
                      : "No shared funding wallets found — isolated entry."}
                  </p>
                </div>
              </div>

              <div className="gl-panel-legend">
                <span>
                  <span className="text-ink">&#9678;</span> This wallet
                </span>
                <span>
                  <span className="text-muted">&#9671;</span> Exchange / Hub (capped)
                </span>
                <span>Click any node to copy or inspect</span>
              </div>

              <FundingConstellationCanvas
                dossier={dossier}
                highlightedWallet={highlightedWallet}
                onSelectWallet={(w) => runAudit(`${dossier.market.conditionId} ${w}`)}
              />
            </section>
          </div>

          {/* 5 Closest Historical Matches */}
          <section className="gl-section-block" aria-label="Closest historical bets">
            <div className="gl-panel-head">
              <div>
                <h3 className="gl-panel-title">
                  5 Most Similar Historical Bets ({losingTwins} of 5 went to $0)
                </h3>
                <p className="gl-panel-desc">
                  Hover any row to highlight it directly on the historical scatter chart above.
                </p>
              </div>
            </div>

            <div tabIndex={0} role="region" aria-label="Closest historical bets table" className="table-wrapper">
              <table className="gl-table gl-table-stack">
                <thead>
                  <tr>
                    <th scope="col">Historical Case</th>
                    <th scope="col">Category</th>
                    <th scope="col" className="num">
                      Bet Size &amp; Entry
                    </th>
                    <th scope="col" className="num">
                      Final Result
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
                          {tw.accountAgeDays !== null
                            ? ` · ${fmtAgeHuman(tw.accountAgeDays)}`
                            : ""}
                        </div>
                      </th>
                      <td data-label="Category" className="text-muted">
                        {humanRoleLabel(tw.role)}
                      </td>
                      <td data-label="Bet Size & Entry" className="num">
                        {fmtUsd(tw.buyUsdc)} @ {(tw.vwap * 100).toFixed(1)}¢
                      </td>
                      <td
                        data-label="Final Result"
                        className={`num ${tw.won ? "text-win" : "text-loss"}`}
                      >
                        {tw.won ? `Won +${fmtUsd(tw.pnlUsdc)}` : `Lost ${fmtUsd(tw.pnlUsdc)}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Collapsible Deep Forensics & PMIT v3 Methodology Drawer */}
          <details id="deep-forensics" className="gl-drawer">
            <summary>
              <span>Deep Forensics, Order-Flow Hygiene &amp; PMIT v3.0 Methodology</span>
              <span className="mono text-muted" style={{ fontSize: 11 }}>
                EXPAND +
              </span>
            </summary>
            <div className="gl-drawer-body">
              {dossier.market.flowMetrics && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  <span className="gl-pill">
                    Yes flow {fmtUsd(dossier.market.flowMetrics.yesBuyUsdc)} vs No{" "}
                    {fmtUsd(dossier.market.flowMetrics.noBuyUsdc)}
                  </span>
                  <span className="gl-pill">
                    Net imbalance {dossier.market.flowMetrics.netFlowImbalance >= 0 ? "+" : ""}
                    {Math.round(dossier.market.flowMetrics.netFlowImbalance * 100)}%
                  </span>
                  <span className="gl-pill">
                    Full-set arb stripped {fmtUsd(dossier.market.flowMetrics.fullSetStrippedUsdc)}
                  </span>
                  <span className="gl-pill">
                    Wash fills {dossier.market.flowMetrics.washSharePct.toFixed(1)}% (
                    {dossier.market.flowMetrics.washFlaggedFills})
                  </span>
                </div>
              )}
              <div style={{ fontSize: 13, color: "var(--gl-muted)", lineHeight: 1.65 }}>
                <strong>Calibrated on PMIT v3.0 (v4-ready):</strong> 72.7M fills, 5,901 lookalike
                losers, 11,690 matched controls, 1,450 Polygon funded wallets, 504 Wayback Machine
                news anchors. Sourced-cutoff validation shows supervised ML models (0.647&ndash;0.680
                AUC) underperform the market baseline (0.735 AUC), so Glass surfaces live smart-money
                PnL, order-flow sweeps, and empirical base rates instead of fake AI scores.
              </div>
            </div>
          </details>
        </main>
      )}

      <footer className="gl-footer">
        <div>
          Live Polymarket data + PMIT v3.0 empirical benchmarks &mdash; statistical screening only,
          not financial advice or accusation.
        </div>
        <div className="mono">Shortcuts: [/] search &middot; [R] refresh &middot; [E] export X card</div>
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
