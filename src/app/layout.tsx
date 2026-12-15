import type { Metadata, Viewport } from "next";
import { BASE_PATH, PUBLIC_ORIGIN } from "@/lib/config";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(`${PUBLIC_ORIGIN}${BASE_PATH || ""}/`),
  title: "GLASS — Polymarket Smart-Money Screener",
  description:
    "Live $25k+ Polymarket whale sweeps, Top-50 PnL smart-money consensus, 24h volume spikes, and empirical order-flow audits.",
  openGraph: {
    title: "GLASS — Polymarket Smart-Money Screener",
    description:
      "Track live $25k+ whale sweeps, Top-50 PnL consensus, and 24h volume spikes across Polymarket.",
    type: "website",
    siteName: "GLASS",
  },
  twitter: {
    card: "summary_large_image",
    title: "GLASS — Polymarket Smart-Money Screener",
    description:
      "Live $25k+ Polymarket whale sweeps, Top-50 PnL consensus, and 24h volume spikes.",
  },
};

export const viewport: Viewport = {
  themeColor: "#06070a",
  colorScheme: "dark",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <div className="gl-grain" aria-hidden="true" />
        {children}
      </body>
    </html>
  );
}
