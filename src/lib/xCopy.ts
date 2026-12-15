import { permalinkUrl } from "./config";
import type { AuditDossier } from "./types";

export interface XCopyBundle {
  replySniper: string;
  dailyFlagshipMain: string;
  selfReplyPermalink: string;
}

function fmtCompactUsd(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `$${(abs / 1_000).toFixed(1)}k`;
  return `$${Math.round(abs).toLocaleString("en-US")}`;
}

function fmtShortQuestion(q: string, maxLen = 74): string {
  const clean = q.replace(/\s+/g, " ").trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1).trimEnd()}...`;
}

/**
 * Generates algorithm-engineered, dry quant X copy with STRICT governance:
 * - Zero emojis
 * - Zero URLs in main post (preserves native-video dwell & avoids $0.20 URL post fee)
 * - Zero defamatory accusations or personal names
 */
export function generateXCopy(dossier: AuditDossier): XCopyBundle {
  const { focal, verdict, graph, market, wireClock } = dossier;
  const sizeStr = fmtCompactUsd(focal.directionalCostUsdc);
  const vwapStr = `${(focal.vwapPrice * 100).toFixed(1)}c`;
  const losingTwins = verdict.nearestTwins.filter((t) => !t.won).length;
  const totalTwins = Math.max(1, verdict.nearestTwins.length);

  const fundingLine =
    graph.siblingCount > 0
      ? `${graph.siblingCount} synchronized Polygon sibling buyer${graph.siblingCount === 1 ? "" : "s"} (${graph.directFunderOverlap ? "shared non-hub EOA funder" : "synchronized relay cohort"})`
      : `isolated funding path (${graph.cappedHubs} capped hub${graph.cappedHubs === 1 ? "" : "s"}), 0 synchronized sibling buyers`;

  const wireLine =
    wireClock.status === "POST_WIRE" && wireClock.leadLagMinutes !== null
      ? `entry occurred ${wireClock.leadLagMinutes}m AFTER timestamped public wire coverage`
      : wireClock.status === "PRE_WIRE" && wireClock.leadLagMinutes !== null
      ? `entry preceded wire anchor by ${Math.abs(wireClock.leadLagMinutes)}m`
      : `no prior timestamped public wire match inside 6h window`;

  // Tab 1: Reply Sniper (dry, clinical, zero-link, zero-emoji)
  const replySniper = [
    `Ran ${focal.walletShort} (${sizeStr} ${focal.outcomeLabel} at ${vwapStr}) through Glass against 72.7M historical fills in PMIT:`,
    ``,
    `-- Matched base rate: ${verdict.lookalikeLoserCount} of ${verdict.matchedUnflaggedTotal} unflagged wallets made a bet this extreme and settled at $0 (${verdict.empiricalNoiseFdrPct.toFixed(1)}% noise base rate)`,
    `-- Funding graph: ${fundingLine}`,
    `-- Wire clock: ${wireLine}`,
    `-- Closest PMIT twins: ${losingTwins}/${totalTwins} settled at $0`,
  ].join("\n");

  // Tab 2: Daily Flagship Main Post (STRICTLY ZERO URLs in body!)
  let flagshipHook = "";
  let flagshipQuestion = "";

  if (market.resolved && focal.wonPost === false) {
    flagshipHook = `Post-mortem receipt on "${fmtShortQuestion(market.question)}": ${focal.walletShort} swept ${sizeStr} ${focal.outcomeLabel} at ${vwapStr} and settled at $0 (-${sizeStr}).`;
    flagshipQuestion = `Numerator-only fresh-wallet bots never post the graveyard. How many viral whale alerts from last week actually survived settlement?`;
  } else if (verdict.regime === "COORDINATED PRE-WIRE CLUSTER") {
    flagshipHook = `Coordinated pre-wire flow detected on "${fmtShortQuestion(market.question)}": ${focal.walletShort} (${sizeStr} ${focal.outcomeLabel} at ${vwapStr}) plus ${graph.siblingCount} linked Polygon sibling buyers.`;
    flagshipQuestion = `Does multi-wallet funding topology separate informed order flow from solo-whale noise better than account age alone?`;
  } else if (verdict.regime === "POST-WIRE SPEED FLOW") {
    flagshipHook = `Speed flow, not clairvoyance: ${focal.walletShort} swept ${sizeStr} ${focal.outcomeLabel} at ${vwapStr} on "${fmtShortQuestion(market.question)}" ${wireClock.leadLagMinutes ?? 0}m after public headlines hit the wire.`;
    flagshipQuestion = `In PMIT, 13 of 40 public claim contradictions were simple wire-clock misreads. How fast does Polymarket reprice breaking headlines now?`;
  } else if (verdict.regime === "FAVORITE CARRY — MARKET-IMPLIED ODDS") {
    flagshipHook = `Carry trade, not clairvoyance: ${focal.walletShort} bought ${sizeStr} ${focal.outcomeLabel} at ${vwapStr} on "${fmtShortQuestion(market.question)}" (${((1 / Math.max(0.01, focal.vwapPrice) - 1) * 100).toFixed(1)}% max gross yield).`;
    flagshipQuestion = `Why do alert bots treat 85c+ consensus carry bets the same as asymmetric 10c pre-wire sweeps?`;
  } else {
    flagshipHook = `Fresh-wallet tape check on "${fmtShortQuestion(market.question)}": ${focal.walletShort} committed ${sizeStr} ${focal.outcomeLabel} at ${vwapStr} (${focal.nPriorMarkets} prior markets).`;
    flagshipQuestion = `When ${verdict.empiricalNoiseFdrPct.toFixed(1)}% of matched fresh-wallet lookalikes in PMIT settled at $0, is solo-wallet sizing signal or denominator blindness?`;
  }

  const dailyFlagshipMain = [
    flagshipHook,
    ``,
    `Empirical audit against PMIT v3.0 (72.7M fills / 1,450 Polygon funded wallets / 5,901 lookalike losers):`,
    `-- Regime: ${verdict.regime}`,
    `-- Matched noise base rate: ${verdict.empiricalNoiseFdrPct.toFixed(1)}% (${verdict.lookalikeLoserCount}/${verdict.matchedUnflaggedTotal} -> $0)`,
    `-- Polygon topology: ${fundingLine}`,
    `-- Nearest historical PMIT twins: ${losingTwins}/${totalTwins} settled at $0`,
    ``,
    flagshipQuestion,
  ].join("\n");

  // Tab 3: Self-Reply #2 with iyildiz.me/glass deep permalink
  const selfReplyPermalink = `Interactive tape, Polygon funding graph, and PMIT twin breakdown on Glass: ${permalinkUrl(dossier.id)}`;

  return {
    replySniper,
    dailyFlagshipMain,
    selfReplyPermalink,
  };
}
