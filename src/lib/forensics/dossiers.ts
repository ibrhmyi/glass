import fs from "node:fs";
import path from "node:path";
import bundledReplaysJson from "../../../public/data/pmit_replays.json";
import type { AuditDossier, RadarEntry } from "../types";

const REPLAYS_PATH = path.join(process.cwd(), "public", "data", "pmit_replays.json");
const STORE_DIR = path.join(process.cwd(), "bot", "state", "dossiers");
const TRACKED_PATH = path.join(process.cwd(), "bot", "state", "tracked_positions.json");

let replayCache: AuditDossier[] | null = null;

export function loadPmitReplays(): AuditDossier[] {
  if (replayCache) return replayCache;
  try {
    if (fs.existsSync(REPLAYS_PATH)) {
      const raw = JSON.parse(fs.readFileSync(REPLAYS_PATH, "utf-8")) as {
        replays: AuditDossier[];
      };
      replayCache = raw.replays || [];
      return replayCache;
    }
  } catch {
    // fall through to bundled replays
  }
  const bundled = bundledReplaysJson as unknown as { replays?: AuditDossier[] };
  replayCache = bundled.replays || [];
  return replayCache;
}

export function saveDossier(dossier: AuditDossier): void {
  try {
    fs.mkdirSync(STORE_DIR, { recursive: true });
    const safeId = dossier.id.replace(/[^a-zA-Z0-9_-]/g, "_");
    fs.writeFileSync(
      path.join(STORE_DIR, `${safeId}.json`),
      JSON.stringify(dossier, null, 2),
      "utf-8"
    );
  } catch {
    // Graceful no-op on read-only serverless file systems
  }
}

export function loadDossierById(id: string): AuditDossier | null {
  const replays = loadPmitReplays();
  const rHit = replays.find((r) => r.id === id || r.caseId === id);
  if (rHit) return rHit;

  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "_");
  const p = path.join(STORE_DIR, `${safeId}.json`);
  if (fs.existsSync(p)) {
    try {
      return JSON.parse(fs.readFileSync(p, "utf-8")) as AuditDossier;
    } catch {
      return null;
    }
  }
  return null;
}

export function listSavedDossiers(): AuditDossier[] {
  if (!fs.existsSync(STORE_DIR)) return [];
  const files = fs.readdirSync(STORE_DIR).filter((f) => f.endsWith(".json"));
  const out: AuditDossier[] = [];
  for (const fn of files) {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(STORE_DIR, fn), "utf-8")) as AuditDossier;
      out.push(d);
    } catch {
      // skip invalid
    }
  }
  out.sort((a, b) => Date.parse(b.auditedAtUtc) - Date.parse(a.auditedAtUtc));
  return out;
}

export function loadTrackedPositions(): RadarEntry[] {
  if (!fs.existsSync(TRACKED_PATH)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(TRACKED_PATH, "utf-8"));
    return Array.isArray(raw) ? (raw as RadarEntry[]) : [];
  } catch {
    return [];
  }
}

/**
 * Keeps tracked_positions.json bounded: the receipts pass re-queries Gamma for every
 * unresolved entry, so an ever-growing file makes each daily run slower until it times out.
 * - resolved receipts are kept for `resolvedDays` after their last scan (dedup/history)
 * - unresolved positions are dropped `openDays` after their last scan
 * - at most `maxEntries`, newest scans first
 */
export function pruneTrackedPositions(
  entries: RadarEntry[],
  nowMs: number = Date.now(),
  opts: { resolvedDays?: number; openDays?: number; maxEntries?: number } = {}
): RadarEntry[] {
  const resolvedMs = (opts.resolvedDays ?? 14) * 86_400_000;
  const openMs = (opts.openDays ?? 120) * 86_400_000;
  const maxEntries = opts.maxEntries ?? 400;
  return entries
    .filter((e) => {
      const t = Date.parse(e.scannedAtUtc);
      if (!Number.isFinite(t)) return !e.resolved;
      return nowMs - t <= (e.resolved ? resolvedMs : openMs);
    })
    .sort((a, b) => (Date.parse(b.scannedAtUtc) || 0) - (Date.parse(a.scannedAtUtc) || 0))
    .slice(0, maxEntries);
}

export function saveTrackedPositions(entries: RadarEntry[]): void {
  try {
    fs.mkdirSync(path.dirname(TRACKED_PATH), { recursive: true });
    fs.writeFileSync(TRACKED_PATH, JSON.stringify(pruneTrackedPositions(entries), null, 2), "utf-8");
  } catch {
    // Graceful no-op on read-only serverless environments
  }
}
