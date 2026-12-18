import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { BASE_PATH } from "../src/lib/config";

export interface RenderResult {
  videoPath: string;
  card16x9Path: string;
  card4x5Path: string;
  framesRendered: number;
  durationSec: number;
}

async function waitForServer(url: string, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok || r.status === 307 || r.status === 308 || r.status === 404) return;
    } catch {
      // retry
    }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`Timed out waiting for Glass render server at ${url}`);
}

function startLocalNextServer(port: number): ChildProcess {
  const nextBin = path.join(process.cwd(), "node_modules", ".bin", "next");
  const child = spawn(nextBin, ["start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: process.cwd(),
    // Never leave stdout/stderr as unread pipes: a full pipe buffer blocks the server
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env },
  });
  return child;
}

function saveCanvasDataUrl(dataUrl: string, outPath: string): void {
  const idx = dataUrl.indexOf(",");
  if (idx === -1) throw new Error("Invalid canvas data URL");
  const buf = Buffer.from(dataUrl.slice(idx + 1), "base64");
  fs.writeFileSync(outPath, buf);
}

/**
 * Renders deterministic 1920x1080 60fps H.264 `.mp4` (720 exact frames = 12s)
 * plus retina `2400x1350` (16:9) and `1600x2000` (4:5) `.png` cards via headless Playwright + ffmpeg.
 */
export async function renderDossierMedia(params: {
  dossierId: string;
  outDir: string;
  serverBaseUrl?: string;
  fps?: number;
  durationSec?: number;
}): Promise<RenderResult> {
  const fps = params.fps ?? 60;
  const durationSec = params.durationSec ?? 12;
  const totalFrames = fps * durationSec;
  fs.mkdirSync(params.outDir, { recursive: true });

  const videoPath = path.join(params.outDir, "video.mp4");
  const card16x9Path = path.join(params.outDir, "card_16x9.png");
  const card4x5Path = path.join(params.outDir, "card_4x5.png");

  let serverProc: ChildProcess | null = null;
  let ff: ChildProcess | null = null;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  let origin = params.serverBaseUrl;
  // Everything after spawning the server sits inside try/finally: a failed startup or
  // Chromium launch previously left `next start` running, so the CI job never exited.
  try {
    if (!origin) {
      const port = 3457;
      origin = `http://127.0.0.1:${port}`;
      serverProc = startLocalNextServer(port);
      const proc = serverProc;
      await Promise.race([
        waitForServer(`${origin}${BASE_PATH || ""}`),
        new Promise<never>((_, rej) =>
          proc.once("exit", (code) => rej(new Error(`Glass render server exited early (code ${code})`)))
        ),
      ]);
    }

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: 1,
    });

    const renderUrl = `${origin}${BASE_PATH}/render/motion?id=${encodeURIComponent(params.dossierId)}`;
    await page.goto(renderUrl, { waitUntil: "networkidle", timeout: 30_000 });
    await page.waitForFunction(() => window.__GLASS_RENDER_READY__ === true, null, {
      timeout: 15_000,
    });

    // 1. Capture Retina 16:9 (2400x1350) & 4:5 (1600x2000) PNG cards directly from offscreen canvas
    const png16x9 = await page.evaluate(() => {
      window.__GLASS_RENDER_CARD__?.("16:9");
      const c = document.getElementById("glass-render-canvas") as HTMLCanvasElement;
      return c.toDataURL("image/png");
    });
    saveCanvasDataUrl(png16x9, card16x9Path);

    const png4x5 = await page.evaluate(() => {
      window.__GLASS_RENDER_CARD__?.("4:5");
      const c = document.getElementById("glass-render-canvas") as HTMLCanvasElement;
      return c.toDataURL("image/png");
    });
    saveCanvasDataUrl(png4x5, card4x5Path);

    // 2. Stream 720 deterministic 1920x1080 frames straight into ffmpeg H.264 encoder
    const ffProc = spawn(
      "ffmpeg",
      [
        "-y",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "-framerate",
        String(fps),
        "-i",
        "pipe:0",
        "-c:v",
        "libx264",
        "-vf",
        "format=yuv420p",
        "-pix_fmt",
        "yuv420p",
        "-color_range",
        "tv",
        "-profile:v",
        "high",
        "-crf",
        "17",
        "-preset",
        "medium",
        "-movflags",
        "+faststart",
        "-r",
        String(fps),
        videoPath,
      ],
      { stdio: ["pipe", "ignore", "pipe"] }
    );
    ff = ffProc;

    let ffErr = "";
    ffProc.stderr.on("data", (chunk: Buffer) => {
      ffErr = (ffErr + chunk.toString()).slice(-4000);
    });
    // If ffmpeg dies, writes raise EPIPE on stdin; surface it via ffDone instead of crashing
    ffProc.stdin.on("error", () => {});

    let ffExited = false;
    const ffDone = new Promise<void>((resolve, reject) => {
      ffProc.on("error", (err) => {
        ffExited = true;
        reject(new Error(`ffmpeg failed to start (is it installed?): ${err.message}`));
      });
      ffProc.on("close", (code) => {
        ffExited = true;
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code}: ${ffErr.slice(-500)}`));
      });
    });
    ffDone.catch(() => {}); // observed below; avoid unhandled rejection while frames render

    for (let f = 0; f < totalFrames; f++) {
      const progress01 = f / (totalFrames - 1);
      const b64 = await page.evaluate((p: number) => {
        window.__GLASS_RENDER_FRAME__?.(p);
        const c = document.getElementById("glass-render-canvas") as HTMLCanvasElement;
        const url = c.toDataURL("image/jpeg", 0.96);
        return url.slice(url.indexOf(",") + 1);
      }, progress01);

      if (ffExited) await ffDone; // throws ffmpeg's real error instead of hanging
      const buf = Buffer.from(b64, "base64");
      if (!ffProc.stdin.write(buf)) {
        // Wait for drain, but bail out if ffmpeg exits meanwhile (drain would never fire)
        await Promise.race([new Promise<void>((res) => ffProc.stdin.once("drain", res)), ffDone]);
      }
    }

    ffProc.stdin.end();
    await ffDone;

    return {
      videoPath,
      card16x9Path,
      card4x5Path,
      framesRendered: totalFrames,
      durationSec,
    };
  } finally {
    if (ff && ff.exitCode === null) ff.kill("SIGKILL");
    if (browser) await browser.close().catch(() => {});
    if (serverProc && serverProc.exitCode === null) {
      serverProc.kill("SIGTERM");
    }
  }
}
