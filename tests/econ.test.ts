import assert from "node:assert/strict";
import test from "node:test";
import {
  computeMarketFlowMetrics,
  parseTimestampMs,
  reconstructEconPositions,
  type RawTrade,
} from "../src/lib/forensics/polymarket";

const W = "0x3333333333333333333333333333333333333333";
const T0 = Date.parse("2026-06-01T12:00:00Z");

test("parseTimestampMs: seconds, ms, ISO; missing/invalid is NaN (never 'now')", () => {
  assert.equal(parseTimestampMs(1_780_000_000), 1_780_000_000_000);
  assert.equal(parseTimestampMs(1_780_000_000_123), 1_780_000_000_123);
  assert.equal(parseTimestampMs("1780000000"), 1_780_000_000_000);
  assert.equal(parseTimestampMs("2026-06-01T12:00:00Z"), T0);
  for (const bad of [undefined, null, "", "0", 0, -5, "not a date", Number.NaN]) {
    assert.ok(Number.isNaN(parseTimestampMs(bad as never)), String(bad));
  }
});

test("Econ view: a later SELL price never inflates max-price-paid or fakes the 1.5x rebuy", () => {
  // API order is newest-first: the high-priced SELL is seen before the BUYs
  const trades: RawTrade[] = [
    { proxy_wallet: W, side: "SELL", outcome_index: 0, price: 0.95, size: 500, timestamp: (T0 + 7_200_000) / 1000 },
    { proxy_wallet: W, side: "BUY", outcome_index: 0, price: 0.31, size: 1_000, timestamp: (T0 + 3_600_000) / 1000 },
    { proxy_wallet: W, side: "BUY", outcome_index: 0, price: 0.3, size: 10_000, timestamp: T0 / 1000 },
  ];
  const [p] = reconstructEconPositions(trades);
  assert.equal(p.wallet, W);
  assert.equal(p.maxPricePaid, 0.31);
  assert.equal(p.firstPrice, 0.3);
  assert.equal(p.firstBuyTsMs, T0);
  assert.equal(p.lastBuyTsMs, T0 + 3_600_000);
  assert.equal(p.signalRebuy15x, false);
  assert.equal(p.nBuyFills, 2);
  assert.equal(p.directionalShares, 10_500);
});

test("Econ view: untimed fills count toward size but are kept off the tape and wire clock", () => {
  const trades: RawTrade[] = [
    { proxy_wallet: W, side: "BUY", outcome_index: 1, outcome: "NO", price: 0.2, size: 10_000, timestamp: T0 / 1000 },
    { proxy_wallet: W, side: "BUY", outcome_index: 1, outcome: "NO", price: 0.2, size: 5_000 },
  ];
  const [p] = reconstructEconPositions(trades);
  assert.equal(p.outcomeIndex, 1);
  assert.equal(p.directionalShares, 15_000);
  assert.equal(p.firstBuyTsMs, T0);
  assert.equal(p.fills.length, 1);

  // A wallet with no timed buys at all cannot be audited against the wire clock
  const untimedOnly = reconstructEconPositions([
    { proxy_wallet: W, side: "BUY", outcome_index: 0, price: 0.4, size: 5_000 },
  ]);
  assert.equal(untimedOnly.length, 0);
});

test("Flow metrics: same-tx self-cross and <=90s reciprocal round trips are wash-flagged", () => {
  const A = "0x4444444444444444444444444444444444444444";
  const B = "0x5555555555555555555555555555555555555555";
  const trades: RawTrade[] = [
    // A: buys YES and sells YES in the same tx -> both legs flagged
    { proxy_wallet: A, side: "BUY", outcome_index: 0, price: 0.5, size: 100, timestamp: T0 / 1000, transaction_hash: "0xaa" },
    { proxy_wallet: A, side: "SELL", outcome_index: 0, price: 0.5, size: 100, timestamp: T0 / 1000, transaction_hash: "0xaa" },
    // B: buys YES then buys NO (opposite direction) of equal size 30s later -> second leg flagged
    { proxy_wallet: B, side: "BUY", outcome_index: 0, price: 0.5, size: 2_000, timestamp: T0 / 1000, transaction_hash: "0xb1" },
    { proxy_wallet: B, side: "BUY", outcome_index: 1, price: 0.5, size: 2_000, timestamp: T0 / 1000 + 30, transaction_hash: "0xb2" },
    // Untimed duplicate must not pair with anything
    { proxy_wallet: B, side: "BUY", outcome_index: 0, price: 0.5, size: 2_000, transaction_hash: "0xb3" },
  ];
  const m = computeMarketFlowMetrics(trades, reconstructEconPositions(trades));
  assert.equal(m.washFlaggedFills, 3);
  assert.equal(m.washSharePct, 60);
});
