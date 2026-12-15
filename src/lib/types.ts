export type RegimeClass =
  | "COORDINATED PRE-WIRE CLUSTER"
  | "EXTREME SOLO TAIL — UNCLUSTERED"
  | "SOLO WHALE — HIGH NOISE BASE RATE"
  | "FAVORITE CARRY — MARKET-IMPLIED ODDS"
  | "POST-WIRE SPEED FLOW";

export type HygieneFlag =
  | "CLEAN"
  | "SPORTS_PLACEBO_REGIME"
  | "SHORT_CRYPTO_PLACEBO_REGIME"
  | "MEME_TRIVIA_REGIME";

export interface TopBuyerSummary {
  wallet: string;
  walletShort: string;
  outcomeLabel: string;
  directionalCostUsdc: number;
  vwapPrice: number;
  takerShare: number;
  nBuyFills: number;
  signalRebuy15x: boolean;
  anomalyRankScore: number;
  firstBuyUtc: string;
}

export interface KnownPmitCaseMatch {
  caseId: string;
  caseTitle: string;
  grade: string;
  outcome: string;
  costUsdc: number;
  won: boolean;
}

export interface WalletPortfolioContext {
  openPositionsCount: number;
  totalPortfolioValueUsdc: number;
  totalUnrealizedPnlUsdc: number;
  lifetimeVolumeUsdc?: number;
  priorRedeemedUsdc?: number;
  topOtherMarkets: Array<{
    title: string;
    outcome: string;
    currentValueUsdc: number;
    pnlUsdc: number;
  }>;
}

export type VolumeBucket = "low" | "mid" | "high" | "mega";
export type PriceBand = "deep_otm" | "otm" | "mid" | "fav";

export interface PmitTwin {
  id: string;
  caseId: string;
  caseTitle: string;
  role: string;
  grade: string;
  wallet: string;
  buyUsdc: number;
  vwap: number;
  accountAgeDays: number | null;
  won: boolean;
  pnlUsdc: number;
  distance: number;
}

export interface TapePricePoint {
  ts: number;
  price: number;
  volume: number;
}

export interface TapeFill {
  ts: number;
  price: number;
  usdc: number;
  wallet: string;
  role: "focal" | "sibling" | "other";
  side: "BUY" | "SELL";
}

export interface TapeData {
  startTs: number;
  endTs: number;
  wireTs: number | null;
  priceSeries: TapePricePoint[];
  fills: TapeFill[];
}

export interface GraphNode {
  id: string;
  label: string;
  kind: "focal" | "sibling" | "funder" | "hub" | "peer";
  usdc: number;
  capped: boolean;
}

export interface GraphEdge {
  src: string;
  dst: string;
  kind: string;
  amountUsd: number;
  ts: number | null;
  tx: string;
  syncDeltaMinutes: number | null;
}

export interface FundingGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  cappedHubs: number;
  siblingCount: number;
  directFunderOverlap: boolean;
  syncBridgeCohort: boolean;
  source: string;
  rpcRequestsUsed?: number;
}

export interface WireHeadline {
  ts: number;
  utc: string;
  title: string;
  source: string;
  url?: string;
}

export interface WireClock {
  wireTs: number | null;
  wireUtc: string | null;
  leadLagMinutes: number | null;
  status: "PRE_WIRE" | "POST_WIRE" | "BACKGROUND_CONTEXT" | "NO_WIRE_MATCH";
  headlines: WireHeadline[];
}

export interface SiblingRung {
  conditionId: string;
  question: string;
  yesPrice: number | null;
  volumeUsdc: number;
}

export interface MarketFlowMetrics {
  yesBuyUsdc: number;
  noBuyUsdc: number;
  netFlowImbalance: number; // [-1..+1]
  uniqueBuyers: number;
  fullSetStrippedUsdc: number;
  washFlaggedFills: number;
  washSharePct: number;
}

export interface MarketInfo {
  conditionId: string;
  question: string;
  eventSlug: string;
  slug: string;
  category: string;
  volumeUsdc: number;
  resolved: boolean;
  outcome: string | null;
  hygieneFlag: HygieneFlag;
  ladderRungs: number;
  isShortestSufficient: boolean;
  endDateUtc?: string | null;
  siblings?: SiblingRung[];
  flowMetrics?: MarketFlowMetrics;
}

export interface FocalPosition {
  wallet: string;
  walletShort: string;
  pseudonym: string | null;
  outcomeLabel: string;
  directionalCostUsdc: number;
  directionalShares: number;
  vwapPrice: number;
  firstPrice: number;
  maxPricePaid: number;
  accountAgeDays: number;
  nPriorMarkets: number;
  focalShareOfLifetimeVolume: number;
  priorWinRateExclMarket: number | null;
  takerShare: number;
  fillSizeCvRatio: number;
  signalRebuy15x: boolean;
  nFollowerWallets60m: number;
  followerBuyUsdc60m: number;
  firstBuyUtc: string;
  wonPost: boolean | null;
  pnlUsdcPost: number | null;
  knownPmitMatches?: KnownPmitCaseMatch[];
}

export interface EmpiricalVerdict {
  regime: RegimeClass;
  postMortemReceipt: boolean;
  isClearedCase: boolean;
  summary: string;
  stratumKey: string;
  matchedUnflaggedTotal: number;
  lookalikeLoserCount: number;
  allegedMatches: number;
  placeboLuckMatches: number;
  empiricalNoiseFdrPct: number;
  impliedLossRatePct?: number;
  tailPercentile: number;
  nearestTwins: PmitTwin[];
}

export interface AuditDossier {
  id: string;
  shortLabel?: string;
  source: "live_audit" | "pmit_replay" | "resolved_receipt";
  caseId?: string;
  caseGrade?: string;
  investigationOutcome?: string;
  auditedAtUtc: string;
  latencyMs?: number;
  market: MarketInfo;
  focal: FocalPosition;
  topBuyers?: TopBuyerSummary[];
  walletPortfolio?: WalletPortfolioContext | null;
  wireClock: WireClock;
  verdict: EmpiricalVerdict;
  benchmarks: {
    marketMedianCostUsdc: number;
    pmitAllegedCaseWeightedMedianUsdc: number;
    pmitAllegedCaseWeightedMedianAgeDays: number;
    pmitLookalikeLoserMedianUsdc: number;
  };
  tape: TapeData;
  graph: FundingGraph;
}

export interface PmitCloudData {
  stride: number;
  fields: string[];
  categories: string[];
  counts: {
    total: number;
    hard_negatives_precise: number;
    alleged_standard_precise: number;
    controls_sampled: number;
  };
  case_ids: string[];
  case_titles: string[];
  wallets: string[];
  points: number[];
}

export interface RadarEntry {
  id: string;
  conditionId: string;
  eventSlug: string;
  question: string;
  category: string;
  volumeUsdc: number;
  wallet: string;
  walletShort: string;
  directionalCostUsdc: number;
  vwapPrice: number;
  accountAgeDays: number;
  regime: RegimeClass;
  empiricalNoiseFdrPct: number;
  siblingCount: number;
  viralityScore: number;
  scannedAtUtc: string;
  resolved: boolean;
  wonPost: boolean | null;
  pnlUsdcPost: number | null;
}
