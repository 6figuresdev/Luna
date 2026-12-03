// Deploys MockUSD + LunaFactory to a local anvil and prints shell exports for rehearsing examples/job.ts
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, parseUnits, bytesToHex, type Address, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { lunaFactoryAbi } from "../src/index.js";

const RPC = "http://127.0.0.1:8599";
const M = "test test test test test test test test test test test junk";
const acct = (i: number) => mnemonicToAccount(M, { addressIndex: i });
const key = (i: number) => bytesToHex(acct(i).getHdKey().privateKey!);
const art = (p: string) => JSON.parse(readFileSync(new URL(`../../contracts/out/${p}`, import.meta.url), "utf8"));
const pc = createPublicClient({ chain: foundry, transport: http(RPC) });
const w = createWalletClient({ account: acct(0), chain: foundry, transport: http(RPC) });
const wait = (hash: Hex) => pc.waitForTransactionReceipt({ hash });

const usdA = art("MockTokens.sol/MockUSD.json");
const facA = art("LunaFactory.sol/LunaFactory.json");
const usd = (await wait(await w.deployContract({ abi: usdA.abi, bytecode: usdA.bytecode.object }))).contractAddress as Address;
const factory = (await wait(await w.deployContract({ abi: facA.abi, bytecode: facA.bytecode.object, args: [acct(0).address, acct(4).address, 100, acct(3).address] }))).contractAddress as Address;
await wait(await w.writeContract({ address: factory, abi: lunaFactoryAbi, functionName: "setToken", args: [usd, true, parseUnits("100", 6)] }));
await wait(await w.writeContract({ address: usd, abi: usdA.abi, functionName: "mint", args: [acct(1).address, parseUnits("100", 6)] }));
console.log(`export CHAIN=local LUNA_FACTORY=${factory} TOKEN=${usd} TOCHI=${acct(2).address} ARBITRATOR=${acct(3).address}`);
console.log(`export BUYER_KEY=${key(1)} TOCHI_KEY=${key(2)} ARB_KEY=${key(3)}`);
