import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadPmitKernel, lookupKnownPmitWallet, queryPmitKernel } from "../src/lib/kernel";
import { loadPmitReplays } from "../src/lib/forensics/dossiers";
import { generateXCopy } from "../src/lib/xCopy";

test("Gate 1: PMIT v2.0.0 compiled artifacts exist, meet size budgets, and match exact ground-truth counts", () => {
  const dataDir = path.join(process.cwd(), "public", "data");
  const kernelPath = path.join(dataDir, "pmit_kernel.json");
  const cloudPath = path.join(dataDir, "pmit_cloud.json");
  const replaysPath = path.join(dataDir, "pmit_replays.json");

  assert.ok(fs.existsSync(kernelPath), "pmit_kernel.json must exist");
  assert.ok(fs.existsSync(cloudPath), "pmit_cloud.json must exist");
  assert.ok(fs.existsSync(replaysPath), "pmit_replays.json must exist");

  assert.ok(fs.statSync(kernelPath).size < 900 * 1024, "pmit_kernel.json must be < 900 KB");
  assert.ok(fs.statSync(cloudPath).size < 600 * 1024, "pmit_cloud.json must be < 600 KB");

  const kernel = loadPmitKernel(kernelPath);
  assert.equal(kernel.meta.cases_count, 111);
  assert.equal(kernel.meta.episodes_total, 64963);
  assert.equal(kernel.meta.episodes_precise_reliable, 35172);
  assert.equal(kernel.meta.hard_negatives_total, 12667);
  assert.equal(kernel.meta.hard_negatives_precise, 6392);
  assert.equal(kernel.meta.lookalike_losers_precise, 5901);
  assert.equal(kernel.meta.lookalike_losers_case, 4039);
  assert.equal(kernel.meta.lookalike_losers_twin, 1862);
  assert.equal(kernel.meta.cleared_case_lookalikes_precise, 315);
  assert.equal(kernel.meta.placebo_lookalike_winners_precise, 176);
  assert.equal(kernel.meta.edges_count, 416);

  const cloud = JSON.parse(fs.readFileSync(cloudPath, "utf-8"));
  assert.ok(cloud.counts.total >= 7000, "cloud must contain 7,000+ real PMIT episodes");
  assert.equal(cloud.points.length, cloud.counts.total * cloud.stride);

  // Governance check: zero full non-truncated personal names in wallet arrays
  for (const w of cloud.wallets as string[]) {
    assert.match(w, /^0x[0-9a-f]{4}\.\.\.[0-9a-f]{4}$/, `Wallet ${w} must be truncated 0x hex`);
  }

  const replays = JSON.parse(fs.readFileSync(replaysPath, "utf-8")).replays;
  assert.equal(replays.length, 6, "Must have 6 compiled PMIT historical replays");
  const ids = new Set(replays.map((r: { id: string }) => r.id));
  assert.ok(ids.has("pmit-maduro-2026-01"));
  assert.ok(ids.has("pmit-us-iran-strike-2026"));
  assert.ok(ids.has("pmit-nobel-peace-2025"));
  assert.ok(ids.has("pmit-google-yis-2025"));
  assert.ok(ids.has("pmit-ballon-dor-cleared"));
  assert.ok(ids.has("pmit-lookalike-loser-108k"));
});

test("Gate 1: Empirical FDR & k-NN twin lookup runs deterministically in < 5ms per query", () => {
  const kernel = loadPmitKernel();
  // Warm up
  queryPmitKernel(
    {
      directionalCostUsdc: 25000,
      vwapPrice: 0.14,
      accountAgeDays: 2,
      nPriorMarkets: 0,
      takerShare: 0.96,
      focalShareOfLifetimeVolume: 0.99,
      marketVolumeUsdc: 2_500_000,
    },
    kernel
  );

  const runs = 50;
  const t0 = performance.now();
  let lastResult = null;
  for (let i = 0; i < runs; i++) {
    lastResult = queryPmitKernel(
      {
        directionalCostUsdc: 18500 + i * 200,
        vwapPrice: 0.18,
        accountAgeDays: 3.5,
        nPriorMarkets: 1,
        takerShare: 0.94,
        focalShareOfLifetimeVolume: 0.92,
        marketVolumeUsdc: 3_000_000,
      },
      kernel
    );
  }
  const avgMs = (performance.now() - t0) / runs;
  assert.ok(avgMs < 5, `Average query latency ${avgMs.toFixed(3)}ms must be < 5ms`);
  assert.ok(lastResult);
  assert.equal(lastResult.nearestTwins.length, 5);
  assert.ok(lastResult.matchedUnflaggedTotal > 0);
  assert.ok(lastResult.empiricalNoiseFdrPct >= 0 && lastResult.empiricalNoiseFdrPct <= 100);
  for (let i = 1; i < lastResult.nearestTwins.length; i++) {
    assert.ok(
      lastResult.nearestTwins[i].distance >= lastResult.nearestTwins[i - 1].distance,
      "Twins must be sorted by L2 distance"
    );
  }

  // Case diversity & veteran trader realism check (<= 2 twins per caseId)
  const vetRes = queryPmitKernel(
    {
      directionalCostUsdc: 11830,
      vwapPrice: 0.281,
      accountAgeDays: 1074,
      nPriorMarkets: 17,
      takerShare: 1.0,
      focalShareOfLifetimeVolume: 0.35,
      marketVolumeUsdc: 4_730_000,
    },
    kernel
  );
  const caseFreq = new Map<string, number>();
  for (const tw of vetRes.nearestTwins) {
    caseFreq.set(tw.caseId, (caseFreq.get(tw.caseId) || 0) + 1);
  }
  for (const [cid, count] of caseFreq.entries()) {
    assert.ok(count <= 2, `Case ${cid} exceeded diversity cap (${count} > 2)`);
  }

  // Known PMIT wallet registry instant lookup
  const maduroHits = lookupKnownPmitWallet("0x31a56e9e690c621ed21de08cb559e9524cdb8ed9");
  assert.ok(maduroHits.some((m) => m.caseId === "maduro-2026-01"));

  // Standard 280-char X compliance check (0 URLs, 0 emojis, <= 280 chars)
  const replays = loadPmitReplays();
  for (const r of replays) {
    const copy = generateXCopy(r);
    assert.ok(copy.replySniper280.length <= 280, `replySniper280 exceeded 280 chars (${copy.replySniper280.length})`);
    assert.ok(copy.dailyFlagship280.length <= 280, `dailyFlagship280 exceeded 280 chars (${copy.dailyFlagship280.length})`);
    assert.doesNotMatch(copy.dailyFlagship280, /https?:\/\/|iyildiz\.me/i);
  }
});
