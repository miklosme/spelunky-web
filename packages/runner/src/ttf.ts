// Pure-TypeScript TrueType (`glyf`) font parser, compact outline codec, and scanline glyph-atlas
// rasteriser. Reuses the `TtfFont` parsing and quadratic-bezier flattening from `packages/flixel/src/ttf.ts`
// with zero external dependencies.

import type { PackFont } from "./pack.ts";

export interface GlyphPoint {
  x: number;
  y: number;
  onCurve: boolean;
}

export interface ParsedGlyph {
  contours: GlyphPoint[][];
}

export interface OutlineFont {
  readonly unitsPerEm: number;
  readonly ascender: number;
  readonly descender: number;
  readonly lineGap: number;
  advanceForCode(code: number): number;
  glyphForCode(code: number): ParsedGlyph;
}

/** Windows-1252 `0x80..0x9F` to Unicode code points. */
const CP1252_HIGH: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021,
  0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018,
  0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x98: 0x02dc,
  0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178,
};

export function win1252ToUnicode(code: number): number {
  return CP1252_HIGH[code] ?? code;
}

/** Parses a TrueType (`.ttf`) file and exposes glyph outlines and advance widths. */
export class TtfFont implements OutlineFont {
  readonly unitsPerEm: number;
  readonly ascender: number;
  readonly descender: number;
  readonly lineGap: number;
  private readonly view: DataView;
  private readonly locaOffset: number;
  private readonly glyfOffset: number;
  private readonly indexToLocFormat: number;
  private readonly numGlyphs: number;
  private readonly advances: Uint16Array;
  private readonly cmap = new Map<number, number>();
  private readonly glyphCache = new Map<number, ParsedGlyph>();

  constructor(bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const numTables = this.view.getUint16(4, false);
    const tables = new Map<string, { offset: number; length: number }>();
    for (let i = 0; i < numTables; i++) {
      const off = 12 + i * 16;
      const tag = String.fromCharCode(
        this.view.getUint8(off),
        this.view.getUint8(off + 1),
        this.view.getUint8(off + 2),
        this.view.getUint8(off + 3),
      );
      tables.set(tag, {
        offset: this.view.getUint32(off + 8, false),
        length: this.view.getUint32(off + 12, false),
      });
    }

    const head = tables.get("head")!;
    this.unitsPerEm = this.view.getUint16(head.offset + 18, false);
    this.indexToLocFormat = this.view.getInt16(head.offset + 50, false);

    const hhea = tables.get("hhea")!;
    this.ascender = this.view.getInt16(hhea.offset + 4, false);
    this.descender = this.view.getInt16(hhea.offset + 6, false);
    this.lineGap = this.view.getInt16(hhea.offset + 8, false);
    const numHMetrics = this.view.getUint16(hhea.offset + 34, false);

    const maxp = tables.get("maxp")!;
    this.numGlyphs = this.view.getUint16(maxp.offset + 4, false);

    const hmtx = tables.get("hmtx")!;
    this.advances = new Uint16Array(this.numGlyphs);
    let lastAdv = 0;
    for (let g = 0; g < this.numGlyphs; g++) {
      if (g < numHMetrics) {
        lastAdv = this.view.getUint16(hmtx.offset + g * 4, false);
      }
      this.advances[g] = lastAdv;
    }

    this.locaOffset = tables.get("loca")!.offset;
    this.glyfOffset = tables.get("glyf")!.offset;
    this.parseCmap(tables.get("cmap")!.offset);
  }

  private parseCmap(base: number): void {
    const numSub = this.view.getUint16(base + 2, false);
    let fmt4Offset = -1;
    let fmt0Offset = -1;
    for (let i = 0; i < numSub; i++) {
      const off = base + 4 + i * 8;
      const platform = this.view.getUint16(off, false);
      const encoding = this.view.getUint16(off + 2, false);
      const subOff = base + this.view.getUint32(off + 4, false);
      const fmt = this.view.getUint16(subOff, false);
      if (fmt === 4 && (platform === 3 || platform === 0)) fmt4Offset = subOff;
      else if (fmt === 0 && platform === 1 && encoding === 0) fmt0Offset = subOff;
    }
    if (fmt4Offset >= 0) {
      const segCount = this.view.getUint16(fmt4Offset + 6, false) >> 1;
      const endCodes = fmt4Offset + 14;
      const startCodes = endCodes + segCount * 2 + 2;
      const idDeltas = startCodes + segCount * 2;
      const idRangeOffsets = idDeltas + segCount * 2;
      for (let i = 0; i < segCount; i++) {
        const end = this.view.getUint16(endCodes + i * 2, false);
        const start = this.view.getUint16(startCodes + i * 2, false);
        const delta = this.view.getInt16(idDeltas + i * 2, false);
        const rangeOffPos = idRangeOffsets + i * 2;
        const rangeOff = this.view.getUint16(rangeOffPos, false);
        if (start === 0xffff && end === 0xffff) break;
        for (let cp = start; cp <= end; cp++) {
          let gid = 0;
          if (rangeOff === 0) {
            gid = (cp + delta) & 0xffff;
          } else {
            const addr = rangeOffPos + rangeOff + (cp - start) * 2;
            const val = this.view.getUint16(addr, false);
            if (val !== 0) gid = (val + delta) & 0xffff;
          }
          if (gid !== 0) this.cmap.set(cp, gid);
        }
      }
    } else if (fmt0Offset >= 0) {
      for (let cp = 0; cp < 256; cp++) {
        const gid = this.view.getUint8(fmt0Offset + 6 + cp);
        if (gid !== 0) this.cmap.set(cp, gid);
      }
    }
  }

  glyphId(codePoint: number): number {
    return this.cmap.get(codePoint) ?? 0;
  }

  advanceForCode(code: number): number {
    const gid = this.glyphId(win1252ToUnicode(code));
    return this.advances[gid] ?? this.unitsPerEm >> 1;
  }

  glyphForCode(code: number): ParsedGlyph {
    const gid = this.glyphId(win1252ToUnicode(code));
    return this.getGlyph(gid);
  }

  getGlyph(gid: number): ParsedGlyph {
    const cached = this.glyphCache.get(gid);
    if (cached) return cached;
    const g = this.parseGlyph(gid);
    this.glyphCache.set(gid, g);
    return g;
  }

  private getGlyphRange(gid: number): [number, number] {
    if (gid < 0 || gid >= this.numGlyphs) return [0, 0];
    if (this.indexToLocFormat === 0) {
      const a = this.view.getUint16(this.locaOffset + gid * 2, false) * 2;
      const b = this.view.getUint16(this.locaOffset + (gid + 1) * 2, false) * 2;
      return [a, b];
    }
    const a = this.view.getUint32(this.locaOffset + gid * 4, false);
    const b = this.view.getUint32(this.locaOffset + (gid + 1) * 4, false);
    return [a, b];
  }

  private parseGlyph(gid: number): ParsedGlyph {
    const [start, end] = this.getGlyphRange(gid);
    if (start >= end) return { contours: [] };
    let pos = this.glyfOffset + start;
    const numContours = this.view.getInt16(pos, false);
    pos += 10;

    if (numContours >= 0) {
      const endPts: number[] = [];
      for (let i = 0; i < numContours; i++) {
        endPts.push(this.view.getUint16(pos, false));
        pos += 2;
      }
      const numPts = numContours > 0 ? endPts[numContours - 1]! + 1 : 0;
      const instrLen = this.view.getUint16(pos, false);
      pos += 2 + instrLen;

      const flags: number[] = [];
      while (flags.length < numPts) {
        const f = this.view.getUint8(pos++);
        flags.push(f);
        if (f & 8) {
          const repeat = this.view.getUint8(pos++);
          for (let r = 0; r < repeat; r++) flags.push(f);
        }
      }

      const xs: number[] = new Array(numPts);
      let curX = 0;
      for (let i = 0; i < numPts; i++) {
        const f = flags[i]!;
        if (f & 2) {
          const dx = this.view.getUint8(pos++);
          curX += f & 16 ? dx : -dx;
        } else if (!(f & 16)) {
          curX += this.view.getInt16(pos, false);
          pos += 2;
        }
        xs[i] = curX;
      }

      const ys: number[] = new Array(numPts);
      let curY = 0;
      for (let i = 0; i < numPts; i++) {
        const f = flags[i]!;
        if (f & 4) {
          const dy = this.view.getUint8(pos++);
          curY += f & 32 ? dy : -dy;
        } else if (!(f & 32)) {
          curY += this.view.getInt16(pos, false);
          pos += 2;
        }
        ys[i] = curY;
      }

      const contours: GlyphPoint[][] = [];
      let cStart = 0;
      for (const cEnd of endPts) {
        const pts: GlyphPoint[] = [];
        for (let i = cStart; i <= cEnd; i++) {
          pts.push({ x: xs[i]!, y: ys[i]!, onCurve: (flags[i]! & 1) !== 0 });
        }
        contours.push(pts);
        cStart = cEnd + 1;
      }
      return { contours };
    }

    // Compound glyph.
    const contours: GlyphPoint[][] = [];
    let flags = 0x20;
    while (flags & 0x20) {
      flags = this.view.getUint16(pos, false);
      const compGid = this.view.getUint16(pos + 2, false);
      pos += 4;
      let dx = 0;
      let dy = 0;
      if (flags & 1) {
        dx = this.view.getInt16(pos, false);
        dy = this.view.getInt16(pos + 2, false);
        pos += 4;
      } else {
        dx = this.view.getInt8(pos);
        dy = this.view.getInt8(pos + 1);
        pos += 2;
      }
      let a = 1, b = 0, c = 0, d = 1;
      if (flags & 8) {
        a = d = this.view.getInt16(pos, false) / 16384;
        pos += 2;
      } else if (flags & 64) {
        a = this.view.getInt16(pos, false) / 16384;
        d = this.view.getInt16(pos + 2, false) / 16384;
        pos += 4;
      } else if (flags & 128) {
        a = this.view.getInt16(pos, false) / 16384;
        b = this.view.getInt16(pos + 2, false) / 16384;
        c = this.view.getInt16(pos + 4, false) / 16384;
        d = this.view.getInt16(pos + 6, false) / 16384;
        pos += 8;
      }
      const sub = this.getGlyph(compGid);
      for (const sc of sub.contours) {
        contours.push(
          sc.map((p) => ({
            x: a * p.x + c * p.y + dx,
            y: b * p.x + d * p.y + dy,
            onCurve: p.onCurve,
          })),
        );
      }
    }
    return { contours };
  }
}

/**
 * Compact outline-only subset (`32..255`) baked from a `.ttf` by `scripts/bake-fonts.ts`.
 * Binary layout (little-endian):
 *   header: u16 unitsPerEm, i16 ascender, i16 descender, i16 lineGap
 *   224 glyphs (`code = 32..255`):
 *     u16 advance, u8 numContours
 *     for each contour: u16 numPts, then per point: i16 x, i16 y, u8 onCurve
 */
export class BakedOutlineFont implements OutlineFont {
  readonly unitsPerEm: number;
  readonly ascender: number;
  readonly descender: number;
  readonly lineGap: number;
  private readonly advances = new Uint16Array(256);
  private readonly glyphs: (ParsedGlyph | null)[] = new Array(256).fill(null);

  constructor(bytes: Uint8Array) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 0;
    this.unitsPerEm = view.getUint16(pos, true); pos += 2;
    this.ascender = view.getInt16(pos, true); pos += 2;
    this.descender = view.getInt16(pos, true); pos += 2;
    this.lineGap = view.getInt16(pos, true); pos += 2;
    for (let code = 32; code <= 255; code++) {
      this.advances[code] = view.getUint16(pos, true); pos += 2;
      const numContours = view.getUint8(pos++);
      const contours: GlyphPoint[][] = [];
      for (let c = 0; c < numContours; c++) {
        const numPts = view.getUint16(pos, true); pos += 2;
        const pts: GlyphPoint[] = new Array(numPts);
        for (let p = 0; p < numPts; p++) {
          const x = view.getInt16(pos, true); pos += 2;
          const y = view.getInt16(pos, true); pos += 2;
          const onCurve = view.getUint8(pos++) !== 0;
          pts[p] = { x, y, onCurve };
        }
        contours.push(pts);
      }
      this.glyphs[code] = { contours };
    }
  }

  advanceForCode(code: number): number {
    return this.advances[code] ?? this.advances[32] ?? this.unitsPerEm >> 1;
  }

  glyphForCode(code: number): ParsedGlyph {
    return this.glyphs[code] ?? { contours: [] };
  }
}

/** Encodes codes `32..255` from a `TtfFont` into the compact `BakedOutlineFont` binary format. */
export function encodeBakedFont(ttf: TtfFont): Uint8Array {
  let size = 8;
  const glyphs: ParsedGlyph[] = [];
  for (let code = 32; code <= 255; code++) {
    const g = ttf.glyphForCode(code);
    glyphs.push(g);
    size += 3;
    for (const c of g.contours) size += 2 + c.length * 5;
  }
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let pos = 0;
  view.setUint16(pos, ttf.unitsPerEm, true); pos += 2;
  view.setInt16(pos, ttf.ascender, true); pos += 2;
  view.setInt16(pos, ttf.descender, true); pos += 2;
  view.setInt16(pos, ttf.lineGap, true); pos += 2;
  for (let i = 0; i < 224; i++) {
    const code = 32 + i;
    const g = glyphs[i]!;
    view.setUint16(pos, ttf.advanceForCode(code), true); pos += 2;
    view.setUint8(pos++, g.contours.length);
    for (const c of g.contours) {
      view.setUint16(pos, c.length, true); pos += 2;
      for (const p of c) {
        view.setInt16(pos, Math.round(p.x), true); pos += 2;
        view.setInt16(pos, Math.round(p.y), true); pos += 2;
        view.setUint8(pos++, p.onCurve ? 1 : 0);
      }
    }
  }
  return out;
}

interface Edge {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function flattenContour(
  pts: GlyphPoint[],
  scale: number,
  ox: number,
  oy: number,
  shear: number,
  out: Edge[],
): void {
  const n = pts.length;
  if (n < 2) return;
  const tx = (p: GlyphPoint) => ox + (p.x + p.y * shear) * scale;
  const ty = (p: GlyphPoint) => oy - p.y * scale;

  const expanded: { x: number; y: number; on: boolean }[] = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    const next = pts[(i + 1) % n]!;
    expanded.push({ x: tx(p), y: ty(p), on: p.onCurve });
    if (!p.onCurve && !next.onCurve) {
      expanded.push({ x: (tx(p) + tx(next)) * 0.5, y: (ty(p) + ty(next)) * 0.5, on: true });
    }
  }
  const firstOn = expanded.findIndex((p) => p.on);
  if (firstOn < 0) return;

  const m = expanded.length;
  const get = (idx: number) => expanded[(firstOn + idx) % m]!;
  let cur = get(0);
  let i = 1;
  while (i <= m) {
    const p = get(i);
    if (p.on) {
      out.push({ x0: cur.x, y0: cur.y, x1: p.x, y1: p.y });
      cur = p;
      i++;
    } else {
      const end = get(i + 1);
      const steps = 4;
      let px = cur.x;
      let py = cur.y;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const it = 1 - t;
        const nx = it * it * cur.x + 2 * it * t * p.x + t * t * end.x;
        const ny = it * it * cur.y + 2 * it * t * p.y + t * t * end.y;
        out.push({ x0: px, y0: py, x1: nx, y1: ny });
        px = nx;
        py = ny;
      }
      cur = end;
      i += 2;
    }
  }
}

export interface RasterizedFont {
  font: PackFont;
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface RasterizeOptions {
  /** Resource name (e.g. `"default_font"`, `"__newfont3"`). */
  name: string;
  /** Original requested Windows font face name. */
  fontName: string;
  /** Size in points (GM uses 96 DPI: `px = size * 96 / 72`). */
  size: number;
  bold: boolean;
  italic: boolean;
  rangeStart: number;
  rangeEnd: number;
  /** Atlas page index to store on `font.image.page` (0 for build-time pack, `-1 - imageId` for runtime). */
  page?: number;
  /**
   * When true, threshold pixels to 1-bit alpha (0 or 255) to match Windows GDI non-antialiased
   * rasterisation. Defaults to true for small sizes (`<= 14pt`) as GM 6/7 bakes them.
   */
  monochrome?: boolean;
  /** Integer pixel scale factor `k >= 1` for Windows bitmap/raster faces (rasterises at 1x, then scales `k`x`k`). */
  pixelScale?: number;
  /** Override 1x em height in pixels (used for Windows raster faces like System 13px, Fixedsys 12px). */
  nativeEmPx?: number;
  /** Override 1x cell height in pixels (used for Windows raster faces like System 16px, Fixedsys 15px). */
  nativeCellPx?: number;
  /** Character codes to omit from the rasterised atlas (e.g. already provided by a baked pack font). */
  skipCodes?: ReadonlySet<number>;
}

const SUBSAMPLES = 8;

/**
 * Rasterises a range of glyphs from an `OutlineFont` into a single white-alpha RGBA atlas and a
 * matching `PackFont` descriptor. Every glyph shares the same cell height (`lineHeight`) so
 * baseline alignment matches Game Maker's top-aligned glyph drawing.
 */
export function rasterizeFontAtlas(outline: OutlineFont, opts: RasterizeOptions): RasterizedFont {
  const first = Math.max(0, Math.min(255, Math.trunc(opts.rangeStart)));
  const last = Math.max(first, Math.min(255, Math.trunc(opts.rangeEnd)));
  const sizePt = Math.max(1, opts.size);
  const pixelScale = Math.max(1, Math.trunc(opts.pixelScale ?? 1));
  const monochrome = opts.monochrome ?? (pixelScale > 1 || sizePt <= 14);
  const px = opts.nativeEmPx ?? (sizePt * 96) / 72;
  const scale = px / outline.unitsPerEm;
  const baseLineHeight = opts.nativeCellPx ?? Math.max(1, Math.ceil((outline.ascender - outline.descender) * scale));
  const ascent = opts.nativeCellPx
    ? Math.max(1, Math.min(baseLineHeight - 1, Math.round((outline.ascender / (outline.ascender - outline.descender)) * baseLineHeight)))
    : Math.round(outline.ascender * scale);
  const shear = opts.italic ? 0.21 : 0;

  interface PlacedGlyph {
    code: number;
    advance: number;
    offset: number;
    /** 1x bitmap dimensions before `pixelScale`. */
    bw: number;
    bh: number;
    /** Scaled atlas dimensions (`bw * pixelScale`, `bh * pixelScale`). */
    w: number;
    h: number;
    x: number;
    y: number;
    edges: Edge[];
  }

  const placed: PlacedGlyph[] = [];
  for (let code = first; code <= last; code++) {
    if (opts.skipCodes?.has(code)) continue;
    const baseAdvance = Math.max(1, Math.round(outline.advanceForCode(code) * scale));
    const parsed = outline.glyphForCode(code);
    if (parsed.contours.length === 0) {
      placed.push({
        code,
        advance: baseAdvance * pixelScale,
        offset: 0,
        bw: Math.max(1, baseAdvance),
        bh: baseLineHeight,
        w: Math.max(1, baseAdvance) * pixelScale,
        h: baseLineHeight * pixelScale,
        x: 0,
        y: 0,
        edges: [],
      });
      continue;
    }
    const rawEdges: Edge[] = [];
    for (const c of parsed.contours) flattenContour(c, scale, 0, ascent, shear, rawEdges);
    let minX = Infinity;
    let maxX = -Infinity;
    for (const e of rawEdges) {
      if (e.x0 < minX) minX = e.x0;
      if (e.x1 < minX) minX = e.x1;
      if (e.x0 > maxX) maxX = e.x0;
      if (e.x1 > maxX) maxX = e.x1;
    }
    if (!Number.isFinite(minX)) {
      placed.push({
        code,
        advance: baseAdvance * pixelScale,
        offset: 0,
        bw: Math.max(1, baseAdvance),
        bh: baseLineHeight,
        w: Math.max(1, baseAdvance) * pixelScale,
        h: baseLineHeight * pixelScale,
        x: 0,
        y: 0,
        edges: [],
      });
      continue;
    }
    const baseOffset = Math.floor(minX);
    const bw = Math.max(1, Math.ceil(maxX) - baseOffset);
    const edges = rawEdges.map((e) => ({ x0: e.x0 - baseOffset, y0: e.y0, x1: e.x1 - baseOffset, y1: e.y1 }));
    placed.push({
      code,
      advance: baseAdvance * pixelScale,
      offset: baseOffset * pixelScale,
      bw,
      bh: baseLineHeight,
      w: bw * pixelScale,
      h: baseLineHeight * pixelScale,
      x: 0,
      y: 0,
      edges,
    });
  }

  const lineHeight = baseLineHeight * pixelScale;

  // Shelf-pack glyphs into a compact atlas with a 1px transparent gutter.
  const totalWidth = placed.reduce((acc, g) => acc + g.w + 1, 0);
  const targetWidth = Math.max(
    64,
    Math.min(1024, Math.ceil(Math.sqrt(Math.max(1, totalWidth) * (lineHeight + 1)))),
    ...placed.map((g) => g.w + 2),
  );
  let curX = 1;
  let curY = 1;
  let maxRowX = 1;
  for (const g of placed) {
    if (curX + g.w + 1 > targetWidth) {
      curX = 1;
      curY += lineHeight + 1;
    }
    g.x = curX;
    g.y = curY;
    curX += g.w + 1;
    if (curX > maxRowX) maxRowX = curX;
  }
  const atlasW = Math.max(1, maxRowX);
  const atlasH = Math.max(1, curY + lineHeight + 1);
  const rgba = new Uint8Array(atlasW * atlasH * 4);

  // Rasterise each glyph with 8x vertical supersampling + exact analytical horizontal coverage
  // and thin-stem dropout protection so small text keeps every vertical stroke.
  const xs: number[] = [];
  const maxBw = Math.max(1, ...placed.map((g) => g.bw));
  const cov = new Float32Array(maxBw);
  const rowHit = new Uint8Array(maxBw);
  for (const g of placed) {
    if (g.edges.length === 0) continue;
    for (let y = 0; y < g.bh; y++) {
      cov.fill(0, 0, g.bw);
      rowHit.fill(0, 0, g.bw);
      for (let s = 0; s < SUBSAMPLES; s++) {
        const sy = y + (s + 0.5) / SUBSAMPLES;
        xs.length = 0;
        for (let i = 0; i < g.edges.length; i++) {
          const e = g.edges[i]!;
          if ((e.y0 <= sy && e.y1 > sy) || (e.y1 <= sy && e.y0 > sy)) {
            const t = (sy - e.y0) / (e.y1 - e.y0);
            xs.push(e.x0 + t * (e.x1 - e.x0));
          }
        }
        if (xs.length < 2) continue;
        xs.sort((a, b) => a - b);
        for (let i = 0; i + 1 < xs.length; i += 2) {
          const a = Math.max(0, xs[i]!);
          const b = Math.min(g.bw, xs[i + 1]!);
          if (b - a <= 1e-4) continue;
          const xStart = Math.max(0, Math.floor(a));
          const xEnd = Math.min(g.bw - 1, Math.floor(b));
          let maxOverlap = 0;
          for (let x = xStart; x <= xEnd; x++) {
            const overlap = Math.min(b, x + 1) - Math.max(a, x);
            if (overlap > 0) {
              cov[x] = cov[x]! + overlap;
              if (overlap > maxOverlap) maxOverlap = overlap;
            }
          }
          // Thin-stem dropout control (like GDI/TrueType SCANCTRL): if a real span is narrower
          // than a pixel or straddles a pixel boundary so no pixel gets >= 0.5 coverage, mark
          // the midpoint pixel so thin vertical strokes (i, l, t, o) never disappear.
          if (maxOverlap < 0.5) {
            const mid = Math.min(g.bw - 1, Math.max(0, Math.floor((a + b) * 0.5)));
            rowHit[mid] = rowHit[mid]! + 1;
          }
        }
      }
      for (let x = 0; x < g.bw; x++) {
        const normCov = Math.min(1, cov[x]! / SUBSAMPLES);
        let alpha: number;
        if (monochrome) {
          const hit = normCov >= 0.42 || rowHit[x]! >= SUBSAMPLES / 2;
          alpha = hit ? 255 : 0;
        } else {
          const boosted = rowHit[x]! >= SUBSAMPLES / 2 ? Math.max(normCov, 0.75) : normCov;
          alpha = Math.round(Math.min(1, boosted) * 255);
        }
        if (alpha === 0) continue;
        if (pixelScale === 1) {
          const off = ((g.y + y) * atlasW + g.x + x) * 4;
          rgba[off] = 255;
          rgba[off + 1] = 255;
          rgba[off + 2] = 255;
          rgba[off + 3] = alpha;
        } else {
          const dy0 = g.y + y * pixelScale;
          const dx0 = g.x + x * pixelScale;
          for (let sy = 0; sy < pixelScale; sy++) {
            const rowBase = (dy0 + sy) * atlasW + dx0;
            for (let sx = 0; sx < pixelScale; sx++) {
              const off = (rowBase + sx) * 4;
              rgba[off] = 255;
              rgba[off + 1] = 255;
              rgba[off + 2] = 255;
              rgba[off + 3] = alpha;
            }
          }
        }
      }
    }
  }

  const glyphs: PackFont["glyphs"] = new Array(256).fill(null);
  for (const g of placed) {
    glyphs[g.code] = [g.x, g.y, g.w, g.h, g.advance, g.offset];
  }

  const font: PackFont = {
    name: opts.name,
    fontName: opts.fontName,
    size: sizePt,
    bold: opts.bold,
    italic: opts.italic,
    image: { page: opts.page ?? 0, x: 0, y: 0, w: atlasW, h: atlasH },
    rangeStart: first,
    rangeEnd: last,
    glyphs,
  };

  return { font, width: atlasW, height: atlasH, rgba };
}
