import type { NextConfig } from "next";

const BRAND_SLUG = "glass";
const rawBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
const basePath =
  rawBasePath !== undefined
    ? rawBasePath === "/"
      ? ""
      : rawBasePath.replace(/\/+$/, "")
    : `/${BRAND_SLUG}`;

const nextConfig: NextConfig = {
  basePath,
  outputFileTracingRoot: process.cwd(),
  outputFileTracingIncludes: {
    "/**": ["./public/data/**/*", "./bot/state/**/*"],
  },
  poweredByHeader: false,
  images: {
    unoptimized: true,
  },
  async redirects() {
    if (!basePath) return [];
    return [
      {
        source: "/",
        destination: basePath,
        permanent: false,
        basePath: false,
      },
    ];
  },
};

export default nextConfig;
