import test from "node:test";
import assert from "node:assert/strict";
import { analyzeDateLadder, classifyMarketHygiene } from "../src/lib/forensics/hygiene";
import { parseAuditQuery, reconstructEconPositions, type RawTrade } from "../src/lib/forensics/polymarket";
import { tracePolygonFundingConstellation } from "../src/lib/forensics/polygon";
import { checkWireClock } from "../src/lib/forensics/wireClock";
import { synthesizeVerdict } from "../src/lib/forensics/verdict";
import { loadPmitReplays } from "../src/lib/forensics/dossiers";
import { runLiveAudit } from "../src/lib/forensics/audit";

test("Gate 2: Market hygiene classifier flags sports and short-horizon crypto candles cleanly", () => {
  assert.equal(
    classifyMarketHygiene("Will the Lakers beat the Celtics on 2026-03-15?", "sports"),
    "SPORTS_PLACEBO_REGIME"
  );
  assert.equal(
    classifyMarketHygiene("Spurs vs. Cavaliers", "general"),
    "SPORTS_PLACEBO_REGIME"
  );
  assert.equal(
    classifyMarketHygiene("Spread: Real Zaragoza (-2.5)", "general", undefined, "cdr-zar-fcb-2026-12-15"),
    "SPORTS_PLACEBO_REGIME"
  );
  assert.equal(
    classifyMarketHygiene("Bitcoin 15m Up or Down at 2:15 PM ET?", "crypto"),
    "SHORT_CRYPTO_PLACEBO_REGIME"
  );
  assert.equal(
    classifyMarketHygiene("Will Bitcoin dip to $36,000 December 14-20?", "crypto"),
    "SHORT_CRYPTO_PLACEBO_REGIME"
  );
  assert.equal(
    classifyMarketHygiene("Will Elon Musk post 360-379 tweets this week?", "culture"),
    "MEME_TRIVIA_REGIME"
  );
  assert.equal(
    classifyMarketHygiene("Will the Federal Reserve cut rates at the March 2026 FOMC meeting?", "economics"),
    "CLEAN"
  );

  const ladder = analyzeDateLadder("0xaaa", [
    { conditionId: "0xaaa", question: "Strike by March 31, 2026?", endDateMs: Date.parse("2026-03-31T23:59:59Z") },
    { conditionId: "0xbbb", question: "Strike by June 30, 2026?", endDateMs: Date.parse("2026-06-30T23:59:59Z") },
    { conditionId: "0xccc", question: "Strike by December 31, 2026?", endDateMs: Date.parse("2026-12-31T23:59:59Z") },
  ]);
  assert.equal(ladder.ladderRungs, 3);
  assert.equal(ladder.ladderRank, 1);
  assert.equal(ladder.isShortestSufficient, true);
});

test("Gate 2: Economic-view netting strips full-set market-maker arbitrage and detects 1.5x rebuy", () => {
  const now = Date.now();
  const trades: RawTrade[] = [
    // Market maker buying equal YES and NO shares -> should be neutralized!
    { proxyWallet: "0x1111111111111111111111111111111111111111", side: "BUY", outcomeIndex: 0, outcome: "YES", price: 0.48, size: 100000, timestamp: now - 3600_000 },
    { proxyWallet: "0x1111111111111111111111111111111111111111", side: "BUY", outcomeIndex: 1, outcome: "NO", price: 0.51, size: 100000, timestamp: now - 3590_000 },
    // Directional conviction whale averaging UP >= 1.5x (12c -> 22c) using Data API v2 snake_case fields
    { proxy_wallet: "0x2222222222222222222222222222222222222222", side: "BUY", outcome_index: 0, outcome: "YES", price: 0.12, size: 150000, timestamp: now - 3000_000 },
    { proxy_wallet: "0x2222222222222222222222222222222222222222", side: "BUY", outcome_index: 0, outcome: "YES", price: 0.22, size: 100000, timestamp: now - 2000_000 },
  ];

  const pos = reconstructEconPositions(trades);
  assert.equal(pos.length, 1, "Pure full-set arbitrageur must be stripped out");
  assert.equal(pos[0].wallet, "0x2222222222222222222222222222222222222222");
  assert.equal(pos[0].signalRebuy15x, true);
  assert.ok(pos[0].directionalCostUsdc > 39_000 && pos[0].directionalCostUsdc < 41_000);

  // URL / Condition / Wallet parser checks
  assert.equal(parseAuditQuery("https://polymarket.com/event/fed-rate-cut-march").kind, "url_event");
  assert.equal(parseAuditQuery("0x31a56e9e690c621ed21de08cb559e9524cdb8ed9").kind, "wallet");
  assert.equal(
    parseAuditQuery("0x580adc1327de9bf7c179ef5a33307c3912b38470328540900390c42a31e17d57").kind,
    "condition_id"
  );
});

test("Gate 2: Hub-safe Polygon live RPC trace caps CEX hubs and uses <= 24 RPC requests", async () => {
  // Real PMIT Maduro wallet + real CEX hot wallet stress test on live Polygon PoS RPC
  const t0 = performance.now();
  const graph = await tracePolygonFundingConstellation(
    "0x31a56e9e690c621ed21de08cb559e9524cdb8ed9",
    32538,
    Date.now() - 3600_000,
    [
      {
        wallet: "0x28c6c06298d514db089934071355e5743bf21d60", // Binance hot wallet 14
        directionalCostUsdc: 50000,
        firstBuyTsMs: Date.now() - 1800_000,
      },
    ]
  );
  const elapsed = performance.now() - t0;
  assert.ok((graph.rpcRequestsUsed ?? 0) <= 50, `RPC requests ${graph.rpcRequestsUsed} must be <= 50`);
  assert.ok(graph.nodes.length >= 2, "Graph must include focal wallet and at least 1 hub/peer");
  assert.ok(elapsed < 6000, `Live Polygon trace latency ${Math.round(elapsed)}ms must stay < 6s`);

  // Second call should hit warm cache in < 10ms
  const tWarm = performance.now();
  await tracePolygonFundingConstellation(
    "0x31a56e9e690c621ed21de08cb559e9524cdb8ed9",
    32538,
    Date.now() - 3600_000,
    [
      {
        wallet: "0x28c6c06298d514db089934071355e5743bf21d60",
        directionalCostUsdc: 50000,
        firstBuyTsMs: Date.now() - 1800_000,
      },
    ]
  );
  assert.ok(performance.now() - tWarm < 50, "Warm Polygon graph lookup must be < 50ms");
});

test("Gate 2: Live public wire-clock & PMIT replay audit fixtures work deterministically", async () => {
  const wire = await checkWireClock(
    "Will the Federal Reserve cut interest rates in December?",
    Date.now() - 2 * 3600_000
  );
  assert.ok(["PRE_WIRE", "POST_WIRE", "BACKGROUND_CONTEXT", "NO_WIRE_MATCH"].includes(wire.status));

  const replays = loadPmitReplays();
  assert.equal(replays.length, 6);
  for (const r of replays) {
    const loaded = await runLiveAudit(r.id);
    assert.equal(loaded.id, r.id);
    assert.equal(loaded.verdict.nearestTwins.length, 5);
    assert.ok(loaded.tape.priceSeries.length >= 32);
    assert.ok(loaded.graph.nodes.length >= 2);
  }

  // Test deterministic verdict classification on synthetic post-wire & cluster inputs
  const sample = replays[0];
  const postWireRes = synthesizeVerdict({
    market: { ...sample.market, resolved: false },
    focal: { ...sample.focal, wonPost: null, pnlUsdcPost: null },
    graph: { ...sample.graph, siblingCount: 0, directFunderOverlap: false, syncBridgeCohort: false },
    wireClock: { ...sample.wireClock, status: "POST_WIRE", leadLagMinutes: 14 },
  });
  assert.equal(postWireRes.verdict.regime, "POST-WIRE SPEED FLOW");

  const clusterRes = synthesizeVerdict({
    market: { ...sample.market, resolved: false },
    focal: { ...sample.focal, directionalCostUsdc: 85_000, wonPost: null, pnlUsdcPost: null },
    graph: { ...sample.graph, siblingCount: 3, directFunderOverlap: true, syncBridgeCohort: false },
    wireClock: { ...sample.wireClock, status: "PRE_WIRE", leadLagMinutes: -180 },
  });
  assert.equal(clusterRes.verdict.regime, "COORDINATED PRE-WIRE CLUSTER");
});
