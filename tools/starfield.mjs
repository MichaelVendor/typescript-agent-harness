// 生成一张 1600x1000 的星空 PNG（纯 Node，无依赖）
// 也作为独立脚本运行: node tools/starfield.mjs [输出路径]
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import { defineTool } from "@typescript-agent-harness/cli";

const W = 1600;
const H = 1000;

function render({ out = "starfield.png" } = {}) {
// ---- 简易确定性随机（mulberry32）----
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20260101);

const px = new Float32Array(W * H * 3); // 线性叠加的 RGB

const idx = (x, y) => (y * W + x) * 3;
function add(x, y, r, g, b, a = 1) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = idx(Math.round(x), Math.round(y));
  px[i] += r * a;
  px[i + 1] += g * a;
  px[i + 2] += b * a;
}

// ---- 1. 星云背景：几团高斯云 + 银河带 ----
const nebulae = [
  { x: 0.28, y: 0.62, s: 0.22, c: [70, 40, 140], k: 1.0 }, // 紫
  { x: 0.46, y: 0.38, s: 0.16, c: [30, 90, 150], k: 0.8 }, // 蓝
  { x: 0.76, y: 0.30, s: 0.20, c: [140, 50, 110], k: 0.9 }, // 洋红
  { x: 0.72, y: 0.74, s: 0.18, c: [30, 120, 140], k: 0.7 }, // 青
  { x: 0.14, y: 0.22, s: 0.15, c: [90, 70, 160], k: 0.6 },
];

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const u = x / W;
    const v = y / H;
    let r = 3, g = 4, b = 12; // 深空底色

    for (const n of nebulae) {
      const dx = (u - n.x) / n.s;
      const dy = (v - n.y) / (n.s * 1.35);
      const d = Math.sqrt(dx * dx + dy * dy);
      const f = Math.exp(-d * d * 1.6) * n.k;
      // 加点值噪声让星云不均匀
      const grain =
        0.65 +
        0.35 * Math.sin(u * 41 + v * 17) * Math.cos(v * 33 - u * 11);
      r += n.c[0] * f * grain;
      g += n.c[1] * f * grain;
      b += n.c[2] * f * grain;
    }

    // 银河带：一条斜向的亮带
    const band = u * 0.55 + v * 0.45 - 0.45; // 距离带中心
    const bandF = Math.exp(-(band * band) / 0.012) * 0.9;
    const bandGrain =
      0.55 + 0.45 * Math.sin(u * 90) * Math.cos(v * 70 + u * 20);
    r += 34 * bandF * bandGrain;
    g += 38 * bandF * bandGrain;
    b += 60 * bandF * bandGrain;

    const i = idx(x, y);
    px[i] = r;
    px[i + 1] = g;
    px[i + 2] = b;
  }
}

// ---- 2. 星点：大量暗星 + 少量亮星，带十字光晕 ----
const tint = [
  [0.75, 0.85, 1.0], // 蓝白
  [1.0, 1.0, 1.0], // 白
  [1.0, 0.93, 0.78], // 暖黄
  [1.0, 0.8, 0.7], // 橙
  [0.85, 0.9, 1.0],
];

function drawStar(cx, cy, bright, color, spike = 0) {
  const [cr, cg, cb] = color;
  // 核心 + 柔光环
  const rad = 0.9 + bright * 1.6;
  for (let y = Math.floor(cy - 6); y <= Math.ceil(cy + 6); y++) {
    for (let x = Math.floor(cx - 6); x <= Math.ceil(cx + 6); x++) {
      const dx = x - cx;
      const dy = y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 > 36) continue;
      const core = Math.exp(-d2 / (2 * rad * rad * 0.35));
      const halo = Math.exp(-d2 / (2 * (rad * 2.2) * (rad * 2.2))) * 0.35;
      const a = (core + halo) * bright;
      add(x, y, cr * 255, cg * 255, cb * 255, a);
    }
  }
  // 十字光芒（只给亮星）
  if (spike > 0) {
    for (let t = 1; t <= spike; t++) {
      const f = (1 - t / (spike + 1)) ** 2 * bright * 0.55;
      add(cx + t, cy, cr * 255, cg * 255, cb * 255, f * 0.8);
      add(cx - t, cy, cr * 255, cg * 255, cb * 255, f * 0.8);
      add(cx, cy + t, cr * 255, cg * 255, cb * 255, f * 0.8);
      add(cx, cy - t, cr * 255, cg * 255, cb * 255, f * 0.8);
      add(cx + t, cy + t, cr * 255, cg * 255, cb * 255, f * 0.2);
      add(cx - t, cy - t, cr * 255, cg * 255, cb * 255, f * 0.2);
      add(cx + t, cy - t, cr * 255, cg * 255, cb * 255, f * 0.2);
      add(cx - t, cy + t, cr * 255, cg * 255, cb * 255, f * 0.2);
    }
  }
}

// 银河带里星更密集
function inBand(u, v, tol = 0.09) {
  return Math.abs(u * 0.55 + v * 0.45 - 0.45) < tol;
}

for (let n = 0; n < 5200; n++) {
  const x = rand() * W;
  const y = rand() * H;
  const u = x / W;
  const v = y / H;
  if (!inBand(u, v) && rand() < 0.45) continue; // 带外星稀疏
  const bright = 0.08 + rand() ** 2.4 * 0.55;
  drawStar(x, y, bright, tint[(rand() * tint.length) | 0]);
}

// 亮星
for (let n = 0; n < 90; n++) {
  const x = rand() * W;
  const y = rand() * H;
  const bright = 0.55 + rand() * 0.75;
  drawStar(x, y, bright, tint[(rand() * tint.length) | 0], 3 + ((rand() * 6) | 0));
}

// 几颗特别亮的“名星”
const heroes = [
  [0.18, 0.16, 1.5, [0.85, 0.92, 1.0], 12],
  [0.63, 0.23, 1.3, [1.0, 0.95, 0.85], 10],
  [0.85, 0.55, 1.2, [1.0, 0.85, 0.75], 9],
  [0.33, 0.78, 1.1, [0.9, 0.95, 1.0], 8],
];
for (const [u, v, b, c, s] of heroes) drawStar(u * W, v * H, b, c, s);

// ---- 3. 一颗带环的行星剪影（右下）----
const pcx = W * 0.80;
const pcy = H * 0.80;
const pr = 135;
for (let y = Math.floor(pcy - pr - 2); y <= Math.ceil(pcy + pr + 2); y++) {
  for (let x = Math.floor(pcx - pr - 2); x <= Math.ceil(pcx + pr + 2); x++) {
    const dx = x - pcx;
    const dy = y - pcy;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > pr + 1.2) continue;
    // 环带
    const ringD = Math.abs(d - pr);
    if (ringD < 1.0) {
      add(x, y, 200, 190, 255, 0.35 * (1 - ringD));
      continue;
    }
    // 球体：上方边缘受光，逐渐变暗（简单明暗）
    const nz = Math.sqrt(Math.max(0, 1 - (d / pr) ** 2));
    const lightDir = -0.55 * (dx / pr) - 0.75 * (dy / pr) + 0.35 * nz;
    const shade = Math.max(0, Math.min(1, 0.22 + lightDir * 0.9));
    // 行星颜色：深蓝紫 + 一点大气边缘光
    let r = 24 * shade + 6;
    let g = 28 * shade + 8;
    let b = 52 * shade + 18;
    const rim = Math.exp(-((d / pr - 0.97) ** 2) / 0.0008) * 0.5;
    r += 90 * rim;
    g += 110 * rim;
    b += 170 * rim;
    const a = Math.min(1, (pr + 1.2 - d) * 1.2);
    add(x, y, r, g, b, a);
  }
}

// ---- 4. 写 PNG ----
const raw = Buffer.alloc((W * 3 + 1) * H);
let p = 0;
for (let y = 0; y < H; y++) {
  raw[p++] = 0; // filter: none
  for (let x = 0; x < W; x++) {
    const i = idx(x, y);
    // 轻微的高光压缩（film-like），再做 sRGB 近似
    for (let c = 0; c < 3; c++) {
      let v = px[i + c];
      v = 255 * (1 - Math.exp(-v / 255)); // 高光柔和滚降
      v = Math.pow(Math.max(0, Math.min(1, v / 255)), 1 / 1.05) * 255;
      raw[p++] = Math.max(0, Math.min(255, Math.round(v)));
    }
  }
}

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // color type: truecolor RGB

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

writeFileSync(out, png);
return { out, width: W, height: H, bytes: png.length };
}

// 独立脚本运行: node tools/starfield.mjs [输出路径]
if (process.argv[1]?.endsWith("starfield.mjs")) {
  const r = render({ out: process.argv[2] ?? "starfield.png" });
  console.log(`wrote ${r.out} (${r.width}x${r.height}, ${(r.bytes / 1024).toFixed(0)} KB)`);
}

export default defineTool({
  description: "Generate a 1600x1000 starfield PNG (pure Node, no deps) and return its path.",
  inputSchema: {
    type: "object",
    properties: { out: { type: "string", description: "Output PNG path (default starfield.png)" } },
    additionalProperties: false,
  },
  async execute(input) {
    return render(input);
  },
});
