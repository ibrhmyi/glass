import { ImageResponse } from "next/og";

export const runtime = "edge";
export const alt = "GLASS — Live Polymarket Smart-Money Screener";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          backgroundColor: "#06070a",
          backgroundImage:
            "radial-gradient(circle at 50% 0%, rgba(130,170,255,0.20), transparent 55%), radial-gradient(circle at 85% 20%, rgba(242,201,125,0.12), transparent 45%)",
          color: "#f3f4f6",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 12,
                border: "1px solid rgba(255,255,255,0.28)",
                background:
                  "linear-gradient(135deg, rgba(130,170,255,0.32), rgba(255,255,255,0.16), rgba(242,201,125,0.28))",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 20,
              }}
            >
              <svg width="20" height="20" viewBox="0 0 12 12" fill="none">
                <path
                  d="M6 1L11 9.5H1L6 1Z"
                  stroke="rgba(255,255,255,0.92)"
                  strokeWidth="1.2"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <div style={{ fontSize: 28, fontWeight: 600, letterSpacing: "0.2em" }}>GLASS</div>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "8px 18px",
              borderRadius: 999,
              border: "1px solid rgba(110,231,183,0.3)",
              background: "rgba(110,231,183,0.08)",
              color: "#6ee7b7",
              fontSize: 18,
            }}
          >
            LIVE SCREENER
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
          <div style={{ fontSize: 58, fontWeight: 600, lineHeight: 1.1, letterSpacing: "-0.02em" }}>
            Polymarket Smart-Money &amp; Whale Flow
          </div>
          <div style={{ fontSize: 24, color: "#8b919e", lineHeight: 1.4, maxWidth: 880 }}>
            Real-time $25k+ sweeps, Top-50 PnL trader consensus, 24h volume spikes, and empirical
            order-flow audits calibrated on PMIT v3.
          </div>
        </div>

        <div style={{ display: "flex", gap: 16 }}>
          {["$25k+ Whale Sweeps", "Top-50 PnL Consensus", "24h Volume Spikes", "Polygon Graph"].map(
            (pill) => (
              <div
                key={pill}
                style={{
                  padding: "12px 20px",
                  borderRadius: 999,
                  border: "1px solid rgba(255,255,255,0.14)",
                  background: "rgba(255,255,255,0.05)",
                  fontSize: 18,
                  color: "#c8ccd4",
                }}
              >
                {pill}
              </div>
            )
          )}
        </div>
      </div>
    ),
    { ...size }
  );
}
