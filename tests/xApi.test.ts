import assert from "node:assert/strict";
import test from "node:test";
import { assertMainPostCompliance, buildOAuth1Header } from "../bot/xApi";

// Reference vector from X's "Creating a signature" developer documentation.
const DOC_CREDS = {
  apiKey: "xvz1evFS4wEEPTGEFPHBog",
  apiSecret: "kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw",
  accessToken: "370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb",
  accessSecret: "LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE",
};

function headerParams(header: string): Record<string, string> {
  assert.ok(header.startsWith("OAuth "));
  const out: Record<string, string> = {};
  for (const part of header.slice(6).split(", ")) {
    const m = /^([^=]+)="([^"]*)"$/.exec(part);
    assert.ok(m, `malformed header part: ${part}`);
    out[decodeURIComponent(m[1])] = decodeURIComponent(m[2]);
  }
  return out;
}

test("OAuth 1.0a: reproduces X's documented HMAC-SHA1 signature exactly", () => {
  const header = buildOAuth1Header(
    "POST",
    "https://api.twitter.com/1.1/statuses/update.json?include_entities=true",
    DOC_CREDS,
    { status: "Hello Ladies + Gentlemen, a signed OAuth request!" },
    { nonce: "kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg", timestamp: "1318622958" }
  );
  const p = headerParams(header);
  assert.equal(p.oauth_signature, "hCtSmYh+iHYCEqBWrE7C7hYmtUk=");
  assert.equal(p.oauth_consumer_key, DOC_CREDS.apiKey);
  assert.equal(p.oauth_token, DOC_CREDS.accessToken);
  // Body/query params are signed but never leak into the Authorization header
  assert.equal(p.status, undefined);
  assert.equal(p.include_entities, undefined);
});

test("OAuth 1.0a: parameter order is byte order, independent of insertion order", () => {
  const fixed = { nonce: "abc", timestamp: "1700000000" };
  const a = buildOAuth1Header(
    "POST",
    "https://upload.twitter.com/1.1/media/upload.json",
    DOC_CREDS,
    { command: "INIT", total_bytes: "123", media_type: "video/mp4", media_category: "tweet_video" },
    fixed
  );
  const b = buildOAuth1Header(
    "POST",
    "https://upload.twitter.com/1.1/media/upload.json",
    DOC_CREDS,
    { media_category: "tweet_video", media_type: "video/mp4", total_bytes: "123", command: "INIT" },
    fixed
  );
  assert.equal(a, b);
  // Mixed-case keys must sort uppercase-first (byte order), which localeCompare gets wrong
  const upper = buildOAuth1Header("GET", "https://example.com/x?Zeta=1&alpha=2", DOC_CREDS, {}, fixed);
  const swapped = buildOAuth1Header("GET", "https://example.com/x?alpha=2&Zeta=1", DOC_CREDS, {}, fixed);
  assert.equal(upper, swapped);
});

test("Main-post compliance rejects URLs, bare domains and emojis", () => {
  assert.doesNotThrow(() =>
    assertMainPostCompliance('"Will the Fed cut rates in March?"\n0xabc...1234: $25.0k YES @ 12.0c')
  );
  for (const bad of [
    "see https://example.org",
    "see www.example.org",
    "iyildiz.me/glass",
    "on polymarket.com today",
    "Will x.ai ship Grok 6?",
    "per kalshi.com odds",
    "whale alert \u{1F40B}",
  ]) {
    assert.throws(() => assertMainPostCompliance(bad), /Compliance violation/, bad);
  }
  // Decimal numbers and prices are not domains
  assert.doesNotThrow(() => assertMainPostCompliance("12.5c VWAP, 72.7M fills, 99.9% vs 3.14"));
});
