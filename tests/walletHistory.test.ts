import assert from "node:assert/strict";
import test from "node:test";
import { summarizeWalletHistory } from "../src/lib/forensics/audit";
import type { RawTrade } from "../src/lib/forensics/polymarket";

const FOCAL = "0x" + "f".repeat(64);
const BUY = Date.parse("2026-06-10T12:00:00Z");
const day = 86_400_000;
const cid = (n: number) => "0x" + String(n).padStart(64, "0");
const row = (c: string, tsMs: number | undefined, usdc: number, type = "TRADE"): RawTrade => ({
  condition_id: c,
  timestamp: tsMs === undefined ? undefined : Math.floor(tsMs / 1000),
  usdc_size: usdc,
  side: "BUY",
  type,
});

test("Wallet history: a fresh wallet with only post-entry activity has 0 prior markets", () => {
  const h = summarizeWalletHistory(
    [row(cid(1), BUY + 2 * day, 500), row(cid(2), BUY + 3 * day, 800), row(cid(3), BUY + 4 * day, 100)],
    FOCAL,
    BUY,
    20_000
  );
  assert.equal(h.nPriorMarkets, 0);
  assert.equal(h.accountAgeDays, 0);
  assert.equal(h.priorWinRateExclMarket, null);
});

test("Wallet history: prior markets, age and win rate use only pre-entry bets", () => {
  const h = summarizeWalletHistory(
    [
      row(cid(1), BUY - 30 * day, 1_000),
      row(cid(1), BUY - 20 * day, 1_800, "REDEEM"), // won
      row(cid(2), BUY - 10 * day, 1_000), // lost
      row(cid(3), BUY + 1 * day, 5_000), // post-entry: not prior, not in win rate
      row(cid(3), BUY + 5 * day, 9_000, "REDEEM"),
      row(cid(4), undefined, 300), // untimed: never prior
      row(FOCAL, BUY - 1 * day, 50), // same market: not "another" market
    ],
    FOCAL,
    BUY,
    10_000
  );
  assert.equal(h.nPriorMarkets, 2);
  assert.equal(h.accountAgeDays, 30);
  assert.equal(h.priorWinRateExclMarket, 0.5);
  // Lifetime volume still includes every buy (prior, later and untimed): 10k / (10k+1k+1k+5k+0.3k)
  assert.equal(h.focalShareOfLifetimeVolume, Math.round((10_000 / 17_300) * 1000) / 1000);
});

test("Wallet history: an older Gamma profile date extends account age", () => {
  const h = summarizeWalletHistory([], FOCAL, BUY, 5_000, new Date(BUY - 400 * day).toISOString());
  assert.equal(h.accountAgeDays, 400);
  assert.equal(h.focalShareOfLifetimeVolume, 1);
});
