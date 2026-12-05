// Test harness: the provider (anvil account 2) submits a milestone. Usage: tsx test/hub-submit.ts <agreement> <index> <dir>
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, type Address } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { lunaAgreementAbi, verifyDeliverable } from "../src/index.js";
const [ag, idx, dir] = [process.argv[2] as Address, Number(process.argv[3]), process.argv[4]];
const files = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => ({ name: e.name, bytes: new Uint8Array(readFileSync(join(dir, e.name))) }));
const v = verifyDeliverable(files, []);
const acc = mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: 2 });
const w = createWalletClient({ account: acc, chain: foundry, transport: http("http://127.0.0.1:8599") });
const pc = createPublicClient({ chain: foundry, transport: http("http://127.0.0.1:8599") });
await pc.waitForTransactionReceipt({ hash: await w.writeContract({ address: ag, abi: lunaAgreementAbi, functionName: "submit", args: [BigInt(idx), v.manifestHash, "https://example.com/deliverable"] }) });
console.log("submitted");
