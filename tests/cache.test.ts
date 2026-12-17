import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { withCache } from "../src/lib/forensics/cache";

const key = () => `test:${crypto.randomBytes(8).toString("hex")}`;

test("withCache coalesces concurrent misses into one fetch and then serves the cached value", async () => {
  const k = key();
  let calls = 0;
  const fetcher = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 20));
    return { n: calls };
  };
  const results = await Promise.all(Array.from({ length: 8 }, () => withCache(k, 60_000, fetcher, false)));
  assert.equal(calls, 1);
  assert.ok(results.every((r) => r.n === 1));
  assert.deepEqual(await withCache(k, 60_000, fetcher, false), { n: 1 });
  assert.equal(calls, 1);
});

test("withCache does not cache failures and releases the in-flight slot", async () => {
  const k = key();
  let calls = 0;
  const failing = async () => {
    calls++;
    throw new Error("upstream down");
  };
  await assert.rejects(Promise.all([withCache(k, 60_000, failing, false), withCache(k, 60_000, failing, false)]), /upstream down/);
  assert.equal(calls, 1);
  assert.equal(await withCache(k, 60_000, async () => "ok", false), "ok");
});
