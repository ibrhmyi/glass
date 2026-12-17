import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const MAX_MEM_ITEMS = 400;
const memCache = new Map<string, CacheEntry<unknown>>();

const DISK_CACHE_DIR = path.join(process.cwd(), ".cache", "glass");
let diskAvailable: boolean | null = null;

function ensureDiskDir(): boolean {
  if (diskAvailable !== null) return diskAvailable;
  // GLASS_DISK_CACHE=0 keeps runs hermetic (tests): otherwise results cached on disk by an
  // earlier run (TTL up to minutes) are served back and can mask regressions.
  if (process.env.GLASS_DISK_CACHE === "0") {
    diskAvailable = false;
    return diskAvailable;
  }
  try {
    fs.mkdirSync(DISK_CACHE_DIR, { recursive: true });
    diskAvailable = true;
  } catch {
    diskAvailable = false;
  }
  return diskAvailable;
}

function diskKeyPath(key: string): string {
  const hash = crypto.createHash("sha256").update(key).digest("hex").slice(0, 24);
  return path.join(DISK_CACHE_DIR, `${hash}.json`);
}

export function getCached<T>(key: string): T | null {
  const now = Date.now();
  const mem = memCache.get(key);
  if (mem && mem.expiresAt > now) {
    // LRU touch
    memCache.delete(key);
    memCache.set(key, mem);
    return mem.value as T;
  }
  if (mem) memCache.delete(key);

  if (ensureDiskDir()) {
    try {
      const p = diskKeyPath(key);
      if (fs.existsSync(p)) {
        const raw = JSON.parse(fs.readFileSync(p, "utf-8")) as CacheEntry<T>;
        if (raw.expiresAt > now) {
          setMem(key, raw.value, raw.expiresAt - now);
          return raw.value;
        }
      }
    } catch {
      // Ignore corrupt cache files
    }
  }
  return null;
}

function setMem<T>(key: string, value: T, ttlMs: number): void {
  if (memCache.size >= MAX_MEM_ITEMS) {
    const oldestKey = memCache.keys().next().value;
    if (oldestKey) memCache.delete(oldestKey);
  }
  memCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

export function setCached<T>(key: string, value: T, ttlMs: number, persistToDisk = true): void {
  setMem(key, value, ttlMs);
  if (persistToDisk && ensureDiskDir()) {
    try {
      const p = diskKeyPath(key);
      fs.writeFileSync(
        p,
        JSON.stringify({ value, expiresAt: Date.now() + ttlMs }),
        "utf-8"
      );
    } catch {
      // Ignore read-only filesystem errors in serverless runtimes
    }
  }
}

const inflight = new Map<string, Promise<unknown>>();

/**
 * Read-through cache with request coalescing: concurrent callers for the same key share
 * one in-flight fetch instead of each hitting Polymarket / Polygon RPC / news APIs (a cold
 * /api/radar fan-out runs ~10 audits, each with dozens of upstream calls).
 * Failures are not cached, and the in-flight slot is released either way.
 */
export async function withCache<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>,
  persistToDisk = true
): Promise<T> {
  const hit = getCached<T>(key);
  if (hit !== null) return hit;
  const pending = inflight.get(key) as Promise<T> | undefined;
  if (pending) return pending;
  const p = (async () => {
    try {
      const val = await fetcher();
      setCached(key, val, ttlMs, persistToDisk);
      return val;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}
