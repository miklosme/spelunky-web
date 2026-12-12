import { Mask } from "./collision.ts";
import type { Game } from "./game.ts";
import type { AtlasRect, PackSprite } from "./pack.ts";
import { GmlError } from "./values.ts";

export interface DecodedImage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

interface RuntimeSprite extends PackSprite {
  transparent: boolean;
  smooth: boolean;
  preload: boolean;
  /** Raw RGBA bytes per frame for run-time frames; null for packed atlas frames. */
  frameRgba: (Uint8Array | null)[];
}

// ---- base64 helper -----------------------------------------------------------------------------

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + CHUNK)));
  }
  return btoa(bin);
}

// ---- BMP encode & decode -----------------------------------------------------------------------

/** Encodes RGBA pixels (top row first) as an uncompressed 24-bit Windows BMP. */
export function encodeBmp24(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const rowStride = (width * 3 + 3) & ~3;
  const imageSize = rowStride * height;
  const fileSize = 54 + imageSize;
  const out = new Uint8Array(fileSize);
  const view = new DataView(out.buffer);

  // BITMAPFILEHEADER (14 bytes)
  out[0] = 0x42; // 'B'
  out[1] = 0x4d; // 'M'
  view.setUint32(2, fileSize, true);
  view.setUint32(10, 54, true);

  // BITMAPINFOHEADER (40 bytes)
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true); // positive = bottom-up
  view.setUint16(26, 1, true); // planes
  view.setUint16(28, 24, true); // bpp
  view.setUint32(30, 0, true); // BI_RGB
  view.setUint32(34, imageSize, true);

  // Pixel data: bottom-up, BGR
  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * width * 4;
    const dstRow = 54 + y * rowStride;
    for (let x = 0; x < width; x++) {
      const s = srcRow + x * 4;
      const d = dstRow + x * 3;
      out[d] = rgba[s + 2]!;
      out[d + 1] = rgba[s + 1]!;
      out[d + 2] = rgba[s]!;
    }
  }
  return out;
}

/** Decodes an uncompressed Windows BMP (1, 4, 8, 24 or 32 bpp) into top-down RGBA. */
export function decodeBmp(bytes: Uint8Array): DecodedImage | null {
  if (bytes.length < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pixelOffset = view.getUint32(10, true);
  const headerSize = view.getUint32(14, true);
  if (headerSize < 40 || 14 + headerSize > bytes.length) return null;
  const width = view.getInt32(18, true);
  const rawHeight = view.getInt32(22, true);
  const bpp = view.getUint16(28, true);
  const compression = view.getUint32(30, true);
  const topDown = rawHeight < 0;
  const height = Math.abs(rawHeight);
  if (width <= 0 || height <= 0) return null;
  if (compression !== 0 && !(compression === 3 && bpp === 32)) return null;

  const rgba = new Uint8Array(width * height * 4);
  const rowStride = ((width * bpp + 31) >>> 5) << 2;
  const paletteOffset = 14 + headerSize;

  if (bpp === 24) {
    for (let y = 0; y < height; y++) {
      const srcY = topDown ? y : height - 1 - y;
      const srcRow = pixelOffset + srcY * rowStride;
      const dstRow = y * width * 4;
      for (let x = 0; x < width; x++) {
        const s = srcRow + x * 3;
        const d = dstRow + x * 4;
        rgba[d] = bytes[s + 2] ?? 0;
        rgba[d + 1] = bytes[s + 1] ?? 0;
        rgba[d + 2] = bytes[s] ?? 0;
        rgba[d + 3] = 255;
      }
    }
    return { width, height, rgba };
  }

  if (bpp === 32) {
    for (let y = 0; y < height; y++) {
      const srcY = topDown ? y : height - 1 - y;
      const srcRow = pixelOffset + srcY * rowStride;
      const dstRow = y * width * 4;
      for (let x = 0; x < width; x++) {
        const s = srcRow + x * 4;
        const d = dstRow + x * 4;
        rgba[d] = bytes[s + 2] ?? 0;
        rgba[d + 1] = bytes[s + 1] ?? 0;
        rgba[d + 2] = bytes[s] ?? 0;
        rgba[d + 3] = bytes[s + 3] ?? 255;
      }
    }
    return { width, height, rgba };
  }

  if (bpp === 8 || bpp === 4 || bpp === 1) {
    for (let y = 0; y < height; y++) {
      const srcY = topDown ? y : height - 1 - y;
      const srcRow = pixelOffset + srcY * rowStride;
      const dstRow = y * width * 4;
      for (let x = 0; x < width; x++) {
        let idx = 0;
        if (bpp === 8) idx = bytes[srcRow + x] ?? 0;
        else if (bpp === 4) {
          const byte = bytes[srcRow + (x >> 1)] ?? 0;
          idx = (x & 1) === 0 ? byte >> 4 : byte & 0x0f;
        } else {
          const byte = bytes[srcRow + (x >> 3)] ?? 0;
          idx = (byte >> (7 - (x & 7))) & 1;
        }
        const p = paletteOffset + idx * 4;
        const d = dstRow + x * 4;
        rgba[d] = bytes[p + 2] ?? 0;
        rgba[d + 1] = bytes[p + 1] ?? 0;
        rgba[d + 2] = bytes[p] ?? 0;
        rgba[d + 3] = 255;
      }
    }
    return { width, height, rgba };
  }

  return null;
}

// ---- Pure-TS zlib/deflate inflate + PNG decoder (browser & Bun safe, zero deps) ----------------

interface HuffTable {
  counts: Int32Array;
  symbols: Int32Array;
  maxBits: number;
}

function buildHuff(lengths: Uint8Array, count: number): HuffTable {
  const counts = new Int32Array(16);
  let maxBits = 0;
  for (let i = 0; i < count; i++) {
    const l = lengths[i]!;
    if (l > 0) {
      counts[l] = counts[l]! + 1;
      if (l > maxBits) maxBits = l;
    }
  }
  const offsets = new Int32Array(16);
  let total = 0;
  for (let b = 1; b <= 15; b++) {
    offsets[b] = total;
    total += counts[b]!;
  }
  const symbols = new Int32Array(total);
  for (let i = 0; i < count; i++) {
    const l = lengths[i]!;
    if (l > 0) {
      symbols[offsets[l]!] = i;
      offsets[l] = offsets[l]! + 1;
    }
  }
  return { counts, symbols, maxBits };
}

const FIXED_LIT = (() => {
  const l = new Uint8Array(288);
  l.fill(8, 0, 144);
  l.fill(9, 144, 256);
  l.fill(7, 256, 280);
  l.fill(8, 280, 288);
  return buildHuff(l, 288);
})();

const FIXED_DIST = (() => {
  const l = new Uint8Array(32);
  l.fill(5);
  return buildHuff(l, 32);
})();

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function inflateZlib(src: Uint8Array): Uint8Array | null {
  if (src.length < 6) return null;
  const cmf = src[0]!;
  const flg = src[1]!;
  if ((cmf & 0x0f) !== 8 || ((cmf << 8) + flg) % 31 !== 0) return null;
  let pos = (flg & 0x20) !== 0 ? 6 : 2;
  let bitBuf = 0;
  let bitCnt = 0;

  const readBits = (n: number): number => {
    while (bitCnt < n) {
      if (pos >= src.length) return -1;
      bitBuf |= src[pos++]! << bitCnt;
      bitCnt += 8;
    }
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCnt -= n;
    return v;
  };

  const decodeSym = (t: HuffTable): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= t.maxBits; len++) {
      const bit = readBits(1);
      if (bit < 0) return -1;
      code = (code << 1) | bit;
      const cnt = t.counts[len]!;
      if (code - cnt < first) return t.symbols[index + (code - first)]!;
      index += cnt;
      first = (first + cnt) << 1;
    }
    return -1;
  };

  let out = new Uint8Array(Math.max(1024, src.length * 4));
  let outLen = 0;
  const ensure = (extra: number) => {
    if (outLen + extra <= out.length) return;
    let next = out.length * 2;
    while (next < outLen + extra) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(out.subarray(0, outLen));
    out = grown;
  };

  for (;;) {
    const bfinal = readBits(1);
    const btype = readBits(2);
    if (bfinal < 0 || btype < 0) return null;

    if (btype === 0) {
      bitBuf = 0;
      bitCnt = 0;
      if (pos + 4 > src.length) return null;
      const len = src[pos]! | (src[pos + 1]! << 8);
      const nlen = src[pos + 2]! | (src[pos + 3]! << 8);
      pos += 4;
      if ((len ^ 0xffff) !== nlen || pos + len > src.length) return null;
      ensure(len);
      out.set(src.subarray(pos, pos + len), outLen);
      pos += len;
      outLen += len;
    } else if (btype === 1 || btype === 2) {
      let litTable: HuffTable;
      let distTable: HuffTable;
      if (btype === 1) {
        litTable = FIXED_LIT;
        distTable = FIXED_DIST;
      } else {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLengths = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) {
          const v = readBits(3);
          if (v < 0) return null;
          clLengths[CL_ORDER[i]!] = v;
        }
        const clTable = buildHuff(clLengths, 19);
        const total = hlit + hdist;
        const lens = new Uint8Array(total);
        let i = 0;
        while (i < total) {
          const sym = decodeSym(clTable);
          if (sym < 0) return null;
          if (sym < 16) {
            lens[i++] = sym;
          } else if (sym === 16) {
            if (i === 0) return null;
            const rep = readBits(2) + 3;
            const prev = lens[i - 1]!;
            for (let r = 0; r < rep && i < total; r++) lens[i++] = prev;
          } else if (sym === 17) {
            const rep = readBits(3) + 3;
            for (let r = 0; r < rep && i < total; r++) lens[i++] = 0;
          } else {
            const rep = readBits(7) + 11;
            for (let r = 0; r < rep && i < total; r++) lens[i++] = 0;
          }
        }
        litTable = buildHuff(lens, hlit);
        distTable = buildHuff(lens.subarray(hlit), hdist);
      }

      for (;;) {
        const sym = decodeSym(litTable);
        if (sym < 0) return null;
        if (sym < 256) {
          ensure(1);
          out[outLen++] = sym;
        } else if (sym === 256) {
          break;
        } else {
          const li = sym - 257;
          if (li >= LEN_BASE.length) return null;
          const length = LEN_BASE[li]! + readBits(LEN_EXTRA[li]!);
          const di = decodeSym(distTable);
          if (di < 0 || di >= DIST_BASE.length) return null;
          const dist = DIST_BASE[di]! + readBits(DIST_EXTRA[di]!);
          if (dist > outLen) return null;
          ensure(length);
          for (let k = 0; k < length; k++) {
            out[outLen] = out[outLen - dist]!;
            outLen++;
          }
        }
      }
    } else {
      return null;
    }

    if (bfinal === 1) break;
  }

  return out.subarray(0, outLen);
}

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];

/** Decodes an 8-bit non-interlaced PNG into top-down RGBA. */
export function decodePng(bytes: Uint8Array): DecodedImage | null {
  if (bytes.length < 33) return null;
  for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIG[i]) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let colorType = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];

  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = view.getUint32(at);
    if (at + 12 + length > bytes.length) return null;
    const type = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      colorType = body[9]!;
      if (body[8] !== 8 || body[12] !== 0) return null;
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") trns = body;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    at += 12 + length;
  }

  const channels = [1, 0, 3, 1, 2, 0, 4][colorType];
  if (!channels || width <= 0 || height <= 0) return null;

  let totalIdat = 0;
  for (const c of idat) totalIdat += c.length;
  const joined = new Uint8Array(totalIdat);
  let off = 0;
  for (const c of idat) {
    joined.set(c, off);
    off += c.length;
  }
  const raw = inflateZlib(joined);
  if (!raw) return null;

  const stride = width * channels;
  if (raw.length < (stride + 1) * height) return null;
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[dst + x - channels]! : 0;
      const b = y > 0 ? pixels[dst + x - stride]! : 0;
      const c = x >= channels && y > 0 ? pixels[dst + x - stride - channels]! : 0;
      let predicted = 0;
      if (filter === 1) predicted = a;
      else if (filter === 2) predicted = b;
      else if (filter === 3) predicted = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[dst + x] = (raw[src + x]! + predicted) & 255;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, n = width * height; i < n; i++) {
    const p = i * channels;
    let r = 0, g = 0, b = 0, a = 255;
    if (colorType === 3) {
      if (!palette) return null;
      const k = pixels[p]!;
      r = palette[k * 3] ?? 0;
      g = palette[k * 3 + 1] ?? 0;
      b = palette[k * 3 + 2] ?? 0;
      a = trns && k < trns.length ? trns[k]! : 255;
    } else if (colorType === 0 || colorType === 4) {
      r = g = b = pixels[p]!;
      if (colorType === 4) a = pixels[p + 1]!;
    } else {
      r = pixels[p]!;
      g = pixels[p + 1]!;
      b = pixels[p + 2]!;
      if (colorType === 6) a = pixels[p + 3]!;
    }
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
  }
  return { width, height, rgba };
}

/** Decodes a BMP or PNG byte buffer into top-down RGBA. */
export function decodeImage(bytes: Uint8Array): DecodedImage | null {
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return decodeBmp(bytes);
  if (bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) return decodePng(bytes);
  return null;
}

// ---- GM 6/7 image processing & collider construction (OpenGMK asset/sprite.rs) -----------------

export function processImage(
  width: number,
  height: number,
  rgba: Uint8Array,
  removeback: boolean,
  smooth: boolean,
  fillTransparent: boolean,
): void {
  const count = width * height;
  if (count === 0) return;

  if (fillTransparent) {
    let allZero = true;
    for (let i = 0; i < count; i++) {
      if (rgba[i * 4 + 3]! !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) {
      for (let i = 0; i < count; i++) rgba[i * 4 + 3] = 255;
    }
  }

  if (removeback) {
    // Bottom-left pixel (0, height - 1) is the transparent key colour in GM.
    const bl = (height - 1) * width * 4;
    const kr = rgba[bl]!;
    const kg = rgba[bl + 1]!;
    const kb = rgba[bl + 2]!;
    for (let i = 0; i < count; i++) {
      const p = i * 4;
      if (rgba[p] === kr && rgba[p + 1] === kg && rgba[p + 2] === kb) {
        rgba[p + 3] = 0;
      }
    }
  }

  if (smooth) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (rgba[(y * width + x) * 4 + 3] === 0) {
          const y0 = y > 0 ? y - 1 : 0;
          const y1 = y + 1 < height ? y + 1 : height - 1;
          const x0 = x > 0 ? x - 1 : 0;
          const x1 = x + 1 < width ? x + 1 : width - 1;
          for (let ny = y0; ny <= y1; ny++) {
            for (let nx = x0; nx <= x1; nx++) {
              const aIdx = (ny * width + nx) * 4 + 3;
              const a = rgba[aIdx]!;
              if (a >= 32) rgba[aIdx] = a - 32;
            }
          }
        }
      }
    }
  }

  if (removeback) {
    // Bleed adjacent opaque RGB into transparent pixels to avoid fringes under linear filtering.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = (y * width + x) * 4;
        if (rgba[p + 3] !== 0) continue;
        let sx = -1;
        let sy = -1;
        if (x > 0 && rgba[(y * width + x - 1) * 4 + 3] !== 0) {
          sx = x - 1;
          sy = y;
        } else if (x + 1 < width && rgba[(y * width + x + 1) * 4 + 3] !== 0) {
          sx = x + 1;
          sy = y;
        } else if (y > 0 && rgba[((y - 1) * width + x) * 4 + 3] !== 0) {
          sx = x;
          sy = y - 1;
        } else if (y + 1 < height && rgba[((y + 1) * width + x) * 4 + 3] !== 0) {
          sx = x;
          sy = y + 1;
        } else {
          continue;
        }
        const sp = (sy * width + sx) * 4;
        rgba[p] = rgba[sp]!;
        rgba[p + 1] = rgba[sp + 1]!;
        rgba[p + 2] = rgba[sp + 2]!;
      }
    }
  }
}

/** Nearest-neighbour resize matching OpenGMK `asset::sprite::scale`. */
export function scaleImage(srcW: number, srcH: number, src: Uint8Array, dstW: number, dstH: number): Uint8Array {
  if (srcW === dstW && srcH === dstH) return src;
  const out = new Uint8Array(dstW * dstH * 4);
  const xscale = dstW / srcW;
  const yscale = dstH / srcH;
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, Math.floor(y / yscale));
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, Math.floor(x / xscale));
      const sp = (sy * srcW + sx) * 4;
      const dp = (y * dstW + x) * 4;
      if (src[sp + 3]! > 0) {
        out[dp] = src[sp]!;
        out[dp + 1] = src[sp + 1]!;
        out[dp + 2] = src[sp + 2]!;
        out[dp + 3] = src[sp + 3]!;
      }
    }
  }
  return out;
}

function computeBboxAndMasks(
  width: number,
  height: number,
  framesRgba: (Uint8Array | null)[],
  precise: boolean,
): { bbox: { left: number; right: number; top: number; bottom: number }; masks: string[] } {
  if (width <= 0 || height <= 0) {
    return { bbox: { left: 0, right: 0, top: 0, bottom: 0 }, masks: [] };
  }
  const bits = new Uint8Array((width * height + 7) >> 3);
  let left = width - 1;
  let right = 0;
  let top = height - 1;
  let bottom = 0;
  let anySolid = false;

  for (const rgba of framesRgba) {
    if (!rgba) continue;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        if (rgba[idx * 4 + 3]! > 0) {
          anySolid = true;
          bits[idx >> 3] = bits[idx >> 3]! | (1 << (idx & 7));
          if (x < left) left = x;
          if (x > right) right = x;
          if (y < top) top = y;
          if (y > bottom) bottom = y;
        }
      }
    }
  }

  const bbox = anySolid ? { left, right, top, bottom } : { left: width - 1, right: 0, top: height - 1, bottom: 0 };
  const masks = precise ? [bytesToBase64(bits)] : [];
  return { bbox, masks };
}

function orBase64Masks(a: string, b: string): string {
  const ba = Uint8Array.from(atob(a), (c) => c.charCodeAt(0));
  const bb = Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
  const len = Math.max(ba.length, bb.length);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = (ba[i] ?? 0) | (bb[i] ?? 0);
  return bytesToBase64(out);
}

function clonePackSprite(s: PackSprite): RuntimeSprite {
  return {
    name: s.name,
    width: s.width,
    height: s.height,
    originX: s.originX,
    originY: s.originY,
    bbox: { ...s.bbox },
    precise: s.precise,
    frames: s.frames.map((f) => ({ ...f })),
    masks: [...s.masks],
    transparent: false,
    smooth: false,
    preload: true,
    frameRgba: s.frames.map(() => null),
  };
}

// ---- Sprites manager on Game -------------------------------------------------------------------

/**
 * Per-game sprite table and screen-capture manager.
 * Keeps a private mutable copy of `pack.sprites` so run-time mutations never leak into the shared
 * `GamePack` or survive `game_restart()`.
 */
export class Sprites {
  private entries: (RuntimeSprite | null)[] = [];
  private masks: (Mask | null)[] = [];
  private nextImageId = 0;

  constructor(private readonly g: Game) {
    this.reset();
  }

  /** Restores sprites to the pack's initial state and frees all run-time GPU images. */
  reset(): void {
    for (const s of this.entries) {
      if (s) this.freeRuntimeFrames(s);
    }
    this.entries = this.g.pack.sprites.map((s) => (s ? clonePackSprite(s) : null));
    this.masks = this.entries.map((s) => (s ? new Mask(s) : null));
  }

  get(index: number): PackSprite | null {
    return this.entries[index] ?? null;
  }

  getMask(index: number): Mask | null {
    return this.masks[index] ?? null;
  }

  exists(index: number): boolean {
    return index >= 0 && index < this.entries.length && this.entries[index] !== null;
  }

  private freeRuntimeFrames(s: RuntimeSprite): void {
    for (const f of s.frames) {
      if (f.page < 0) this.g.gfx.imageFree(-1 - f.page);
    }
  }

  private uploadFrame(width: number, height: number, rgba: Uint8Array): AtlasRect {
    const id = this.nextImageId++;
    this.g.gfx.imageCreate(id, width, height, rgba);
    return { page: -1 - id, x: 0, y: 0, w: width, h: height };
  }

  private invalidateBboxes(spriteIndex: number): void {
    const room = this.g.room;
    if (!room) return;
    for (const inst of room.all) {
      if (inst.sprite_index === spriteIndex || inst.mask_index === spriteIndex) {
        inst.bboxStale = true;
      }
    }
  }

  private readClampedScreen(rawX: number, rawY: number, rawW: number, rawH: number): { width: number; height: number; rgba: Uint8Array } | null {
    // Matches OpenGMK gml/kernel.rs:536-539,8318-8321,8362-8365,8869-8872:
    // clamp origin to 0 first, then cap size at (window - clampedOrigin) without shrinking by -rawX/-rawY.
    const [winW, winH] = this.g.windowSize();
    const x = Math.max(0, rawX);
    const y = Math.max(0, rawY);
    const w = Math.min(rawW, winW - x);
    const h = Math.min(rawH, winH - y);
    if (w <= 0 || h <= 0) return null;
    const rgba = new Uint8Array(this.g.gfx.screenRead(x, y, w, h));
    return { width: w, height: h, rgba };
  }

  private allocateSprite(
    name: string,
    width: number,
    height: number,
    framesRgba: Uint8Array[],
    precise: boolean,
    transparent: boolean,
    smooth: boolean,
    preload: boolean,
    originX: number,
    originY: number,
    slot?: number,
  ): number {
    const { bbox, masks } = computeBboxAndMasks(width, height, framesRgba, precise);
    const frames = framesRgba.map((rgba) => this.uploadFrame(width, height, rgba));
    const sprite: RuntimeSprite = {
      name,
      width,
      height,
      originX,
      originY,
      bbox,
      precise,
      frames,
      masks,
      transparent,
      smooth,
      preload,
      frameRgba: framesRgba,
    };
    const mask = new Mask(sprite);
    if (slot !== undefined) {
      this.entries[slot] = sprite;
      this.masks[slot] = mask;
      this.invalidateBboxes(slot);
      return slot;
    }
    const id = this.entries.length;
    this.entries.push(sprite);
    this.masks.push(mask);
    return id;
  }

  // ---- Screen capture & screen_save ------------------------------------------------------------

  screenSave(fname: string): void {
    const [winW, winH] = this.g.windowSize();
    this.screenSavePart(fname, 0, 0, winW, winH);
  }

  screenSavePart(fname: string, rawX: number, rawY: number, rawW: number, rawH: number): void {
    const cap = this.readClampedScreen(rawX, rawY, rawW, rawH);
    if (!cap) return;
    processImage(cap.width, cap.height, cap.rgba, false, false, true);
    const bmp = encodeBmp24(cap.width, cap.height, cap.rgba);
    this.g.files.writeBytes(fname, bmp);
  }

  createFromScreen(
    x: number,
    y: number,
    w: number,
    h: number,
    precise: boolean,
    transparent: boolean,
    smooth: boolean,
    preload: boolean,
    originX: number,
    originY: number,
  ): number {
    const cap = this.readClampedScreen(x, y, w, h);
    if (!cap) return -1;
    processImage(cap.width, cap.height, cap.rgba, transparent, smooth, true);
    const id = this.entries.length;
    return this.allocateSprite(
      `__newsprite${id}`,
      cap.width,
      cap.height,
      [cap.rgba],
      precise,
      transparent,
      smooth,
      preload,
      originX,
      originY,
    );
  }

  addFromScreen(
    ind: number,
    x: number,
    y: number,
    w: number,
    h: number,
    removebackOverride?: boolean,
    smoothOverride?: boolean,
  ): void {
    const sprite = this.entries[ind];
    if (!sprite) throw new GmlError(`sprite_add_from_screen: sprite ${ind} does not exist`);
    const cap = this.readClampedScreen(x, y, w, h);
    if (!cap) return;
    const removeback = removebackOverride ?? sprite.transparent;
    const smooth = smoothOverride ?? sprite.smooth;
    processImage(cap.width, cap.height, cap.rgba, removeback, smooth, true);
    const scaled = scaleImage(cap.width, cap.height, cap.rgba, sprite.width, sprite.height);

    const rect = this.uploadFrame(sprite.width, sprite.height, scaled);
    sprite.frames.push(rect);
    sprite.frameRgba.push(scaled);

    // Recompute merged bbox and precise mask across frames.
    if (sprite.frameRgba.every((f) => f !== null)) {
      const { bbox, masks } = computeBboxAndMasks(sprite.width, sprite.height, sprite.frameRgba, sprite.precise);
      sprite.bbox = bbox;
      sprite.masks = masks;
    } else {
      const { bbox, masks: newMasks } = computeBboxAndMasks(sprite.width, sprite.height, [scaled], sprite.precise);
      if (bbox.right >= bbox.left && bbox.bottom >= bbox.top) {
        sprite.bbox = {
          left: Math.min(sprite.bbox.left, bbox.left),
          right: Math.max(sprite.bbox.right, bbox.right),
          top: Math.min(sprite.bbox.top, bbox.top),
          bottom: Math.max(sprite.bbox.bottom, bbox.bottom),
        };
      }
      if (sprite.precise && newMasks.length > 0) {
        if (sprite.masks.length === sprite.frames.length - 1) {
          // Packed precise sprite with one mask per frame: append the new frame's mask.
          sprite.masks.push(newMasks[0]!);
        } else if (sprite.masks.length === 1) {
          // Shared single mask across all frames: OR the new frame's solid pixels into it.
          sprite.masks[0] = orBase64Masks(sprite.masks[0]!, newMasks[0]!);
        } else if (sprite.masks.length === 0) {
          sprite.masks = newMasks;
        }
      }
    }
    this.masks[ind] = new Mask(sprite);
    this.invalidateBboxes(ind);
  }

  // ---- File loading (sprite_add / sprite_replace) ----------------------------------------------

  private loadFramesFromFile(fname: string, imgnumb: number, transparent: boolean, smooth: boolean): { width: number; height: number; frames: Uint8Array[] } | null {
    const bytes = this.g.files.readBytes(fname);
    if (!bytes) return null;
    const img = decodeImage(bytes);
    if (!img) return null;
    const count = Math.max(1, imgnumb);
    const frameW = Math.floor(img.width / count);
    if (frameW <= 0 || img.height <= 0) return null;

    const frames: Uint8Array[] = [];
    if (count === 1) {
      const copy = new Uint8Array(img.rgba);
      processImage(img.width, img.height, copy, transparent, smooth, true);
      frames.push(copy);
    } else {
      for (let f = 0; f < count; f++) {
        const sub = new Uint8Array(frameW * img.height * 4);
        for (let y = 0; y < img.height; y++) {
          const srcOff = (y * img.width + f * frameW) * 4;
          const dstOff = y * frameW * 4;
          sub.set(img.rgba.subarray(srcOff, srcOff + frameW * 4), dstOff);
        }
        processImage(frameW, img.height, sub, transparent, smooth, true);
        frames.push(sub);
      }
    }
    return { width: frameW, height: img.height, frames };
  }

  addFromFile(
    fname: string,
    imgnumb: number,
    precise: boolean,
    transparent: boolean,
    smooth: boolean,
    preload: boolean,
    originX: number,
    originY: number,
  ): number {
    const loaded = this.loadFramesFromFile(fname, imgnumb, transparent, smooth);
    if (!loaded) return -1;
    const id = this.entries.length;
    return this.allocateSprite(
      `__newsprite${id}`,
      loaded.width,
      loaded.height,
      loaded.frames,
      precise,
      transparent,
      smooth,
      preload,
      originX,
      originY,
    );
  }

  replaceFromFile(
    ind: number,
    fname: string,
    imgnumb: number,
    precise: boolean,
    transparent: boolean,
    smooth: boolean,
    preload: boolean,
    originX: number,
    originY: number,
  ): number {
    const existing = this.entries[ind];
    if (!existing) throw new GmlError(`sprite_replace: sprite ${ind} does not exist`);
    const loaded = this.loadFramesFromFile(fname, imgnumb, transparent, smooth);
    if (!loaded) return -1;
    this.freeRuntimeFrames(existing);
    this.allocateSprite(
      existing.name,
      loaded.width,
      loaded.height,
      loaded.frames,
      precise,
      transparent,
      smooth,
      preload,
      originX,
      originY,
      ind,
    );
    return 0;
  }

  // ---- Sprite mutation & lifecycle -------------------------------------------------------------

  delete(ind: number): void {
    const sprite = this.entries[ind];
    if (!sprite) throw new GmlError(`sprite_delete: sprite ${ind} does not exist`);
    this.freeRuntimeFrames(sprite);
    this.entries[ind] = null;
    this.masks[ind] = null;
    this.invalidateBboxes(ind);
  }

  private cloneRuntimeSprite(src: RuntimeSprite, name: string): RuntimeSprite {
    const frames: AtlasRect[] = [];
    const frameRgba: (Uint8Array | null)[] = [];
    for (let i = 0; i < src.frames.length; i++) {
      const f = src.frames[i]!;
      const rgba = src.frameRgba[i] ?? null;
      if (f.page < 0 && rgba) {
        const copy = new Uint8Array(rgba);
        frames.push(this.uploadFrame(src.width, src.height, copy));
        frameRgba.push(copy);
      } else {
        frames.push({ ...f });
        frameRgba.push(null);
      }
    }
    return {
      name,
      width: src.width,
      height: src.height,
      originX: src.originX,
      originY: src.originY,
      bbox: { ...src.bbox },
      precise: src.precise,
      frames,
      masks: [...src.masks],
      transparent: src.transparent,
      smooth: src.smooth,
      preload: src.preload,
      frameRgba,
    };
  }

  duplicate(ind: number): number {
    const src = this.entries[ind];
    if (!src) throw new GmlError(`sprite_duplicate: sprite ${ind} does not exist`);
    const id = this.entries.length;
    const copy = this.cloneRuntimeSprite(src, `__newsprite${id}`);
    this.entries.push(copy);
    this.masks.push(new Mask(copy));
    return id;
  }

  assign(dstInd: number, srcInd: number): void {
    const src = this.entries[srcInd];
    if (!src) throw new GmlError(`sprite_assign: source sprite ${srcInd} does not exist`);
    if (dstInd < 0 || dstInd >= this.entries.length) {
      throw new GmlError(`sprite_assign: destination sprite ${dstInd} has an invalid index`);
    }
    if (dstInd === srcInd) return;
    const prev = this.entries[dstInd];
    if (prev) this.freeRuntimeFrames(prev);
    const copy = this.cloneRuntimeSprite(src, src.name);
    this.entries[dstInd] = copy;
    this.masks[dstInd] = new Mask(copy);
    this.invalidateBboxes(dstInd);
  }

  merge(dstInd: number, srcInd: number): void {
    const dst = this.entries[dstInd];
    const src = this.entries[srcInd];
    if (!dst || !src) throw new GmlError(`sprite_merge: sprite does not exist`);
    for (let i = 0; i < src.frames.length; i++) {
      const f = src.frames[i]!;
      const rgba = src.frameRgba[i] ?? null;
      if (f.page < 0 && rgba) {
        const scaled = scaleImage(src.width, src.height, new Uint8Array(rgba), dst.width, dst.height);
        dst.frames.push(this.uploadFrame(dst.width, dst.height, scaled));
        dst.frameRgba.push(scaled);
      } else {
        dst.frames.push({ ...f });
        dst.frameRgba.push(null);
      }
    }
    if (dst.frameRgba.every((f) => f !== null)) {
      const { bbox, masks } = computeBboxAndMasks(dst.width, dst.height, dst.frameRgba, dst.precise);
      dst.bbox = bbox;
      dst.masks = masks;
    } else {
      if (src.bbox.right >= src.bbox.left && src.bbox.bottom >= src.bbox.top) {
        dst.bbox = {
          left: Math.min(dst.bbox.left, src.bbox.left),
          right: Math.max(dst.bbox.right, src.bbox.right),
          top: Math.min(dst.bbox.top, src.bbox.top),
          bottom: Math.max(dst.bbox.bottom, src.bbox.bottom),
        };
      }
      if (dst.precise && src.masks.length > 0 && dst.width === src.width && dst.height === src.height) {
        if (dst.masks.length === dst.frames.length - src.frames.length) {
          for (let i = 0; i < src.frames.length; i++) {
            dst.masks.push(src.masks[i % src.masks.length]!);
          }
        } else if (dst.masks.length === 1) {
          for (const m of src.masks) dst.masks[0] = orBase64Masks(dst.masks[0]!, m);
        }
      }
    }
    this.masks[dstInd] = new Mask(dst);
    this.invalidateBboxes(dstInd);
  }

  setOffset(ind: number, xorig: number, yorig: number): void {
    const s = this.entries[ind];
    if (!s) return;
    s.originX = xorig;
    s.originY = yorig;
    this.invalidateBboxes(ind);
  }

  setBbox(ind: number, left: number, top: number, right: number, bottom: number): void {
    const s = this.entries[ind];
    if (!s) return;
    s.bbox = { left, top, right, bottom };
    this.masks[ind] = new Mask(s);
    this.invalidateBboxes(ind);
  }

  setPrecise(ind: number, precise: boolean): void {
    const s = this.entries[ind];
    if (!s) return;
    s.precise = precise;
    if (s.frameRgba.every((f) => f !== null)) {
      const { bbox, masks } = computeBboxAndMasks(s.width, s.height, s.frameRgba, precise);
      s.bbox = bbox;
      s.masks = masks;
    }
    this.masks[ind] = new Mask(s);
    this.invalidateBboxes(ind);
  }
}
