import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { tracePolygonFundingConstellation } from "../src/lib/forensics/polygon";

const USDC = "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359";
const randAddr = () => "0x" + crypto.randomBytes(20).toString("hex");

/**
 * Offline Etherscan-backend trace: both buyers are funded by the same unlisted address.
 * Whether that is a "shared non-hub funder" (cluster) or a capped exchange hot wallet
 * must be decided by the dynamic nonce check, which previously never ran on this backend.
 */
async function traceWithFunderNonce(nonce: number) {
  const focal = randAddr();
  const peer = randAddr();
  const funder = randAddr();
  const t0 = Math.floor(Date.parse("2026-06-01T12:00:00Z") / 1000);

  const realFetch = globalThis.fetch;
  const prevKey = process.env.ETHERSCAN_API_KEY;
  process.env.ETHERSCAN_API_KEY = "test-key";
  let nonceChecks = 0;
  let etherscanCalls = 0;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://api.etherscan.io/")) {
      etherscanCalls++;
      const addr = new URL(url).searchParams.get("address")!;
      return new Response(
        JSON.stringify({
          status: "1",
          result: [
            {
              from: funder,
              to: addr,
              value: String(25_000 * 1e6),
              tokenDecimal: "6",
              contractAddress: USDC,
              timeStamp: String(t0 - 1800),
              blockNumber: "80000000",
              hash: "0x" + crypto.randomBytes(32).toString("hex"),
            },
          ],
        }),
        { status: 200 }
      );
    }
    const body = JSON.parse(String(init?.body || "{}")) as { method?: string };
    if (body.method === "eth_getTransactionCount") {
      nonceChecks++;
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x" + nonce.toString(16) }));
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x0" }));
  }) as typeof fetch;

  try {
    const graph = await tracePolygonFundingConstellation(focal, 25_000, t0 * 1000, [
      { wallet: peer, directionalCostUsdc: 20_000, firstBuyTsMs: t0 * 1000 + 300_000 },
    ]);
    return { graph, nonceChecks, etherscanCalls, funder };
  } finally {
    globalThis.fetch = realFetch;
    if (prevKey === undefined) delete process.env.ETHERSCAN_API_KEY;
    else process.env.ETHERSCAN_API_KEY = prevKey;
  }
}

test("Polygon (Etherscan backend): fresh shared EOA funder links focal + sibling", async () => {
  const { graph, nonceChecks, etherscanCalls } = await traceWithFunderNonce(3);
  assert.equal(etherscanCalls, 2);
  assert.ok(nonceChecks > 0);
  assert.equal(graph.source, "etherscan_v2_polygon");
  assert.equal(graph.directFunderOverlap, true);
  assert.equal(graph.siblingCount, 1);
});

test("Polygon (Etherscan backend): high-nonce unlisted funder is capped as a hub, not a cluster", async () => {
  const { graph, nonceChecks, funder } = await traceWithFunderNonce(250_000);
  assert.ok(nonceChecks > 0, "dynamic hub check must run on the Etherscan backend");
  assert.equal(graph.directFunderOverlap, false);
  assert.equal(graph.siblingCount, 0);
  const hub = graph.nodes.find((n) => n.id === funder);
  assert.ok(hub?.capped, "funder node should be rendered as a capped hub");
});
