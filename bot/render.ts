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
    stdio: "pipe",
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
  let origin = params.serverBaseUrl;
  if (!origin) {
    const port = 3457;
    origin = `http://127.0.0.1:${port}`;
    serverProc = startLocalNextServer(port);
    await waitForServer(`${origin}${BASE_PATH || ""}`);
  }

  const browser = await chromium.launch({ headless: true });
  try {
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
    const ff = spawn(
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
      { stdio: ["pipe", "pipe", "pipe"] }
    );

    let ffErr = "";
    ff.stderr.on("data", (chunk: Buffer) => {
      ffErr += chunk.toString();
    });

    const ffDone = new Promise<void>((resolve, reject) => {
      ff.on("error", reject);
      ff.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code}: ${ffErr.slice(-500)}`));
      });
    });

    for (let f = 0; f < totalFrames; f++) {
      const progress01 = f / (totalFrames - 1);
      const b64 = await page.evaluate((p: number) => {
        window.__GLASS_RENDER_FRAME__?.(p);
        const c = document.getElementById("glass-render-canvas") as HTMLCanvasElement;
        const url = c.toDataURL("image/jpeg", 0.96);
        return url.slice(url.indexOf(",") + 1);
      }, progress01);

      const buf = Buffer.from(b64, "base64");
      if (!ff.stdin.write(buf)) {
        await new Promise<void>((res) => ff.stdin.once("drain", res));
      }
    }

    ff.stdin.end();
    await ffDone;

    return {
      videoPath,
      card16x9Path,
      card4x5Path,
      framesRendered: totalFrames,
      durationSec,
    };
  } finally {
    await browser.close();
    if (serverProc) {
      serverProc.kill("SIGTERM");
    }
  }
}
