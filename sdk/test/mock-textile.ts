// Rehearses examples/payout.ts end to end against a MOCK Textile API and a MOCK reactor on local anvil.
// It validates our request shapes, the TakerControl signature, approval logic, tagging of all txs, and the cNGN payout.
// It cannot prove the real Textile reactor accepts trailing calldata: payout.ts simulates that on mainnet before sending.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createPublicClient, createWalletClient, encodeFunctionData, http, parseUnits, verifyTypedData, type Address, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { fromDataSuffix } from "@celo/attribution-tags";
import { erc20Abi } from "../src/index.js";

const RPC = "http://127.0.0.1:8599";
const M = "test test test test test test test test test test test junk";
const acct = (i: number) => mnemonicToAccount(M, { addressIndex: i });
const art = (p: string) => JSON.parse(readFileSync(new URL(`../../contracts/out/${p}`, import.meta.url), "utf8"));
const pub = createPublicClient({ chain: foundry, transport: http(RPC) });
const w = createWalletClient({ account: acct(0), chain: foundry, transport: http(RPC) });
const wait = (hash: Hex) => pub.waitForTransactionReceipt({ hash });
const deploy = async (a: any, args: unknown[] = []) => (await wait(await w.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args }))).contractAddress as Address;

const usdA = art("MockTokens.sol/MockUSD.json"), swapA = art("MockSwap.sol/MockSwap.json");
const usdt = await deploy(usdA), cngn = await deploy(usdA);
const reactor = await deploy(swapA, [usdt, cngn]);
const agent = acct(1), tochi = acct(2);
const RATE = 1500n; // mock: 1 USD₮ -> 1500 cNGN (both 6 decimals in the mock)
await wait(await w.writeContract({ address: usdt, abi: usdA.abi, functionName: "mint", args: [agent.address, parseUnits("10", 6)] }));
await wait(await w.writeContract({ address: cngn, abi: usdA.abi, functionName: "mint", args: [reactor, parseUnits("100000", 6)] }));

let proofVerified = false, submitted = "";
const server = createServer((req, res) => {
  let body = ""; req.on("data", (c) => (body += c)); req.on("end", async () => {
    const send = (code: number, data: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    const b = body ? JSON.parse(body) : {};
    if (req.url === "/v2/rfq/preview") {
      if (BigInt(b.sellAmount) < 1_000_000n) return send(400, { error: { code: "invalid_request", message: "sellAmount is below the RFQ minimum (1000000 atomic units)" } });
      return send(200, { data: { status: "preview", buyAmount: (BigInt(b.sellAmount) * RATE).toString() } });
    }
    if (req.url === "/v2/rfq/request") {
      const p = b.takerProof;
      proofVerified = await verifyTypedData({
        address: b.taker, signature: p.signature,
        domain: { name: "Textile Taker Control", version: "1", chainId: b.chainId },
        types: { TakerControl: [{ name: "taker", type: "address" }, { name: "chainId", type: "uint256" }, { name: "nonce", type: "bytes32" }, { name: "issuedAt", type: "uint256" }] },
        primaryType: "TakerControl", message: { taker: b.taker, chainId: BigInt(b.chainId), nonce: p.nonce, issuedAt: BigInt(p.issuedAt) },
      });
      if (!proofVerified) return send(401, { error: { code: "unauthorized", details: { reason: "proof_of_control_invalid" } } });
      const sell = BigInt(b.sellAmount), buy = sell * RATE;
      const swapAbi = swapA.abi;
      return send(200, { data: { rfqId: "rfq_mock", claimToken: "rfqc_mock", status: "quoted",
        quote: { sellAmount: b.sellAmount, buyAmount: buy.toString(), takerPays: b.sellAmount, reactor, expiresAt: new Date(Date.now() + 50_000).toISOString() },
        transactions: {
          approval: { to: usdt, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [reactor, sell] }), value: "0" },
          swap: { to: reactor, data: encodeFunctionData({ abi: swapAbi, functionName: "swap", args: [sell, buy] }), value: "0" },
        } } });
    }
    if (req.url === "/v2/rfq/rfq_mock/submit") { submitted = b.txHash; return send(200, { data: { status: "submitted" } }); }
    send(404, {});
  });
});
await new Promise<void>((r) => server.listen(8601, r));

const key = (i: number) => "0x" + Buffer.from(acct(i).getHdKey().privateKey!).toString("hex");
const env = { ...process.env, CHAIN: "local", TEXTILE_API: "http://127.0.0.1:8601/v2", SELL_TOKEN: usdt, BUY_TOKEN: cngn, RECIPIENT: tochi.address, AGENT_KEY: key(1), AMOUNT: "1.5" };
const run = (extra: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
  const c = spawn("npx", ["tsx", "examples/payout.ts", ...extra], { env, cwd: new URL("..", import.meta.url).pathname });
  let out = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d)); c.on("close", (code) => resolve({ code: code ?? 1, out }));
});

let fail = 0; const t = (n: string, ok: boolean) => { console.log((ok ? "PASS " : "FAIL ") + n); if (!ok) fail++; };
const dry = await run([]);
t("dry run prints a preview and sends nothing", dry.code === 0 && dry.out.includes("DRY RUN") && (await pub.readContract({ address: cngn, abi: erc20Abi, functionName: "balanceOf", args: [tochi.address] })) === 0n);
const small = await (async () => { const e = { ...env, AMOUNT: "0.5" }; return await new Promise<string>((r) => { const c = spawn("npx", ["tsx", "examples/payout.ts"], { env: e, cwd: new URL("..", import.meta.url).pathname }); let o = ""; c.stdout.on("data", (d) => (o += d)); c.stderr.on("data", (d) => (o += d)); c.on("close", () => r(o)); }); })();
t("sub-$1 amount is rejected by the (mock) minimum", small.includes("below the RFQ minimum"));
const live = await run(["--yes"]);
console.log(live.out.split("\n").map((l) => "   " + l).join("\n"));
const tochiBal = (await pub.readContract({ address: cngn, abi: erc20Abi, functionName: "balanceOf", args: [tochi.address] })) as bigint;
t("run succeeded", live.code === 0);
t("TakerControl proof verified by the server", proofVerified);
t("Tochi received 1.5 x 1500 cNGN", tochiBal === parseUnits("2250", 6));
t("agent holds no leftover cNGN", ((await pub.readContract({ address: cngn, abi: erc20Abi, functionName: "balanceOf", args: [agent.address] })) as bigint) === 0n);
t("swap hash reported back to Textile", /^0x[0-9a-f]{64}$/i.test(submitted));
const taggedCount = (live.out.match(/: tagged /g) ?? []).length;
t(`all ${taggedCount} transactions tagged (approve, swap, payout)`, taggedCount === 3 && !live.out.includes("NOT TAGGED"));
server.close();
console.log(fail ? `${fail} FAILED` : "MOCK PAYOUT REHEARSAL PASSED");
process.exit(fail ? 1 : 0);
