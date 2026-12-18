#!/usr/bin/env tsx
import fs from "node:fs";
import path from "node:path";
import { runLiveAudit, scanLiveRadar } from "../src/lib/forensics/audit";
import {
  loadDossierById,
  loadPmitReplays,
  loadTrackedPositions,
  saveDossier,
  saveTrackedPositions,
} from "../src/lib/forensics/dossiers";
import { resolveMarketFromGamma } from "../src/lib/forensics/polymarket";
import { generateXCopy } from "../src/lib/xCopy";
import { canPublishLive, type LatestPick, type TargetSource } from "./pickGuard";
import { renderDossierMedia } from "./render";
import {
  assertMainPostCompliance,
  isDuplicatePost,
  loadPostedLedger,
  publishNativeVideoThread,
  readXCredentials,
  savePostedLedger,
} from "./xApi";

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return undefined;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

async function cmdScan(): Promise<void> {
  console.log("[glass:scan] Scanning active non-sports Polymarket events & PMIT kernel...");
  const res = await scanLiveRadar(15);
  console.log(
    `[glass:scan] Network live=${res.liveNetworkReachable} | candidates=${res.entries.length}` +
      (res.note ? ` | note=${res.note}` : "")
  );

  const top = res.entries.slice(0, 8);
  console.table(
    top.map((e, i) => ({
      rank: i + 1,
      id: e.id,
      regime: e.regime,
      size: `$${Math.round(e.directionalCostUsdc).toLocaleString("en-US")}`,
      vwap: `${(e.vwapPrice * 100).toFixed(1)}c`,
      fdr: `${e.empiricalNoiseFdrPct.toFixed(1)}%`,
      siblings: e.siblingCount,
      virality: e.viralityScore,
    }))
  );

  // Persist selected top dossier ID for downstream render/publish commands
  if (top[0]) {
    const pickPath = path.join(process.cwd(), "bot", "state", "latest_pick.json");
    fs.mkdirSync(path.dirname(pickPath), { recursive: true });
    fs.writeFileSync(
      pickPath,
      JSON.stringify(
        {
          dossierId: top[0].id,
          pickedAtUtc: new Date().toISOString(),
          liveNetworkReachable: res.liveNetworkReachable,
        },
        null,
        2
      ),
      "utf-8"
    );
    console.log(`[glass:scan] Top pick saved: ${top[0].id}`);
  }
}

async function cmdReceipts(): Promise<void> {
  console.log("[glass:receipts] Checking unresolved tracked positions for settlement receipts...");
  const tracked = loadTrackedPositions();
  let newlyResolved = 0;

  for (const entry of tracked) {
    if (entry.resolved) continue;
    try {
      const { market } = await resolveMarketFromGamma({
        kind: "condition_id",
        value: entry.conditionId,
      });
      if (market.resolved) {
        const refreshed = await runLiveAudit(`${entry.conditionId} ${entry.wallet}`);
        entry.resolved = true;
        entry.wonPost = refreshed.focal.wonPost;
        entry.pnlUsdcPost = refreshed.focal.pnlUsdcPost;
        saveDossier(refreshed);
        newlyResolved++;
        console.log(
          `[glass:receipts] RESOLVED RECEIPT: ${refreshed.id} | ${
            refreshed.focal.wonPost ? "WON" : "SETTLED $0"
          } (${refreshed.focal.pnlUsdcPost})`
        );
      }
    } catch {
      // Skip unreachable or transient API failures
    }
  }

  saveTrackedPositions(tracked);
  console.log(
    `[glass:receipts] Checked ${tracked.length} tracked positions; ${newlyResolved} newly resolved.`
  );
}

function readLatestPick(): LatestPick | null {
  const pickPath = path.join(process.cwd(), "bot", "state", "latest_pick.json");
  if (!fs.existsSync(pickPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(pickPath, "utf-8")) as LatestPick;
  } catch {
    return null;
  }
}

function resolveTarget(): { id: string; source: TargetSource; pick: LatestPick | null } {
  const explicit = getArg("--dossier");
  const pick = readLatestPick();
  if (explicit) return { id: explicit, source: "explicit", pick };
  if (pick?.dossierId) return { id: pick.dossierId, source: "pick", pick };
  const replays = loadPmitReplays();
  return { id: replays[0]?.id || "pmit-us-iran-strike-2026", source: "fallback", pick };
}

function resolveTargetDossierId(): string {
  return resolveTarget().id;
}

async function cmdRender(): Promise<void> {
  const dossierId = resolveTargetDossierId();
  const outDir = getArg("--out") || path.join(process.cwd(), "bot", "out", todayStr());
  const serverUrl = getArg("--url");

  let dossier = loadDossierById(dossierId);
  if (!dossier) {
    dossier = await runLiveAudit(dossierId);
  }

  console.log(`[glass:render] Rendering 1080p 60fps MP4 + Retina PNG cards for ${dossier.id}...`);
  const res = await renderDossierMedia({
    dossierId: dossier.id,
    outDir,
    serverBaseUrl: serverUrl,
  });
  console.log(`[glass:render] Done:`);
  console.log(`  video.mp4     -> ${res.videoPath} (${res.framesRendered} frames, ${res.durationSec}s @ 60fps)`);
  console.log(`  card_16x9.png -> ${res.card16x9Path}`);
  console.log(`  card_4x5.png  -> ${res.card4x5Path}`);
}

async function cmdPublish(): Promise<void> {
  const target = resolveTarget();
  const dossierId = target.id;
  const outDir = getArg("--out") || path.join(process.cwd(), "bot", "out", todayStr());
  let postLive = hasFlag("--post") && !hasFlag("--dry-run");
  if (postLive) {
    const gate = canPublishLive(target.source, target.pick);
    if (!gate.ok) {
      console.error(`[glass:publish] Refusing live post for ${dossierId}: ${gate.reason}. Writing a dry-run package instead.`);
      postLive = false;
      process.exitCode = 1;
    }
  }
  const replyDelaySec = Number(getArg("--reply-delay-sec") || "30");

  const dossier = loadDossierById(dossierId);
  if (!dossier) {
    throw new Error(`Dossier "${dossierId}" not found. Run bot:scan or pass --dossier <id>.`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const copy = generateXCopy(dossier);
  const useLongForm = hasFlag("--long-form");
  const mainPostText = useLongForm ? copy.dailyFlagshipMain : copy.dailyFlagship280;
  assertMainPostCompliance(mainPostText);

  const mainTxtPath = path.join(outDir, "tweet_main.txt");
  const replyTxtPath = path.join(outDir, "tweet_self_reply.txt");
  const dossierJsonPath = path.join(outDir, "dossier.json");

  fs.writeFileSync(mainTxtPath, mainPostText + "\n", "utf-8");
  fs.writeFileSync(replyTxtPath, copy.selfReplyPermalink + "\n", "utf-8");
  fs.writeFileSync(dossierJsonPath, JSON.stringify(dossier, null, 2), "utf-8");

  const videoPath = path.join(outDir, "video.mp4");
  const card16x9Path = path.join(outDir, "card_16x9.png");
  const card4x5Path = path.join(outDir, "card_4x5.png");

  if (!fs.existsSync(videoPath)) {
    console.log(`[glass:publish] video.mp4 not yet rendered in ${outDir}; rendering now...`);
    await renderDossierMedia({ dossierId: dossier.id, outDir });
  }

  const creds = readXCredentials();
  if (!postLive || !creds) {
    const modeReason = !postLive
      ? "DRY-RUN"
      : "DRY-RUN (X_API_* credentials not set)";
    console.log(`\n[glass:publish] ${modeReason} package written to ${outDir}`);
    console.table([
      { artifact: "video.mp4", exists: fs.existsSync(videoPath), bytes: fs.existsSync(videoPath) ? fs.statSync(videoPath).size : 0 },
      { artifact: "card_16x9.png", exists: fs.existsSync(card16x9Path), bytes: fs.existsSync(card16x9Path) ? fs.statSync(card16x9Path).size : 0 },
      { artifact: "card_4x5.png", exists: fs.existsSync(card4x5Path), bytes: fs.existsSync(card4x5Path) ? fs.statSync(card4x5Path).size : 0 },
      { artifact: "tweet_main.txt", exists: true, bytes: fs.statSync(mainTxtPath).size },
      { artifact: "tweet_self_reply.txt", exists: true, bytes: fs.statSync(replyTxtPath).size },
      { artifact: "dossier.json", exists: true, bytes: fs.statSync(dossierJsonPath).size },
    ]);
    console.log("--- MAIN POST (0 URLs, 0 EMOJIS, <=280C) ---\n" + mainPostText);
    console.log("\n--- SELF-REPLY #2 (PERMALINK) ---\n" + copy.selfReplyPermalink + "\n");
    return;
  }

  if (isDuplicatePost(dossier.market.conditionId, dossier.focal.wallet, dossier.verdict.postMortemReceipt)) {
    console.log(`[glass:publish] Skipping duplicate post within 7d window for ${dossier.id}`);
    return;
  }

  console.log(`[glass:publish] Uploading video.mp4 & publishing X thread for ${dossier.id}...`);
  const { mainTweetId, replyTweetId, replyError } = await publishNativeVideoThread({
    videoPath,
    tweetMain: mainPostText,
    tweetSelfReply: copy.selfReplyPermalink,
    replyDelaySec,
    creds,
  });

  const ledger = loadPostedLedger();
  ledger.push({
    key: `${dossier.market.conditionId.toLowerCase()}:${dossier.focal.wallet.toLowerCase()}`,
    dossierId: dossier.id,
    postedAtUtc: new Date().toISOString(),
    mode: dossier.verdict.postMortemReceipt ? "RESOLVED_RECEIPT" : "ANOMALY",
    mainTweetId,
    replyTweetId,
  });
  savePostedLedger(ledger);
  console.log(`[glass:publish] Published main=${mainTweetId}, self-reply=${replyTweetId ?? "FAILED"}`);
  if (replyError) {
    // Ledger is already saved, so tomorrow's run will not repost; surface the failure in CI
    console.error(`[glass:publish] Self-reply failed (main post is live): ${replyError}`);
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  if (cmd === "scan") return cmdScan();
  if (cmd === "receipts") return cmdReceipts();
  if (cmd === "render") return cmdRender();
  if (cmd === "publish") return cmdPublish();

  console.error("Usage: tsx bot/cli.ts <scan | receipts | render | publish> [options]");
  process.exit(1);
}

main().catch((err) => {
  console.error("[glass:bot] Fatal error:", err);
  process.exit(1);
});
