import { queryPmitKernel } from "../kernel";
import type {
  EmpiricalVerdict,
  FocalPosition,
  FundingGraph,
  MarketInfo,
  RegimeClass,
  WireClock,
} from "../types";

export interface VerdictInputs {
  market: MarketInfo;
  focal: FocalPosition;
  graph: FundingGraph;
  wireClock: WireClock;
}

function fmtUsd(v: number): string {
  if (Math.abs(v) >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (Math.abs(v) >= 10_000) return `$${Math.round(v).toLocaleString("en-US")}`;
  return `$${v.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

export function synthesizeVerdict(inputs: VerdictInputs): {
  verdict: EmpiricalVerdict;
  globalBenchmarks: {
    pmitAllegedCaseWeightedMedianUsdc: number;
    pmitAllegedCaseWeightedMedianAgeDays: number;
    pmitLookalikeLoserMedianUsdc: number;
  };
} {
  const { market, focal, graph, wireClock } = inputs;

  const kRes = queryPmitKernel({
    directionalCostUsdc: focal.directionalCostUsdc,
    vwapPrice: focal.vwapPrice,
    accountAgeDays: focal.accountAgeDays,
    nPriorMarkets: focal.nPriorMarkets,
    takerShare: focal.takerShare,
    focalShareOfLifetimeVolume: focal.focalShareOfLifetimeVolume,
    marketVolumeUsdc: market.volumeUsdc,
    signalRebuy15x: focal.signalRebuy15x,
    isShortestSufficient: market.isShortestSufficient,
    siblingCount: graph.siblingCount,
  });

  const impliedLossRatePct = Math.round((1 - Math.max(0.001, Math.min(0.999, focal.vwapPrice))) * 1000) / 10;

  const hasCluster =
    graph.directFunderOverlap ||
    graph.syncBridgeCohort ||
    graph.siblingCount >= 2;

  const isPostWire =
    wireClock.status === "POST_WIRE" &&
    wireClock.leadLagMinutes !== null &&
    wireClock.leadLagMinutes >= 0 &&
    wireClock.leadLagMinutes <= 360;

  const isFavoriteCarry = !hasCluster && focal.vwapPrice >= 0.8;

  let regime: RegimeClass;
  if (isPostWire) {
    regime = "POST-WIRE SPEED FLOW";
  } else if (hasCluster && kRes.tailPercentile >= 95) {
    regime = "COORDINATED PRE-WIRE CLUSTER";
  } else if (isFavoriteCarry) {
    regime = "FAVORITE CARRY — MARKET-IMPLIED ODDS";
  } else if (
    !hasCluster &&
    (kRes.tailPercentile >= 97 ||
      (focal.directionalCostUsdc >= 50_000 &&
        (focal.signalRebuy15x || market.isShortestSufficient)))
  ) {
    regime = "EXTREME SOLO TAIL — UNCLUSTERED";
  } else {
    regime = "SOLO WHALE — HIGH NOISE BASE RATE";
  }

  const priceCents = (focal.vwapPrice * 100).toFixed(1);
  const losersOfTwins = kRes.nearestTwins.filter((t) => !t.won).length;
  const twinTotal = kRes.nearestTwins.length;
  const fdrClause = `In PMIT's matched stratum (${kRes.stratumKey}), ${kRes.lookalikeLoserCount} of ${kRes.matchedUnflaggedTotal} unflagged wallets settled at $0 (${kRes.empiricalNoiseFdrPct.toFixed(1)}% empirical loss rate vs. ${impliedLossRatePct.toFixed(1)}% market-implied loss rate).`;

  let summary = "";
  if (market.resolved && focal.wonPost !== null) {
    const settleStr = focal.wonPost
      ? `settled at $1.00 (+${fmtUsd(focal.pnlUsdcPost ?? 0)})`
      : `settled at $0.00 (-${fmtUsd(focal.directionalCostUsdc)})`;
    summary = `Post-mortem receipt: ${focal.walletShort} committed ${fmtUsd(focal.directionalCostUsdc)} ${focal.outcomeLabel} at ${priceCents}c and ${settleStr}. ${fdrClause}`;
  } else if (regime === "POST-WIRE SPEED FLOW") {
    summary = `Timestamped public wire coverage preceded ${focal.walletShort}'s ${fmtUsd(focal.directionalCostUsdc)} entry by ${wireClock.leadLagMinutes}m — consistent with post-wire latency arbitrage rather than pre-public positioning. ${fdrClause}`;
  } else if (regime === "COORDINATED PRE-WIRE CLUSTER") {
    summary = `${focal.walletShort} (${fmtUsd(focal.directionalCostUsdc)} at ${priceCents}c) links on Polygon to ${graph.siblingCount} co-directional sibling buyer(s) prior to any public wire catalyst (${kRes.tailPercentile.toFixed(1)}th PMIT tail). ${fdrClause}`;
  } else if (regime === "FAVORITE CARRY — MARKET-IMPLIED ODDS") {
    summary = `${focal.walletShort} bought a heavy favorite (${fmtUsd(focal.directionalCostUsdc)} ${focal.outcomeLabel} at ${priceCents}c — ${((1 / focal.vwapPrice - 1) * 100).toFixed(1)}% max gross carry) with 0 Polygon sibling links. Low $0 rates on 80c+ contracts reflect consensus market odds, not pre-public edge. ${fdrClause}`;
  } else if (regime === "EXTREME SOLO TAIL — UNCLUSTERED") {
    summary = `${focal.walletShort} sits in the ${kRes.tailPercentile.toFixed(1)}th PMIT size/conviction tail (${fmtUsd(focal.directionalCostUsdc)} at ${priceCents}c), with 0 detected Polygon sibling buyers and ${losersOfTwins}/${twinTotal} nearest PMIT twins settling at $0. ${fdrClause}`;
  } else {
    summary = `${focal.walletShort} (${fmtUsd(focal.directionalCostUsdc)} ${focal.outcomeLabel} at ${priceCents}c, ${focal.nPriorMarkets} prior markets) sits inside PMIT's 5,901-wallet lookalike-loser distribution with 0 sibling funding links and ${losersOfTwins}/${twinTotal} nearest twins settling at $0. ${fdrClause}`;
  }

  return {
    verdict: {
      regime,
      postMortemReceipt: market.resolved,
      isClearedCase: false,
      summary,
      stratumKey: kRes.stratumKey,
      matchedUnflaggedTotal: kRes.matchedUnflaggedTotal,
      lookalikeLoserCount: kRes.lookalikeLoserCount,
      allegedMatches: kRes.allegedMatches,
      placeboLuckMatches: kRes.placeboLuckMatches,
      empiricalNoiseFdrPct: kRes.empiricalNoiseFdrPct,
      impliedLossRatePct,
      tailPercentile: kRes.tailPercentile,
      nearestTwins: kRes.nearestTwins,
    },
    globalBenchmarks: kRes.globalBenchmarks,
  };
}

export function computeEditorialViralityScore(params: {
  regime: RegimeClass;
  directionalCostUsdc: number;
  vwapPrice: number;
  accountAgeDays: number;
  marketVolumeUsdc: number;
  siblingCount: number;
  empiricalNoiseFdrPct: number;
  resolved: boolean;
  wonPost: boolean | null;
}): number {
  let score = 0;
  score += Math.min(35, Math.log10(Math.max(params.directionalCostUsdc, 100)) * 7.5);
  score += Math.min(18, Math.log10(Math.max(params.marketVolumeUsdc, 1000)) * 2.8);

  if (params.regime === "COORDINATED PRE-WIRE CLUSTER") {
    score += 42 + Math.min(15, params.siblingCount * 4);
  } else if (params.resolved && params.wonPost === false && params.directionalCostUsdc >= 15_000) {
    score += 38;
  } else if (params.regime === "FAVORITE CARRY — MARKET-IMPLIED ODDS") {
    // Heavily demote 80c-99.9c carry trades in radar ranking
    score -= 35;
  } else if (params.regime === "SOLO WHALE — HIGH NOISE BASE RATE") {
    if (params.directionalCostUsdc >= 15_000 && params.accountAgeDays <= 14) {
      score += 30;
    } else {
      score += 14;
    }
    if (params.empiricalNoiseFdrPct >= 75) score += 8;
  } else if (params.regime === "EXTREME SOLO TAIL — UNCLUSTERED") {
    score += 26;
  } else if (params.regime === "POST-WIRE SPEED FLOW") {
    score += 18;
  }

  // Reward asymmetric underdog/mid-range odds (3c..65c)
  if (params.vwapPrice <= 0.35) score += 12;
  else if (params.vwapPrice <= 0.65) score += 6;
  else if (params.vwapPrice >= 0.85) score -= 22;

  // Reward fresh accounts (<= 14d)
  if (params.accountAgeDays <= 7) score += 10;
  else if (params.accountAgeDays <= 30) score += 4;

  return Math.round(score * 10) / 10;
}
