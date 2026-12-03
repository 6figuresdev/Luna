// Deploys a MockUSD to local anvil using DEPLOYER_KEY and prints its address (for rehearsing examples/deploy.ts)
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
const a = JSON.parse(readFileSync(new URL("../../contracts/out/MockTokens.sol/MockUSD.json", import.meta.url), "utf8"));
const t = "http://127.0.0.1:8599";
const w = createWalletClient({ account: privateKeyToAccount(process.env.DEPLOYER_KEY as Hex), chain: foundry, transport: http(t) });
const p = createPublicClient({ chain: foundry, transport: http(t) });
const r = await p.waitForTransactionReceipt({ hash: await w.deployContract({ abi: a.abi, bytecode: a.bytecode.object }) });
console.log(r.contractAddress);
