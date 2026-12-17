import fs from "node:fs";
import path from "node:path";
import bundledKernelJson from "../../public/data/pmit_kernel.json";
import bundledKnownWalletsJson from "../../public/data/pmit_known_wallets.json";
import type { KnownPmitCaseMatch, PmitTwin, PriceBand, VolumeBucket } from "./types";

export interface PmitKernelMeta {
  dataset_version: string;
  total_fills_corpus: number;
  cases_count: number;
  markets_count: number;
  episodes_total: number;
  episodes_precise_reliable: number;
  alleged_standard_precise_rows: number;
  alleged_standard_dedup: number;
  hard_negatives_total: number;
  hard_negatives_precise: number;
  lookalike_losers_precise: number;
  lookalike_losers_case: number;
  lookalike_losers_twin: number;
  cleared_case_lookalikes_precise: number;
  cleared_case_losers: number;
  cleared_case_winners: number;
  placebo_lookalike_winners_precise: number;
  edges_count: number;
  contradictions_count: number;
  public_claim_timing_contradictions: number;
  compiled_at_utc: string;
  source_hashes: Record<string, string>;
}

export interface KnnRecord {
  id: string;
  cid: string;
  ct: string;
  role: string;
  grade: string;
  outcome: string;
  usdc: number;
  vwap: number;
  age: number | null;
  pm: number | null;
  ts: number | null;
  lvs: number | null;
  rebuy: boolean;
  won: boolean;
  pnl: number;
  w: string;
  z: number[];
}

export interface StratumEntry {
  counts: {
    alleged_standard_dedup: number;
    alleged_cases: number;
    control_same_side: number;
    control_other_side: number;
    lookalike_losers: number;
    cleared_lookalikes: number;
    placebo_winners: number;
    unflagged_unique: number;
  };
  survival: number[][][]; // [usdcIdx][ageIdx] -> [unflaggedTotal, unflaggedLosers, allegedCount, placeboWinners]
  usdc_q_unflagged: number[];
  usdc_q_alleged: number[];
  distributions: Record<string, unknown>;
}

export interface PmitKernel {
  meta: PmitKernelMeta;
  thresholds: {
    usdc: number[];
    age_days: number[];
    quantile_probs: number[];
  };
  strata: Record<string, StratumEntry>;
  knn_scaler: {
    features: string[];
    mean: number[];
    std: number[];
  };
  knn_index: KnnRecord[];
}

export interface KernelQueryInput {
  directionalCostUsdc: number;
  vwapPrice: number;
  accountAgeDays: number;
  nPriorMarkets: number;
  takerShare: number;
  focalShareOfLifetimeVolume: number;
  marketVolumeUsdc: number;
  signalRebuy15x?: boolean;
  isShortestSufficient?: boolean;
  siblingCount?: number;
}

export interface KernelQueryResult {
  stratumKey: string;
  volumeBucket: VolumeBucket;
  priceBand: PriceBand;
  matchedUnflaggedTotal: number;
  lookalikeLoserCount: number;
  allegedMatches: number;
  placeboLuckMatches: number;
  empiricalNoiseFdrPct: number;
  tailPercentile: number;
  nearestTwins: PmitTwin[];
  globalBenchmarks: {
    pmitAllegedCaseWeightedMedianUsdc: number;
    pmitAllegedCaseWeightedMedianAgeDays: number;
    pmitLookalikeLoserMedianUsdc: number;
  };
}

let cachedKernel: PmitKernel | null = null;

export function loadPmitKernel(customPath?: string): PmitKernel {
  if (cachedKernel && !customPath) return cachedKernel;
  if (customPath) {
    const raw = fs.readFileSync(customPath, "utf-8");
    return JSON.parse(raw) as PmitKernel;
  }
  const kernelPath = path.join(process.cwd(), "public", "data", "pmit_kernel.json");
  if (fs.existsSync(kernelPath)) {
    const raw = fs.readFileSync(kernelPath, "utf-8");
    cachedKernel = JSON.parse(raw) as PmitKernel;
    return cachedKernel;
  }
  cachedKernel = bundledKernelJson as unknown as PmitKernel;
  return cachedKernel;
}

export function classifyVolumeBucket(volumeUsdc: number): VolumeBucket {
  if (volumeUsdc < 100_000) return "low";
  if (volumeUsdc < 1_000_000) return "mid";
  if (volumeUsdc < 5_000_000) return "high";
  return "mega";
}

export function classifyPriceBand(vwap: number): PriceBand {
  if (vwap <= 0.15) return "deep_otm";
  if (vwap <= 0.35) return "otm";
  if (vwap <= 0.65) return "mid";
  return "fav";
}

function interpolateQuantilePct(value: number, qVals: number[], probs: number[]): number {
  if (!qVals.length || qVals.length !== probs.length) return 50;
  if (value <= qVals[0]) return probs[0] * 100;
  if (value >= qVals[qVals.length - 1]) return 99.9;
  for (let i = 1; i < qVals.length; i++) {
    if (value <= qVals[i]) {
      const span = qVals[i] - qVals[i - 1];
      const frac = span > 0 ? (value - qVals[i - 1]) / span : 0;
      const p = probs[i - 1] + frac * (probs[i] - probs[i - 1]);
      return Math.round(Math.min(99.9, Math.max(0.1, p * 100)) * 10) / 10;
    }
  }
  return 99.9;
}

export function queryPmitKernel(
  input: KernelQueryInput,
  kernel: PmitKernel = loadPmitKernel()
): KernelQueryResult {
  const vb = classifyVolumeBucket(input.marketVolumeUsdc);
  const pb = classifyPriceBand(input.vwapPrice);

  const usdcThresholds = kernel.thresholds.usdc;
  const ageThresholds = kernel.thresholds.age_days;

  let ui = 0;
  for (let i = 0; i < usdcThresholds.length; i++) {
    if (input.directionalCostUsdc >= usdcThresholds[i]) ui = i;
  }
  // Unknown age falls in the oldest bucket (most conservative: no freshness credit)
  let ai = ageThresholds.length - 1;
  for (let i = 0; i < ageThresholds.length; i++) {
    if (input.accountAgeDays <= ageThresholds[i]) {
      ai = i;
      break;
    }
  }

  // Fallback ladder: exact (vol|price) -> (all|price) -> (vol|all) -> (all|all) if cell has < 12 unflagged observations
  const candidates = [`${vb}|${pb}`, `all|${pb}`, `${vb}|all`, "all|all"];
  let chosenKey = "all|all";
  let cell = kernel.strata["all|all"].survival[ui][ai];
  for (const key of candidates) {
    const st = kernel.strata[key];
    if (!st) continue;
    const c = st.survival[ui][ai];
    if (c && c[0] >= 12) {
      chosenKey = key;
      cell = c;
      break;
    }
  }

  // If still tiny at extreme thresholds, step down one threshold level for reliable empirical denominator
  let fallbackUi = ui;
  let fallbackAi = ai;
  while (cell[0] < 8 && (fallbackUi > 0 || fallbackAi < ageThresholds.length - 1)) {
    if (fallbackAi < ageThresholds.length - 1) {
      fallbackAi++;
    } else if (fallbackUi > 0) {
      fallbackUi--;
    }
    cell = kernel.strata[chosenKey].survival[fallbackUi][fallbackAi];
  }

  const [matchedUnflaggedTotal, lookalikeLoserCount, allegedMatches, placeboLuckMatches] = cell;
  const empiricalNoiseFdrPct =
    matchedUnflaggedTotal > 0
      ? Math.round((lookalikeLoserCount / matchedUnflaggedTotal) * 1000) / 10
      : 0;

  // Compute joint tail percentile deterministically from PMIT CDFs + structural modifiers
  const globalStratum = kernel.strata["all|all"];
  const sizePct = interpolateQuantilePct(
    input.directionalCostUsdc,
    globalStratum.usdc_q_unflagged,
    kernel.thresholds.quantile_probs
  );
  const freshnessBoost = !Number.isFinite(input.accountAgeDays)
    ? 0
    : input.accountAgeDays <= 7 ? 3.5 : input.accountAgeDays <= 30 ? 1.5 : 0;
  const concentrationBoost = input.focalShareOfLifetimeVolume >= 0.85 ? 2.5 : 0;
  const rebuyBoost = input.signalRebuy15x ? 3.5 : 0;
  const ladderBoost = input.isShortestSufficient ? 2.0 : 0;
  const clusterBoost = (input.siblingCount ?? 0) >= 1 ? Math.min(8.0, 4.5 + (input.siblingCount ?? 0) * 1.2) : 0;

  const rawTail = Math.min(
    99.9,
    sizePct * 0.82 + 12 + freshnessBoost + concentrationBoost + rebuyBoost + ladderBoost + clusterBoost
  );
  const tailPercentile = Math.round(Math.max(1.0, Math.min(99.9, rawTail)) * 10) / 10;

  // k-NN L2 distance over standardized 6D feature vector
  const rawVec = [
    Math.log10(Math.max(input.directionalCostUsdc, 1)),
    Math.min(0.999, Math.max(0.001, input.vwapPrice)),
    Math.log10(Math.max(input.accountAgeDays, 0) + 1),
    Math.log10(Math.max(input.nPriorMarkets, 0) + 1),
    Math.min(1, Math.max(0, input.takerShare)),
    Math.min(1, Math.max(0, input.focalShareOfLifetimeVolume)),
  ];
  const { mean, std } = kernel.knn_scaler;
  // A missing/NaN feature is imputed at the corpus mean (z = 0) instead of poisoning every
  // distance with NaN, which made the twin sort order (and the cited twins) arbitrary.
  const z = rawVec.map((v, i) => (Number.isFinite(v) && std[i] > 0 ? (v - mean[i]) / std[i] : 0));

  // Score all records and select top 5 with strict case diversity (<= 2 twins per case_id)
  const scored: Array<{ dist: number; rec: KnnRecord }> = [];
  for (let i = 0; i < kernel.knn_index.length; i++) {
    const rec = kernel.knn_index[i];
    const rz = rec.z;
    const d2 =
      (z[0] - rz[0]) ** 2 +
      (z[1] - rz[1]) ** 2 +
      (z[2] - rz[2]) ** 2 +
      (z[3] - rz[3]) ** 2 +
      (z[4] - rz[4]) ** 2 +
      (z[5] - rz[5]) ** 2;
    scored.push({ dist: Math.sqrt(d2), rec });
  }
  scored.sort((a, b) => a.dist - b.dist);

  const top: Array<{ dist: number; rec: KnnRecord }> = [];
  const caseCounts = new Map<string, number>();
  for (const item of scored) {
    const cnt = caseCounts.get(item.rec.cid) || 0;
    if (cnt >= 2) continue;
    caseCounts.set(item.rec.cid, cnt + 1);
    top.push(item);
    if (top.length >= 5) break;
  }

  const nearestTwins: PmitTwin[] = top.map(({ dist, rec }) => ({
    id: rec.id,
    caseId: rec.cid,
    caseTitle: rec.ct,
    role: rec.role,
    grade: rec.grade,
    wallet: rec.w,
    buyUsdc: rec.usdc,
    vwap: rec.vwap,
    accountAgeDays: rec.age,
    won: rec.won,
    pnlUsdc: rec.pnl,
    distance: Math.round(dist * 1000) / 1000,
  }));

  const dists = globalStratum.distributions as Record<
    string,
    Record<string, { median?: number; case_weighted_median?: number }>
  >;

  return {
    stratumKey: chosenKey,
    volumeBucket: vb,
    priceBand: pb,
    matchedUnflaggedTotal,
    lookalikeLoserCount,
    allegedMatches,
    placeboLuckMatches,
    empiricalNoiseFdrPct,
    tailPercentile,
    nearestTwins,
    globalBenchmarks: {
      pmitAllegedCaseWeightedMedianUsdc:
        dists.alleged_standard?.directional_cost_usdc_pre?.case_weighted_median ?? 14200,
      pmitAllegedCaseWeightedMedianAgeDays:
        dists.alleged_standard?.account_age_days_at_first_buy?.case_weighted_median ?? 6.5,
      pmitLookalikeLoserMedianUsdc:
        dists.lookalike_losers?.directional_cost_usdc_pre?.median ?? 5800,
    },
  };
}

let cachedKnownWallets: Record<string, KnownPmitCaseMatch[]> | null = null;

export function lookupKnownPmitWallet(wallet: string): KnownPmitCaseMatch[] {
  if (!cachedKnownWallets) {
    const p = path.join(process.cwd(), "public", "data", "pmit_known_wallets.json");
    if (fs.existsSync(p)) {
      try {
        cachedKnownWallets = JSON.parse(fs.readFileSync(p, "utf-8")) as Record<
          string,
          KnownPmitCaseMatch[]
        >;
      } catch {
        cachedKnownWallets = bundledKnownWalletsJson as unknown as Record<
          string,
          KnownPmitCaseMatch[]
        >;
      }
    } else {
      cachedKnownWallets = bundledKnownWalletsJson as unknown as Record<
        string,
        KnownPmitCaseMatch[]
      >;
    }
  }
  return cachedKnownWallets[wallet.toLowerCase()] || [];
}
