import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { runLiveAudit } from "../src/lib/forensics/audit";

const hex = (n: number) => crypto.randomBytes(n).toString("hex");

test("Audit: an explicit wallet with no directional position errors instead of auditing someone else", async () => {
  const cid = "0x" + hex(32);
  const whale = "0x" + hex(20);
  const requested = "0x" + hex(20);
  const T = Math.floor(Date.parse("2026-06-01T12:00:00Z") / 1000);

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("gamma-api") && url.includes("/markets?condition_ids=")) {
      return new Response(
        JSON.stringify([
          { conditionId: cid, question: "Will the Fed cut rates in July?", slug: "fed-july", outcomes: '["Yes","No"]', outcomePrices: '["0.3","0.7"]', volumeNum: 2_000_000 },
        ])
      );
    }
    if (url.includes("/v2/trades")) {
      const u = new URL(url);
      // The requested wallet has no fills; only the whale traded
      if (u.searchParams.get("user")) return new Response(JSON.stringify({ data: [] }));
      return new Response(
        JSON.stringify({
          data: [{ proxy_wallet: whale, side: "BUY", outcome_index: 0, outcome: "Yes", price: 0.3, size: 100_000, timestamp: T, transaction_hash: "0x" + hex(32) }],
        })
      );
    }
    return new Response("[]");
  }) as typeof fetch;

  try {
    await assert.rejects(() => runLiveAudit(`${cid} ${requested}`), /no net directional position/);
    await assert.rejects(
      () => runLiveAudit(`live--${cid.slice(2)}--${requested.slice(2)}`),
      /no net directional position/
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});
