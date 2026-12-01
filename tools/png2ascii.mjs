// 把 PNG 缩成 ASCII 灰度/色相图，并做超采样以保留星星
// 也作为独立脚本运行: node tools/png2ascii.mjs <in.png> [列数]
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { defineTool } from "@typescript-agent-harness/cli";

function render({ file = "starfield.png", cols = 104 }) {
const buf = readFileSync(file);
let pos = 8, W = 0, H = 0, bitDepth = 0, colorType = 0, interlace = 0;
const idat = [];
while (pos < buf.length) {
  const len = buf.readUInt32BE(pos);
  const type = buf.toString("ascii", pos + 4, pos + 8);
  const data = buf.subarray(pos + 8, pos + 8 + len);
  if (type === "IHDR") {
    W = data.readUInt32BE(0); H = data.readUInt32BE(4);
    bitDepth = data[8]; colorType = data[9]; interlace = data[12];
  } else if (type === "IDAT") idat.push(data);
  else if (type === "IEND") break;
  pos += 12 + len;
}
if (bitDepth !== 8 || colorType !== 2 || interlace !== 0) throw new Error("unsupported png");

const raw = inflateSync(Buffer.concat(idat));
const bpp = 3, stride = W * bpp;
const img = Buffer.alloc(H * stride);
for (let y = 0; y < H; y++) {
  const f = raw[y * (stride + 1)];
  const src = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
  const cur = img.subarray(y * stride, (y + 1) * stride);
  const prev = y > 0 ? img.subarray((y - 1) * stride, y * stride) : null;
  for (let i = 0; i < stride; i++) {
    const a = i >= bpp ? cur[i - bpp] : 0;
    const b = prev ? prev[i] : 0;
    const c = prev && i >= bpp ? prev[i - bpp] : 0;
    let v = src[i];
    if (f === 1) v += a;
    else if (f === 2) v += b;
    else if (f === 3) v += (a + b) >> 1;
    else if (f === 4) {
      const p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
    cur[i] = v & 0xff;
  }
}

// 每个格子内部：平均亮度作为底色，最大亮度作为星点
const cellW = W / cols;
const cellH = cellW * 2.1; // 终端字符高宽比
const rows = Math.max(1, Math.round(H / cellH));
const avg = new Float32Array(cols * rows);
const max = new Float32Array(cols * rows);
const hueB = new Float32Array(cols * rows); // 蓝 - 红 偏色
for (let cy = 0; cy < rows; cy++) {
  const y0 = Math.floor(cy * (H / rows)), y1 = Math.floor((cy + 1) * (H / rows));
  for (let cx = 0; cx < cols; cx++) {
    const x0 = Math.floor(cx * (W / cols)), x1 = Math.floor((cx + 1) * (W / cols));
    let s = 0, m = 0, n = 0, bs = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = y * stride + x * 3;
        const r = img[i], g = img[i + 1], b = img[i + 2];
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        s += l; if (l > m) m = l; n++; bs += b - r;
      }
    }
    avg[cy * cols + cx] = s / n;
    max[cy * cols + cx] = m;
    hueB[cy * cols + cx] = bs / n;
  }
}

// 归一化：底色用 98 分位，星点用 99.7 分位
function pct(arr, p) {
  const a = Array.from(arr).sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(a.length * p))];
}
const avgRef = pct(avg, 0.98) || 1;
const maxRef = pct(max, 0.997) || 1;

const ramp = " .:-=+*#%@";
let out = [];
for (let cy = 0; cy < rows; cy++) {
  let line = "";
  for (let cx = 0; cx < cols; cx++) {
    const i = cy * cols + cx;
    const bg = avg[i] / avgRef;
    const star = max[i] / maxRef;
    let level = Math.max(bg * 0.85, 0);
    // 星点：格子内峰值远高于平均 → 画亮字符
    const ratio = max[i] / Math.max(avg[i], 1);
    if (ratio > 1.9 && star > 0.10) level = Math.max(level, star * 1.15);
    const idx = Math.min(ramp.length - 1, Math.round(level * (ramp.length - 1)));
    line += ramp[idx];
  }
  out.push(line.replace(/\s+$/, ""));
}

// 顶部裁掉全空行
while (out.length && out[0].trim() === "") out.shift();
return { ascii: out.join("\n"), width: W, height: H, cols, rows };
}

// 独立脚本运行: node tools/png2ascii.mjs <in.png> [列数]
if (process.argv[1]?.endsWith("png2ascii.mjs")) {
  const r = render({ file: process.argv[2] ?? "starfield.png", cols: Number(process.argv[3] ?? 104) });
  console.log(r.ascii);
  console.log(`\n[${process.argv[2] ?? "starfield.png"}] ${r.width}x${r.height} -> ${r.cols}x${r.rows} chars`);
}

export default defineTool({
  description: "Render a PNG as an ASCII art string (downscaled). Returns the ASCII and source dimensions.",
  inputSchema: {
    type: "object",
    properties: {
      file: { type: "string", description: "Input PNG path (default starfield.png)" },
      cols: { type: "number", description: "Output width in characters (default 104)" },
    },
    additionalProperties: false,
  },
  async execute(input) {
    return render(input);
  },
});
