import { verifyDeliverable, BRAND_KIT_CRITERIA, pngSize } from "../src/index.js";

let failures = 0;
const check = (name: string, cond: boolean) => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}`); if (!cond) failures++; };

function png(w: number, h: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  new DataView(b.buffer).setUint32(8, 13);
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  b[32] = w + h; // vary bytes so files differ
  return b;
}
const svg = (s: string) => new TextEncoder().encode(s);
const goodSvg = svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>');

check("png header parsing", pngSize(png(1600, 900))?.width === 1600 && pngSize(new Uint8Array(40)) === null);

const good = verifyDeliverable(
  [{ name: "logo.svg", bytes: goodSvg }, { name: "logo-512.png", bytes: png(512, 512) }, { name: "logo-1024.png", bytes: png(1024, 1024) }],
  BRAND_KIT_CRITERIA.logoPack.rules,
);
check("complete logo pack passes -> approve", good.passed && good.recommendation === "approve");

const again = verifyDeliverable(
  [{ name: "logo-1024.png", bytes: png(1024, 1024) }, { name: "logo.svg", bytes: goodSvg }, { name: "logo-512.png", bytes: png(512, 512) }],
  BRAND_KIT_CRITERIA.logoPack.rules,
);
check("manifest hash is independent of file order", again.manifestHash === good.manifestHash);

const small = verifyDeliverable(
  [{ name: "logo.svg", bytes: goodSvg }, { name: "a.png", bytes: png(256, 256) }, { name: "b.png", bytes: png(300, 300) }],
  BRAND_KIT_CRITERIA.logoPack.rules,
);
check("undersized PNGs fail -> challenge", !small.passed && small.recommendation === "challenge");

const evil = verifyDeliverable(
  [{ name: "logo.svg", bytes: svg('<svg viewBox="0 0 1 1"><script>alert(1)</script></svg>') }, { name: "a.png", bytes: png(512, 512) }, { name: "b.png", bytes: png(600, 600) }],
  BRAND_KIT_CRITERIA.logoPack.rules,
);
check("SVG with <script> is rejected", !evil.passed && evil.checks.some((c) => c.detail.includes("<script>")));

const cards3 = verifyDeliverable(
  [{ name: "c1.png", bytes: png(1600, 900) }, { name: "c2.png", bytes: new Uint8Array([...png(1600, 900).slice(0, 32), 7]) }, { name: "c3.png", bytes: new Uint8Array([...png(1600, 900).slice(0, 32), 9]) }],
  BRAND_KIT_CRITERIA.demoCards.rules,
);
check("three exact 1600x900 cards pass", cards3.passed);

const cards2 = verifyDeliverable(
  [{ name: "c1.png", bytes: png(1600, 900) }, { name: "c2.png", bytes: png(1600, 901) }, { name: "c3.png", bytes: png(1280, 720) }],
  BRAND_KIT_CRITERIA.demoCards.rules,
);
check("wrong-size cards fail", !cards2.passed);

const dup = verifyDeliverable(
  [{ name: "c1.png", bytes: png(1600, 900) }, { name: "c2.png", bytes: png(1600, 900) }, { name: "c3.png", bytes: png(1600, 900) }],
  BRAND_KIT_CRITERIA.demoCards.rules,
);
check("same file submitted three times is flagged", !dup.passed && dup.checks.some((c) => c.rule === "no-duplicate-content" && !c.ok));

console.log(failures === 0 ? "\nALL VERIFY CHECKS PASSED" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
