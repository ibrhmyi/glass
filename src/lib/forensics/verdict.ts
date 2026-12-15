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

  const hasCluster =
    graph.directFunderOverlap ||
    graph.syncBridgeCohort ||
    graph.siblingCount >= 2;

  const isPostWire =
    wireClock.status === "POST_WIRE" &&
    wireClock.leadLagMinutes !== null &&
    wireClock.leadLagMinutes >= 0 &&
    wireClock.leadLagMinutes <= 360;

  let regime: RegimeClass;
  if (isPostWire) {
    regime = "POST-WIRE SPEED FLOW";
  } else if (hasCluster && kRes.tailPercentile >= 95) {
    regime = "COORDINATED PRE-WIRE CLUSTER";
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
  const fdrClause = `In PMIT's matched stratum (${kRes.stratumKey}), ${kRes.lookalikeLoserCount} of ${kRes.matchedUnflaggedTotal} unflagged wallets placed a bet at least this extreme and settled at $0 (${kRes.empiricalNoiseFdrPct.toFixed(1)}% empirical noise base rate).`;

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
  } else if (regime === "EXTREME SOLO TAIL — UNCLUSTERED") {
    summary = `${focal.walletShort} sits in the ${kRes.tailPercentile.toFixed(1)}th PMIT size/conviction tail (${fmtUsd(focal.directionalCostUsdc)} at ${priceCents}c), with 0 detected Polygon sibling buyers and ${losersOfTwins}/5 nearest PMIT twins settling at $0. ${fdrClause}`;
  } else {
    summary = `${focal.walletShort} (${fmtUsd(focal.directionalCostUsdc)} ${focal.outcomeLabel} at ${priceCents}c, ${focal.nPriorMarkets} prior markets) sits inside PMIT's 5,901-wallet lookalike-loser distribution with 0 sibling funding links and ${losersOfTwins}/5 nearest twins settling at $0. ${fdrClause}`;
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
  // Base size appeal (log scale)
  score += Math.min(35, Math.log10(Math.max(params.directionalCostUsdc, 100)) * 7.5);
  // Market attention / liquidity
  score += Math.min(20, Math.log10(Math.max(params.marketVolumeUsdc, 1000)) * 3.0);

  if (params.regime === "COORDINATED PRE-WIRE CLUSTER") {
    score += 40 + Math.min(15, params.siblingCount * 4);
  } else if (params.resolved && params.wonPost === false && params.directionalCostUsdc >= 15_000) {
    // Post-mortem wipeout receipt is huge X engagement
    score += 38;
  } else if (params.regime === "SOLO WHALE — HIGH NOISE BASE RATE") {
    // High contrast debunk hook when fresh wallet puts >= $20k on an attention market
    if (params.directionalCostUsdc >= 20_000 && params.accountAgeDays <= 14) {
      score += 28;
    } else {
      score += 14;
    }
    if (params.empiricalNoiseFdrPct >= 80) score += 8;
  } else if (params.regime === "EXTREME SOLO TAIL — UNCLUSTERED") {
    score += 24;
  } else if (params.regime === "POST-WIRE SPEED FLOW") {
    score += 18;
  }

  // Slight boost for crisp non-50/50 odds (either underdog <= 35c or bold conviction)
  if (params.vwapPrice <= 0.35) score += 6;

  return Math.round(score * 10) / 10;
}
