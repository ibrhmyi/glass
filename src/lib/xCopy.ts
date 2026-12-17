import { permalinkUrl } from "./config";
import type { AuditDossier } from "./types";

export interface XCopyBundle {
  replySniper: string;
  replySniper280: string;
  dailyFlagshipMain: string;
  dailyFlagship280: string;
  selfReplyPermalink: string;
}

function fmtCompactUsd(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `$${(abs / 1_000).toFixed(1)}k`;
  return `$${Math.round(abs).toLocaleString("en-US")}`;
}

const EMOJI_RE = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;
const URL_RE = /\bhttps?:\/\/\S+/gi;
const DOMAIN_DOT_RE =
  /\b([a-z0-9][a-z0-9-]*)\.(com|net|org|io|ai|me|co|xyz|gg|app|dev|news|us|uk|tv|fm|so|sh|markets|finance|link|ly)\b/gi;

/**
 * Makes third-party text (market questions, outcome labels) safe for a zero-URL,
 * zero-emoji post: drops emojis and links, and defangs bare domains ("x.ai" ->
 * "x[.]ai") so X does not auto-link them.
 */
export function sanitizeForPost(text: string): string {
  return text
    .replace(URL_RE, "")
    .replace(/\bwww\./gi, "")
    .replace(DOMAIN_DOT_RE, "$1[.]$2")
    .replace(EMOJI_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

function fmtShortQuestion(q: string, maxLen = 68): string {
  const clean = sanitizeForPost(q);
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1).trimEnd()}...`;
}

/**
 * X's weighted character count (twitter-text v3 config): code points in the
 * Latin/General-Punctuation ranges weigh 1, everything else (CJK, emoji, etc.) 2.
 */
export function xWeightedLength(text: string): number {
  let n = 0;
  for (const ch of text) n += charWeight(ch.codePointAt(0) ?? 0);
  return n;
}

/** Length as X counts a post: weighted characters, with every http(s) URL counted as 23 (t.co). */
export function xPostLength(text: string): number {
  let urls = 0;
  const stripped = text.replace(/https?:\/\/\S+/gi, () => {
    urls++;
    return "";
  });
  return xWeightedLength(stripped) + urls * 23;
}

function charWeight(cp: number): number {
  if (
    cp <= 4351 ||
    (cp >= 8192 && cp <= 8205) ||
    (cp >= 8208 && cp <= 8223) ||
    (cp >= 8242 && cp <= 8247)
  ) {
    return 1;
  }
  return 2;
}

/** Truncates on code-point boundaries so the weighted length stays <= 280. */
export function clamp280(text: string): string {
  if (xWeightedLength(text) <= 278) return text;
  let out = "";
  let used = 0;
  for (const ch of text) {
    const w = charWeight(ch.codePointAt(0) ?? 0);
    if (used + w > 275) break;
    out += ch;
    used += w;
  }
  return out.trimEnd() + "...";
}

/**
 * Generates algorithm-engineered, dry quant X copy with STRICT governance:
 * - Zero emojis
 * - Zero URLs in main post (preserves native-video dwell & avoids $0.20 URL post fee)
 * - Zero defamatory accusations or personal names
 * - Provides BOTH strict <= 280-char (standard free X accounts) AND long-form (X Premium) variants
 */
export function generateXCopy(dossier: AuditDossier): XCopyBundle {
  const { verdict, graph, wireClock } = dossier;
  const market = { ...dossier.market, question: sanitizeForPost(dossier.market.question) };
  const focal = {
    ...dossier.focal,
    outcomeLabel: sanitizeForPost(dossier.focal.outcomeLabel) || "position",
    walletShort: sanitizeForPost(dossier.focal.walletShort) || dossier.focal.walletShort,
  };
  const sizeStr = fmtCompactUsd(focal.directionalCostUsdc);
  const vwapStr = `${(focal.vwapPrice * 100).toFixed(1)}c`;
  const losingTwins = verdict.nearestTwins.filter((t) => !t.won).length;
  const totalTwins = Math.max(1, verdict.nearestTwins.length);

  const fundingLine =
    graph.siblingCount > 0
      ? `${graph.siblingCount} synchronized Polygon sibling buyer${graph.siblingCount === 1 ? "" : "s"} (${graph.directFunderOverlap ? "shared non-hub EOA funder" : "synchronized relay cohort"})`
      : `isolated funding path (${graph.cappedHubs} capped hub${graph.cappedHubs === 1 ? "" : "s"}), 0 synchronized sibling buyers`;

  const fundingShort =
    graph.siblingCount > 0
      ? `${graph.siblingCount} linked Polygon siblings`
      : `0 Polygon siblings`;

  const wireLine =
    wireClock.status === "POST_WIRE" && wireClock.leadLagMinutes !== null
      ? `entry occurred ${wireClock.leadLagMinutes}m AFTER timestamped public wire coverage`
      : wireClock.status === "PRE_WIRE" && wireClock.leadLagMinutes !== null
      ? `entry preceded wire anchor by ${Math.abs(wireClock.leadLagMinutes)}m`
      : wireClock.status === "BACKGROUND_CONTEXT"
      ? `ongoing background coverage (>4h prior), no breaking-wire spike`
      : `no prior timestamped public wire match inside 4h window`;

  const wireShort =
    wireClock.status === "POST_WIRE" && wireClock.leadLagMinutes !== null
      ? `+${wireClock.leadLagMinutes}m post-wire`
      : wireClock.status === "PRE_WIRE"
      ? "pre-wire"
      : "no breaking-wire trigger";

  // Tab 1 (Long-form): Reply Sniper
  const replySniper = [
    `Ran ${focal.walletShort} (${sizeStr} ${focal.outcomeLabel} at ${vwapStr}) through Glass against 72.7M fills in PMIT v3:`,
    ``,
    `-- Matched base rate: ${verdict.lookalikeLoserCount}/${verdict.matchedUnflaggedTotal} unflagged wallets settled at $0 (${verdict.empiricalNoiseFdrPct.toFixed(1)}% loss rate)`,
    `-- Funding graph: ${fundingLine}`,
    `-- Wire clock: ${wireLine}`,
    `-- Closest PMIT twins: ${losingTwins}/${totalTwins} settled at $0`,
  ].join("\n");

  // Tab 1 (<= 280 chars): Standard X Reply Sniper
  const replySniper280 = clamp280(
    [
      `Ran ${focal.walletShort} (${sizeStr} ${focal.outcomeLabel} @ ${vwapStr}) vs 72.7M PMIT fills:`,
      `- Base rate: ${verdict.lookalikeLoserCount}/${verdict.matchedUnflaggedTotal} matched unflagged -> $0 (${verdict.empiricalNoiseFdrPct.toFixed(1)}%)`,
      `- Polygon: ${fundingShort} | ${wireShort}`,
      `- Nearest PMIT twins: ${losingTwins}/${totalTwins} -> $0`,
    ].join("\n")
  );

  // Tab 2 (Long-form): Daily Flagship Main Post (ZERO URLs)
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
    flagshipHook = `Order-flow check on "${fmtShortQuestion(market.question)}": ${focal.walletShort} committed ${sizeStr} ${focal.outcomeLabel} at ${vwapStr} (${focal.nPriorMarkets} prior markets).`;
    flagshipQuestion = `When ${verdict.empiricalNoiseFdrPct.toFixed(1)}% of matched wallets in PMIT settled at $0, is solo-wallet sizing signal or denominator blindness?`;
  }

  const dailyFlagshipMain = [
    flagshipHook,
    ``,
    `Empirical audit against PMIT v3.0 (72.7M fills / 1,450 Polygon funded wallets / 5,901 lookalike losers):`,
    `-- Regime: ${verdict.regime}`,
    `-- Matched loss base rate: ${verdict.empiricalNoiseFdrPct.toFixed(1)}% (${verdict.lookalikeLoserCount}/${verdict.matchedUnflaggedTotal} -> $0)`,
    `-- Polygon topology: ${fundingLine}`,
    `-- Nearest historical PMIT twins: ${losingTwins}/${totalTwins} settled at $0`,
    ``,
    flagshipQuestion,
  ].join("\n");

  // Tab 2 (<= 280 chars): Standard X Flagship Main Post (ZERO URLs!)
  const dailyFlagship280 = clamp280(
    [
      `"${fmtShortQuestion(market.question, 52)}"`,
      `${focal.walletShort}: ${sizeStr} ${focal.outcomeLabel} @ ${vwapStr} (${focal.nPriorMarkets} prior mkts)`,
      `PMIT v3: ${verdict.empiricalNoiseFdrPct.toFixed(1)}% matched loss rate (${verdict.lookalikeLoserCount}/${verdict.matchedUnflaggedTotal} -> $0) | ${fundingShort} | ${losingTwins}/${totalTwins} twins -> $0`,
      `Signal or denominator blindness?`,
    ].join("\n")
  );

  // Tab 3: Self-Reply #2 with iyildiz.me/glass deep permalink
  const selfReplyPermalink = `Interactive tape, Polygon funding graph, and PMIT twin breakdown on Glass: ${permalinkUrl(dossier.id)}`;

  return {
    replySniper,
    replySniper280,
    dailyFlagshipMain,
    dailyFlagship280,
    selfReplyPermalink,
  };
}
