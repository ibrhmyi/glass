export interface LatestPick {
  dossierId?: string;
  pickedAtUtc?: string;
  liveNetworkReachable?: boolean;
}

export type TargetSource = "explicit" | "pick" | "fallback";

/**
 * Decides whether a dossier may be published LIVE on X.
 * Scans fall back to bundled historical PMIT replays when Polymarket is unreachable, and a
 * pick file can be left over from an earlier day. Posting either as "today's flagship" would
 * present an old case as a fresh live anomaly, so live posts require an explicit --dossier
 * or a pick made by a scan that actually reached the network within `maxAgeHours`.
 */
export function canPublishLive(
  source: TargetSource,
  pick: LatestPick | null,
  nowMs: number = Date.now(),
  maxAgeHours = 12
): { ok: true } | { ok: false; reason: string } {
  if (source === "explicit") return { ok: true };
  if (source === "fallback" || !pick) {
    return { ok: false, reason: "no scan pick found; refusing to post a bundled historical replay" };
  }
  if (pick.liveNetworkReachable !== true) {
    return { ok: false, reason: "latest scan ran offline and picked a historical replay" };
  }
  const t = Date.parse(pick.pickedAtUtc || "");
  if (!Number.isFinite(t)) return { ok: false, reason: "latest pick has no valid timestamp" };
  const ageH = (nowMs - t) / 3_600_000;
  if (ageH > maxAgeHours) {
    return { ok: false, reason: `latest pick is ${ageH.toFixed(1)}h old (max ${maxAgeHours}h)` };
  }
  return { ok: true };
}
