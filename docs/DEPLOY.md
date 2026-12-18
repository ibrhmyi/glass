# Deploying Glass to `iyildiz.me/glass` & X Operating Playbook

## 1. Deploy Glass to Vercel

1. Push this repo to GitHub (`ibrhmyi/glass`).
2. Import the repository in Vercel with the default Next.js preset (`next build`).
3. Leave `NEXT_PUBLIC_BASE_PATH` unset (defaults to `/${BRAND_SLUG}` = `/glass`) and set:
   - `NEXT_PUBLIC_SITE_ORIGIN=https://iyildiz.me`

### Exact 2-Entry Rewrite Block for `ibrhmyi/portfolio/vercel.json`

Add these two entries inside `"rewrites"` in `ibrhmyi/portfolio/vercel.json` (above any catch-all rewrite):

```json
{
  "rewrites": [
    { "source": "/glass", "destination": "https://<your-glass-deployment>.vercel.app/glass" },
    { "source": "/glass/:path*", "destination": "https://<your-glass-deployment>.vercel.app/glass/:path*" }
  ]
}
```

Every static asset (`/_next/static/...`), PMIT data file (`/glass/data/pmit_cloud.json`), API route (`/glass/api/audit`, `/glass/api/radar`), and deep permalink (`/glass/d/<audit_id>`) resolves cleanly under `https://iyildiz.me/glass`.

### Standalone Domain Migration (e.g. `glass.markets`)

When migrating to a dedicated root domain later, change **zero application code** — simply set two environment variables in Vercel:

```bash
NEXT_PUBLIC_BASE_PATH="/"
NEXT_PUBLIC_SITE_ORIGIN="https://glass.markets"
```

(Or rename `BRAND_SLUG` in `src/lib/config.ts` and `next.config.ts`.)

---

## 2. Environment Variables

### Web App (Vercel) — All Optional Out of the Box

| Variable | Required | Default | Notes |
|---|---|---|---|
| `NEXT_PUBLIC_BASE_PATH` | No | `/glass` | Set to `/` for root domain hosting. |
| `NEXT_PUBLIC_SITE_ORIGIN` | No | `https://iyildiz.me` | Used for permalink generation & card footer signature. |
| `ETHERSCAN_API_KEY` | No (Upgrade) | *(empty)* | Upgrades Polygon funding trace from zero-key public JSON-RPC to Etherscan API V2 (`chainid=137`). |
| `POLYGON_RPC_URL` | No | PublicNode / 1RPC / dRPC pool | Optional dedicated Alchemy/QuickNode Polygon RPC endpoint. |
| `POLYMARKET_GAMMA_URL` | No | `https://gamma-api.polymarket.com` | Optional mirror/proxy override if hosting from a geo-restricted network. |
| `POLYMARKET_DATA_URL` | No | `https://data-api.polymarket.com` | Optional mirror/proxy override. |

### Autonomous Daily X Bot (GitHub Actions Secrets)

Configure these 4 OAuth 1.0a User Context secrets in **Repository Settings -> Secrets and variables -> Actions** for `.github/workflows/daily_glass.yml`. Live posting also requires the repository **variable** `GLASS_BOT_LIVE=true` (Settings -> Secrets and variables -> Actions -> Variables); without it every scheduled run stays a `--dry-run` that uploads the rendered package as an artifact:

- `X_API_KEY` (Consumer Key)
- `X_API_SECRET` (Consumer Secret)
- `X_ACCESS_TOKEN` (Read + Write Access Token)
- `X_ACCESS_SECRET` (Access Token Secret)
- Optional: `ETHERSCAN_API_KEY`, `POLYGON_RPC_URL`

> **Cost & Algorithm Engineering:** Main posts intentionally omit all external URLs so X's ranking model grants full native-video dwell weight AND X API v2 charges the native media rate (`$0.015`/post) instead of the external-link surcharge (`$0.20`/post). The deep permalink (`https://iyildiz.me/glass/d/<id>`) is automatically posted 30 seconds later in **Self-Reply #2**.

### Activating GitHub Actions

Both workflows are parked in `bot/` (`bot/daily_glass.workflow.yml`, `bot/ci.workflow.yml`) because pushing files under `.github/workflows/` requires a token with the `workflow` scope. To activate them:

```bash
gh auth refresh -s workflow
mkdir -p .github/workflows
git mv bot/daily_glass.workflow.yml .github/workflows/daily_glass.yml
git mv bot/ci.workflow.yml .github/workflows/ci.yml
git commit -m "ci: activate CI and daily bot workflows" && git push
```

- `ci.yml` runs typecheck, `npm test`, and `next build` on every push to `main` and every PR.
- `daily_glass.yml` runs the morning flagship (13:30 UTC: scan -> receipts -> render -> publish) and the evening receipts pass (22:30 UTC: receipts only, no post). Runs are serialized, and `bot/state/` is always committed back so the 7-day dedup ledger survives failed steps.

---

## 3. 30-Day `0 -> 5,000` Followers X Operating Playbook

### Daily Cadence (High Signal, Zero Slop)

1. **09:30 ET — Automated Morning Flagship (`1080p` `60fps` MP4):**
   - Triggered automatically by `.github/workflows/daily_glass.yml` (`bot:scan` -> `bot:render` -> `bot:publish --post`).
   - Targets either **(a)** a rare multi-wallet `COORDINATED PRE-WIRE CLUSTER`, or **(b)** a massive `$25k+` solo fresh-wallet bet on a high-attention geopolitics/tech/macro contract contrasted against PMIT's exact false-alarm base rate.
   - Zero URLs in main post; permalink dropped in Self-Reply #2 after 30s.

2. **5x Daily — 4-Second Reply-Sniper Drops (Highest 0 -> 2,000 Growth Lever):**
   - Turn on notifications for `@Polymarket`, `@unusual_whales`, `@WatcherGuru`, and breaking political/macro Polymarket threads.
   - Within 10–15 minutes of a viral *"INSIDER WALLET JUST BET $40K ON X"* tweet:
     1. Copy the market URL or `0x...` address into `iyildiz.me/glass` (paste auto-runs in `< 4s`).
     2. Press `E` to open the **X Reply-Sniper Studio**.
     3. Click **COPY PNG TO CLIPBOARD** (`16:9` retina card) and **COPY** on Tab `1. REPLY SNIPER`.
     4. Reply directly under the viral thread with the retina card + dry 4-line empirical data drop (zero links, zero emojis, zero self-promotion).
   - **Why it converts:** Readers bookmark clinical denominator checks (`"136 of 154 matched fresh wallets settled at $0"`) and click your profile bio (`iyildiz.me/glass`) because you brought receipts while everyone else posted speculation.

3. **18:30 ET — Automated Evening Post-Mortem Receipt (`bot:receipts`):**
   - Whenever a previously scanned `$15k+` fresh-wallet whale resolves to `$0.00` (or a flagged cluster resolves to `$1.00`), publish the **Post-Mortem Receipt** card/video.
   - Numerator-only alert bots silently delete or ignore losing alerts. Consistently posting `$0` settlement receipts builds unmatched credibility and repeat profile visits.

### Weekly Quality Checklist
- Never speculate on personal identities or accuse anyone of a crime — stick strictly to empirical base rates, Polygon topology, and wire timestamps.
- Pin the strongest **Post-Mortem Receipt** or **PMIT Benchmark Case** (`US-Iran Cluster` vs. `Lookalike Wipeout $108K`) to your profile with `iyildiz.me/glass` in the profile bio.
- Track weekly bookmark-to-impression ratio (`>= 1.5%` indicates strong reply-sniper product-market fit) and double down on market categories generating the highest reply engagement.
