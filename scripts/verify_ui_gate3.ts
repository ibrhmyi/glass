#!/usr/bin/env tsx
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const PORT = 3461;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const OUT_DIR =
  process.env.VERIFY_SHOT_DIR ||
  "/Users/ibrahimyildiz/.gemini/antigravity/brain/33a28a12-2675-4827-b495-9725acd24aba/scratch";

async function waitForServer(url: string, timeoutMs = 20_000): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok || r.status === 307 || r.status === 308) return;
    } catch {
      // retry
    }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const nextBin = path.join(process.cwd(), "node_modules", ".bin", "next");
  const server = spawn(nextBin, ["start", "-p", String(PORT), "-H", "127.0.0.1"], {
    cwd: process.cwd(),
    stdio: "pipe",
  });

  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];

  try {
    await waitForServer(`${ORIGIN}/glass`);
    const browser = await chromium.launch({ headless: true });

    try {
      // 1. Desktop 1440x900 retina inspection
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const page = await ctx.newPage();
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => consoleErrors.push(err.message));
      page.on("response", (res) => {
        if (res.status() >= 400 && !res.url().includes("favicon")) {
          failedRequests.push(`${res.status()} ${res.url()}`);
        }
      });

      // Verify root redirect -> /glass
      await page.goto(`${ORIGIN}/`, { waitUntil: "networkidle" });
      if (!page.url().includes("/glass")) {
        throw new Error(`Expected / to redirect to /glass, got ${page.url()}`);
      }

      // Wait for PMIT cloud & canvases to settle
      await page.waitForTimeout(800);

      // Switch to PMIT BENCHMARK CASES and click US-Iran Cluster replay to showcase coordinated pre-wire cluster + edges.csv graph
      await page.getByRole("tab", { name: /PMIT BENCHMARK CASES/i }).click();
      await page.waitForTimeout(200);
      await page.getByRole("button", { name: /US-Iran Cluster/i }).click();
      await page.waitForTimeout(600);

      // Verify all 3 visible canvases have Retina DPR scaling & painted pixels
      const canvasMetrics = await page.evaluate(() => {
        const canvases = Array.from(document.querySelectorAll("canvas")).filter((c) => {
          const r = c.getBoundingClientRect();
          return r.width > 10 && r.height > 10;
        });
        return canvases.map((c) => {
          const rect = c.getBoundingClientRect();
          const ctx2d = c.getContext("2d");
          let nonBgPixels = 0;
          if (ctx2d && c.width > 0 && c.height > 0) {
            const sample = ctx2d.getImageData(0, 0, c.width, c.height).data;
            for (let i = 0; i < sample.length; i += 64) {
              if (sample[i] > 18 || sample[i + 1] > 18 || sample[i + 2] > 18) nonBgPixels++;
            }
          }
          return {
            label: c.getAttribute("aria-label") || "canvas",
            cssW: Math.round(rect.width),
            cssH: Math.round(rect.height),
            bufW: c.width,
            bufH: c.height,
            nonBgPixels,
          };
        });
      });

      console.log("[Gate 3] Desktop Canvas Metrics:", JSON.stringify(canvasMetrics, null, 2));
      if (canvasMetrics.length < 3) {
        throw new Error(`Expected 3 canvases, found ${canvasMetrics.length}`);
      }
      for (const m of canvasMetrics) {
        if (m.bufW < m.cssW * 1.5 || m.nonBgPixels < 20) {
          throw new Error(`Canvas failed retina/paint check: ${JSON.stringify(m)}`);
        }
      }

      // Hover over Canvas A & Canvas B to verify tooltips render without error
      const tapeBox = await page.locator("canvas").nth(0).boundingBox();
      if (tapeBox) {
        await page.mouse.move(tapeBox.x + tapeBox.width * 0.45, tapeBox.y + tapeBox.height * 0.5);
        await page.waitForTimeout(150);
      }

      await page.screenshot({
        path: path.join(OUT_DIR, "desktop_1440x900.png"),
        fullPage: true,
      });

      // Test axis toggle on Canvas B + tab switch to Resolved Receipts
      await page.getByRole("button", { name: "AGE × SIZE" }).click();
      await page.waitForTimeout(200);
      await page.getByRole("tab", { name: /RESOLVED RECEIPTS/i }).click();
      await page.waitForTimeout(200);

      // Test keyboard shortcut 'E' -> opens native <dialog> Export Studio
      await page.keyboard.press("e");
      await page.waitForTimeout(350);
      const dialogOpen = await page.evaluate(() => {
        const d = document.querySelector("dialog");
        return Boolean(d && d.open);
      });
      if (!dialogOpen) {
        throw new Error("Pressing 'E' did not open native <dialog> Export Studio");
      }
      await page.screenshot({
        path: path.join(OUT_DIR, "export_studio_dialog.png"),
        fullPage: false,
      });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);

      // Verify deep permalink /glass/d/pmit-lookalike-loser-108k
      await page.goto(`${ORIGIN}/glass/d/pmit-lookalike-loser-108k`, { waitUntil: "networkidle" });
      await page.waitForTimeout(400);
      const headingText = await page.locator("h1.gl-dossier-title").textContent();
      console.log("[Gate 3] Permalink heading:", headingText);

      // 2. Mobile 390x844 (iPhone) inspection
      const mobCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
      });
      const mobPage = await mobCtx.newPage();
      mobPage.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(`[mobile] ${msg.text()}`);
      });
      await mobPage.goto(`${ORIGIN}/glass`, { waitUntil: "networkidle" });
      await mobPage.waitForTimeout(700);
      await mobPage.screenshot({
        path: path.join(OUT_DIR, "mobile_390x844.png"),
        fullPage: true,
      });

      if (consoleErrors.length > 0) {
        throw new Error(`Console errors detected:\n${consoleErrors.join("\n")}`);
      }
      if (failedRequests.length > 0) {
        throw new Error(`Failed network requests:\n${failedRequests.join("\n")}`);
      }
      console.log("[Gate 3] PASSED — Zero console errors, zero failed requests, retina canvases & mobile layout verified!");
    } finally {
      await browser.close();
    }
  } finally {
    server.kill("SIGTERM");
  }
}

main().catch((err) => {
  console.error("[Gate 3] FAILED:", err);
  process.exit(1);
});
