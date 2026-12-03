import { fromDataSuffix, toDataSuffix } from "@celo/attribution-tags";
import {
  concat,
  encodeFunctionData,
  keccak256,
  parseEventLogs,
  toBytes,
  type Abi,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
} from "viem";
import { erc20Abi, lunaAgreementAbi, lunaFactoryAbi } from "./abi.js";

export const AGREEMENT_STATUS = ["None", "Proposed", "Accepted", "Active", "Completed", "Cancelled"] as const;
export const MILESTONE_STATUS = ["Pending", "Submitted", "Released", "Disputed", "Refunded", "Resolved"] as const;

// Chains with custom formatters (such as Celo) produce client types that are not assignable to the plain
// PublicClient/WalletClient generics, so the config accepts any chain.
type AnyPublicClient = PublicClient<any, any, any, any>;
type AnyWalletClient = WalletClient<any, any, Account>;

export interface LunaConfig {
  publicClient: AnyPublicClient;
  walletClient: AnyWalletClient;
  /** Deployed LunaFactory address. */
  factory: Address;
  /**
   * Your assigned ERC-8021 attribution code (celo_xxxxxxxxxxxx). It is appended to EVERY transaction this
   * client sends, including ERC-20 approvals, because untagged transactions are never credited later.
   */
  attributionCode: string;
}

export interface MilestoneParams {
  /** Amount in token base units. */
  amount: bigint;
  /** Unix seconds; the provider must submit before this. */
  deadline: number | bigint;
  /** Acceptance criteria / evidence requirements. Hashed (canonical JSON) and bound on-chain. */
  criteria: unknown;
}

export interface CreateAgreementParams {
  provider: Address;
  token: Address;
  /** Omit to use the factory default arbitrator. */
  arbitrator?: Address;
  /** Where provider proceeds are paid. Defaults to the provider. */
  payout?: Address;
  /** Buyer review window after each submission (seconds). */
  acceptancePeriod: number;
  /** Time the arbitrator has to rule before the default split applies (seconds). */
  arbitrationPeriod: number;
  /** Provider share (basis points) applied if the arbitrator never rules. 5000 = 50/50. */
  disputeDefaultProviderBps: number;
  /** Full agreement document (scope, SLA, parties...). Hashed (canonical JSON) and bound on-chain. */
  termsDocument: unknown;
  milestones: MilestoneParams[];
}

export interface Evidence {
  /** Raw deliverable bytes or text; hashed with keccak256. Provide this OR `hash`. */
  content?: Uint8Array | string;
  /** Pre-computed keccak256 of the deliverable (e.g. a manifest of file hashes). */
  hash?: Hex;
  /** Where the full evidence lives off-chain (IPFS, signed URL...). Emitted in an event, not trusted by the contract. */
  uri: string;
}

export interface TxResult {
  hash: Hex;
  receipt: TransactionReceipt;
}

/** Canonical JSON: keys sorted recursively, so the same document always hashes the same. */
export function canonicalJson(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (typeof v === "bigint") return v.toString();
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, val]) => [k, norm(val)]),
      );
    }
    return v;
  };
  return JSON.stringify(norm(value));
}

export function hashDocument(doc: unknown): Hex {
  return keccak256(toBytes(canonicalJson(doc)));
}

export function hashBytes(content: Uint8Array | string): Hex {
  return keccak256(typeof content === "string" ? toBytes(content) : content);
}

export class LunaClient {
  readonly publicClient: AnyPublicClient;
  readonly walletClient: AnyWalletClient;
  readonly factory: Address;
  readonly attributionCode: string;
  private readonly suffix: Hex;

  constructor(cfg: LunaConfig) {
    if (!/^[a-z0-9_]{1,32}$/.test(cfg.attributionCode)) {
      throw new Error("attributionCode must match [a-z0-9_] (1-32 chars)");
    }
    this.publicClient = cfg.publicClient;
    this.walletClient = cfg.walletClient;
    this.factory = cfg.factory;
    this.attributionCode = cfg.attributionCode;
    this.suffix = toDataSuffix(cfg.attributionCode) as Hex;
  }

  get account(): Address {
    return this.walletClient.account.address;
  }

  /* ------------------------------ tagged sending ------------------------------ */

  /** The ONLY path by which this client sends transactions: encode, append the attribution suffix, send, wait. */
  private async send(to: Address, abi: Abi, functionName: string, args: readonly unknown[]): Promise<TxResult> {
    const data = concat([encodeFunctionData({ abi, functionName, args } as never), this.suffix]);
    const hash = await this.walletClient.sendTransaction({
      account: this.walletClient.account,
      chain: this.walletClient.chain,
      to,
      data,
    });
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Transaction reverted: ${hash}`);
    return { hash, receipt };
  }

  /** Reads the transaction back from the chain and confirms OUR code is in its calldata suffix. */
  async isTagged(hash: Hex): Promise<boolean> {
    const tx = await this.publicClient.getTransaction({ hash });
    const decoded = fromDataSuffix(tx.input);
    return !!decoded && decoded.codes.includes(this.attributionCode);
  }

  /* --------------------------------- creation --------------------------------- */

  async createAgreement(p: CreateAgreementParams): Promise<TxResult & { agreement: Address; termsHash: Hex }> {
    const termsHash = hashDocument(p.termsDocument);
    const terms = {
      provider: p.provider,
      payout: p.payout ?? "0x0000000000000000000000000000000000000000",
      arbitrator: p.arbitrator ?? "0x0000000000000000000000000000000000000000",
      token: p.token,
      acceptancePeriod: p.acceptancePeriod,
      arbitrationPeriod: p.arbitrationPeriod,
      disputeDefaultProviderBps: p.disputeDefaultProviderBps,
      termsHash,
    };
    const milestones = p.milestones.map((m) => ({
      amount: m.amount,
      deadline: BigInt(m.deadline),
      criteriaHash: hashDocument(m.criteria),
    }));
    const res = await this.send(this.factory, lunaFactoryAbi as Abi, "createAgreement", [terms, milestones]);
    const logs = parseEventLogs({ abi: lunaFactoryAbi, logs: res.receipt.logs, eventName: "AgreementCreated" });
    const created = logs[0];
    if (!created) throw new Error("AgreementCreated event not found");
    return { ...res, agreement: created.args.agreement, termsHash };
  }

  /* ------------------------------ provider actions ------------------------------ */

  accept(agreement: Address) {
    return this.call(agreement, "accept");
  }
  decline(agreement: Address) {
    return this.call(agreement, "decline");
  }
  setPayout(agreement: Address, payout: Address) {
    return this.call(agreement, "setPayout", [payout]);
  }
  respondDispute(agreement: Address, index: number, evidence: Evidence) {
    return this.call(agreement, "respondDispute", [BigInt(index), this.evidenceHash(evidence), evidence.uri]);
  }
  cancelByProvider(agreement: Address) {
    return this.call(agreement, "cancelByProvider");
  }
  submit(agreement: Address, index: number, evidence: Evidence) {
    return this.call(agreement, "submit", [BigInt(index), this.evidenceHash(evidence), evidence.uri]);
  }

  /* -------------------------------- buyer actions -------------------------------- */

  /** Approves the exact budget (only if needed), then funds the escrow. Both transactions are tagged. */
  async fund(agreement: Address): Promise<TxResult & { approveHash?: Hex }> {
    const [token, total] = await Promise.all([
      this.publicClient.readContract({ address: agreement, abi: lunaAgreementAbi, functionName: "token" }),
      this.publicClient.readContract({ address: agreement, abi: lunaAgreementAbi, functionName: "totalAmount" }),
    ]);
    const allowance = await this.publicClient.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "allowance",
      args: [this.account, agreement],
    });
    let approveHash: Hex | undefined;
    if (allowance < total) {
      approveHash = (await this.send(token, erc20Abi as Abi, "approve", [agreement, total])).hash;
    }
    const res = await this.call(agreement, "fund");
    return { ...res, approveHash };
  }
  approve(agreement: Address, index: number) {
    return this.call(agreement, "approve", [BigInt(index)]);
  }
  challenge(agreement: Address, index: number, reason: { hash?: Hex; content?: string; uri: string }) {
    const hash = reason.hash ?? hashBytes(reason.content ?? reason.uri);
    return this.call(agreement, "challenge", [BigInt(index), hash, reason.uri]);
  }
  withdrawProposal(agreement: Address) {
    return this.call(agreement, "withdrawProposal");
  }

  /* ---------------------------- disputes and permissionless ---------------------------- */

  proposeSettlement(agreement: Address, index: number, providerAmount: bigint) {
    return this.call(agreement, "proposeSettlement", [BigInt(index), providerAmount]);
  }
  acceptSettlement(agreement: Address, index: number) {
    return this.call(agreement, "acceptSettlement", [BigInt(index)]);
  }
  /** Arbitrator only. */
  resolveDispute(agreement: Address, index: number, providerAmount: bigint) {
    return this.call(agreement, "resolveDispute", [BigInt(index), providerAmount]);
  }
  resolveExpired(agreement: Address, index: number) {
    return this.call(agreement, "resolveExpired", [BigInt(index)]);
  }
  autoRelease(agreement: Address, index: number) {
    return this.call(agreement, "autoRelease", [BigInt(index)]);
  }
  claimExpired(agreement: Address, index: number) {
    return this.call(agreement, "claimExpired", [BigInt(index)]);
  }

  /* ----------------------------------- reads ----------------------------------- */

  async getAgreement(agreement: Address) {
    const read = <F extends string>(functionName: F) =>
      this.publicClient.readContract({ address: agreement, abi: lunaAgreementAbi, functionName } as never) as Promise<any>;
    const [status, buyer, provider, payout, arbitrator, token, totalAmount, outstanding, feeBps, cancelledByProvider, milestones] =
      await Promise.all([
        read("status"), read("buyer"), read("provider"), read("payout"), read("arbitrator"), read("token"),
        read("totalAmount"), read("outstanding"), read("feeBps"), read("cancelledByProvider"), read("milestones"),
      ]);
    return {
      address: agreement,
      status: AGREEMENT_STATUS[Number(status)],
      buyer: buyer as Address,
      provider: provider as Address,
      payout: payout as Address,
      arbitrator: arbitrator as Address,
      token: token as Address,
      totalAmount: totalAmount as bigint,
      outstanding: outstanding as bigint,
      feeBps: Number(feeBps),
      cancelledByProvider: cancelledByProvider as boolean,
      milestones: (milestones as any[]).map((m, index) => ({
        index,
        amount: m.amount as bigint,
        deadline: Number(m.deadline),
        criteriaHash: m.criteriaHash as Hex,
        evidenceHash: m.evidenceHash as Hex,
        submittedAt: Number(m.submittedAt),
        disputedAt: Number(m.disputedAt),
        status: MILESTONE_STATUS[Number(m.status)],
      })),
    };
  }

  /* --------------------------------- internals --------------------------------- */

  private call(agreement: Address, functionName: string, args: readonly unknown[] = []) {
    return this.send(agreement, lunaAgreementAbi as Abi, functionName, args);
  }

  private evidenceHash(e: Evidence): Hex {
    if (e.hash) return e.hash;
    if (e.content === undefined) throw new Error("Evidence needs `hash` or `content`");
    return hashBytes(e.content);
  }
}
