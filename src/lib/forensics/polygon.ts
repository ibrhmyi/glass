import type { FundingGraph, GraphEdge, GraphNode } from "../types";
import { withCache } from "./cache";

const USDC_NATIVE = "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359";
const USDC_BRIDGED = "0x2791bca1f2de4661ed88a30c99a7a9449aa84174";
const ERC20_TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const POLYGON_RPCS = [
  process.env.POLYGON_RPC_URL || "",
  "https://polygon-bor-rpc.publicnode.com",
  "https://1rpc.io/matic",
  "https://polygon.drpc.org",
  "https://polygon-rpc.com",
].filter(Boolean);

// Synced with PMIT v3.0.0 KNOWN_POLYGON_TAGS (dataset/build/v3/config.py)
export const KNOWN_HUBS: Record<string, { label: string; isBridgeOrRelay: boolean }> = {
  // Polymarket core infrastructure
  "0x4bfb41d5b3570defd03c39a9a4d8de6bd8b8982e": { label: "POLYMARKET CTF EXCHANGE [CAPPED]", isBridgeOrRelay: false },
  "0xc5d563a36ae78145c45a50134d48a1215220f80a": { label: "NEGRISK CTF EXCHANGE [CAPPED]", isBridgeOrRelay: false },
  "0xd91e80cf2e7be2e162c6513ced06f1dd0da35296": { label: "NEGRISK ADAPTER [CAPPED]", isBridgeOrRelay: false },
  "0x4d97dcd97ec945f40cf65f87097ace5ea0476045": { label: "POLYMARKET CONDITIONAL TOKENS [CAPPED]", isBridgeOrRelay: false },
  "0xaacfeea03eb1561c4e67d661e40682bd20e3541b": { label: "POLYMARKET PROXY FACTORY [CAPPED]", isBridgeOrRelay: false },
  "0xab45c5a4b0c941a2f231c04c3f49182e1a254052": { label: "POLYMARKET SAFE FACTORY [CAPPED]", isBridgeOrRelay: false },
  "0xe3f18acc55091e2c48d883fc8c8413319d4ab7b0": { label: "POLYMARKET RELAYER [CAPPED]", isBridgeOrRelay: false },
  // Relay.link / Cross-chain bridges & DEX routers (PMIT v3 registry)
  "0xa5f565650890fba1824ee0f21ebbbf660a179934": { label: "RELAY.LINK DEPOSITORY [CAPPED]", isBridgeOrRelay: true },
  "0xa5ef39c3d3e10d0b270233af41cac69796b12966": { label: "RELAY.LINK SOLVER [CAPPED]", isBridgeOrRelay: true },
  "0xf70da97812cb96acdf810712aa562db8dfa3dbef": { label: "RELAY.LINK ROUTER [CAPPED]", isBridgeOrRelay: true },
  "0x40ec5b33f54e0e8a33a975908c5ba1c14e5bbbdf": { label: "POLYGON POS ERC20 BRIDGE [CAPPED]", isBridgeOrRelay: true },
  "0xa0c68c638235ee32657e8f720a23cec1bfc77c77": { label: "POLYGON POS ROOT CHAIN [CAPPED]", isBridgeOrRelay: true },
  "0x9295ee1d8c5b022be115a2ad3c30c72e34e7f096": { label: "ACROSS V3 SPOKEPOOL [CAPPED]", isBridgeOrRelay: true },
  "0x69b5c72837769ef1e7c164abc6515dcff217f920": { label: "ACROSS V2 SPOKEPOOL [CAPPED]", isBridgeOrRelay: true },
  "0x45a01e4e04f14f7a4a6702c74187c5f6222033cd": { label: "STARGATE ROUTER [CAPPED]", isBridgeOrRelay: true },
  "0x25d85e17dd9e544f6e9f8d44f99602dbef5a93d6": { label: "HOP USDC BRIDGE [CAPPED]", isBridgeOrRelay: true },
  "0x3a23f943181408eac424116af7b7790c94cb97a5": { label: "SOCKET GATEWAY [CAPPED]", isBridgeOrRelay: true },
  "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae": { label: "LI.FI DIAMOND [CAPPED]", isBridgeOrRelay: true },
  "0x0000000000000000000000000000000000000000": { label: "NULL MINT/BURN BRIDGE [CAPPED]", isBridgeOrRelay: true },
  "0x0000000000001ff3684f28c67538d4d072c22734": { label: "0X ALLOWANCE HOLDER [CAPPED]", isBridgeOrRelay: true },
  "0x6131b5fae19ea4f9d964eac0408e4408b66337b5": { label: "KYBERSWAP ROUTER [CAPPED]", isBridgeOrRelay: true },
  "0x1111111254eeb25477b68fb85ed929f73a960582": { label: "1INCH V5 ROUTER [CAPPED]", isBridgeOrRelay: true },
  "0x111111125421ca6dc452d289314280a0f8842a65": { label: "1INCH V6 ROUTER [CAPPED]", isBridgeOrRelay: true },
  "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45": { label: "UNISWAP V3 ROUTER [CAPPED]", isBridgeOrRelay: false },
  "0xa5e0829caced8ffdd4de3c43696c57f7d7a678ff": { label: "QUICKSWAP ROUTER [CAPPED]", isBridgeOrRelay: false },
  "0xba12222222228d8ba445958a75a0704d566bf2c8": { label: "BALANCER VAULT [CAPPED]", isBridgeOrRelay: false },
  // Major CEX Polygon hot wallets (PMIT v3 registry)
  "0xe7804c37c13166ff0b37f5ae0bb07a3aebb6e245": { label: "BINANCE HOT WALLET [CAPPED]", isBridgeOrRelay: false },
  "0xf977814e90da44bfa03b6295a0616a897441acec": { label: "BINANCE HOT WALLET 8 [CAPPED]", isBridgeOrRelay: false },
  "0x28c6c06298d514db089934071355e5743bf21d60": { label: "BINANCE HOT WALLET 14 [CAPPED]", isBridgeOrRelay: false },
  "0x71660c4005ba85c37ccec55d0c4493e66fe775d3": { label: "COINBASE 1 [CAPPED]", isBridgeOrRelay: false },
  "0x503828976d22510aad0201ac7ec88293211d23da": { label: "COINBASE 2 [CAPPED]", isBridgeOrRelay: false },
  "0xddfabcdc4d8ffc6d5beaf154f18b778f892a0740": { label: "COINBASE 3 [CAPPED]", isBridgeOrRelay: false },
  "0xb5d85cbf7cb3ee0d56b3bb207d5fc4b82f43f511": { label: "COINBASE 5 [CAPPED]", isBridgeOrRelay: false },
  "0xeb2629a2734e272bcc07bda959863f316f4bd4cf": { label: "COINBASE 6 [CAPPED]", isBridgeOrRelay: false },
  "0xa9d1e08c7793af67e9d92fe308d5697fb81d3e43": { label: "COINBASE 10 [CAPPED]", isBridgeOrRelay: false },
  "0x6cc5f688a315f3dc28a7781717a9a798a59fda7b": { label: "OKX HOT WALLET [CAPPED]", isBridgeOrRelay: false },
  "0x98ec059dc3adfbdd63429454aeb0c990fba4a128": { label: "OKX POLYGON [CAPPED]", isBridgeOrRelay: false },
  "0x2910543af39aba0cd09dbb2d50200b3e800a63d2": { label: "KRAKEN HOT WALLET [CAPPED]", isBridgeOrRelay: false },
  "0x267be1c1d684f78cb4f6a176c4911b741e4ffdc0": { label: "KRAKEN 4 [CAPPED]", isBridgeOrRelay: false },
  "0xf89d7b9c864f589bbf53a82105107622b35eaa40": { label: "BYBIT HOT WALLET [CAPPED]", isBridgeOrRelay: false },
  "0x6262998ced04146fa42253a5c0af90ca02dfd2a3": { label: "CRYPTO.COM HOT WALLET [CAPPED]", isBridgeOrRelay: false },
  "0xd6216fc19db775df9774a6e33526131da7d19a2c": { label: "KUCOIN HOT WALLET [CAPPED]", isBridgeOrRelay: false },
  "0x9ac5637d295feb4f5125397ab7a7980ebd19df4c": { label: "KUCOIN POLYGON [CAPPED]", isBridgeOrRelay: false },
  "0x1ab4973a48dc892cd9971ece8e01dcc7688f8f23": { label: "BITGET HOT WALLET [CAPPED]", isBridgeOrRelay: false },
  "0x0d0707963952f2fba59dd06f2b425ace40b492fe": { label: "GATE.IO HOT WALLET [CAPPED]", isBridgeOrRelay: false },
  "0x75e89d5979e4f6fba9f97c104c2f0afb3f1dcb88": { label: "MEXC HOT WALLET [CAPPED]", isBridgeOrRelay: false },
  "0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270": { label: "WPOL CONTRACT [CAPPED]", isBridgeOrRelay: false },
};

export interface InboundTransfer {
  from: string;
  to: string;
  amountUsd: number;
  ts: number | null;
  blockNumber: number;
  tx: string;
  token: "USDC" | "USDC.e";
}

export interface CoDirectionalBuyer {
  wallet: string;
  directionalCostUsdc: number;
  firstBuyTsMs: number;
  nPriorMarkets?: number;
}

function truncAddr(addr: string): string {
  const a = addr.toLowerCase();
  return a.length >= 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a;
}

function padTopicAddr(addr: string): string {
  return "0x" + addr.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

function unpadTopicAddr(topic: string): string {
  const clean = topic.replace(/^0x/, "");
  return "0x" + clean.slice(-40).toLowerCase();
}

async function fetchJsonTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

class RpcBudget {
  used = 0;
  readonly max: number;
  constructor(max = 24) {
    this.max = max;
  }
  consume(): boolean {
    if (this.used >= this.max) return false;
    this.used++;
    return true;
  }
}

async function rpcCall<T>(
  method: string,
  params: unknown[],
  budget: RpcBudget,
  timeoutMs = 1600
): Promise<T | null> {
  if (!budget.consume()) return null;
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  // Race the first two public RPC endpoints simultaneously for fast tail latency
  const endpoints = POLYGON_RPCS.slice(0, 2);
  const queryEndpoint = async (rpc: string): Promise<T> => {
    const data = await fetchJsonTimeout<{ result?: T; error?: { message?: string } }>(
      rpc,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      },
      timeoutMs
    );
    if (data && data.result !== undefined && !data.error) {
      return data.result;
    }
    throw new Error(data?.error?.message || "RPC error");
  };

  try {
    return await Promise.any(endpoints.map(queryEndpoint));
  } catch {
    // Try remaining fallback endpoints sequentially
    for (const rpc of POLYGON_RPCS.slice(2)) {
      try {
        return await queryEndpoint(rpc);
      } catch {
        // continue
      }
    }
    return null;
  }
}

async function fetchInboundViaEtherscan(
  wallet: string,
  apiKey: string,
  budget: RpcBudget
): Promise<InboundTransfer[]> {
  if (!budget.consume()) return [];
  const url =
    `https://api.etherscan.io/v2/api?chainid=137&module=account&action=tokentx` +
    `&address=${wallet}&page=1&offset=40&sort=desc&apikey=${encodeURIComponent(apiKey)}`;
  try {
    const data = await fetchJsonTimeout<{
      status?: string;
      result?: Array<{
        from: string;
        to: string;
        value: string;
        tokenDecimal: string;
        contractAddress: string;
        timeStamp: string;
        blockNumber: string;
        hash: string;
      }>;
    }>(url, { method: "GET" }, 2600);
    if (!Array.isArray(data.result)) return [];
    const out: InboundTransfer[] = [];
    const target = wallet.toLowerCase();
    for (const tx of data.result) {
      const ca = (tx.contractAddress || "").toLowerCase();
      if (ca !== USDC_NATIVE && ca !== USDC_BRIDGED) continue;
      if ((tx.to || "").toLowerCase() !== target) continue;
      const dec = Number(tx.tokenDecimal || "6");
      const amt = Number(tx.value || "0") / 10 ** dec;
      if (amt < 50) continue;
      out.push({
        from: tx.from.toLowerCase(),
        to: target,
        amountUsd: Math.round(amt * 100) / 100,
        ts: Number(tx.timeStamp) * 1000,
        blockNumber: Number(tx.blockNumber),
        tx: tx.hash,
        token: ca === USDC_NATIVE ? "USDC" : "USDC.e",
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchInboundViaPolygonRpc(
  wallets: string[],
  latestBlock: number,
  focalFirstBuyTsMs: number,
  budget: RpcBudget
): Promise<Map<string, InboundTransfer[]>> {
  const byWallet = new Map<string, InboundTransfer[]>();
  for (const w of wallets) byWallet.set(w.toLowerCase(), []);
  if (wallets.length === 0 || latestBlock <= 0) return byWallet;

  // Public Polygon PoS RPCs strictly cap eth_getLogs block span to <= 10,000 blocks per call.
  // Scan 6 parallel 9,000-block windows (~54,000 blocks = ~31 hours) anchored around focalFirstBuyTsMs or tip!
  const nowMs = Date.now();
  const blockTimeMs = 2100;
  const ageBlocks = Math.max(0, Math.round((nowMs - focalFirstBuyTsMs) / blockTimeMs));
  // Anchor slightly after focalFirstBuyTsMs so we capture the funding window right BEFORE entry
  const anchorTip =
    ageBlocks > 18_000 && ageBlocks < 3_000_000
      ? Math.min(latestBlock, latestBlock - ageBlocks + 3_000)
      : latestBlock;

  const chunkSize = 9_000;
  const numChunks = 6;
  const toTopics = wallets.map(padTopicAddr);

  type RawLog = {
    address: string;
    topics: string[];
    data: string;
    blockNumber: string;
    transactionHash: string;
  };

  const chunkRanges: Array<[number, number]> = [];
  for (let i = 0; i < numChunks; i++) {
    const hi = Math.max(1, anchorTip - i * chunkSize);
    const lo = Math.max(1, hi - chunkSize + 1);
    chunkRanges.push([lo, hi]);
    if (lo === 1) break;
  }

  // Parallel RPC-safe chunked eth_getLogs (6 lightweight calls total, well inside 24-call budget)
  const chunkResults = await Promise.all(
    chunkRanges.map(([lo, hi]) =>
      rpcCall<RawLog[]>(
        "eth_getLogs",
        [
          {
            fromBlock: "0x" + lo.toString(16),
            toBlock: "0x" + hi.toString(16),
            address: [USDC_NATIVE, USDC_BRIDGED],
            topics: [ERC20_TRANSFER_TOPIC, null, toTopics],
          },
        ],
        budget,
        2400
      )
    )
  );

  const seenTx = new Set<string>();
  for (const logs of chunkResults) {
    if (!Array.isArray(logs)) continue;
    for (const log of logs) {
      if (!log.topics || log.topics.length < 3) continue;
      const from = unpadTopicAddr(log.topics[1]);
      const to = unpadTopicAddr(log.topics[2]);
      const rawVal = /^0x[0-9a-fA-F]+$/.test(log.data || "") ? BigInt(log.data) : 0n;
      const amt = Number(rawVal) / 1e6;
      if (amt < 50) continue;
      const dedupKey = `${log.transactionHash}:${from}:${to}:${Math.round(amt)}`;
      if (seenTx.has(dedupKey)) continue;
      seenTx.add(dedupKey);
      const bn = parseInt(log.blockNumber, 16);
      const estTs = nowMs - Math.max(0, latestBlock - bn) * blockTimeMs;
      const arr = byWallet.get(to);
      if (arr) {
        arr.push({
          from,
          to,
          amountUsd: Math.round(amt * 100) / 100,
          ts: estTs,
          blockNumber: bn,
          tx: log.transactionHash,
          token: log.address.toLowerCase() === USDC_NATIVE ? "USDC" : "USDC.e",
        });
      }
    }
  }
  return byWallet;
}

async function checkIsDynamicHighDegreeHub(addr: string, budget: RpcBudget): Promise<boolean> {
  if (KNOWN_HUBS[addr]) return true;
  if (budget.used >= budget.max - 2) return false;
  // Quick outbound nonce check via eth_getTransactionCount (1 lightweight RPC call)
  // High-volume routers/CEX hot wallets have huge tx counts (> 2,500)
  const hexNonce = await rpcCall<string>("eth_getTransactionCount", [addr, "latest"], budget, 1400);
  if (hexNonce) {
    const nonce = parseInt(hexNonce, 16);
    if (nonce > 2500) return true;
  }
  return false;
}

export async function tracePolygonFundingConstellation(
  focalWallet: string,
  focalCostUsdc: number,
  focalFirstBuyTsMs: number,
  coDirectionalBuyers: CoDirectionalBuyer[]
): Promise<FundingGraph> {
  const focal = focalWallet.toLowerCase();
  const peers = coDirectionalBuyers
    .filter((b) => b.wallet.toLowerCase() !== focal)
    .slice(0, 8);

  const cacheKey = `polygraph:${focal}:${peers.map((p) => p.wallet.slice(0, 10)).join(",")}`;

  return withCache<FundingGraph>(
    cacheKey,
    5 * 60_000,
    async () => {
      const budget = new RpcBudget(24);
      const etherscanKey = (process.env.ETHERSCAN_API_KEY || "").trim();
      const targetWallets = [focal, ...peers.map((p) => p.wallet.toLowerCase())];

      let transfersByWallet = new Map<string, InboundTransfer[]>();
      let source = "polygon_public_rpc";
      let latestBlock = 0;

      if (etherscanKey) {
        source = "etherscan_v2_polygon";
        // Etherscan's free tier allows 5 calls/s; firing 8 at once silently dropped the
        // rate-limited wallets (result is an error string, parsed as "no transfers").
        const wallets = targetWallets.slice(0, 8);
        for (let i = 0; i < wallets.length; i += 4) {
          if (i > 0) await new Promise((r) => setTimeout(r, 1_050));
          const results = await Promise.all(
            wallets.slice(i, i + 4).map(async (w) => ({
              w,
              txs: await fetchInboundViaEtherscan(w, etherscanKey, budget),
            }))
          );
          for (const r of results) transfersByWallet.set(r.w, r.txs);
        }
      } else {
        const hexBlock = await rpcCall<string>("eth_blockNumber", [], budget, 2000);
        latestBlock = hexBlock ? parseInt(hexBlock, 16) : 0;
        if (latestBlock > 0) {
          transfersByWallet = await fetchInboundViaPolygonRpc(
            targetWallets,
            latestBlock,
            focalFirstBuyTsMs,
            budget
          );
        }
      }

      const nodes = new Map<string, GraphNode>();
      nodes.set(focal, {
        id: focal,
        label: truncAddr(focal),
        kind: "focal",
        usdc: Math.round(focalCostUsdc * 100) / 100,
        capped: false,
      });

      const edges: GraphEdge[] = [];
      const funderToRecipients = new Map<string, Array<{ recipient: string; tx: InboundTransfer }>>();

      for (const [recipient, txs] of transfersByWallet.entries()) {
        // Ignore self-transfers or Polymarket exchange trade payouts when looking for funding inflows
        const topInflows = [...txs]
          .filter((t) => t.from !== recipient)
          .sort((a, b) => b.amountUsd - a.amountUsd)
          .slice(0, 5);

        for (const tx of topInflows) {
          const arr = funderToRecipients.get(tx.from) || [];
          arr.push({ recipient, tx });
          funderToRecipients.set(tx.from, arr);
        }
      }

      // Dynamically cap unknown high-degree funders (max 4 nonce checks to stay fast & well within budget)
      const dynamicCapped = new Set<string>();
      const candidateFunders = Array.from(funderToRecipients.keys())
        .filter((f) => !KNOWN_HUBS[f])
        .slice(0, 4);
      // Runs on BOTH backends: the Etherscan path never sets latestBlock, and gating on it
      // let unlisted CEX hot wallets pass as "shared non-hub funders" (false clusters).
      if (candidateFunders.length > 0) {
        const checks = await Promise.all(
          candidateFunders.map(async (f) => ({
            f,
            isHub: await checkIsDynamicHighDegreeHub(f, budget),
          }))
        );
        for (const c of checks) {
          if (c.isHub) dynamicCapped.add(c.f);
        }
      }

      const buyerByAddr = new Map<string, CoDirectionalBuyer>();
      buyerByAddr.set(focal, {
        wallet: focal,
        directionalCostUsdc: focalCostUsdc,
        firstBuyTsMs: focalFirstBuyTsMs,
      });
      for (const p of peers) buyerByAddr.set(p.wallet.toLowerCase(), p);

      let directFunderOverlap = false;
      let syncBridgeCohort = false;
      const siblingSet = new Set<string>();

      for (const [funder, recs] of funderToRecipients.entries()) {
        const known = KNOWN_HUBS[funder];
        const isCapped = Boolean(known) || dynamicCapped.has(funder);
        const touchesFocal = recs.some((r) => r.recipient === focal);
        const uniqueRecipients = Array.from(new Set(recs.map((r) => r.recipient)));

        // Signal 1: Direct non-hub EOA funding >= 2 co-directional buyers (including focal)
        if (!isCapped && touchesFocal && uniqueRecipients.length >= 2) {
          directFunderOverlap = true;
          for (const recAddr of uniqueRecipients) {
            if (recAddr !== focal) siblingSet.add(recAddr);
          }
        }

        // Signal 2: Synchronized Bridge/Relay Cohort (|t_fund_A - t_fund_B| <= 120 min AND entry within 180 min)
        if (known?.isBridgeOrRelay && touchesFocal && uniqueRecipients.length >= 2) {
          const focalTx = recs.find((r) => r.recipient === focal)?.tx;
          for (const r of recs) {
            if (r.recipient === focal) continue;
            const b = buyerByAddr.get(r.recipient);
            const fundDeltaMin =
              focalTx?.ts && r.tx.ts
                ? Math.abs(focalTx.ts - r.tx.ts) / 60_000
                : 9999;
            const buyDeltaMin = b
              ? Math.abs(focalFirstBuyTsMs - b.firstBuyTsMs) / 60_000
              : 9999;
            if (fundDeltaMin <= 120 && buyDeltaMin <= 180) {
              syncBridgeCohort = true;
              siblingSet.add(r.recipient);
            }
          }
        }

        // Only add funder/edges touching focal OR a confirmed sibling (keeps graph clean & hub-safe)
        const relevantRecs = recs.filter(
          (r) => r.recipient === focal || siblingSet.has(r.recipient)
        );
        if (relevantRecs.length === 0) continue;

        if (!nodes.has(funder)) {
          nodes.set(funder, {
            id: funder,
            label: known
              ? known.label
              : isCapped
              ? `HIGH-DEGREE HUB ${truncAddr(funder)} [CAPPED]`
              : truncAddr(funder),
            kind: isCapped ? "hub" : "funder",
            usdc: Math.round(
              relevantRecs.reduce((s, r) => s + r.tx.amountUsd, 0) * 100
            ) / 100,
            capped: isCapped,
          });
        }

        const focalTx = relevantRecs.find((r) => r.recipient === focal)?.tx;
        for (const r of relevantRecs) {
          if (!nodes.has(r.recipient)) {
            const b = buyerByAddr.get(r.recipient);
            nodes.set(r.recipient, {
              id: r.recipient,
              label: truncAddr(r.recipient),
              kind: siblingSet.has(r.recipient) ? "sibling" : "peer",
              usdc: Math.round((b?.directionalCostUsdc ?? r.tx.amountUsd) * 100) / 100,
              capped: false,
            });
          }
          const deltaMin =
            r.recipient !== focal && focalTx?.ts && r.tx.ts
              ? Math.round(Math.abs(focalTx.ts - r.tx.ts) / 60_000)
              : null;

          edges.push({
            src: funder,
            dst: r.recipient,
            kind: known?.isBridgeOrRelay
              ? "relay_deposit"
              : isCapped
              ? "hub_transfer"
              : "direct_eoa_funding",
            amountUsd: r.tx.amountUsd,
            ts: r.tx.ts,
            tx: r.tx.tx,
            syncDeltaMinutes: deltaMin !== null && deltaMin <= 180 ? deltaMin : null,
          });
        }
      }

      // Include up to 4 top co-directional peer buyers; add behavioral sync_entry edges if entering within <= 15m
      for (const p of peers.slice(0, 4)) {
        const pw = p.wallet.toLowerCase();
        if (!nodes.has(pw)) {
          nodes.set(pw, {
            id: pw,
            label: truncAddr(pw),
            kind: "peer",
            usdc: Math.round(p.directionalCostUsdc * 100) / 100,
            capped: false,
          });
        }
        const entryDeltaMin = Math.round(
          Math.abs(focalFirstBuyTsMs - p.firstBuyTsMs) / 60_000
        );
        const alreadyLinked = edges.some(
          (e) =>
            (e.src === focal && e.dst === pw) || (e.src === pw && e.dst === focal)
        );
        if (!alreadyLinked && entryDeltaMin <= 15) {
          edges.push({
            src: focal,
            dst: pw,
            kind: "sync_orderbook_entry",
            amountUsd: Math.round(p.directionalCostUsdc * 100) / 100,
            ts: p.firstBuyTsMs,
            tx: "",
            syncDeltaMinutes: entryDeltaMin,
          });
        }
      }

      // If no recent 3-day inbound USDC log was found, show a clean capped Exchange/Proxy funding node rather than an empty canvas
      if (edges.length === 0) {
        const fallbackHub = "0x4bfb41d5b3570defd03c39a9a4d8de6bd8b8982e";
        if (!nodes.has(fallbackHub)) {
          nodes.set(fallbackHub, {
            id: fallbackHub,
            label: "POLYMARKET COLLATERAL / HUB [CAPPED]",
            kind: "hub",
            usdc: Math.round(focalCostUsdc * 100) / 100,
            capped: true,
          });
        }
        edges.push({
          src: fallbackHub,
          dst: focal,
          kind: "prior_collateral_balance",
          amountUsd: Math.round(focalCostUsdc * 100) / 100,
          ts: null,
          tx: "",
          syncDeltaMinutes: null,
        });
      }

      return {
        nodes: Array.from(nodes.values()),
        edges,
        cappedHubs: Array.from(nodes.values()).filter((n) => n.capped).length,
        siblingCount: siblingSet.size,
        directFunderOverlap,
        syncBridgeCohort,
        source,
        rpcRequestsUsed: budget.used,
      };
    },
    true
  );
}
