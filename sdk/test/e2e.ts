import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, parseUnits, type Address, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { LunaClient, hashDocument, lunaFactoryAbi, erc20Abi } from "../src/index.js";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8599";
const TAG = "celo_2257a4ae2723";
const MNEMONIC = "test test test test test test test test test test test junk"; // public anvil test mnemonic

const artifact = (p: string) => JSON.parse(readFileSync(new URL(`../../contracts/out/${p}`, import.meta.url), "utf8"));
const acct = (i: number) => mnemonicToAccount(MNEMONIC, { addressIndex: i });

const publicClient = createPublicClient({ chain: foundry, transport: http(RPC) });
const wallet = (i: number) => createWalletClient({ account: acct(i), chain: foundry, transport: http(RPC) });

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
  if (!cond) failures++;
}

async function main() {
  const [deployer, buyerAcc, tochiAcc, arbAcc, feeAcc] = [0, 1, 2, 3, 4].map(acct);

  // ---- setup (untagged on purpose: deployment/admin) ----
  const usdA = artifact("MockTokens.sol/MockUSD.json");
  const facA = artifact("LunaFactory.sol/LunaFactory.json");
  const dw = wallet(0);
  const usdTx = await dw.deployContract({ abi: usdA.abi, bytecode: usdA.bytecode.object as Hex });
  const usd = (await publicClient.waitForTransactionReceipt({ hash: usdTx })).contractAddress as Address;
  const facTx = await dw.deployContract({
    abi: facA.abi, bytecode: facA.bytecode.object as Hex,
    args: [deployer.address, feeAcc.address, 100, arbAcc.address],
  });
  const factory = (await publicClient.waitForTransactionReceipt({ hash: facTx })).contractAddress as Address;
  const setTokenTx = await dw.writeContract({ address: factory, abi: lunaFactoryAbi, functionName: "setToken", args: [usd, true, parseUnits("100", 6)] });
  await publicClient.waitForTransactionReceipt({ hash: setTokenTx });
  const mintTx = await dw.writeContract({ address: usd, abi: usdA.abi, functionName: "mint", args: [buyerAcc.address, parseUnits("100", 6)] });
  await publicClient.waitForTransactionReceipt({ hash: mintTx });

  // ---- three clients: the buyer agent, Tochi (provider), the arbitrator ----
  const mk = (i: number) => new LunaClient({ publicClient, walletClient: wallet(i) as any, factory, attributionCode: TAG });
  const buyer = mk(1), tochi = mk(2), arbiter = mk(3);
  const hashes: Hex[] = [];
  const track = <T extends { hash: Hex }>(r: T) => (hashes.push(r.hash), r);
  const bal = (a: Address) => publicClient.readContract({ address: usd, abi: erc20Abi, functionName: "balanceOf", args: [a] }) as Promise<bigint>;

  check("sanity: untagged admin tx is NOT reported as tagged", !(await buyer.isTagged(setTokenTx)));
  check("canonical hashing is key-order independent", hashDocument({ b: 1, a: { y: 2, x: 1 } }) === hashDocument({ a: { x: 1, y: 2 }, b: 1 }));

  // ---- the job: Tochi designs Luna's brand kit; two milestones ----
  const block = await publicClient.getBlock();
  const now = Number(block.timestamp);
  const created = track(await buyer.createAgreement({
    provider: tochiAcc.address,
    token: usd,
    acceptancePeriod: 24 * 3600,
    arbitrationPeriod: 3 * 24 * 3600,
    disputeDefaultProviderBps: 5000,
    termsDocument: { project: "Luna brand kit", provider: "Tochi", version: 1 },
    milestones: [
      { amount: parseUnits("5", 6), deadline: now + 3 * 86400, criteria: { deliverable: "logo pack", formats: ["svg", "png"] } },
      { amount: parseUnits("5", 6), deadline: now + 5 * 86400, criteria: { deliverable: "3 demo cards", size: "1600x900", format: "png" } },
    ],
  }));
  const ag = created.agreement;
  let s = await buyer.getAgreement(ag);
  check("agreement created, Proposed, total 10", s.status === "Proposed" && s.totalAmount === parseUnits("10", 6));

  track(await tochi.accept(ag));
  const funded = await buyer.fund(ag);
  track(funded); if (funded.approveHash) hashes.push(funded.approveHash);
  s = await buyer.getAgreement(ag);
  check("funded, Active, escrow holds 10", s.status === "Active" && (await bal(ag)) === parseUnits("10", 6));

  // milestone 0: delivered and approved
  track(await tochi.submit(ag, 0, { content: "logo-pack-manifest-v1", uri: "ipfs://logo-pack" }));
  track(await buyer.approve(ag, 0));
  const tochiAfter0 = await bal(tochiAcc.address);
  check("milestone 0 paid to Tochi less 1% fee", tochiAfter0 === parseUnits("5", 6) - parseUnits("0.05", 6), `got ${tochiAfter0}`);

  // milestone 1: challenged, arbitrator splits 80/20
  track(await tochi.submit(ag, 1, { content: "demo-cards-manifest-v1", uri: "ipfs://demo-cards" }));
  track(await buyer.challenge(ag, 1, { content: "only 2 of 3 cards delivered", uri: "ipfs://reason" }));
  track(await tochi.respondDispute(ag, 1, { content: "third card attached", uri: "ipfs://more" }));
  const buyerBefore = await bal(buyerAcc.address);
  track(await arbiter.resolveDispute(ag, 1, parseUnits("4", 6)));
  const tochiFinal = await bal(tochiAcc.address);
  check("arbitrator split: Tochi gets 4 less 1% fee", tochiFinal - tochiAfter0 === parseUnits("4", 6) - parseUnits("0.04", 6));
  check("buyer refunded 1", (await bal(buyerAcc.address)) - buyerBefore === parseUnits("1", 6));
  s = await buyer.getAgreement(ag);
  check("agreement Completed, nothing left in escrow", s.status === "Completed" && s.outstanding === 0n && (await bal(ag)) === 0n);
  check("fee recipient collected 0.09", (await bal(feeAcc.address)) === parseUnits("0.09", 6));

  // ---- every Luna transaction must carry the attribution tag ----
  let allTagged = true;
  for (const h of hashes) if (!(await buyer.isTagged(h))) { allTagged = false; console.log("  UNTAGGED:", h); }
  check(`all ${hashes.length} SDK transactions carry ${TAG}`, allTagged);

  console.log(failures === 0 ? "\nALL E2E CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
