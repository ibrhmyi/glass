import assert from "node:assert/strict";
import test from "node:test";
import { parseAuditQuery } from "../src/lib/forensics/polymarket";

const W = "0x31a56e9e690c621ed21de08cb559e9524cdb8ed9";
const C = "0x580adc1327de9bf7c179ef5a33307c3912b38470328540900390c42a31e17d57";

test("parseAuditQuery: Polymarket URL shapes", () => {
  assert.deepEqual(parseAuditQuery("https://polymarket.com/event/fed-rate-cut-march?tid=1"), {
    kind: "url_event",
    value: "fed-rate-cut-march",
    focalWallet: undefined,
  });
  assert.deepEqual(parseAuditQuery("https://polymarket.com/event/fed-rate-cut-march/will-the-fed-cut-50bps"), {
    kind: "url_market",
    value: "will-the-fed-cut-50bps",
    focalWallet: undefined,
  });
  assert.equal(parseAuditQuery("polymarket.com/market/will-x").kind, "url_market");
  assert.equal(parseAuditQuery("https://www.polymarket.com/event/abc").kind, "url_event");
  assert.equal(parseAuditQuery(`https://polymarket.com/profile/${W}`).kind, "wallet");
  // Look-alike hosts are not Polymarket
  assert.equal(parseAuditQuery("https://evilpolymarket.com/event/x").kind, "slug");
});

test("parseAuditQuery: wallet + market combos in any order and separator", () => {
  const a = parseAuditQuery(`https://polymarket.com/event/abc ${W}`);
  assert.equal(a.kind, "url_event");
  assert.equal(a.focalWallet, W);
  const b = parseAuditQuery(`${W.toUpperCase().replace("0X", "0x")}, ${C}`);
  assert.equal(b.kind, "condition_id");
  assert.equal(b.focalWallet, W);
  const c = parseAuditQuery(`fed rate cut march ${W}`);
  assert.deepEqual(c, { kind: "slug", value: "fed-rate-cut-march", focalWallet: W });
});

test("parseAuditQuery: free text becomes a Gamma-style slug", () => {
  assert.equal(parseAuditQuery("  Fed Rate Cut  ").value, "fed-rate-cut");
  assert.equal(parseAuditQuery("Trump's 2026 tariffs?").value, "trumps-2026-tariffs");
  assert.equal(parseAuditQuery("already-a-slug").value, "already-a-slug");
});
