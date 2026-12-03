// Deploys MockIdentityRegistry to local anvil with AGENT_KEY and prints its address (rehearsal for register-agent.ts)
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
const a = JSON.parse(readFileSync(new URL("../../contracts/out/MockIdentityRegistry.sol/MockIdentityRegistry.json", import.meta.url), "utf8"));
const t = "http://127.0.0.1:8599";
const w = createWalletClient({ account: privateKeyToAccount(process.env.AGENT_KEY as Hex), chain: foundry, transport: http(t) });
const p = createPublicClient({ chain: foundry, transport: http(t) });
console.log((await p.waitForTransactionReceipt({ hash: await w.deployContract({ abi: a.abi, bytecode: a.bytecode.object }) })).contractAddress);
