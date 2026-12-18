import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { fetchSmartMoneyConsensus, type SmartTraderInfo } from "../src/lib/forensics/screener";

const addr = () => "0x" + crypto.randomBytes(20).toString("hex");

test("Consensus: Up/Down markets keep their labels and side by outcome_index", async () => {
  const traders: SmartTraderInfo[] = [addr(), addr(), addr()].map((w, i) => ({
    wallet: w,
    userName: null,
    rank: i + 1,
    pnlUsd: 1_000_000 - i,
    volumeUsd: 5_000_000,
    roiPct: 20,
    period: "MONTH",
  }));
  const updown = "0x" + "c".repeat(64);
  const yesno = "0x" + "d".repeat(64);
  const positionsFor = (w: string) => {
    const i = traders.findIndex((t) => t.wallet === w);
    return [
      // Two traders on "Down" (index 1), one on "Up" (index 0) of an Up/Down market
      { condition_id: updown, title: "Will ETH close the year Up or Down vs 2025?", outcome: i < 2 ? "Down" : "Up", outcome_index: i < 2 ? 1 : 0, current_value: 20_000, cur_price: 0.4, avg_price: 0.3, size: 50_000 },
      // All three on "Yes" of a Yes/No market
      { condition_id: yesno, title: "Will the Fed cut rates in July?", outcome: "Yes", outcome_index: 0, current_value: 10_000, cur_price: 0.5, avg_price: 0.4, size: 20_000 },
    ];
  };

  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname.endsWith("/positions")) return new Response(JSON.stringify(positionsFor(url.searchParams.get("user")!)));
    return new Response("[]"); // Gamma meta: none, fall back to position titles/prices
  }) as typeof fetch;
  try {
    const out = await fetchSmartMoneyConsensus(new Map(traders.map((t) => [t.wallet, t])));
    const ud = out.find((m) => m.conditionId === updown);
    assert.ok(ud, "Up/Down market should surface (2 traders agree on Down)");
    assert.equal(ud.dominantOutcome, "Down");
    assert.equal(ud.smartTraderCount, 2);
    assert.equal(ud.noSmartUsdc, 40_000);
    assert.equal(ud.yesSmartUsdc, 20_000);
    assert.equal(ud.curPrice, 0.4);
    assert.ok(ud.traders.every((t) => t.outcome === "Down"));
    assert.ok(ud.traders.every((t) => !("sideIdx" in t)), "internal fields must not leak");

    const yn = out.find((m) => m.conditionId === yesno);
    assert.equal(yn?.dominantOutcome, "Yes");
    assert.equal(yn?.smartTraderCount, 3);
  } finally {
    globalThis.fetch = real;
  }
});
