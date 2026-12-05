// Test harness: the buyer (anvil account 1) approves and funds an agreement. Usage: tsx test/hub-fund.ts <agreement> <token>
import { createPublicClient, createWalletClient, http, type Address } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { lunaAgreementAbi, erc20Abi } from "../src/index.js";
const acc = mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: 1 });
const w = createWalletClient({ account: acc, chain: foundry, transport: http("http://127.0.0.1:8599") });
const pc = createPublicClient({ chain: foundry, transport: http("http://127.0.0.1:8599") });
const [ag, token] = [process.argv[2] as Address, process.argv[3] as Address];
await pc.waitForTransactionReceipt({ hash: await w.writeContract({ address: token, abi: erc20Abi, functionName: "approve", args: [ag, 1500000n] }) });
await pc.waitForTransactionReceipt({ hash: await w.writeContract({ address: ag, abi: lunaAgreementAbi, functionName: "fund" }) });
console.log("funded");
