import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "GLASS — Prediction-Market Order-Flow Forensics | PMIT v3.0",
  description:
    "Empirically calibrated prediction-market forensic audit engine powered by PMIT v3.0 (v4-ready: 72.7M fills, 1,450 Polygon funded wallets, 11,690 matched controls, 5,901 lookalike losers).",
};

export const viewport: Viewport = {
  themeColor: "#0a0a0a",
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
