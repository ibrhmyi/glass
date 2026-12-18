import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface XCredentials {
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessSecret: string;
}

export interface PostedLedgerEntry {
  key: string; // conditionId:wallet
  dossierId: string;
  postedAtUtc: string;
  mode: "ANOMALY" | "RESOLVED_RECEIPT";
  mainTweetId: string;
  replyTweetId: string | null;
}

const LEDGER_PATH = path.join(process.cwd(), "bot", "state", "posted_ledger.json");

export function readXCredentials(): XCredentials | null {
  const apiKey = (process.env.X_API_KEY || "").trim();
  const apiSecret = (process.env.X_API_SECRET || "").trim();
  const accessToken = (process.env.X_ACCESS_TOKEN || "").trim();
  const accessSecret = (process.env.X_ACCESS_SECRET || "").trim();
  if (!apiKey || !apiSecret || !accessToken || !accessSecret) return null;
  return { apiKey, apiSecret, accessToken, accessSecret };
}

export function loadPostedLedger(): PostedLedgerEntry[] {
  if (!fs.existsSync(LEDGER_PATH)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(LEDGER_PATH, "utf-8"));
    return Array.isArray(raw) ? (raw as PostedLedgerEntry[]) : [];
  } catch {
    return [];
  }
}

export function savePostedLedger(entries: PostedLedgerEntry[]): void {
  fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true });
  fs.writeFileSync(LEDGER_PATH, JSON.stringify(entries, null, 2), "utf-8");
}

export function isDuplicatePost(
  conditionId: string,
  wallet: string,
  isResolvedReceipt: boolean
): boolean {
  const key = `${conditionId.toLowerCase()}:${wallet.toLowerCase()}`;
  const mode = isResolvedReceipt ? "RESOLVED_RECEIPT" : "ANOMALY";
  const sevenDaysMs = 7 * 86_400_000;
  const now = Date.now();
  const ledger = loadPostedLedger();
  return ledger.some(
    (e) =>
      e.key === key &&
      e.mode === mode &&
      now - Date.parse(e.postedAtUtc) < sevenDaysMs
  );
}

/**
 * Governance & X algorithm assertion:
 * Main post must contain ZERO URLs and ZERO emojis.
 */
const BARE_DOMAIN_RE =
  /\b[a-z0-9][a-z0-9-]*\.(?:com|net|org|io|ai|me|co|xyz|gg|app|dev|news|us|uk|tv|fm|so|sh|markets|finance|link|ly)\b/i;

export function assertMainPostCompliance(text: string): void {
  if (/https?:\/\/|www\.|iyildiz\.me|polymarket\.com/i.test(text) || BARE_DOMAIN_RE.test(text)) {
    throw new Error("Compliance violation: main X post must contain ZERO URLs.");
  }
  if (/\p{Extended_Pictographic}/u.test(text)) {
    throw new Error("Compliance violation: X copy must contain ZERO emojis.");
  }
}

function percentEncode(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()
  );
}

function byteOrder(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * RFC 5849 OAuth 1.0a HMAC-SHA1 Authorization header.
 * Parameters are percent-encoded first, then sorted by encoded key and value in
 * byte order (section 3.4.1.3.2) — not locale order, which can reorder `_`, digits
 * and mixed case differently and silently break the signature.
 * `nonce` / `timestamp` are injectable for deterministic tests only.
 */
export function buildOAuth1Header(
  method: string,
  url: string,
  creds: XCredentials,
  extraParams: Record<string, string> = {},
  fixed: { nonce?: string; timestamp?: string } = {}
): string {
  const parsedUrl = new URL(url);
  const baseUrl = `${parsedUrl.protocol}//${parsedUrl.host.toLowerCase()}${parsedUrl.pathname}`;
  const oauthParams: Record<string, string> = {
    oauth_consumer_key: creds.apiKey,
    oauth_nonce: fixed.nonce ?? crypto.randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: fixed.timestamp ?? Math.floor(Date.now() / 1000).toString(),
    oauth_token: creds.accessToken,
    oauth_version: "1.0",
  };

  const allParams: Array<[string, string]> = [];
  parsedUrl.searchParams.forEach((v, k) => allParams.push([percentEncode(k), percentEncode(v)]));
  for (const [k, v] of Object.entries(extraParams)) allParams.push([percentEncode(k), percentEncode(v)]);
  for (const [k, v] of Object.entries(oauthParams)) allParams.push([percentEncode(k), percentEncode(v)]);

  allParams.sort((a, b) => byteOrder(a[0], b[0]) || byteOrder(a[1], b[1]));
  const paramString = allParams.map(([k, v]) => `${k}=${v}`).join("&");

  const sigBase = [
    method.toUpperCase(),
    percentEncode(baseUrl),
    percentEncode(paramString),
  ].join("&");

  const signingKey = `${percentEncode(creds.apiSecret)}&${percentEncode(creds.accessSecret)}`;
  const signature = crypto.createHmac("sha1", signingKey).update(sigBase).digest("base64");
  oauthParams.oauth_signature = signature;

  const headerParts = Object.keys(oauthParams)
    .sort()
    .map((k) => `${percentEncode(k)}="${percentEncode(oauthParams[k])}"`);

  return `OAuth ${headerParts.join(", ")}`;
}

const MEDIA_BASE = "https://api.x.com/2/media/upload";

interface ProcessingInfo {
  state: string;
  check_after_secs?: number;
  error?: { message?: string };
}

/** v2 responses nest under `data`; tolerate the legacy flat shape too. */
function readProcessingInfo(json: unknown): ProcessingInfo | undefined {
  const j = json as { data?: { processing_info?: ProcessingInfo }; processing_info?: ProcessingInfo };
  return j?.data?.processing_info ?? j?.processing_info;
}

/**
 * Chunked MP4 upload on the X API v2 media endpoints (initialize -> append -> finalize ->
 * STATUS poll). The legacy `command=INIT|APPEND|FINALIZE` protocol on upload.twitter.com /
 * POST /2/media/upload is documented by X as the previous protocol.
 * JSON and multipart bodies are not part of the OAuth 1.0a signature base, so only query
 * parameters are signed.
 */
export async function uploadVideoChunked(
  videoPath: string,
  creds: XCredentials,
  opts: { maxProcessingWaitMs?: number; sleep?: (ms: number) => Promise<void> } = {}
): Promise<string> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxWaitMs = opts.maxProcessingWaitMs ?? 10 * 60_000;
  const fileBuf = fs.readFileSync(videoPath);
  const totalBytes = fileBuf.length;

  // 1. INITIALIZE (JSON body)
  const initUrl = `${MEDIA_BASE}/initialize`;
  const initRes = await fetch(initUrl, {
    method: "POST",
    headers: {
      Authorization: buildOAuth1Header("POST", initUrl, creds),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ media_type: "video/mp4", total_bytes: totalBytes, media_category: "tweet_video" }),
  });
  if (!initRes.ok) {
    throw new Error(`X Media INIT failed (${initRes.status}): ${await initRes.text()}`);
  }
  const initJson = (await initRes.json()) as { data?: { id?: string }; media_id_string?: string };
  const mediaId = initJson.data?.id ?? initJson.media_id_string;
  if (!mediaId) throw new Error("X Media INIT returned no media id");

  // 2. APPEND (multipart, 4 MB segments; server max is 8 MB)
  const chunkSize = 4 * 1024 * 1024;
  const appendUrl = `${MEDIA_BASE}/${encodeURIComponent(mediaId)}/append`;
  let segmentIndex = 0;
  for (let offset = 0; offset < totalBytes; offset += chunkSize) {
    const chunk = fileBuf.subarray(offset, Math.min(totalBytes, offset + chunkSize));
    const form = new FormData();
    form.append("segment_index", String(segmentIndex));
    form.append("media", new Blob([chunk], { type: "application/octet-stream" }), "chunk.mp4");
    const appendRes = await fetch(appendUrl, {
      method: "POST",
      headers: { Authorization: buildOAuth1Header("POST", appendUrl, creds) },
      body: form,
    });
    if (!appendRes.ok) {
      throw new Error(`X Media APPEND seg ${segmentIndex} failed (${appendRes.status}): ${await appendRes.text()}`);
    }
    segmentIndex++;
  }

  // 3. FINALIZE
  const finUrl = `${MEDIA_BASE}/${encodeURIComponent(mediaId)}/finalize`;
  const finRes = await fetch(finUrl, {
    method: "POST",
    headers: { Authorization: buildOAuth1Header("POST", finUrl, creds) },
  });
  if (!finRes.ok) {
    throw new Error(`X Media FINALIZE failed (${finRes.status}): ${await finRes.text()}`);
  }
  let info = readProcessingInfo(await finRes.json());

  // 4. STATUS polling, bounded so a stuck transcode cannot burn the whole CI job
  const deadline = Date.now() + maxWaitMs;
  while (info && (info.state === "pending" || info.state === "in_progress")) {
    if (Date.now() >= deadline) {
      throw new Error(`X Media processing still "${info.state}" after ${Math.round(maxWaitMs / 1000)}s`);
    }
    const waitSec = Math.max(1, Math.min(15, info.check_after_secs || 3));
    await sleep(waitSec * 1000);
    const statusUrl = `${MEDIA_BASE}?command=STATUS&media_id=${encodeURIComponent(mediaId)}`;
    const stRes = await fetch(statusUrl, {
      method: "GET",
      headers: { Authorization: buildOAuth1Header("GET", statusUrl, creds) },
    });
    if (!stRes.ok) {
      throw new Error(`X Media STATUS failed (${stRes.status})`);
    }
    info = readProcessingInfo(await stRes.json());
  }

  if (info?.state === "failed") {
    throw new Error(`X Media processing failed: ${info.error?.message || "unknown"}`);
  }

  return mediaId;
}

async function postTweet(
  payload: Record<string, unknown>,
  creds: XCredentials
): Promise<string> {
  const tweetUrl = "https://api.x.com/2/tweets";
  const res = await fetch(tweetUrl, {
    method: "POST",
    headers: {
      Authorization: buildOAuth1Header("POST", tweetUrl, creds),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`X POST /2/tweets failed (${res.status}): ${await res.text()}`);
  }
  const json = (await res.json()) as { data?: { id?: string } };
  if (!json.data?.id) throw new Error("X API returned no tweet id");
  return json.data.id;
}

/**
 * Posts the native-video main post, then the permalink self-reply.
 * Once the main post exists it is NEVER reported as a thrown error: the caller must record
 * it in the dedup ledger, otherwise the next scheduled run would post the same thread again.
 * A failed self-reply is returned as `replyError` instead.
 */
export async function publishNativeVideoThread(params: {
  videoPath: string;
  tweetMain: string;
  tweetSelfReply: string;
  replyDelaySec: number;
  creds: XCredentials;
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ mainTweetId: string; replyTweetId: string | null; replyError?: string }> {
  const sleep = params.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  assertMainPostCompliance(params.tweetMain);
  const mediaId = await uploadVideoChunked(params.videoPath, params.creds, { sleep });

  const mainTweetId = await postTweet(
    {
      text: params.tweetMain,
      media: { media_ids: [mediaId] },
    },
    params.creds
  );

  try {
    if (params.replyDelaySec > 0) await sleep(params.replyDelaySec * 1000);
    const replyTweetId = await postTweet(
      {
        text: params.tweetSelfReply,
        reply: { in_reply_to_tweet_id: mainTweetId },
      },
      params.creds
    );
    return { mainTweetId, replyTweetId };
  } catch (err) {
    return {
      mainTweetId,
      replyTweetId: null,
      replyError: err instanceof Error ? err.message : String(err),
    };
  }
}
