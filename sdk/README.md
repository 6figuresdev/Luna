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
