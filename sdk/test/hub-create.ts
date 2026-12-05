// Test harness: the buyer (anvil account 1) creates an agreement directly. Prints its address.
import { createPublicClient, createWalletClient, http, keccak256, toBytes, parseEventLogs, type Address } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { lunaFactoryAbi } from "../src/index.js";
const env = JSON.parse(process.argv[2]);
const m = "test test test test test test test test test test test junk";
const w = createWalletClient({ account: mnemonicToAccount(m, { addressIndex: 1 }), chain: foundry, transport: http("http://127.0.0.1:8599") });
const pc = createPublicClient({ chain: foundry, transport: http("http://127.0.0.1:8599") });
const now = Math.floor(Date.now() / 1000), h = keccak256(toBytes("x"));
const rc = await pc.waitForTransactionReceipt({ hash: await w.writeContract({ address: env.factory as Address, abi: lunaFactoryAbi, functionName: "createAgreement",
  args: [{ provider: env.provider, payout: "0x0000000000000000000000000000000000000000", arbitrator: "0x0000000000000000000000000000000000000000", token: env.usd, acceptancePeriod: 86400, arbitrationPeriod: 259200, disputeDefaultProviderBps: 5000, termsHash: h },
         [{ amount: 1500000n, deadline: BigInt(now + 259200), criteriaHash: h }]] }) });
console.log(parseEventLogs({ abi: lunaFactoryAbi, logs: rc.logs, eventName: "AgreementCreated" })[0].args.agreement);
