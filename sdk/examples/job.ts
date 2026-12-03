/**
 * Luna job runner: drives the Tochi brand-kit job on Celo (or a local chain for rehearsal).
 *
 *   tsx examples/job.ts <command> [args] [--yes]
 *
 * Nothing is sent unless --yes is passed; without it, the command prints what it WOULD do.
 *
 * Env:  LUNA_FACTORY, ARBITRATOR            (required for create)
 *       TOKEN (default: USD₮ on Celo), TOCHI (default: Tochi's wallet), AMOUNT_0, AMOUNT_1 (default "5" each)
 *       PAYOUT (optional: where proceeds go; set to the agent wallet so it can convert to cNGN via Textile, see payout.ts)
 *       LUNA_TAG (default: celo_2257a4ae2723), CELO_RPC_URL, CHAIN=local for anvil, JOB_FILE (default job.json)
 *       Role keys: BUYER_KEY (agent wallet), TOCHI_KEY, ARB_KEY - only the key for the role you are running.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, createWalletClient, formatUnits, http, parseUnits, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo, foundry } from "viem/chains";
import { BRAND_KIT_CRITERIA, LunaClient, erc20Abi, verifyDeliverable, type DeliveredFile } from "../src/index.js";

const USDT: Address = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e";
const TOCHI_DEFAULT: Address = "0x3e48eF58d8175E4ba2089A45E14c1Cdc8f98085c";

const args = process.argv.slice(2);
const yes = args.includes("--yes");
const [cmd, ...rest] = args.filter((a) => a !== "--yes");
const env = (k: string, d?: string) => process.env[k] ?? d;
const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing env ${k}`); return v; };

const local = env("CHAIN") === "local";
const chain = local ? foundry : celo;
const rpc = env("CELO_RPC_URL", local ? "http://127.0.0.1:8599" : "https://forno.celo.org");
const publicClient = createPublicClient({ chain, transport: http(rpc) });
const JOB_FILE = env("JOB_FILE", "job.json")!;
const TAG = env("LUNA_TAG", "celo_2257a4ae2723")!;

function client(keyEnv: string): LunaClient {
  const account = privateKeyToAccount(need(keyEnv) as Hex);
  const walletClient = createWalletClient({ account, chain, transport: http(rpc) });
  return new LunaClient({ publicClient, walletClient, factory: need("LUNA_FACTORY") as Address, attributionCode: TAG });
}
const agreementAddr = (): Address => JSON.parse(readFileSync(JOB_FILE, "utf8")).agreement;
const readDir = (dir: string): DeliveredFile[] =>
  readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => ({ name: e.name, bytes: new Uint8Array(readFileSync(join(dir, e.name))) }));
const rulesFor = (i: number) => (i === 0 ? BRAND_KIT_CRITERIA.logoPack : BRAND_KIT_CRITERIA.demoCards);
const sendGuard = (what: string) => { if (!yes) { console.log(`DRY RUN (add --yes to send): ${what}`); process.exit(0); } };
const explorer = (h: Hex) => (local ? h : `https://celoscan.io/tx/${h}`);

async function main() {
  switch (cmd) {
    case "create": {
      const luna = client("BUYER_KEY");
      const token = env("TOKEN", USDT) as Address;
      const decimals = (await publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" })) as number;
      const a0 = parseUnits(env("AMOUNT_0", "5")!, decimals);
      const a1 = parseUnits(env("AMOUNT_1", "5")!, decimals);
      const tochi = env("TOCHI", TOCHI_DEFAULT) as Address;
      const arbitrator = need("ARBITRATOR") as Address;
      const now = Math.floor(Date.now() / 1000);
      console.log(`token decimals=${decimals}  total=${formatUnits(a0 + a1, decimals)}  provider=${tochi}  payout=${env("PAYOUT") ?? tochi}  arbitrator=${arbitrator}`);
      sendGuard("create agreement (2 milestones)");
      const r = await luna.createAgreement({
        provider: tochi, token, arbitrator, payout: env("PAYOUT") as Address | undefined,
        acceptancePeriod: 24 * 3600, arbitrationPeriod: 3 * 24 * 3600, disputeDefaultProviderBps: 5000,
        termsDocument: { project: "Luna brand kit", provider: "Tochi", buyer: luna.account, version: 1 },
        milestones: [
          { amount: a0, deadline: now + 3 * 86400, criteria: BRAND_KIT_CRITERIA.logoPack },
          { amount: a1, deadline: now + 5 * 86400, criteria: BRAND_KIT_CRITERIA.demoCards },
        ],
      });
      writeFileSync(JOB_FILE, JSON.stringify({ agreement: r.agreement, createdTx: r.hash }, null, 2));
      console.log(`agreement ${r.agreement}\n${explorer(r.hash)}\nsaved to ${JOB_FILE}`);
      break;
    }
    case "accept": { // Tochi
      sendGuard("provider accepts the agreement");
      const r = await client("TOCHI_KEY").accept(agreementAddr());
      console.log("accepted", explorer(r.hash));
      break;
    }
    case "fund": { // buyer agent
      sendGuard("approve token and fund escrow (full budget)");
      const r = await client("BUYER_KEY").fund(agreementAddr());
      console.log("funded", explorer(r.hash));
      break;
    }
    case "submit": { // Tochi: submit <milestone> <dir> <uri>
      const [i, dir, uri] = [Number(rest[0]), rest[1], rest[2]];
      const v = verifyDeliverable(readDir(dir), rulesFor(i).rules);
      v.checks.forEach((c) => console.log(`${c.ok ? "ok  " : "FAIL"} ${c.rule}: ${c.detail}`));
      if (!v.passed) { console.log("Fix the failing checks before submitting."); process.exit(1); }
      console.log(`manifestHash ${v.manifestHash}`);
      sendGuard(`submit milestone ${i} evidence`);
      const r = await client("TOCHI_KEY").submit(agreementAddr(), i, { hash: v.manifestHash, uri });
      console.log("submitted", explorer(r.hash));
      break;
    }
    case "verify": { // buyer agent: verify <milestone> <dir> [--act via --yes]
      const i = Number(rest[0]);
      const luna = client("BUYER_KEY");
      const s = await luna.getAgreement(agreementAddr());
      const m = s.milestones[i];
      const v = verifyDeliverable(readDir(rest[1]), rulesFor(i).rules);
      v.checks.forEach((c) => console.log(`${c.ok ? "ok  " : "FAIL"} ${c.rule}: ${c.detail}`));
      const hashMatches = m.evidenceHash.toLowerCase() === v.manifestHash.toLowerCase();
      console.log(`on-chain status=${m.status}  evidence hash matches delivered files: ${hashMatches}`);
      const rec = v.passed && hashMatches ? "approve" : "challenge";
      console.log(`RECOMMENDATION: ${rec}`);
      sendGuard(`${rec} milestone ${i}`);
      const r = rec === "approve"
        ? await luna.approve(agreementAddr(), i)
        : await luna.challenge(agreementAddr(), i, {
            content: JSON.stringify({ failing: v.checks.filter((c) => !c.ok), hashMatches }),
            uri: "luna://verification-report",
          });
      console.log(rec, explorer(r.hash));
      break;
    }
    case "resolve": { // arbitrator: resolve <milestone> <providerAmountHuman>
      const luna = client("ARB_KEY");
      const s = await luna.getAgreement(agreementAddr());
      const decimals = (await publicClient.readContract({ address: s.token, abi: erc20Abi, functionName: "decimals" })) as number;
      sendGuard(`arbitrator rules: provider receives ${rest[1]} of milestone ${rest[0]}`);
      const r = await luna.resolveDispute(agreementAddr(), Number(rest[0]), parseUnits(rest[1], decimals));
      console.log("resolved", explorer(r.hash));
      break;
    }
    case "auto": case "claim": case "cancel": {
      const luna = client("BUYER_KEY");
      sendGuard(`${cmd} ${rest[0] ?? ""}`);
      const r = cmd === "auto" ? await luna.autoRelease(agreementAddr(), Number(rest[0]))
        : cmd === "claim" ? await luna.claimExpired(agreementAddr(), Number(rest[0]))
        : await luna.withdrawProposal(agreementAddr());
      console.log(cmd, explorer(r.hash));
      break;
    }
    case "status": {
      const s = await client(existsSync(JOB_FILE) && env("BUYER_KEY") ? "BUYER_KEY" : env("TOCHI_KEY") ? "TOCHI_KEY" : "ARB_KEY").getAgreement(agreementAddr());
      console.log(JSON.stringify(s, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
      break;
    }
    default:
      console.log("commands: create | accept | fund | submit <i> <dir> <uri> | verify <i> <dir> | resolve <i> <amount> | auto <i> | claim <i> | status   (add --yes to send)");
  }
}
main().catch((e) => { console.error(e.shortMessage ?? e.message ?? e); process.exit(1); });
