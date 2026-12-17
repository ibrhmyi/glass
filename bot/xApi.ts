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
  replyTweetId: string;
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

async function uploadVideoChunked(
  videoPath: string,
  creds: XCredentials
): Promise<string> {
  const uploadUrl = "https://upload.twitter.com/1.1/media/upload.json";
  const fileBuf = fs.readFileSync(videoPath);
  const totalBytes = fileBuf.length;

  // 1. INIT
  const initParams = {
    command: "INIT",
    total_bytes: String(totalBytes),
    media_type: "video/mp4",
    media_category: "tweet_video",
  };
  const initRes = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      Authorization: buildOAuth1Header("POST", uploadUrl, creds, initParams),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(initParams).toString(),
  });
  if (!initRes.ok) {
    throw new Error(`X Media INIT failed (${initRes.status}): ${await initRes.text()}`);
  }
  const initJson = (await initRes.json()) as { media_id_string: string };
  const mediaId = initJson.media_id_string;

  // 2. APPEND (2MB chunks)
  const chunkSize = 2 * 1024 * 1024;
  let segmentIndex = 0;
  for (let offset = 0; offset < totalBytes; offset += chunkSize) {
    const chunk = fileBuf.subarray(offset, Math.min(totalBytes, offset + chunkSize));
    const form = new FormData();
    form.append("command", "APPEND");
    form.append("media_id", mediaId);
    form.append("segment_index", String(segmentIndex));
    form.append("media", new Blob([chunk], { type: "application/octet-stream" }), "chunk.mp4");

    const appendRes = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        Authorization: buildOAuth1Header("POST", uploadUrl, creds),
      },
      body: form,
    });
    if (!appendRes.ok) {
      throw new Error(`X Media APPEND seg ${segmentIndex} failed (${appendRes.status}): ${await appendRes.text()}`);
    }
    segmentIndex++;
  }

  // 3. FINALIZE
  const finParams = { command: "FINALIZE", media_id: mediaId };
  const finRes = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      Authorization: buildOAuth1Header("POST", uploadUrl, creds, finParams),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(finParams).toString(),
  });
  if (!finRes.ok) {
    throw new Error(`X Media FINALIZE failed (${finRes.status}): ${await finRes.text()}`);
  }
  let finJson = (await finRes.json()) as {
    processing_info?: { state: string; check_after_secs?: number; error?: { message?: string } };
  };

  // 4. STATUS polling until succeeded
  while (
    finJson.processing_info &&
    (finJson.processing_info.state === "pending" ||
      finJson.processing_info.state === "in_progress")
  ) {
    const waitSec = Math.max(2, Math.min(15, finJson.processing_info.check_after_secs || 3));
    await new Promise((r) => setTimeout(r, waitSec * 1000));
    const statusUrl = `${uploadUrl}?command=STATUS&media_id=${encodeURIComponent(mediaId)}`;
    const stRes = await fetch(statusUrl, {
      method: "GET",
      headers: { Authorization: buildOAuth1Header("GET", statusUrl, creds) },
    });
    if (!stRes.ok) {
      throw new Error(`X Media STATUS failed (${stRes.status})`);
    }
    finJson = (await stRes.json()) as typeof finJson;
  }

  if (finJson.processing_info?.state === "failed") {
    throw new Error(
      `X Media processing failed: ${finJson.processing_info.error?.message || "unknown"}`
    );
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

export async function publishNativeVideoThread(params: {
  videoPath: string;
  tweetMain: string;
  tweetSelfReply: string;
  replyDelaySec: number;
  creds: XCredentials;
}): Promise<{ mainTweetId: string; replyTweetId: string }> {
  assertMainPostCompliance(params.tweetMain);
  const mediaId = await uploadVideoChunked(params.videoPath, params.creds);

  const mainTweetId = await postTweet(
    {
      text: params.tweetMain,
      media: { media_ids: [mediaId] },
    },
    params.creds
  );

  if (params.replyDelaySec > 0) {
    await new Promise((r) => setTimeout(r, params.replyDelaySec * 1000));
  }

  const replyTweetId = await postTweet(
    {
      text: params.tweetSelfReply,
      reply: { in_reply_to_tweet_id: mainTweetId },
    },
    params.creds
  );

  return { mainTweetId, replyTweetId };
}
