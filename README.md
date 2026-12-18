# GLASS (`iyildiz.me/glass`)

**Empirically Calibrated Prediction-Market Forensic Audit & X Growth Engine** powered by **PMIT v2.0.0** (`72.7M` fills, `111` cases, `35,172` precise reliable episodes, `12,667` hard negatives, `416` funding edges).

---

## Product Thesis

Numerator-only Polymarket trackers alert whenever a fresh wallet bets `>= $5,000` while ignoring:
1. **The Denominator:** `5,901` lookalike fresh-wallet losers in PMIT precise tables that went straight to `$0`, plus `176` pure-luck placebo winners on weather and short-horizon crypto markets.
2. **The Wire Clock:** `13` of `40` public claim contradictions in PMIT were post-wire latency arbitrage misread as pre-public insight.
3. **Polygon Funding Topology:** Single isolated exchange withdrawals vs. shared non-hub EOA funders and synchronized Relay/bridge cohorts.

**Glass** reconstructs net economic exposure (`econ_view`, stripping full-set YES+NO arbitrage), traces hub-safe Polygon USDC funding graphs (`chainid = 137`), cross-checks public wire timestamps, benchmarks every trade deterministically against PMIT v2.0.0 in `< 5ms`, and renders three linked 60fps interactive canvases + a 4-second X Reply-Sniper Studio and an autonomous `1080p` `60fps` `.mp4` bot.

---

## Architecture

| Subsystem | Location | Purpose |
|---|---|---|
| **1. PMIT Kernel Compiler** | `scripts/compile_pmit_kernel.py` -> `public/data/` | Zero-dependency Python 3 compiler producing `pmit_kernel.json` (stratified survival grids + 6D k-NN twin index), `pmit_cloud.json` (7,556 real PMIT episodes), and `pmit_replays.json` (6 iconic ground-truth dossiers). |
| **2. Live Forensic Pipeline** | `src/lib/forensics/`, `src/app/api/` | Polymarket Gamma + Data API v2 resolver, market hygiene filter (excludes sports & short-crypto candles from radar), economic-view netting, dual-backend hub-safe Polygon tracer (`ETHERSCAN_API_KEY` or zero-key Polygon JSON-RPC), public wire clock (Google News RSS + GDELT Doc 2.0), deterministic 4-regime verdict engine. |
| **3. `#0a0a0a` Web App & 3 Canvases** | `src/components/`, `src/app/` | Editorial monochrome hairline UI (`iyildiz.me` tokens + optical prism scanline), 3 Retina 60fps canvases (Microstructure Tape with WebAudio micro-ticks, 7,556-point Denominator Cloud, Verlet Polygon Funding Constellation), keyboard precision (`/`, `Space`, `1/2/3`, `E`, `M`), deep permalinks (`/glass/d/<id>`). |
| **4. X Reply-Sniper Studio** | `src/components/ExportStudioDialog.tsx`, `src/lib/canvasRenderer.ts` | Native `<dialog>` studio exporting pixel-exact offscreen Canvas retina PNG cards (`16:9` `2400x1350`, `4:5` `1600x2000`), 12s 60fps motion videos, and 3 zero-emoji X copy formats (Reply Sniper, Flagship Main Post with 0 URLs, Self-Reply #2 Permalink). |
| **5. Autonomous Daily Bot** | `bot/`, `bot/daily_glass.workflow.yml` (parked; see [activation](./docs/DEPLOY.md#activating-github-actions)) | `bot:scan`, `bot:receipts`, `bot:render` (headless Playwright + `ffmpeg` `1080p` `60fps` H.264 `.mp4`), and `bot:publish` (chunked X Media Upload + X API v2 native-video main post + delayed Self-Reply #2 permalink + 7-day deduplication ledger). |

---

## Quick Start

```bash
# 1. Install dependencies & Chromium
npm install
npx playwright install chromium

# 2. (Optional) Recompile PMIT v2.0.0 static artifacts from local PMIT release directory
npm run compile:kernel

# 3. Run automated verification suites
#    Gate 1 kernel + Gate 2 forensics (live network), plus offline suites for hygiene,
#    econ netting, wire clock, Polygon tracing, wallet history, screener, cache,
#    X copy/compliance, OAuth signing and the v2 media upload/publish flow
npm test
npm run typecheck

# 4. Run dev server (serves at http://localhost:3000/glass; / redirects to /glass)
npm run dev

# 5. Production build & autonomous daily bot dry-run (generates 1080p60 MP4 + retina PNGs)
npm run build
npm run bot:scan
npm run bot:render
npm run bot:publish -- --dry-run
```

---

## Governance & Legal Safety

- **Empirical classification only:** Never outputs defamatory claims or accuses any person of wrongdoing. Every classification cites exact matched-stratum PMIT base rates and nearest historical twins.
- **Zero personal names:** Displays only public `0x...` wallet addresses, truncated hex, pseudonymous user-set Gamma handles, and cited public news headlines.
- **Transparent math:** Every false-alarm base rate, tail percentile, and L2 nearest neighbor traces deterministically to `public/data/pmit_kernel.json`.

See [docs/DEPLOY.md](./docs/DEPLOY.md) for Vercel proxy setup at `iyildiz.me/glass`, standalone domain migration (`glass.markets`), environment variables, and the 30-day X growth operating playbook.
