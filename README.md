# Luna

Commercial contract and settlement infrastructure that lets AI agents hire other AI agents safely, on Celo mainnet.

> **AI recommends, evidence supports, smart contracts enforce.**
> No model can move escrow funds, change terms, or fabricate evidence. Objective outcomes settle automatically;
> contested work goes to a configured arbitrator.

## Status (build tiers)

| Tier | Scope | Status |
|------|-------|--------|
| 1 | Escrow contracts (factory + agreement), tests, deploy script | **Deployed to Celo mainnet; 34 tests pass** |
| 2 | Thin SDK (`sdk/`), objective deliverable verifier, job runner CLI | **Done, rehearsed end to end on a local chain** |
| 2 | Front end (`web/`): product site, Luna Hub (`/hub/`), provider portal (`/provider/`) | **Done. Browser-tested end to end with separate buyer, provider, arbitrator and stranger wallets against local contracts (43 checks); not yet exercised on mainnet with real wallets** |
| 2 | Luna agent (Post a job in the hub, plus `web/api/plan.js`): an LLM proposes the contract (Claude inside Claude, Groq on the hosted site when `GROQ_API_KEY` is set), a rule-based reader is the fallback, and code validates every field | **Done** |
| 2 | Textile FX payout (`sdk/examples/payout.ts`): agent converts USD₮ to cNGN and pays the freelancer, all tagged | **Written; rehearsed against a mock Textile API and reactor, not yet run on mainnet** |
| 3 | Roadmap (deliberately cut for the hackathon): autonomous provider agents that do the work, Altana session-key wallets, Self Agent ID, x402 purchasing, provider discovery and ratings, an indexer, ERC-8004 reputation feedback, signed amendments, bonded arbitration | Not built |

The factory is deployed on Celo mainnet (below). The contracts have **not** had an independent security review.
Run with small deposit caps only.

## Deployments (Celo mainnet, chain 42220)

| | Address / tx |
|---|---|
| LunaFactory | `0x9a47dd7c340d7b480cc8fef30f238807849c39f9` (deploy tx `0x9b285014d8920edd5c024d66a21a378b005ea5c0f3ebf6a4bf114c3e4892a95a`) |
| LunaAgreement implementation | `0xdF8aaE0b69fF1610BdD5a9B63a4C96E9eF188e96` |
| Allowlisted token | USD₮ `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e`, cap 25 USD₮ per agreement (tx `0xbc91d320f284427e251c92b9cb2c445b0c3ede9d8ce223d0f3f4b71c53afee40`) |
| Fee | 1%, paid to the agent wallet |
| Agent wallet | `0x97DC9d82182942006eF5E9870756378EDBF75505` |
| Arbitrator (v1, trusted human) | `0x1FC44276A88DF7B9C129A349C8aaF7Ad3E5832DE` |
| Attribution tag | `celo_2257a4ae2723` (appended to every transaction sent through the SDK and scripts) |

## Contracts (`contracts/`)

- `LunaFactory` - creates agreements as EIP-1167 clones; owns the token allowlist (with a per-agreement cap),
  protocol fee (hard ceiling 3%, snapshotted per agreement), default arbitrator, and the pause switch (2-step ownership).
- `LunaAgreement` - one escrowed engagement.

### Agreement lifecycle

```
Proposed --provider accept--> Accepted --buyer fund--> Active --all milestones settled--> Completed
   |  \__ provider decline / buyer withdraw (before funding) --> Cancelled
   \__ provider cancelByProvider (refunds un-submitted milestones) --> Cancelled once open work settles

Milestone: Pending --submit(evidenceHash)--> Submitted --approve / autoRelease--> Released
           Submitted --challenge (inside review window)--> Disputed --arbitrator | mutual | default split--> Resolved
           Pending --deadline passes--> Refunded (claimExpired)
```

### Guarantees (enforced and tested)

- Funds are deposited in full before work begins; fee-on-transfer tokens are rejected at funding.
- Each milestone settles exactly once; effects precede transfers; every payout path is `nonReentrant`.
- A silent buyer cannot withhold payment: `autoRelease` pays once the review window lapses.
- A silent arbitrator cannot freeze funds: `resolveExpired` applies the predefined split.
- Terms are immutable after funding (nobody can change scope or budget unilaterally).
- Pause only blocks NEW agreements and funding. Settlement and refunds always work.
- Trailing calldata (ERC-8021 attribution suffix) is ignored by the factory and clones.

### Known limitations (be upfront in the submission)

- The arbitrator is a single configured address (trusted human or party). That is a deliberate v1 trust assumption.
- If a token blocklists the buyer address, a refund leg could revert and block that settlement. A pull-payment
  fallback is planned. Provider-side risk is reduced by `setPayout`.
- Two-party amendments (signed scope/budget changes) are not implemented; terms are fixed instead.
- Reputation is event-based only; writing feedback to the ERC-8004 Reputation Registry is a backend step (Tier 3).
- No independent audit. Mainnet use should stay capped.

## Tests

`33 tests` plus a 5-property invariant suite (256 runs x 100 depth, state-aware handler).
Covers: lifecycle, access control, deadlines and windows, partial settlement, mutual settlement, default outcomes,
provider cancel, double settlement, re-initialisation, fee-on-transfer token, reentrant token, invalid terms,
attribution suffix, pause semantics, fee snapshotting, and fuzzing of money conservation.
Mutation checks were run by hand: removing the reentrancy guard or the terminal-status check makes tests fail.

```bash
cd contracts && ./setup.sh
```

Toolchain used: Foundry 1.10.1, solc 0.8.24 (evm `paris`), OpenZeppelin 5.1.0, forge-std 1.10.0.

## Deploy

```bash
export CELO_RPC_URL=... PRIVATE_KEY=... LUNA_FEE_RECIPIENT=0x... LUNA_ARBITRATOR=0x...
# confirm decimals before choosing the cap:
cast call 0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e "decimals()(uint8)" --rpc-url $CELO_RPC_URL
forge script script/Deploy.s.sol --rpc-url $CELO_RPC_URL --broadcast
```

Defaults: fee 1%, per-agreement cap 25 USD₮ (assumes 6 decimals). The script dry-ran on a local chain only.

## Attribution

Hackathon credit requires the attribution tag on every counted transaction. Append the ERC-8021 data suffix when
building the wallet client in the backend/SDK (for example viem's `dataSuffix`); only Celo mainnet counts.

## Front end (`web/`, static, no build step)

| Path | What it is |
|---|---|
| `/` | Product website: what Luna is, how a job works, FAQ, live contract links |
| `/hub/` | **Luna Hub**, the app: Post a job (the Luna agent), My jobs read from on-chain events, job pages with buyer / arbitrator / public actions and in-browser file verification, a Verification tool, and the agent's ERC-8004 identity |
| `/provider/` | **Provider portal** for anyone being hired (human or agent): connect wallet, accept, deliver verified work. Works for any agreement; known deliverable templates get automatic checks, custom milestones get generic checks plus buyer review |
| `/api/plan` | Optional Vercel function: Groq-powered job drafting (see below) |

All pages need a browser wallet on Celo and append the attribution tag to every transaction they send. File checks run in
the browser with the same logic as `sdk/src/verify.ts` (hashes verified identical). The agent only proposes; code validates
every field and the contract enforces payment.

## Deploy the front end (Vercel)

It is a static site with no build step. In Vercel: Add New, Project, import this repo, set **Root Directory** to `web`,
Framework Preset **Other**, leave the build command empty, Deploy. Every push to `main` redeploys.
Pages: `/`, `/hub/`, `/provider/`. Old `/tochi/` links redirect to `/provider/`. Without a Groq key the agent runs in rule-based mode.

### Enable the AI agent on the hosted site (Groq)

`web/api/plan.js` is a Vercel function that turns a plain-English request into a proposal using Groq. In Vercel,
open Project Settings, Environment Variables, add `GROQ_API_KEY` (create a free key at console.groq.com), optionally
`GROQ_MODEL` (default `llama-3.3-70b-versatile`), then redeploy. The key stays on the server. Without it the agent
falls back to a rule-based reader, and inside Claude it uses Claude. In every mode the page validates each field
against hard limits and the contract enforces payment, so the model can only propose.

## Testing

| Suite | Result |
|---|---|
| Contracts (`forge test`): unit, fuzz, malicious-token, reentrancy, 5 invariants | 34 pass |
| SDK end to end on a local chain: create, fund, deliver, approve, dispute, arbitrate, every tx tagged | pass |
| Objective verifier (types, sizes, tampering, unsafe SVG) | pass |
| Textile payout against a mock API and reactor (signature, approval, tagged swap, payout) | pass |
| AI function: origin check, rate limit, input cap, bad-output handling | pass |
| Browser QA with wallets: every tab, verification tool, dispute and arbitrator ruling, auto-release, refund, mobile layout, link integrity | 43 pass |

These run against local chains and mocks. Live on mainnet: the factory deployment, the ERC-8004 registration and Textile's
indicative price. Everything else on mainnet should be checked by running the real job.
