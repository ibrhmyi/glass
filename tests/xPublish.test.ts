import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { publishNativeVideoThread, uploadVideoChunked } from "../bot/xApi";

const creds = { apiKey: "k", apiSecret: "s", accessToken: "t", accessSecret: "ts" };
const noSleep = async () => {};

function tmpVideo(bytes: number): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "glass-x-"));
  const p = path.join(dir, "video.mp4");
  fs.writeFileSync(p, Buffer.alloc(bytes, 7));
  return p;
}

type Call = { method: string; url: string; auth: string; body: unknown };

function mockX(opts: { statusStates?: string[]; replyFails?: boolean } = {}) {
  const calls: Call[] = [];
  const states = [...(opts.statusStates ?? ["succeeded"])];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method || "GET";
    const auth = String((init?.headers as Record<string, string>)?.Authorization || "");
    calls.push({ method, url, auth, body: init?.body });
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    if (url.endsWith("/2/media/upload/initialize")) return json({ data: { id: "m1", media_key: "13_m1" } });
    if (url.endsWith("/2/media/upload/m1/append")) return json({ data: { expires_at: 1 } });
    if (url.endsWith("/2/media/upload/m1/finalize"))
      return json({ data: { id: "m1", processing_info: { state: "pending", check_after_secs: 1 } } });
    if (url.includes("/2/media/upload?command=STATUS"))
      return json({ data: { processing_info: { state: states.shift() ?? "in_progress", check_after_secs: 1 } } });
    if (url.endsWith("/2/tweets")) {
      const body = JSON.parse(String(init?.body));
      if (body.reply && opts.replyFails) return json({ title: "Too Many Requests" }, 429);
      return json({ data: { id: body.reply ? "reply-1" : "main-1" } });
    }
    return json({}, 404);
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = real) };
}

test("X v2 upload: initialize(JSON) -> 4MB multipart appends -> finalize -> STATUS until succeeded", async () => {
  const m = mockX({ statusStates: ["in_progress", "succeeded"] });
  try {
    const id = await uploadVideoChunked(tmpVideo(9 * 1024 * 1024), creds, { sleep: noSleep });
    assert.equal(id, "m1");
    const init = m.calls[0];
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(String(init.body)), {
      media_type: "video/mp4",
      total_bytes: 9 * 1024 * 1024,
      media_category: "tweet_video",
    });
    const appends = m.calls.filter((c) => c.url.endsWith("/append"));
    assert.equal(appends.length, 3, "9 MB in 4 MB segments");
    assert.deepEqual(appends.map((c) => (c.body as FormData).get("segment_index")), ["0", "1", "2"]);
    assert.equal(m.calls.filter((c) => c.url.includes("command=STATUS")).length, 2);
    assert.ok(m.calls.every((c) => c.auth.startsWith("OAuth ")), "every call is OAuth 1.0a signed");
    assert.ok(!m.calls.some((c) => c.url.includes("upload.twitter.com")), "no legacy v1.1 endpoint");
  } finally {
    m.restore();
  }
});

test("X v2 upload: a transcode stuck in_progress fails after the wait budget instead of hanging", async () => {
  const m = mockX({ statusStates: [] });
  try {
    await assert.rejects(
      uploadVideoChunked(tmpVideo(1024), creds, { sleep: noSleep, maxProcessingWaitMs: 0 }),
      /still "pending"/
    );
  } finally {
    m.restore();
  }
});

test("Publish: a failed self-reply still returns the live main post id (so the ledger is written)", async () => {
  const m = mockX({ replyFails: true });
  try {
    const res = await publishNativeVideoThread({
      videoPath: tmpVideo(1024),
      tweetMain: "Order-flow check: 0xabc...1234 $25.0k YES @ 12.0c",
      tweetSelfReply: "Details: https://iyildiz.me/glass/d/x",
      replyDelaySec: 30,
      creds,
      sleep: noSleep,
    });
    assert.equal(res.mainTweetId, "main-1");
    assert.equal(res.replyTweetId, null);
    assert.match(res.replyError ?? "", /429/);
  } finally {
    m.restore();
  }
});

test("Publish: happy path returns both ids and the reply threads under the main post", async () => {
  const m = mockX();
  try {
    const res = await publishNativeVideoThread({
      videoPath: tmpVideo(1024),
      tweetMain: "Order-flow check: 0xabc...1234 $25.0k YES @ 12.0c",
      tweetSelfReply: "Details: https://iyildiz.me/glass/d/x",
      replyDelaySec: 0,
      creds,
      sleep: noSleep,
    });
    assert.deepEqual(res, { mainTweetId: "main-1", replyTweetId: "reply-1" });
    const tweets = m.calls.filter((c) => c.url.endsWith("/2/tweets")).map((c) => JSON.parse(String(c.body)));
    assert.deepEqual(tweets[0].media, { media_ids: ["m1"] });
    assert.equal(tweets[1].reply.in_reply_to_tweet_id, "main-1");
  } finally {
    m.restore();
  }
});
