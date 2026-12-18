import assert from "node:assert/strict";
import test from "node:test";
import { classifyMarketHygiene } from "../src/lib/forensics/hygiene";

test("Hygiene: politics/tech/crypto markets that mention team-name words stay CLEAN", () => {
  for (const q of [
    "Will Trump sign more than 50 bills into law in 2026?",
    "Will SpaceX launch 200 rockets in 2026?",
    "Will Avalanche (AVAX) flip Solana by market cap?",
    "Will the US open an embassy in Tehran in 2026?",
    "Will China hawks win the Taiwan vote?",
    "Will Magic Leap be acquired in 2026?",
    "Will the Senate pass the Rangers Act?",
    "Will Jazz Pharmaceuticals be acquired?",
    "Will Russia expand its nuclear arsenal in 2026?",
    "Will Chelsea Clinton run for Congress?",
    "Will the Fed cut rates in March?",
    "Will tech giants beat Q3 earnings estimates?",
    "Will Senators reach a deal in conference committee?",
    "Will the Cardinals elect a pope before the conclave series ends?",
    "Will bears win the S&P 500 this season?",
  ]) {
    assert.equal(classifyMarketHygiene(q, "politics"), "CLEAN", q);
  }
});

test("Hygiene: real sports markets are still excluded", () => {
  for (const q of [
    "Will the Lakers win the 2026 NBA Finals?",
    "Will the Thunder beat the Rockets?",
    "Who will win the US Open?",
    "Heat vs. Magic",
    "Will the Avalanche win the Stanley Cup?",
    "Will the Chiefs win Super Bowl LXI?",
    "Will Arsenal win the Premier League?",
    "Bills vs. Jets: who wins?",
    "Will the Knicks make the playoffs?",
  ]) {
    assert.equal(classifyMarketHygiene(q, "general"), "SPORTS_PLACEBO_REGIME", q);
  }
});
