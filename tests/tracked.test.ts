import assert from "node:assert/strict";
import test from "node:test";
import { pruneTrackedPositions } from "../src/lib/forensics/dossiers";
import type { RadarEntry } from "../src/lib/types";

const NOW = Date.parse("2026-12-01T00:00:00Z");
const day = 86_400_000;
const entry = (id: string, daysAgo: number, resolved: boolean): RadarEntry =>
  ({ id, resolved, scannedAtUtc: new Date(NOW - daysAgo * day).toISOString() }) as RadarEntry;

test("Tracked positions: stale receipts and long-open positions are pruned, newest first", () => {
  const out = pruneTrackedPositions(
    [
      entry("old-open", 200, false),
      entry("open", 30, false),
      entry("fresh-receipt", 3, true),
      entry("old-receipt", 40, true),
      { ...entry("bad-date-open", 0, false), scannedAtUtc: "garbage" },
      { ...entry("bad-date-resolved", 0, true), scannedAtUtc: "garbage" },
    ],
    NOW
  );
  assert.deepEqual(
    out.map((e) => e.id),
    ["fresh-receipt", "open", "bad-date-open"]
  );
});

test("Tracked positions: capped at maxEntries", () => {
  const many = Array.from({ length: 50 }, (_, i) => entry(`e${i}`, i, false));
  const out = pruneTrackedPositions(many, NOW, { maxEntries: 10 });
  assert.equal(out.length, 10);
  assert.equal(out[0].id, "e0");
});
