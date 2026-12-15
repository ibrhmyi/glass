export const BRAND_SLUG = "glass";
export const BRAND_NAME = "GLASS";
export const PMIT_VERSION_LABEL = "PMIT V3.0 (V4-READY)";
export const PMIT_CORPUS_TAG = "72.7M FILLS · 1,450 FUNDED WALLETS · 11,690 CONTROLS";

const rawBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
export const BASE_PATH =
  rawBasePath !== undefined
    ? rawBasePath === "/"
      ? ""
      : rawBasePath.replace(/\/+$/, "")
    : `/${BRAND_SLUG}`;

export const PUBLIC_ORIGIN = (
  process.env.NEXT_PUBLIC_SITE_ORIGIN || "https://iyildiz.me"
).replace(/\/+$/, "");

export function withBasePath(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (!BASE_PATH) return normalized;
  if (normalized === BASE_PATH || normalized.startsWith(`${BASE_PATH}/`)) {
    return normalized;
  }
  return `${BASE_PATH}${normalized}`;
}

export function apiUrl(path: string): string {
  return withBasePath(path.startsWith("/api") ? path : `/api${path.startsWith("/") ? path : `/${path}`}`);
}

export function dataUrl(filename: string): string {
  return withBasePath(`/data/${filename.replace(/^\/+/, "")}`);
}

export function permalinkUrl(auditId: string): string {
  return `${PUBLIC_ORIGIN}${withBasePath(`/d/${encodeURIComponent(auditId)}`)}`;
}

export function displayBrandUrl(): string {
  const host = PUBLIC_ORIGIN.replace(/^https?:\/\//, "");
  return `${host}${BASE_PATH || ""}`;
}
