import assert from "node:assert/strict";
import test from "node:test";
import { canPublishLive } from "../bot/pickGuard";

const NOW = Date.parse("2026-12-18T14:00:00Z");
const pick = (hoursAgo: number, live: boolean) => ({
  dossierId: "live--x--y",
  pickedAtUtc: new Date(NOW - hoursAgo * 3_600_000).toISOString(),
  liveNetworkReachable: live,
});

test("Live posting: only a fresh pick from a scan that reached the network", () => {
  assert.deepEqual(canPublishLive("pick", pick(1, true), NOW), { ok: true });
  assert.equal(canPublishLive("pick", pick(1, false), NOW).ok, false, "offline scan picked a historical replay");
  assert.equal(canPublishLive("pick", pick(30, true), NOW).ok, false, "stale pick from an earlier day");
  assert.equal(canPublishLive("pick", { dossierId: "x" }, NOW).ok, false, "no timestamp");
  assert.equal(canPublishLive("fallback", null, NOW).ok, false, "never auto-post replays[0]");
  assert.deepEqual(canPublishLive("explicit", null, NOW), { ok: true }, "operator chose the dossier");
});
