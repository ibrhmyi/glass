import assert from "node:assert/strict";
import test from "node:test";
import { fetchLiveWhaleSweeps } from "../src/lib/forensics/screener";

const CID = "0x" + "ab".repeat(32);
const W = "0x" + "12".repeat(20);
const T = Math.floor(Date.parse("2026-06-01T12:00:00Z") / 1000);

test("Whale sweeps: overlapping global queries are deduped and YES/NO sweeps get distinct ids", async () => {
  const fills = [
    { proxy_wallet: W, condition_id: CID, title: "Will the Fed cut rates in July?", side: "BUY", outcome: "Yes", outcome_index: 0, price: 0.3, size: 50_000, usdc_size: 15_000, timestamp: T, transaction_hash: "0xaaa" },
    { proxy_wallet: W, condition_id: CID, title: "Will the Fed cut rates in July?", side: "BUY", outcome: "No", outcome_index: 1, price: 0.7, size: 20_000, usdc_size: 14_000, timestamp: T + 60, transaction_hash: "0xbbb" },
  ];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    // Every trades query (25k, 10k, targeted) returns the same two fills
    if (url.includes("/v2/trades")) return new Response(JSON.stringify(fills));
    return new Response("[]");
  }) as typeof fetch;
  try {
    const items = await fetchLiveWhaleSweeps(new Map(), []);
    assert.equal(items.length, 2);
    const ids = new Set(items.map((i) => i.id));
    assert.equal(ids.size, 2, "ids must be unique for React keys");
    const yes = items.find((i) => i.outcome === "Yes")!;
    const no = items.find((i) => i.outcome === "No")!;
    assert.equal(yes.totalUsdc, 15_000, "fill returned by 3 overlapping queries counts once");
    assert.equal(no.totalUsdc, 14_000);
    assert.equal(yes.fillCount, 1);
    assert.equal(yes.hygieneFlag, "CLEAN");
  } finally {
    globalThis.fetch = realFetch;
  }
});
