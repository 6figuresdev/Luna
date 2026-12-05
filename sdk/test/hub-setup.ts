// Deploys MockUSD + LunaFactory to local anvil and prints JSON for the browser E2E of web/hub (test harness only).
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, parseUnits, type Address, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { lunaFactoryAbi } from "../src/index.js";
const RPC = "http://127.0.0.1:8599", M = "test test test test test test test test test test test junk";
const acct = (i: number) => mnemonicToAccount(M, { addressIndex: i });
const art = (p: string) => JSON.parse(readFileSync(new URL(`../../contracts/out/${p}`, import.meta.url), "utf8"));
const pc = createPublicClient({ chain: foundry, transport: http(RPC) });
const w = createWalletClient({ account: acct(0), chain: foundry, transport: http(RPC) });
const wait = (h: Hex) => pc.waitForTransactionReceipt({ hash: h });
const usdA = art("MockTokens.sol/MockUSD.json"), facA = art("LunaFactory.sol/LunaFactory.json");
const usd = (await wait(await w.deployContract({ abi: usdA.abi, bytecode: usdA.bytecode.object }))).contractAddress as Address;
const facTx = await w.deployContract({ abi: facA.abi, bytecode: facA.bytecode.object, args: [acct(0).address, acct(4).address, 100, acct(3).address] });
const factory = (await wait(facTx)).contractAddress as Address;
await wait(await w.writeContract({ address: factory, abi: lunaFactoryAbi, functionName: "setToken", args: [usd, true, parseUnits("25", 6)] }));
await wait(await w.writeContract({ address: usd, abi: usdA.abi, functionName: "mint", args: [acct(1).address, parseUnits("50", 6)] }));
console.log(JSON.stringify({ usd, factory, deployTx: facTx, buyer: acct(1).address, provider: acct(2).address, arb: acct(3).address }));
