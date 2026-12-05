// Test harness: the provider (anvil account 2) accepts an agreement. Usage: tsx test/hub-accept.ts <agreement>
import { createPublicClient, createWalletClient, http, type Address } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { lunaAgreementAbi } from "../src/index.js";
const acc = mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: 2 });
const w = createWalletClient({ account: acc, chain: foundry, transport: http("http://127.0.0.1:8599") });
const pc = createPublicClient({ chain: foundry, transport: http("http://127.0.0.1:8599") });
await pc.waitForTransactionReceipt({ hash: await w.writeContract({ address: process.argv[2] as Address, abi: lunaAgreementAbi, functionName: "accept" }) });
console.log("accepted");
