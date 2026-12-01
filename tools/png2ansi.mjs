// 把 PNG(RGB, 8bit, non-interlaced) 转成终端 ANSI 半块字符缩略图
// 也作为独立脚本运行: node tools/png2ansi.mjs <in.png> [列数] [--truecolor|--256]
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { defineTool } from "@typescript-agent-harness/cli";

function render({ file = "starfield.png", cols = 100, mode = "truecolor" }) {
const buf = readFileSync(file);
if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a png");

let pos = 8;
let W = 0, H = 0, bitDepth = 0, colorType = 0, interlace = 0;
const idat = [];
while (pos < buf.length) {
  const len = buf.readUInt32BE(pos);
  const type = buf.toString("ascii", pos + 4, pos + 8);
  const data = buf.subarray(pos + 8, pos + 8 + len);
  if (type === "IHDR") {
    W = data.readUInt32BE(0);
    H = data.readUInt32BE(4);
    bitDepth = data[8];
    colorType = data[9];
    interlace = data[12];
  } else if (type === "IDAT") idat.push(data);
  else if (type === "IEND") break;
  pos += 12 + len;
}
if (bitDepth !== 8 || colorType !== 2 || interlace !== 0)
  throw new Error(`unsupported png: depth=${bitDepth} color=${colorType} interlace=${interlace}`);

const raw = inflateSync(Buffer.concat(idat));
const bpp = 3;
const stride = W * bpp;
const img = Buffer.alloc(H * stride);

// 反 filter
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
    switch (f) {
      case 0: break;
      case 1: v += a; break;
      case 2: v += b; break;
      case 3: v += (a + b) >> 1; break;
      case 4: {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        break;
      }
      default: throw new Error("bad filter " + f);
    }
    cur[i] = v & 0xff;
  }
}

// 缩放+平均取样，宽 cols 列，行数按字符高宽比（半块字符 ≈ 1:1 像素）计算
const outW = cols;
const outH = Math.max(2, Math.round((H / W) * cols * (1 / 2) * 2)); // 像素行
const sx = W / outW;
const sy = H / outH;
const small = new Float32Array(outW * outH * 3);
for (let oy = 0; oy < outH; oy++) {
  const y0 = Math.floor(oy * sy), y1 = Math.min(H, Math.max(y0 + 1, Math.floor((oy + 1) * sy)));
  for (let ox = 0; ox < outW; ox++) {
    const x0 = Math.floor(ox * sx), x1 = Math.min(W, Math.max(x0 + 1, Math.floor((ox + 1) * sx)));
    let r = 0, g = 0, b = 0, n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = y * stride + x * 3;
        r += img[i]; g += img[i + 1]; b += img[i + 2]; n++;
      }
    }
    const o = (oy * outW + ox) * 3;
    small[o] = r / n; small[o + 1] = g / n; small[o + 2] = b / n;
  }
}

// 终端背景是黑的：做一点点提亮，让暗部可见
const gain = 1.45;
function lift(v) {
  return Math.max(0, Math.min(255, Math.round(255 * Math.pow(v / 255, 0.85) * gain)));
}

function col256(r, g, b) {
  // 6x6x6 色立方
  const q = (v) => Math.round((v / 255) * 5);
  const [ri, gi, bi] = [q(r), q(g), q(b)];
  return 16 + 36 * ri + 6 * gi + bi;
}

const lines = [];
for (let oy = 0; oy < outH; oy += 2) {
  let line = "";
  for (let ox = 0; ox < outW; ox++) {
    const top = (oy * outW + ox) * 3;
    const bot = (Math.min(oy + 1, outH - 1) * outW + ox) * 3;
    const tr = lift(small[top]), tg = lift(small[top + 1]), tb = lift(small[top + 2]);
    const br = lift(small[bot]), bg = lift(small[bot + 1]), bb = lift(small[bot + 2]);
    if (mode === "256") {
      line += `\x1b[38;5;${col256(tr, tg, tb)}m\x1b[48;5;${col256(br, bg, bb)}m▀`;
    } else {
      line += `\x1b[38;2;${tr};${tg};${tb}m\x1b[48;2;${br};${bg};${bb}m▀`;
    }
  }
  lines.push(line + "\x1b[0m");
}
return { ansi: lines.join("\n"), width: W, height: H, cols: outW, rows: outH / 2 };
}

// 独立脚本运行: node tools/png2ansi.mjs <in.png> [列数] [--truecolor|--256]
if (process.argv[1]?.endsWith("png2ansi.mjs")) {
  const r = render({
    file: process.argv[2] ?? "starfield.png",
    cols: Number(process.argv[3] ?? 100),
    mode: process.argv.includes("--256") ? "256" : "truecolor",
  });
  process.stdout.write(r.ansi + "\n");
}

export default defineTool({
  description: "Render a PNG as a terminal ANSI half-block thumbnail string. Use for coarse terminal previews.",
  inputSchema: {
    type: "object",
    properties: {
      file: { type: "string", description: "Input PNG path (default starfield.png)" },
      cols: { type: "number", description: "Output width in characters (default 100)" },
      mode: { type: "string", enum: ["truecolor", "256"], description: "Color mode (default truecolor)" },
    },
    additionalProperties: false,
  },
  async execute(input) {
    return render(input);
  },
});
