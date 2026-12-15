"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  apiUrl,
  dataUrl,
  permalinkUrl,
  PUBLIC_ORIGIN,
  withBasePath,
} from "@/lib/config";
import { tapeSound } from "@/lib/sound";
import type { AuditDossier, PmitCloudData, RadarEntry, RegimeClass } from "@/lib/types";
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

type FeedTab = "live" | "cases";

function fmtUsd(v: number): string {
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
  return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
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
  if (role === "control_same_side") return "Regular trader (same side)";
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
      kicker: verdict.isClearedCase
        ? "Resolved case · Cleared false alarm"
        : "Resolved case · Settled at $0",
      headline: `Lost ${sizeStr} — settled at $0`,
      explanation: `Wallet ${focal.walletShort} (${ageStr}, ${focal.nPriorMarkets} prior markets) bet ${sizeStr} on ${focal.outcomeLabel} at ${cents} and lost everything. In historical data, ${lossPct} of similar bets (${verdict.lookalikeLoserCount} of ${verdict.matchedUnflaggedTotal}) also went to $0.`,
    };
  }

  const regime: RegimeClass = verdict.regime;

  if (regime === "COORDINATED PRE-WIRE CLUSTER") {
    return {
      tone: "cluster",
      kicker: market.resolved ? "Resolved case · Coordinated cluster" : "High signal · Coordinated cluster",
      headline: `Coordinated pre-news cluster (${graph.siblingCount} linked wallets)`,
      explanation: `${focal.walletShort} bet ${sizeStr} on ${focal.outcomeLabel} at ${cents} alongside ${graph.siblingCount} other wallets linked on Polygon ${
        wireClock.leadLagMinutes !== null && wireClock.leadLagMinutes < 0
          ? fmtRelativeWire(wireClock.leadLagMinutes)
          : "before public reporting"
      }. Multi-wallet funding overlap is far rarer than solo fresh-wallet bets.${
        market.resolved && focal.wonPost
          ? ` This position later settled at $1 (+${fmtUsd(focal.pnlUsdcPost ?? 0)}).`
          : ""
      }`,
    };
  }

  if (regime === "POST-WIRE SPEED FLOW") {
    return {
      tone: "wire",
      kicker: "News-driven trade · Not pre-public",
      headline: `Traded ${wireClock.leadLagMinutes ?? 0} minutes after public news broke`,
      explanation: `Public headlines matching this market were already live before ${focal.walletShort} bought ${sizeStr} on ${focal.outcomeLabel} at ${cents}. This pattern matches fast news-reaction trading, not advance information.`,
    };
  }

  if (regime === "FAVORITE CARRY — MARKET-IMPLIED ODDS") {
    const yieldPct = ((1 / Math.max(0.01, focal.vwapPrice) - 1) * 100).toFixed(1);
    return {
      tone: "neutral",
      kicker: "Consensus favorite · Low-edge carry",
      headline: `Heavy favorite bet (${cents} for ${yieldPct}% max upside)`,
      explanation: `${focal.walletShort} (${ageStr}, ${focal.nPriorMarkets} prior markets) bought a consensus favorite with 0 linked wallets. High win rates on 80¢+ contracts simply reflect the market odds, not inside information.`,
    };
  }

  if (regime === "EXTREME SOLO TAIL — UNCLUSTERED") {
    return {
      tone: "neutral",
      kicker: market.resolved ? "Resolved case · Large solo bet" : "Unusual size · Solo wallet",
      headline: `Unusually large solo bet — no linked wallets found`,
      explanation: `${focal.walletShort} (${ageStr}, ${focal.nPriorMarkets} prior markets) committed ${sizeStr} on ${focal.outcomeLabel} at ${cents} with 0 linked Polygon wallets. Even at this size, ${lossPct} of matched historical bets (${verdict.lookalikeLoserCount} of ${verdict.matchedUnflaggedTotal}) settled at $0.${
        market.resolved && focal.wonPost
          ? ` This specific position won +${fmtUsd(focal.pnlUsdcPost ?? 0)}.`
          : ""
      }`,
    };
  }

  return {
    tone: "neutral",
    kicker: "Ordinary order flow · High false-alarm rate",
    headline: `Looks like ordinary noise, not an insider`,
    explanation: `${focal.walletShort} (${ageStr}, ${focal.nPriorMarkets} prior markets) bet ${sizeStr} on ${focal.outcomeLabel} at ${cents} with 0 linked wallets. Historically, ${lossPct} of similar bets (${verdict.lookalikeLoserCount} of ${verdict.matchedUnflaggedTotal}) settled at $0.`,
  };
}

function shortFeedBadge(entry: {
  regime: string;
  fdr: number;
  resolved?: boolean;
  won?: boolean | null;
  siblings?: number;
}): { text: string; cls: string } {
  if (entry.regime === "COORDINATED PRE-WIRE CLUSTER") {
    return {
      text: `Cluster · ${entry.siblings ?? 0} linked`,
      cls: "text-cluster",
    };
  }
  if (entry.resolved && entry.won === false) {
    return { text: "Settled $0", cls: "text-loss" };
  }
  if (entry.resolved && entry.won === true) {
    return { text: "Settled $1", cls: "text-win" };
  }
  if (entry.regime === "POST-WIRE SPEED FLOW") {
    return { text: "After news", cls: "text-wire" };
  }
  return { text: `${Math.round(entry.fdr)}% lose`, cls: "text-muted" };
}

export function GlassApp({ initialDossier, initialReplays, isPermalinkView }: Props) {
  const [dossier, setDossier] = useState<AuditDossier>(initialDossier);
  const [replays] = useState<AuditDossier[]>(initialReplays);
  const [cloud, setCloud] = useState<PmitCloudData | null>(null);
  const [feedTab, setFeedTab] = useState<FeedTab>("live");
  const [liveAnomalies, setLiveAnomalies] = useState<RadarEntry[]>([]);
  const [radarLoading, setRadarLoading] = useState(true);

  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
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
  const reportRef = useRef<HTMLElement>(null);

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

  // Load 7,556-point historical cloud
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

  // Load live Polymarket markets WITHOUT teleporting the active dossier out from under the user
  useEffect(() => {
    let active = true;
    fetch(apiUrl("/radar"))
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            liveNetworkReachable?: boolean;
            anomalies?: RadarEntry[];
          } | null
        ) => {
          if (!active) return;
          setRadarLoading(false);
          const list = data?.anomalies || [];
          const hasLive = Boolean(data?.liveNetworkReachable && list.length > 0);
          setLiveAnomalies(list);
          if (!hasLive) setFeedTab("cases");
        }
      )
      .catch(() => {
        if (active) {
          setRadarLoading(false);
          setFeedTab("cases");
        }
      });
    return () => {
      active = false;
    };
  }, [isPermalinkView]);

  // Debounced search autocomplete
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

  const runAudit = useCallback(
    async (raw: string, scrollToReport = false) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      const localReplay = replays.find((r) => r.id === trimmed || r.caseId === trimmed);
      if (localReplay) {
        setDossier(localReplay);
        setScrub01(1);
        setPlaying(false);
        setErrorMsg(null);
        setHighlightedWallet(null);
        setHighlightedTwinWallet(null);
        setSearchResults([]);
        syncUrlToDossier(localReplay.id);
        if (scrollToReport) {
          reportRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        return;
      }

      setLoading(true);
      setErrorMsg(null);
      setSearchResults([]);
      try {
        const res = await fetch(apiUrl(`/audit?q=${encodeURIComponent(trimmed)}`));
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json.error || `Could not audit this market (${res.status})`);
        }
        const nextDossier = json as AuditDossier;
        setDossier(nextDossier);
        setScrub01(1);
        setPlaying(false);
        setHighlightedWallet(null);
        setHighlightedTwinWallet(null);
        syncUrlToDossier(nextDossier.id);
        if (scrollToReport) {
          reportRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Could not load this market or wallet.");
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

  // Keyboard shortcuts: / focuses search, E opens Export Studio, Space plays tape, M toggles sound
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
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        toggleSound();
      } else if (e.key === " ") {
        e.preventDefault();
        setPlaying((p) => {
          if (!p && scrub01 >= 0.99) setScrub01(0);
          return !p;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [studioOpen, toggleSound, scrub01]);

  const v = humanVerdict(dossier);
  const impliedLossPct =
    dossier.verdict.impliedLossRatePct ??
    Math.round((1 - Math.max(0.001, Math.min(0.999, dossier.focal.vwapPrice))) * 1000) / 10;
  const losingTwins = dossier.verdict.nearestTwins.filter((t) => !t.won).length;
  const focalFirstBuyMs = Date.parse(dossier.focal.firstBuyUtc) || 0;

  const walletArchetype =
    dossier.focal.accountAgeDays <= 7 && dossier.focal.nPriorMarkets <= 2
      ? "Fresh burner account"
      : dossier.focal.nPriorMarkets <= 3
      ? "Low-history account"
      : "Experienced account";

  const wireSummary =
    dossier.wireClock.status === "POST_WIRE" && dossier.wireClock.leadLagMinutes !== null
      ? `Bought ${dossier.wireClock.leadLagMinutes}m after public news`
      : dossier.wireClock.status === "PRE_WIRE" && dossier.wireClock.leadLagMinutes !== null
      ? `Bought ${fmtRelativeWire(dossier.wireClock.leadLagMinutes)}`
      : dossier.wireClock.status === "BACKGROUND_CONTEXT"
      ? "Ongoing background news (no breaking spike)"
      : "No matching breaking news found";

  return (
    <div className="gl-shell">
      {/* Minimal Editorial Top Bar */}
      <header className="gl-topbar">
        <div className="gl-topbar-left">
          <a href={PUBLIC_ORIGIN} className="text-muted" style={{ fontSize: 13 }}>
            &larr; iyildiz.me
          </a>
          <span className="gl-divider-v" aria-hidden="true" />
          <span className="gl-brand">GLASS</span>
        </div>
        <div className="gl-topbar-right">
          <a href="#deep-forensics" className="text-muted" style={{ fontSize: 13 }}>
            Methodology
          </a>
          <button
            type="button"
            className="gl-btn-primary"
            onClick={() => setStudioOpen(true)}
          >
            Export X Card
          </button>
        </div>
      </header>

      {/* Clear Human Hero + Universal Search */}
      <section className="gl-hero" aria-label="Check a Polymarket bet or wallet">
        <h1 className="gl-hero-title">
          Check whether a big Polymarket bet looks like an insider &mdash; or just noise.
        </h1>
        <p className="gl-hero-sub">
          Paste any Polymarket link, a <span className="mono">0x</span> wallet, or search a topic.
          Glass checks how often similar bets went to $0 across 72.7M historical fills, traces
          Polygon funding links, and checks whether public news had already broken.
        </p>

        <div className="gl-search-wrap">
          <form
            className="gl-search-box"
            onSubmit={(e) => {
              e.preventDefault();
              if (searchResults.length > 0 && !query.startsWith("http") && !query.startsWith("0x")) {
                const top = searchResults[0];
                setQuery("");
                setSearchResults([]);
                runAudit(top.query, true);
              } else {
                runAudit(query, true);
              }
            }}
          >
            {loading && <div className="gl-prism-sweep" aria-hidden="true" />}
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
                  setTimeout(() => runAudit(pasted, true), 30);
                }
              }}
              placeholder='Paste a Polymarket URL, 0x wallet, or search ("Fed", "Iran", "Anthropic")...'
              aria-label="Search a Polymarket topic or paste a Polymarket URL or 0x wallet"
            />
            <button type="submit" className="gl-btn-primary" disabled={loading || !query.trim()}>
              {loading ? "Checking..." : "Analyze"}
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
                    runAudit(item.query, true);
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

        {/* Clean 2-Tab Market Picker */}
        <div className="gl-feed-bar">
          <div className="gl-feed-tabs">
            <div className="gl-tabs-group" role="tablist" aria-label="Browse markets">
              <button
                type="button"
                role="tab"
                className="gl-tab-btn"
                aria-selected={feedTab === "live"}
                onClick={() => setFeedTab("live")}
              >
                Live on Polymarket {liveAnomalies.length > 0 ? `(${liveAnomalies.length})` : ""}
              </button>
              <button
                type="button"
                role="tab"
                className="gl-tab-btn"
                aria-selected={feedTab === "cases"}
                onClick={() => setFeedTab("cases")}
              >
                Landmark Case Studies ({replays.length})
              </button>
            </div>
            <span className="text-muted" style={{ fontSize: 12 }}>
              Click any card to inspect the full forensic report
            </span>
          </div>

          <div className="gl-feed-grid">
            {feedTab === "live" ? (
              radarLoading ? (
                <div className="gl-feed-card" style={{ gridColumn: "1 / -1" }}>
                  <span className="text-muted" style={{ fontSize: 13 }}>
                    Scanning live non-sports Polymarket markets...
                  </span>
                </div>
              ) : liveAnomalies.length === 0 ? (
                <div className="gl-feed-card" style={{ gridColumn: "1 / -1" }}>
                  <span className="text-muted" style={{ fontSize: 13 }}>
                    No live markets matched right now. Switch to Landmark Case Studies or search any
                    market above.
                  </span>
                </div>
              ) : (
                liveAnomalies.slice(0, 6).map((item) => {
                  const badge = shortFeedBadge({
                    regime: item.regime,
                    fdr: item.empiricalNoiseFdrPct,
                    resolved: item.resolved,
                    won: item.wonPost,
                    siblings: item.siblingCount,
                  });
                  const isReplay = item.id.startsWith("pmit-");
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="gl-feed-card"
                      data-active={dossier.id === item.id}
                      onClick={() =>
                        runAudit(isReplay ? item.id : `${item.conditionId} ${item.wallet}`, true)
                      }
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 8,
                          fontSize: 11.5,
                        }}
                      >
                        <span className={`mono ${badge.cls}`}>{badge.text}</span>
                        <span className="mono text-muted">
                          {fmtUsd(item.directionalCostUsdc)} @ {(item.vwapPrice * 100).toFixed(0)}¢
                        </span>
                      </div>
                      <div
                        className="text-ink"
                        style={{
                          fontSize: 13,
                          fontWeight: 500,
                          lineHeight: 1.35,
                          display: "-webkit-box",
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                        }}
                      >
                        {item.question}
                      </div>
                    </button>
                  );
                })
              )
            ) : (
              replays.map((r) => {
                const badge = shortFeedBadge({
                  regime: r.verdict.regime,
                  fdr: r.verdict.empiricalNoiseFdrPct,
                  resolved: r.market.resolved,
                  won: r.focal.wonPost,
                  siblings: r.graph.siblingCount,
                });
                return (
                  <button
                    key={r.id}
                    type="button"
                    className="gl-feed-card"
                    data-active={dossier.id === r.id}
                    onClick={() => runAudit(r.id, true)}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: 8,
                        fontSize: 11.5,
                      }}
                    >
                      <span className={`mono ${badge.cls}`}>{badge.text}</span>
                      <span className="mono text-muted">
                        {fmtUsd(r.focal.directionalCostUsdc)} @ {(r.focal.vwapPrice * 100).toFixed(0)}¢
                      </span>
                    </div>
                    <div
                      className="text-ink"
                      style={{
                        fontSize: 13,
                        fontWeight: 500,
                        lineHeight: 1.35,
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                      }}
                    >
                      {r.shortLabel ? `${r.shortLabel}: ` : ""}
                      {r.market.question}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </section>

      {/* Active Forensic Report */}
      <main ref={reportRef} className="gl-report">
        {dossier.market.hygieneFlag !== "CLEAN" && (
          <div className="gl-hygiene-banner" role="status">
            <strong>Heads up:</strong> Sports, short-horizon crypto price markets, and weather/tweet
            trivia are high-variance luck markets. Treat any apparent &ldquo;insider&rdquo; signal
            here with extra skepticism.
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

        {/* Clean Dropdown Switchers (Only shown when multiple contracts or buyers exist) */}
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

        {/* Plain-English Verdict Banner */}
        <section className="gl-verdict-box" data-tone={v.tone} aria-label="Forensic verdict">
          <div className="gl-verdict-kicker">{v.kicker}</div>
          <h3 className="gl-verdict-headline">{v.headline}</h3>
          <p className="gl-verdict-body">{v.explanation}</p>
        </section>

        {/* 3 Plain-English Answer Cards */}
        <section className="gl-answers-grid" aria-label="Key findings">
          <div className="gl-answer-card">
            <span className="gl-answer-q">How often did similar bets go to $0?</span>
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
              comparable historical bets lost everything (market odds implied{" "}
              {impliedLossPct.toFixed(0)}%).
            </span>
          </div>

          <div className="gl-answer-card">
            <span className="gl-answer-q">Who is this wallet?</span>
            <span className="gl-answer-big">
              {fmtUsd(dossier.focal.directionalCostUsdc)} on {dossier.focal.outcomeLabel}
            </span>
            <span className="gl-answer-explain">
              <strong>{walletArchetype}</strong> &middot; paid{" "}
              <span className="mono">{(dossier.focal.vwapPrice * 100).toFixed(1)}¢</span> &middot;{" "}
              {fmtAgeHuman(dossier.focal.accountAgeDays)} &middot; {dossier.focal.nPriorMarkets}{" "}
              prior markets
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
              {dossier.graph.siblingCount === 0
                ? "Isolated solo trader on Polygon."
                : "Shared Polygon funding or synchronized Relay cohort."}{" "}
              <strong>{wireSummary}.</strong>
            </span>
          </div>
        </section>

        {/* Visual 1: Price, Trades & News Timeline */}
        <section className="gl-section-block" aria-label="Order-flow and news timeline">
          <div className="gl-panel-head">
            <div>
              <h3 className="gl-panel-title">1. Price, Trades &amp; News Clock</h3>
              <p className="gl-panel-desc">
                Shows when this wallet bought relative to the contract price and public news. Drag
                to scrub, or click any bubble to inspect that trader.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              <button
                type="button"
                className="gl-btn-ghost"
                data-active={focalOnlyTape}
                onClick={() => setFocalOnlyTape((x) => !x)}
              >
                {focalOnlyTape ? "Showing focal only" : "All traders"}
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

        {/* Visual 2 & 3: Historical Comparison + Polygon Funding Network */}
        <div className="gl-two-col">
          <section className="gl-section-block" aria-label="Historical bet comparison">
            <div className="gl-panel-head">
              <div>
                <h3 className="gl-panel-title">2. Where This Bet Sits Historically</h3>
                <p className="gl-panel-desc">
                  Compared against 7,556 real Polymarket bets &mdash; 5,901 of which settled at $0.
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
                <span style={{ color: "var(--gl-muted)" }}>&#9675;</span> Lucky placebos (176)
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
                    ? `${dossier.graph.siblingCount} co-directional wallets share a funding path or synchronized relay window.`
                    : "No shared funding wallets found — this trader entered independently."}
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
              {dossier.graph.siblingCount > 0 && (
                <span>
                  <span className="text-cluster">&bull;</span> Linked wallet
                </span>
              )}
              <span>Click any node to copy or inspect</span>
            </div>

            <FundingConstellationCanvas
              dossier={dossier}
              highlightedWallet={highlightedWallet}
              onSelectWallet={(w) => runAudit(`${dossier.market.conditionId} ${w}`)}
            />
          </section>
        </div>

        {/* Closest Historical Matches (Human-readable, hover highlights on Chart 2) */}
        <section className="gl-section-block" aria-label="Closest historical bets">
          <div className="gl-panel-head">
            <div>
              <h3 className="gl-panel-title">
                5 Most Similar Historical Bets ({losingTwins} of 5 went to $0)
              </h3>
              <p className="gl-panel-desc">
                Real historical trades matched by bet size, entry price, account age, and trading
                history. Hover any row to highlight it on the chart above.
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
                    onClick={() =>
                      setHighlightedTwinWallet((prev) => (prev === tw.wallet ? null : tw.wallet))
                    }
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

        {/* Collapsible Deep Forensics & PMIT v3 Methodology Drawer (Zero clutter for first-time users!) */}
        <details id="deep-forensics" className="gl-drawer">
          <summary>
            <span>Deep Forensics, Order-Flow Hygiene &amp; PMIT v3.0 Methodology</span>
            <span className="mono text-muted" style={{ fontSize: 11 }}>
              EXPAND +
            </span>
          </summary>

          <div className="gl-drawer-body">
            {/* Order-Flow & Wash Hygiene */}
            {dossier.market.flowMetrics && (
              <div>
                <div style={{ fontSize: 13, fontWeight: 500, color: "var(--gl-ink)", marginBottom: 8 }}>
                  Market Order-Flow &amp; Wash-Trade Hygiene
                </div>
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
                    {dossier.market.flowMetrics.uniqueBuyers} net directional buyers
                  </span>
                  <span className="gl-pill">
                    Full-set arbitrage stripped {fmtUsd(dossier.market.flowMetrics.fullSetStrippedUsdc)}
                  </span>
                  <span className="gl-pill">
                    Wash / rapid round-trip fills {dossier.market.flowMetrics.washSharePct.toFixed(1)}% (
                    {dossier.market.flowMetrics.washFlaggedFills})
                  </span>
                </div>
              </div>
            )}

            {/* Clean Wallet Feature Summary (zero empty '--' columns) */}
            <div className="table-wrapper">
              <table className="gl-table gl-table-stack">
                <thead>
                  <tr>
                    <th scope="col">Forensic Signal</th>
                    <th scope="col" className="num">
                      This Wallet
                    </th>
                    <th scope="col" className="num">
                      PMIT Documented Cases Median
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Net directional cost (full-set arb stripped)</th>
                    <td data-label="This Wallet" className="num text-ink">
                      {fmtUsd(dossier.focal.directionalCostUsdc)}
                    </td>
                    <td data-label="PMIT Median" className="num">
                      {fmtUsd(dossier.benchmarks.pmitAllegedCaseWeightedMedianUsdc)}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Account age at first buy</th>
                    <td data-label="This Wallet" className="num text-ink">
                      {dossier.focal.accountAgeDays.toFixed(1)} days
                    </td>
                    <td data-label="PMIT Median" className="num">
                      {dossier.benchmarks.pmitAllegedCaseWeightedMedianAgeDays.toFixed(1)} days
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Prior markets &amp; historical win rate</th>
                    <td data-label="This Wallet" className="num text-ink">
                      {dossier.focal.nPriorMarkets} markets (
                      {dossier.focal.priorWinRateExclMarket === null
                        ? "no resolved history"
                        : `${Math.round(dossier.focal.priorWinRateExclMarket * 100)}% win rate`}
                      )
                    </td>
                    <td data-label="PMIT Median" className="num">
                      Unimputed when 0 prior markets
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Aggressive taker fills / averaged up &ge;1.5&times;</th>
                    <td data-label="This Wallet" className="num text-ink">
                      {Math.round(dossier.focal.takerShare * 100)}% taker &middot;{" "}
                      {dossier.focal.signalRebuy15x ? "Averaged up ≥1.5×" : "No rebuy spike"}
                    </td>
                    <td data-label="PMIT Median" className="num">
                      Lookalike loser median: {fmtUsd(dossier.benchmarks.pmitLookalikeLoserMedianUsdc)}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Copy-trading shockwave (60 min after entry)</th>
                    <td data-label="This Wallet" className="num text-ink">
                      {dossier.focal.nFollowerWallets60m} followers (
                      {fmtUsd(dossier.focal.followerBuyUsdc60m)})
                    </td>
                    <td data-label="PMIT Median" className="num">
                      Placebo luck matches: {dossier.verdict.placeboLuckMatches}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* PMIT v3 Methodology Note */}
            <div style={{ fontSize: 13, color: "var(--gl-muted)", lineHeight: 1.65 }}>
              <strong>Why Glass does not output a fake &ldquo;AI Insider Score&rdquo;:</strong> In
              PMIT v3.0&rsquo;s clean sourced-cutoff validation (58 held-out markets, 6 hours
              pre-news, locked holdout untouched), supervised ML classifiers scored{" "}
              <span className="mono text-ink">0.647&ndash;0.680 AUC</span> &mdash; worse than the
              raw market price baseline (<span className="mono text-ink">0.735 AUC</span>). Instead
              of opaque scores, Glass surfaces the real empirical denominator (72.7M fills, 5,901
              lookalike losers, 11,690 matched controls, 1,450 Polygon funded wallets, 504 Wayback
              Machine news anchors &mdash; PMIT v4 schema ready).
            </div>
          </div>
        </details>
      </main>

      <footer className="gl-footer">
        <div>
          Empirical statistical benchmark only &mdash; never an accusation of wrongdoing or personal
          identification.
        </div>
        <div className="mono">
          Shortcuts: [/] search &middot; [Space] replay &middot; [E] export card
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
