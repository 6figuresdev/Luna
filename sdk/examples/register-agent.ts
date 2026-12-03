/**
 * Registers your agent on the ERC-8004 Identity Registry (Celo mainnet) from the agent wallet, tagged.
 * The wallet that sends this transaction OWNS the identity and is published as the agent's wallet.
 *
 *   AGENT_KEY=0x... npx tsx examples/register-agent.ts [--yes]
 *
 * Order of operations:
 *   1. Commit and push ../agent/registration.json to GitHub (the URI must resolve publicly).
 *   2. Run this (dry run first). 3. Commit the updated registration.json this script writes (it adds your agentId).
 *
 * Env: AGENT_KEY (required), AGENT_URI (default: raw GitHub URL of agent/registration.json),
 *      REGISTRY (default: Celo mainnet Identity Registry), LUNA_TAG, CELO_RPC_URL, CHAIN=local, SKIP_URI_CHECK=1
 */
import { readFileSync, writeFileSync } from "node:fs";
import { concat, createPublicClient, createWalletClient, encodeFunctionData, formatEther, http, parseEventLogs, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo, foundry } from "viem/chains";
import { fromDataSuffix, toDataSuffix } from "@celo/attribution-tags";

const abi = [
  { type: "function", name: "register", stateMutability: "nonpayable", inputs: [{ name: "agentURI", type: "string" }], outputs: [{ name: "agentId", type: "uint256" }] },
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "address" }] },
  { type: "function", name: "tokenURI", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "string" }] },
  { type: "event", name: "Registered", inputs: [{ name: "agentId", type: "uint256", indexed: true }, { name: "agentURI", type: "string" }, { name: "owner", type: "address", indexed: true }] },
] as const;

const yes = process.argv.includes("--yes");
const env = (k: string, d?: string) => process.env[k] ?? d;
const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing env ${k}`); return v; };
const local = env("CHAIN") === "local";
const chain = local ? foundry : celo;
const rpc = env("CELO_RPC_URL", local ? "http://127.0.0.1:8599" : "https://forno.celo.org");
const TAG = env("LUNA_TAG", "celo_2257a4ae2723")!;
const suffix = toDataSuffix(TAG) as Hex;
const registry = env("REGISTRY", "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432") as Address;
const uri = env("AGENT_URI", "https://raw.githubusercontent.com/6figuresdev/Luna/main/agent/registration.json")!;
const regFile = new URL("../../agent/registration.json", import.meta.url);

const account = privateKeyToAccount(need("AGENT_KEY") as Hex);
const pub = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ account, chain, transport: http(rpc) });

const chainId = await pub.getChainId();
console.log(`chain ${chainId}  wallet ${account.address}  CELO ${formatEther(await pub.getBalance({ address: account.address }))}`);
console.log(`registry ${registry}\nagentURI ${uri}\ntag ${TAG}`);

if (!env("SKIP_URI_CHECK")) {
  const res = await fetch(uri);
  if (!res.ok) throw new Error(`agentURI is not reachable yet (HTTP ${res.status}). Push agent/registration.json to GitHub first.`);
  const doc: any = await res.json();
  if (doc.type !== "https://eips.ethereum.org/EIPS/eip-8004#registration-v1" || !doc.name) throw new Error("registration file at agentURI is not a valid ERC-8004 registration");
  console.log(`registration file OK: "${doc.name}"`);
}

const data = concat([encodeFunctionData({ abi, functionName: "register", args: [uri] }), suffix]);
await pub.call({ account: account.address, to: registry, data }); // simulate: throws if it would revert
console.log("simulation OK");
if (!yes) { console.log("DRY RUN (add --yes to register)"); process.exit(0); }

const hash = await wallet.sendTransaction({ account, chain, to: registry, data });
const receipt = await pub.waitForTransactionReceipt({ hash });
if (receipt.status !== "success") throw new Error(`reverted: ${hash}`);
const tx = await pub.getTransaction({ hash });
console.log(`${fromDataSuffix(tx.input)?.codes.includes(TAG) ? "tagged" : "NOT TAGGED"}  ${hash}`);

const ev = parseEventLogs({ abi, eventName: "Registered", logs: receipt.logs }).find((l) => l.address.toLowerCase() === registry.toLowerCase());
if (!ev) throw new Error("Registered event not found");
const agentId = ev.args.agentId;
console.log(`REGISTERED agentId ${agentId} owner ${ev.args.owner}`);
try {
  const [owner, onchainUri] = await Promise.all([
    pub.readContract({ address: registry, abi, functionName: "ownerOf", args: [agentId] }),
    pub.readContract({ address: registry, abi, functionName: "tokenURI", args: [agentId] }),
  ]);
  console.log(`check: owner is agent wallet = ${owner.toLowerCase() === account.address.toLowerCase()}; on-chain URI matches = ${onchainUri === uri}`);
} catch { console.log("(could not read back owner/URI; verify on 8004scan)"); }

const doc = JSON.parse(readFileSync(regFile, "utf8"));
doc.registrations = [{ agentId: Number(agentId), agentRegistry: `eip155:${chainId}:${registry}` }];
writeFileSync(regFile, JSON.stringify(doc, null, 2) + "\n");
console.log("updated agent/registration.json with your agentId. Commit and push it so the file and the on-chain entry agree.");
