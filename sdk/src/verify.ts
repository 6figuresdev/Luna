import type { Hex } from "viem";
import { hashBytes, hashDocument } from "./client.js";

/**
 * Objective deliverable verification. This module only judges what a machine can judge: file types,
 * dimensions, counts, hashes and unsafe content. It never judges taste. Its output is a RECOMMENDATION;
 * the contract (and, for contested work, the arbitrator) decides.
 */

export interface DeliveredFile {
  name: string;
  bytes: Uint8Array;
}

export interface Rule {
  id: string;
  ext: "svg" | "png";
  /** Minimum number of valid files of this type. */
  min: number;
  /** PNG only: every counted file must be at least this large. */
  minWidth?: number;
  minHeight?: number;
  /** PNG only: every counted file must be exactly this size. */
  width?: number;
  height?: number;
}

export interface Check {
  rule: string;
  ok: boolean;
  detail: string;
}

export interface VerificationResult {
  passed: boolean;
  recommendation: "approve" | "challenge";
  checks: Check[];
  manifest: { name: string; size: number; hash: Hex }[];
  /** keccak256 of the canonical manifest: this is the value the provider submits on-chain. */
  manifestHash: Hex;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 50;

export function pngSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 24 || PNG_SIG.some((v, i) => b[i] !== v)) return null;
  if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== "IHDR") return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const width = dv.getUint32(16);
  const height = dv.getUint32(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

export function svgProblem(b: Uint8Array): string | null {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(b);
  if (!/<svg[\s>]/i.test(text) || !/<\/svg>\s*$/i.test(text.trim())) return "not a complete <svg> document";
  if (!/viewBox\s*=|width\s*=/i.test(text)) return "no viewBox or width";
  if (/<script[\s>]/i.test(text)) return "contains <script>";
  if (/\son[a-z]+\s*=/i.test(text)) return "contains inline event handler";
  if (/<foreignObject[\s>]/i.test(text)) return "contains <foreignObject>";
  if (/href\s*=\s*["']\s*(https?:|javascript:)/i.test(text)) return "references an external or javascript URL";
  return null;
}

const extOf = (n: string) => n.split(".").pop()?.toLowerCase() ?? "";

export function verifyDeliverable(files: DeliveredFile[], rules: Rule[]): VerificationResult {
  const checks: Check[] = [];

  checks.push({
    rule: "file-count",
    ok: files.length > 0 && files.length <= MAX_FILES,
    detail: `${files.length} files (allowed 1-${MAX_FILES})`,
  });
  const tooBig = files.filter((f) => f.bytes.length > MAX_FILE_BYTES);
  checks.push({ rule: "file-size", ok: tooBig.length === 0, detail: tooBig.length ? `too large: ${tooBig.map((f) => f.name).join(", ")}` : "all files under 25 MB" });

  const names = files.map((f) => f.name);
  const dupNames = names.filter((n, i) => names.indexOf(n) !== i);
  checks.push({ rule: "unique-names", ok: dupNames.length === 0, detail: dupNames.length ? `duplicates: ${dupNames.join(", ")}` : "ok" });

  const hashes = files.map((f) => hashBytes(f.bytes));
  const dupContent = hashes.filter((h, i) => hashes.indexOf(h) !== i);
  checks.push({ rule: "no-duplicate-content", ok: dupContent.length === 0, detail: dupContent.length ? "same bytes submitted under different names" : "ok" });

  for (const rule of rules) {
    const candidates = files.filter((f) => extOf(f.name) === rule.ext);
    const valid: string[] = [];
    const problems: string[] = [];
    for (const f of candidates) {
      if (rule.ext === "svg") {
        const p = svgProblem(f.bytes);
        p ? problems.push(`${f.name}: ${p}`) : valid.push(f.name);
      } else {
        const size = pngSize(f.bytes);
        if (!size) { problems.push(`${f.name}: not a PNG`); continue; }
        if (rule.width !== undefined && size.width !== rule.width) { problems.push(`${f.name}: width ${size.width} != ${rule.width}`); continue; }
        if (rule.height !== undefined && size.height !== rule.height) { problems.push(`${f.name}: height ${size.height} != ${rule.height}`); continue; }
        if (rule.minWidth !== undefined && size.width < rule.minWidth) { problems.push(`${f.name}: width ${size.width} < ${rule.minWidth}`); continue; }
        if (rule.minHeight !== undefined && size.height < rule.minHeight) { problems.push(`${f.name}: height ${size.height} < ${rule.minHeight}`); continue; }
        valid.push(f.name);
      }
    }
    checks.push({
      rule: rule.id,
      ok: valid.length >= rule.min,
      detail: `${valid.length}/${rule.min} valid .${rule.ext}${problems.length ? "; " + problems.join("; ") : ""}`,
    });
  }

  const manifest = files
    .map((f, i) => ({ name: f.name, size: f.bytes.length, hash: hashes[i] }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const passed = checks.every((c) => c.ok);
  return { passed, recommendation: passed ? "approve" : "challenge", checks, manifest, manifestHash: hashDocument(manifest) };
}

/** The two milestones of the Luna brand-kit job. These same objects are hashed on-chain as acceptance criteria. */
export const BRAND_KIT_CRITERIA = {
  logoPack: {
    deliverable: "Luna logo pack",
    rules: [
      { id: "svg-logo", ext: "svg", min: 1 },
      { id: "png-exports", ext: "png", min: 2, minWidth: 512, minHeight: 512 },
    ] as Rule[],
  },
  demoCards: {
    deliverable: "Three Luna demo cards, 1600x900 PNG",
    rules: [{ id: "cards-1600x900", ext: "png", min: 3, width: 1600, height: 900 }] as Rule[],
  },
};
