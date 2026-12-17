import assert from "node:assert/strict";
import test from "node:test";
import { assertMainPostCompliance } from "../bot/xApi";
import { computeEditorialViralityScore } from "../src/lib/forensics/verdict";
import { loadPmitReplays } from "../src/lib/forensics/dossiers";
import type { AuditDossier } from "../src/lib/types";
import { clamp280, generateXCopy, sanitizeForPost, xWeightedLength } from "../src/lib/xCopy";

const replays = loadPmitReplays();

test("X copy: every bundled PMIT replay yields compliant, <=280 weighted-char posts", () => {
  assert.ok(replays.length >= 6);
  for (const d of replays) {
    const copy = generateXCopy(d);
    for (const key of ["replySniper280", "dailyFlagship280"] as const) {
      assert.ok(xWeightedLength(copy[key]) <= 280, `${d.id} ${key} is ${xWeightedLength(copy[key])} chars`);
    }
    assert.doesNotThrow(() => assertMainPostCompliance(copy.dailyFlagship280), d.id);
    assert.doesNotThrow(() => assertMainPostCompliance(copy.dailyFlagshipMain), d.id);
    assert.ok(copy.selfReplyPermalink.includes(d.id), `${d.id} permalink missing id`);
    assert.match(copy.selfReplyPermalink, /https?:\/\//);
  }
});

test("X copy: hostile market text (emoji, bare domains, links) is neutralised, not fatal", () => {
  const base = replays[0];
  const hostile: AuditDossier = {
    ...base,
    market: {
      ...base.market,
      question: "Will x.ai \u{1F680} launch Grok 6 before polymarket.com lists it? https://t.co/abc",
    },
    focal: { ...base.focal, outcomeLabel: "Yes \u{2705}" },
  };
  const copy = generateXCopy(hostile);
  assert.doesNotThrow(() => assertMainPostCompliance(copy.dailyFlagship280));
  assert.doesNotThrow(() => assertMainPostCompliance(copy.dailyFlagshipMain));
  assert.ok(copy.dailyFlagshipMain.includes("x[.]ai"));
  assert.ok(!copy.dailyFlagshipMain.includes("t.co"));
});

test("sanitizeForPost keeps prices and decimals intact", () => {
  assert.equal(sanitizeForPost("  Will BTC close   above $97.5k on Dec 31?  "), "Will BTC close above $97.5k on Dec 31?");
  assert.equal(sanitizeForPost("OpenAI.com vs x.ai"), "OpenAI[.]com vs x[.]ai");
});

test("X weighted length: CJK and emoji count double; clamp never splits surrogate pairs", () => {
  assert.equal(xWeightedLength("abc"), 3);
  assert.equal(xWeightedLength("\u{65E5}\u{672C}"), 4); // 日本
  assert.equal(xWeightedLength("\u{1F40B}"), 2);
  assert.equal(xWeightedLength("\u{2014}"), 1); // em dash used in regime names

  const cjk = "\u{65E5}".repeat(200); // 400 weighted
  const clamped = clamp280(cjk);
  assert.ok(xWeightedLength(clamped) <= 280);
  assert.ok(clamped.endsWith("..."));

  const emojis = "\u{1F40B}".repeat(200);
  const ce = clamp280(emojis);
  assert.ok(xWeightedLength(ce) <= 280);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(ce), "dangling high surrogate");

  const short = "short post";
  assert.equal(clamp280(short), short);
});

test("Virality score ranks clusters and fresh underdog whales above favorite carry", () => {
  const common = {
    directionalCostUsdc: 40_000,
    vwapPrice: 0.2,
    accountAgeDays: 3,
    marketVolumeUsdc: 2_000_000,
    siblingCount: 0,
    empiricalNoiseFdrPct: 80,
    resolved: false,
    wonPost: null,
  };
  const cluster = computeEditorialViralityScore({ ...common, regime: "COORDINATED PRE-WIRE CLUSTER", siblingCount: 3 });
  const soloFresh = computeEditorialViralityScore({ ...common, regime: "SOLO WHALE — HIGH NOISE BASE RATE" });
  const carry = computeEditorialViralityScore({
    ...common,
    regime: "FAVORITE CARRY — MARKET-IMPLIED ODDS",
    vwapPrice: 0.9,
  });
  const postWire = computeEditorialViralityScore({ ...common, regime: "POST-WIRE SPEED FLOW" });
  assert.ok(cluster > soloFresh, `${cluster} <= ${soloFresh}`);
  assert.ok(soloFresh > postWire, `${soloFresh} <= ${postWire}`);
  assert.ok(postWire > carry, `${postWire} <= ${carry}`);

  // Settled-at-$0 whale receipts get the post-mortem boost
  const receipt = computeEditorialViralityScore({
    ...common,
    regime: "EXTREME SOLO TAIL — UNCLUSTERED",
    resolved: true,
    wonPost: false,
  });
  const openTail = computeEditorialViralityScore({ ...common, regime: "EXTREME SOLO TAIL — UNCLUSTERED" });
  assert.ok(receipt > openTail);

  // Bigger size never lowers the score, all else equal
  let prev = -Infinity;
  for (const size of [100, 1_000, 10_000, 100_000, 1_000_000, 10_000_000]) {
    const s = computeEditorialViralityScore({ ...common, regime: "SOLO WHALE — HIGH NOISE BASE RATE", directionalCostUsdc: size });
    assert.ok(s >= prev, `score fell at $${size}`);
    prev = s;
  }
});

test("xPostLength counts links as 23 like X's t.co wrapping", async () => {
  const { xPostLength } = await import("../src/lib/xCopy");
  assert.equal(xPostLength("see https://iyildiz.me/glass/d/some-very-long-dossier-id-1234567890"), 4 + 23);
  assert.equal(xPostLength("\u{65E5}\u{672C} https://a.b"), 5 + 23);
});
