/**
 * Luna payout: converts USD₮ to cNGN on Textile FX (Celo mainnet) from the agent wallet and sends the cNGN to the
 * freelancer. Every transaction (approval, swap, transfer) carries the attribution tag.
 *
 *   AGENT_KEY=0x... AMOUNT=1.4 npx tsx examples/payout.ts [--yes]
 *
 * Without --yes it only asks Textile for an indicative price (nothing is signed or sent).
 * Textile's minimum swap size is about $1 of notional, so AMOUNT must be at least ~1 USD₮.
 *
 * Env: AGENT_KEY, AMOUNT (USD₮, human units), RECIPIENT (default: Tochi), MAX_AMOUNT (safety cap, default 5),
 *      SELL_TOKEN / BUY_TOKEN (default USD₮ / cNGN on Celo), LUNA_TAG, CELO_RPC_URL, TEXTILE_API, CHAIN=local
 */
import { randomBytes } from "node:crypto";
import { concat, createPublicClient, createWalletClient, encodeFunctionData, formatUnits, http, parseUnits, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo, foundry } from "viem/chains";
import { fromDataSuffix, toDataSuffix } from "@celo/attribution-tags";
import { erc20Abi } from "../src/index.js";

const yes = process.argv.includes("--yes");
const env = (k: string, d?: string) => process.env[k] ?? d;
const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing env ${k}`); return v; };

const local = env("CHAIN") === "local";
const chain = local ? foundry : celo;
const rpc = env("CELO_RPC_URL", local ? "http://127.0.0.1:8599" : "https://forno.celo.org");
const API = env("TEXTILE_API", "https://api.textilecredit.com/v2")!;
const TAG = env("LUNA_TAG", "celo_2257a4ae2723")!;
const suffix = toDataSuffix(TAG) as Hex;
const sellToken = env("SELL_TOKEN", "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e") as Address; // USD₮
const buyToken = env("BUY_TOKEN", "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f") as Address; // cNGN
const recipient = env("RECIPIENT", "0x3e48eF58d8175E4ba2089A45E14c1Cdc8f98085c") as Address; // Tochi

const account = privateKeyToAccount(need("AGENT_KEY") as Hex);
const pub = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ account, chain, transport: http(rpc) });
const bal = (token: Address, who: Address) => pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] }) as Promise<bigint>;

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Textile ${path} -> HTTP ${res.status}: ${json?.error?.message ?? JSON.stringify(json)} ${json?.error?.details ? JSON.stringify(json.error.details) : ""}`);
  return json.data;
}

/** EIP-712 TakerControl proof (keyless callers): proves we control the taker wallet. Valid 60 s. */
async function takerProof() {
  const nonce = toHex(randomBytes(32));
  const issuedAt = Date.now();
  const signature = await wallet.signTypedData({
    account,
    domain: { name: "Textile Taker Control", version: "1", chainId: chain.id },
    types: { TakerControl: [{ name: "taker", type: "address" }, { name: "chainId", type: "uint256" }, { name: "nonce", type: "bytes32" }, { name: "issuedAt", type: "uint256" }] },
    primaryType: "TakerControl",
    message: { taker: account.address, chainId: BigInt(chain.id), nonce, issuedAt: BigInt(issuedAt) },
  });
  return { nonce, issuedAt, signature };
}

async function sendTagged(to: Address, data: Hex, label: string) {
  const full = concat([data, suffix]);
  const hash = await wallet.sendTransaction({ account, chain, to, data: full });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${label} reverted: ${hash}`);
  const tx = await pub.getTransaction({ hash });
  const tagged = !!fromDataSuffix(tx.input)?.codes.includes(TAG);
  console.log(`  ${label}: ${tagged ? "tagged" : "NOT TAGGED"}  ${hash}`);
  if (!tagged) throw new Error(`${label}: attribution tag missing`);
  return hash;
}

const decIn = (await pub.readContract({ address: sellToken, abi: erc20Abi, functionName: "decimals" })) as number;
const decOut = (await pub.readContract({ address: buyToken, abi: erc20Abi, functionName: "decimals" })) as number;
const sellAmount = parseUnits(need("AMOUNT"), decIn);
if (sellAmount > parseUnits(env("MAX_AMOUNT", "5")!, decIn)) throw new Error("AMOUNT exceeds MAX_AMOUNT safety cap");
const have = await bal(sellToken, account.address);
console.log(`agent ${account.address}  sell ${formatUnits(sellAmount, decIn)} (balance ${formatUnits(have, decIn)})  ->  ${recipient}`);

const base = { chainId: chain.id, sellToken, buyToken, sellAmount: sellAmount.toString() };
const preview = await post("/rfq/preview", base);
console.log(`preview: ${preview.status}${preview.buyAmount ? `  you would receive ~${formatUnits(BigInt(preview.buyAmount), decOut)} cNGN` : ` (${preview.reason ?? ""})`}`);
if (preview.status !== "preview") throw new Error("no indicative price; try a different size or retry later");
if (!yes) { console.log(have < sellAmount ? "DRY RUN (note: the agent wallet does not hold this much yet)" : "DRY RUN (add --yes to convert and pay out)"); process.exit(0); }
if (have < sellAmount) throw new Error("agent wallet does not hold enough of the sell token");

let done = false;
for (let attempt = 1; attempt <= 3 && !done; attempt++) {
  console.log(`firm quote (attempt ${attempt})...`);
  const q = await post("/rfq/request", { ...base, taker: account.address, takerProof: await takerProof() });
  if (q.status !== "quoted") { console.log(`  no quote (${q.reason}); retrying`); await new Promise((r) => setTimeout(r, 2000)); continue; }
  const { quote, transactions, rfqId, claimToken } = q;
  const takerPays = BigInt(quote.takerPays);
  console.log(`  quoted: pay ${formatUnits(takerPays, decIn)}, receive ${formatUnits(BigInt(quote.buyAmount), decOut)} cNGN, expires ${quote.expiresAt}`);

  const allowance = (await pub.readContract({ address: sellToken, abi: erc20Abi, functionName: "allowance", args: [account.address, quote.reactor] })) as bigint;
  if (allowance < takerPays) {
    if (allowance > 0n) await sendTagged(sellToken, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [quote.reactor, 0n] }), "reset approval"); // USDT-style tokens
    await sendTagged(transactions.approval.to, transactions.approval.data, "approve");
  }
  if (Date.now() >= Date.parse(quote.expiresAt)) { console.log("  quote expired during approval; requesting a new one"); continue; }

  // Simulate the swap WITH our tag appended before spending gas: proves the reactor tolerates trailing bytes.
  const swapData = concat([transactions.swap.data as Hex, suffix]);
  try { await pub.call({ account: account.address, to: transactions.swap.to, data: swapData }); }
  catch (e: any) { throw new Error(`Swap simulation FAILED with the attribution tag appended (${e.shortMessage ?? e.message}). Nothing was sent. Do not send an untagged swap if you need the conversion credited.`); }
  console.log("  swap simulation with tag OK");

  const before = await bal(buyToken, account.address);
  const swapHash = await sendTagged(transactions.swap.to, transactions.swap.data as Hex, "swap");
  const received = (await bal(buyToken, account.address)) - before;
  console.log(`  received ${formatUnits(received, decOut)} cNGN`);
  // Courtesy report so Textile reconciles the fill; settlement is detected on-chain either way.
  await fetch(`${API}/rfq/${rfqId}/submit`, { method: "POST", headers: { "content-type": "application/json", "X-Rfq-Claim": claimToken }, body: JSON.stringify({ txHash: swapHash }) }).catch(() => {});
  if (received <= 0n) throw new Error("swap succeeded but no cNGN arrived");

  const recBefore = await bal(buyToken, recipient);
  await sendTagged(buyToken, encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [recipient, received] }), "payout transfer");
  const recAfter = await bal(buyToken, recipient);
  console.log(`PAID: ${recipient} received ${formatUnits(recAfter - recBefore, decOut)} cNGN`);
  done = true;
}
if (!done) throw new Error("could not complete the conversion after 3 attempts");
