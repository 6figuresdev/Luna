# @luna-protocol/sdk

TypeScript client for Luna on Celo. Every transaction it sends carries your ERC-8021 attribution tag.

```ts
import { createPublicClient, createWalletClient, http, parseUnits } from "viem";
import { celo } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { LunaClient } from "@luna-protocol/sdk";

const publicClient = createPublicClient({ chain: celo, transport: http(process.env.CELO_RPC_URL) });
const walletClient = createWalletClient({
  account: privateKeyToAccount(process.env.AGENT_KEY as `0x${string}`),
  chain: celo,
  transport: http(process.env.CELO_RPC_URL),
});

const luna = new LunaClient({
  publicClient,
  walletClient,
  factory: process.env.LUNA_FACTORY as `0x${string}`,
  attributionCode: "celo_2257a4ae2723",
});

const { agreement } = await luna.createAgreement({ /* provider, token, milestones, ... */ });
await luna.fund(agreement);            // approve + fund, both tagged
await luna.approve(agreement, 0);      // release milestone 0
await luna.isTagged(hash);             // read the tx back and confirm the tag is in its calldata
```

Actions: `createAgreement`, `accept`, `decline`, `fund`, `submit`, `approve`, `challenge`, `respondDispute`,
`proposeSettlement`, `acceptSettlement`, `resolveDispute`, `resolveExpired`, `autoRelease`, `claimExpired`,
`cancelByProvider`, `withdrawProposal`, `setPayout`, `getAgreement`, `isTagged`.

Scope documents (terms, acceptance criteria) are hashed as canonical JSON, so the on-chain record binds to the
exact off-chain text. Evidence is bound by hash; large files stay off-chain.

## Tests

`npm run test:e2e` runs a full job against a local anvil chain (needs Foundry): create, accept, fund, deliver,
approve, challenge, arbitrator split, then reads every transaction back and checks the tag.

## Caution

Smart-account and bundler flows (ERC-4337, some relayers) can rewrite calldata and strip trailing bytes. If an
agent sends through an Altana wallet, verify with `isTagged(hash)` on a real mainnet transaction before relying on it.

## Objective verifier

`verifyDeliverable(files, rules)` checks what a machine can judge: file types, PNG dimensions, counts, duplicate
content, and unsafe SVG (scripts, event handlers, foreignObject, external URLs). It returns a recommendation
(`approve` or `challenge`) and a `manifestHash` that the provider submits on-chain. The buyer agent recomputes the
hash from the delivered files, so swapped or tampered files are caught. It never judges taste: contested work
goes to the arbitrator.

## Job runner (`examples/job.ts`)

Runs the brand-kit job step by step. Nothing is sent without `--yes`.

```bash
npx tsx examples/job.ts create            # dry run: prints what it would do
npx tsx examples/job.ts create --yes
npx tsx examples/job.ts accept --yes      # Tochi (TOCHI_KEY)
npx tsx examples/job.ts fund --yes        # buyer agent (BUYER_KEY)
npx tsx examples/job.ts submit 0 ./logo-pack ipfs://... --yes
npx tsx examples/job.ts verify 0 ./logo-pack --yes   # approve if checks pass and hashes match, else challenge
npx tsx examples/job.ts resolve 1 4 --yes            # arbitrator (ARB_KEY)
```

Rehearse locally first: start `anvil --port 8599`, then `eval "$(npx tsx test/deploy-local.ts)"` and set `CHAIN=local`.

## Deploying (tagged)

```bash
cd ../contracts && forge build && cd ../sdk
DEPLOYER_KEY=0x... ARBITRATOR=0x... npx tsx examples/deploy.ts          # dry run
DEPLOYER_KEY=0x... ARBITRATOR=0x... npx tsx examples/deploy.ts --yes    # deploys + allowlists the token, all tagged
```

Keep private keys in your own terminal environment. Never paste them into chats, issues or commits.

## ERC-8004 registration

```bash
# 1. push ../agent/registration.json to GitHub first (the agentURI must resolve publicly)
AGENT_KEY=0x... npx tsx examples/register-agent.ts          # dry run: checks the URI and simulates the tx
AGENT_KEY=0x... npx tsx examples/register-agent.ts --yes    # registers (tagged) and writes your agentId into the file
# 2. commit and push the updated agent/registration.json
```

The wallet that registers owns the identity and is published as the agent wallet, so use the agent wallet's key.

## Textile FX payout

```bash
AGENT_KEY=0x... AMOUNT=1.48 npx tsx examples/payout.ts          # dry run: indicative price only
AGENT_KEY=0x... AMOUNT=1.48 npx tsx examples/payout.ts --yes    # convert USD₮ to cNGN and pay the freelancer
```

Textile's minimum swap is about $1 of notional. Keyless callers sign an EIP-712 `TakerControl` proof (implemented).
The script appends the attribution tag to the approval, the swap and the payout transfer, and simulates the tagged
swap first; if the reactor rejects trailing bytes it stops without sending. `npm run`-free rehearsal:
`anvil --port 8599` then `npx tsx test/mock-textile.ts`.
