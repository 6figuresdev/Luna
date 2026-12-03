/**
 * Deploys LunaFactory from your agent wallet, with the attribution tag on every transaction, and allowlists
 * a stablecoin with a per-agreement cap. Nothing is sent without --yes.
 *
 *   DEPLOYER_KEY=0x... ARBITRATOR=0x... npx tsx examples/deploy.ts [--yes]
 *
 * Env: DEPLOYER_KEY (the agent wallet), ARBITRATOR (David), FEE_RECIPIENT (default: deployer),
 *      TOKEN (default USD₮), MAX_TOTAL (human units per agreement, default 25), FEE_BPS (default 100),
 *      LUNA_TAG, CELO_RPC_URL, CHAIN=local
 * Requires `forge build` in ../contracts first (reads the compiled artifacts).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { concat, createPublicClient, createWalletClient, encodeDeployData, encodeFunctionData, formatEther, http, parseUnits, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo, foundry } from "viem/chains";
import { toDataSuffix } from "@celo/attribution-tags";
import { erc20Abi, lunaFactoryAbi } from "../src/index.js";
import { fromDataSuffix } from "@celo/attribution-tags";

const yes = process.argv.includes("--yes");
const env = (k: string, d?: string) => process.env[k] ?? d;
const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing env ${k}`); return v; };

const local = env("CHAIN") === "local";
const chain = local ? foundry : celo;
const rpc = env("CELO_RPC_URL", local ? "http://127.0.0.1:8599" : "https://forno.celo.org");
const TAG = env("LUNA_TAG", "celo_2257a4ae2723")!;
const suffix = toDataSuffix(TAG) as Hex;

const account = privateKeyToAccount(need("DEPLOYER_KEY") as Hex);
const pub = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ account, chain, transport: http(rpc) });

const artifact = JSON.parse(readFileSync(new URL("../../contracts/out/LunaFactory.sol/LunaFactory.json", import.meta.url), "utf8"));
const token = env("TOKEN", "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e") as Address;
const arbitrator = need("ARBITRATOR") as Address;
const feeRecipient = (env("FEE_RECIPIENT") ?? account.address) as Address;
const feeBps = Number(env("FEE_BPS", "100"));

async function sendTagged(to: Address | undefined, data: Hex) {
  const hash = await wallet.sendTransaction({ account, chain, to, data: concat([data, suffix]) });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`reverted: ${hash}`);
  const tx = await pub.getTransaction({ hash });
  const tagged = !!fromDataSuffix(tx.input)?.codes.includes(TAG);
  console.log(`  ${tagged ? "tagged" : "NOT TAGGED"}  ${hash}`);
  if (!tagged) throw new Error("attribution tag missing from calldata");
  return receipt;
}

const chainId = await pub.getChainId();
const decimals = (await pub.readContract({ address: token, abi: erc20Abi, functionName: "decimals" })) as number;
const maxTotal = parseUnits(env("MAX_TOTAL", "25")!, decimals);
const balance = await pub.getBalance({ address: account.address });
console.log(`chain ${chainId}  deployer ${account.address}  CELO balance ${formatEther(balance)}`);
console.log(`token ${token} decimals=${decimals}  per-agreement cap=${env("MAX_TOTAL", "25")}  fee=${feeBps}bps -> ${feeRecipient}`);
console.log(`arbitrator ${arbitrator}  tag ${TAG}`);
if (!yes) { console.log("DRY RUN (add --yes to deploy)"); process.exit(0); }

console.log("deploying LunaFactory...");
const deployData = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object as Hex, args: [account.address, feeRecipient, feeBps, arbitrator] });
const rec = await sendTagged(undefined, deployData);
const factory = rec.contractAddress as Address;
console.log(`factory ${factory}`);

console.log("allowlisting token...");
await sendTagged(factory, encodeFunctionData({ abi: lunaFactoryAbi, functionName: "setToken", args: [token, true, maxTotal] }));

const implementation = await pub.readContract({ address: factory, abi: lunaFactoryAbi, functionName: "implementation" });
const out = { chainId, factory, implementation, token, maxTotal: maxTotal.toString(), arbitrator, feeRecipient, feeBps, deployer: account.address };
writeFileSync(env("DEPLOY_FILE", "deployment.json")!, JSON.stringify(out, null, 2));
console.log("saved deployment.json\n" + JSON.stringify(out, null, 2));
