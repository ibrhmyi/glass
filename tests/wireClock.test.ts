import assert from "node:assert/strict";
import test from "node:test";
import { classifyWireTiming, extractQueryKeywords } from "../src/lib/forensics/wireClock";
import type { WireHeadline } from "../src/lib/types";

const BUY = Date.parse("2026-01-03T06:00:00Z");
const h = (minutesFromBuy: number, title: string): WireHeadline => {
  const ts = BUY + minutesFromBuy * 60_000;
  return { ts, utc: new Date(ts).toISOString().replace(/\.\d{3}Z$/, "Z"), title, source: "test" };
};

test("Wire keywords prefer proper nouns and drop stopwords/dates", () => {
  const kw = extractQueryKeywords("Will the US strike Iran's nuclear sites by March 31, 2026?");
  assert.ok(kw.length > 0 && kw.length <= 5);
  assert.match(kw[0], /^[A-Z]/, "proper nouns come first");
  assert.ok(kw.includes("Iran"));
  assert.ok(!kw.map((k) => k.toLowerCase()).includes("march"));
  assert.ok(!kw.map((k) => k.toLowerCase()).includes("will"));
});

test("Wire clock: headline 0..4h before the buy is POST_WIRE with positive lag", () => {
  const w = classifyWireTiming(
    [h(-300, "Maduro captured in Venezuela raid"), h(-45, "US forces capture Maduro in Venezuela"), h(60, "Maduro Venezuela fallout")],
    ["Maduro", "Venezuela"],
    BUY
  );
  assert.equal(w.status, "POST_WIRE");
  assert.equal(w.leadLagMinutes, 45);
});

test("Wire clock: first matching headline after the buy is PRE_WIRE with negative lead", () => {
  const w = classifyWireTiming(
    [h(95, "Maduro captured, Venezuela says"), h(200, "Venezuela Maduro latest")],
    ["Maduro", "Venezuela"],
    BUY
  );
  assert.equal(w.status, "PRE_WIRE");
  assert.equal(w.leadLagMinutes, -95);
});

test("Wire clock: only 4h..24h-old coverage is BACKGROUND_CONTEXT, >24h or >6h-after is ignored", () => {
  const bg = classifyWireTiming([h(-600, "Venezuela Maduro talks stall")], ["Maduro", "Venezuela"], BUY);
  assert.equal(bg.status, "BACKGROUND_CONTEXT");
  assert.equal(bg.leadLagMinutes, 600);

  const none = classifyWireTiming(
    [h(-2000, "Venezuela Maduro talks"), h(400, "Venezuela Maduro later")],
    ["Maduro", "Venezuela"],
    BUY
  );
  assert.equal(none.status, "NO_WIRE_MATCH");
  assert.equal(none.wireTs, null);
});

test("Wire clock: keywords match at word starts only ('Iran' != 'Tirana')", () => {
  const w = classifyWireTiming([h(-30, "Tirana strike talks resume in Albania")], ["Iran", "strike"], BUY);
  assert.equal(w.status, "NO_WIRE_MATCH");
  const ok = classifyWireTiming([h(-30, "Iranian officials respond to US strike")], ["Iran", "strike"], BUY);
  assert.equal(ok.status, "POST_WIRE");
});
