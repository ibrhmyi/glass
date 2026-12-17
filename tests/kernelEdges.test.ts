import assert from "node:assert/strict";
import test from "node:test";
import { queryPmitKernel } from "../src/lib/kernel";

const base = {
  directionalCostUsdc: 20_000,
  vwapPrice: 0.2,
  accountAgeDays: 3,
  nPriorMarkets: 1,
  takerShare: 1,
  focalShareOfLifetimeVolume: 0.9,
  marketVolumeUsdc: 1_000_000,
};

test("Kernel: extreme and missing inputs still produce finite, case-diverse results", () => {
  const variants: Array<Partial<typeof base>> = [
    {},
    { directionalCostUsdc: 0 },
    { directionalCostUsdc: 1e9 },
    { vwapPrice: 0 },
    { vwapPrice: 1 },
    { accountAgeDays: 0 },
    { accountAgeDays: 5_000 },
    { accountAgeDays: Number.NaN },
    { takerShare: Number.NaN },
    { nPriorMarkets: Number.NaN },
    { focalShareOfLifetimeVolume: Number.NaN },
    { marketVolumeUsdc: 0 },
  ];
  for (const v of variants) {
    const r = queryPmitKernel({ ...base, ...v });
    const label = JSON.stringify(v);
    for (const n of [r.empiricalNoiseFdrPct, r.tailPercentile, r.matchedUnflaggedTotal, r.lookalikeLoserCount]) {
      assert.ok(Number.isFinite(n), `${label}: non-finite stat`);
    }
    assert.ok(r.empiricalNoiseFdrPct >= 0 && r.empiricalNoiseFdrPct <= 100, label);
    assert.ok(r.tailPercentile >= 1 && r.tailPercentile <= 99.9, label);
    assert.ok(r.lookalikeLoserCount <= r.matchedUnflaggedTotal, label);
    assert.equal(r.nearestTwins.length, 5, label);
    for (const t of r.nearestTwins) assert.ok(Number.isFinite(t.distance), `${label}: NaN twin distance`);
    const perCase = new Map<string, number>();
    for (const t of r.nearestTwins) perCase.set(t.caseId, (perCase.get(t.caseId) || 0) + 1);
    assert.ok([...perCase.values()].every((c) => c <= 2), `${label}: >2 twins from one case`);
    // Twins are sorted nearest-first
    for (let i = 1; i < r.nearestTwins.length; i++) {
      assert.ok(r.nearestTwins[i].distance >= r.nearestTwins[i - 1].distance, `${label}: unsorted twins`);
    }
  }
});

test("Kernel: unknown account age gets no freshness credit", () => {
  const fresh = queryPmitKernel({ ...base, accountAgeDays: 2 });
  const unknown = queryPmitKernel({ ...base, accountAgeDays: Number.NaN });
  assert.ok(unknown.tailPercentile < fresh.tailPercentile);
});
