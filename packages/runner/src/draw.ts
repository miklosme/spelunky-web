import type { Game } from "./game.ts";
import type { AtlasRect, PackFont, PackSprite } from "./pack.ts";
import { gmRound } from "./values.ts";

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;

export const PR = {
  POINTLIST: 1,
  LINELIST: 2,
  LINESTRIP: 3,
  TRIANGLELIST: 4,
  TRIANGLESTRIP: 5,
  TRIANGLEFAN: 6,
} as const;

interface PrimVertex {
  x: number;
  y: number;
  color: number;
  alpha: number;
}

/** The drawing state set by `draw_set_*` and the geometry behind the `draw_*` functions. */
export class Draw {
  color = 0;
  alpha = 1;
  font = -1;
  halign = 0;
  valign = 0;
  circlePrecision = 24;
  private primKind: number = PR.POINTLIST;
  private primVerts: PrimVertex[] = [];
  private lineHeights = new Map<PackFont, number>();

  constructor(private readonly g: Game) {}

  private spriteFrame(index: number, subimg: number): { s: PackSprite; frame: AtlasRect } | null {
    const s = this.g.sprites.get(index);
    if (!s || s.frames.length === 0) return null;
    const n = s.frames.length;
    const frame = s.frames[((Math.floor(subimg) % n) + n) % n]!;
    return { s, frame };
  }

  /** `draw_sprite_ext`. `angle` is in degrees, counter-clockwise on screen. */
  sprite(index: number, subimg: number, x: number, y: number, xs: number, ys: number, angle: number, blend: number, alpha: number): void {
    const hit = this.spriteFrame(index, subimg);
    if (!hit) return;
    const { s, frame } = hit;
    this.image(frame, x, y, -s.originX * xs, -s.originY * ys, (s.width - s.originX) * xs, (s.height - s.originY) * ys, angle, blend, blend, blend, blend, alpha);
  }

  /** `draw_sprite_stretched` / `draw_sprite_stretched_ext`. */
  spriteStretched(index: number, subimg: number, x: number, y: number, w: number, h: number, blend: number, alpha: number): void {
    const hit = this.spriteFrame(index, subimg);
    if (!hit) return;
    const { s, frame } = hit;
    const xs = s.width !== 0 ? w / s.width : 0;
    const ys = s.height !== 0 ? h / s.height : 0;
    this.image(frame, x, y, -s.originX * xs, -s.originY * ys, (s.width - s.originX) * xs, (s.height - s.originY) * ys, 0, blend, blend, blend, blend, alpha);
  }

  /** `draw_sprite_part`, `draw_sprite_part_ext` and `draw_sprite_general` (no sprite origin). */
  spriteGeneral(
    index: number, subimg: number,
    left: number, top: number, width: number, height: number,
    x: number, y: number, xs: number, ys: number, angle: number,
    c1: number, c2: number, c3: number, c4: number, alpha: number,
  ): void {
    const hit = this.spriteFrame(index, subimg);
    if (!hit) return;
    const { frame } = hit;
    const cl = Math.max(0, left);
    const ct = Math.max(0, top);
    const cr = Math.min(frame.w, left + width);
    const cb = Math.min(frame.h, top + height);
    if (cr <= cl || cb <= ct) return;
    const sub: AtlasRect = { page: frame.page, x: frame.x + cl, y: frame.y + ct, w: cr - cl, h: cb - ct };
    this.image(sub, x, y, (cl - left) * xs, (ct - top) * ys, (cr - left) * xs, (cb - top) * ys, angle, c1, c2, c3, c4, alpha);
  }

  /** `draw_sprite_tiled` / `draw_sprite_tiled_ext`. */
  spriteTiled(index: number, subimg: number, x: number, y: number, xs: number, ys: number, blend: number, alpha: number): void {
    const hit = this.spriteFrame(index, subimg);
    if (!hit) return;
    const { s, frame } = hit;
    const sw = Math.abs(s.width * xs);
    const sh = Math.abs(s.height * ys);
    if (sw <= 0 || sh <= 0) return;
    let startX = ((x % sw) + sw) % sw;
    if (startX > 0) startX -= sw;
    while (startX - s.originX * xs > 0) startX -= sw;
    let startY = ((y % sh) + sh) % sh;
    if (startY > 0) startY -= sh;
    while (startY - s.originY * ys > 0) startY -= sh;
    const endX = this.g.room.width;
    const endY = this.g.room.height;
    const l = -s.originX * xs;
    const t = -s.originY * ys;
    const r = (s.width - s.originX) * xs;
    const b = (s.height - s.originY) * ys;
    for (let cy = startY; cy + t < endY; cy += sh) {
      for (let cx = startX; cx + l < endX; cx += sw) {
        this.g.gfx.quad(frame, cx + l, cy + t, cx + r, cy + t, cx + r, cy + b, cx + l, cy + b, blend, blend, blend, blend, alpha);
      }
    }
  }

  /** Draws an atlas rectangle whose corners sit at the given offsets from `(x, y)`, rotated about `(x, y)`. */
  private image(
    img: AtlasRect, x: number, y: number, l: number, t: number, r: number, b: number, angle: number,
    c0: number, c1: number, c2: number, c3: number, alpha: number,
  ): void {
    const sin = Math.sin(angle * DEG);
    const cos = Math.cos(angle * DEG);
    this.g.gfx.quad(
      img,
      x + l * cos + t * sin, y - l * sin + t * cos,
      x + r * cos + t * sin, y - r * sin + t * cos,
      x + r * cos + b * sin, y - r * sin + b * cos,
      x + l * cos + b * sin, y - l * sin + b * cos,
      c0, c1, c2, c3,
      alpha,
    );
  }

  // ---- 2D primitives ---------------------------------------------------------------------------

  point(x: number, y: number, color = this.color): void {
    this.g.gfx.point(x, y, color, this.alpha);
  }

  line(x1: number, y1: number, x2: number, y2: number, c1 = this.color, c2 = c1): void {
    this.g.gfx.line(x1, y1, c1, this.alpha, x2, y2, c2, this.alpha);
  }

  lineWidth(x1: number, y1: number, x2: number, y2: number, w: number, c1 = this.color, c2 = c1): void {
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (length === 0) return;
    const wx = ((y2 - y1) * (w / 2)) / length;
    const wy = ((x2 - x1) * (w / 2)) / length;
    this.g.gfx.quad(
      null,
      x1 - wx, y1 + wy,
      x1 + wx, y1 - wy,
      x2 + wx, y2 - wy,
      x2 - wx, y2 + wy,
      c1, c1, c2, c2,
      this.alpha,
    );
  }

  rectangle(x1: number, y1: number, x2: number, y2: number, c1: number, c2: number, c3: number, c4: number, outline: boolean): void {
    const lx = Math.min(x1, x2);
    const rx = Math.max(x1, x2);
    const ty = Math.min(y1, y2);
    const by = Math.max(y1, y2);
    const a = this.alpha;
    if (outline) {
      if (lx === rx && ty === by) {
        this.g.gfx.point(lx, ty, c1, a);
        return;
      }
      this.g.gfx.line(lx, ty, c1, a, rx, ty, c2, a);
      this.g.gfx.line(rx, ty, c2, a, rx, by, c3, a);
      this.g.gfx.line(rx, by, c3, a, lx, by, c4, a);
      this.g.gfx.line(lx, by, c4, a, lx, ty, c1, a);
    } else {
      // GM rectangles include integer right/bottom edges, leaving fractional endpoints unadjusted.
      const right = rx === Math.floor(rx) ? rx + 1 : rx;
      const bottom = by === Math.floor(by) ? by + 1 : by;
      this.g.gfx.quad(null, lx, ty, right, ty, right, bottom, lx, bottom, c1, c2, c3, c4, a);
    }
  }

  triangle(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, c1: number, c2: number, c3: number, outline: boolean): void {
    const a = this.alpha;
    if (outline) {
      this.g.gfx.line(x1, y1, c1, a, x2, y2, c2, a);
      this.g.gfx.line(x2, y2, c2, a, x3, y3, c3, a);
      this.g.gfx.line(x3, y3, c3, a, x1, y1, c1, a);
    } else {
      this.g.gfx.triangle(x1, y1, c1, a, x2, y2, c2, a, x3, y3, c3, a);
    }
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, c1: number, c2: number, outline: boolean): void {
    const prec = this.circlePrecision;
    const a = this.alpha;
    let px = cx + rx;
    let py = cy;
    for (let i = 1; i <= prec; i++) {
      const ang = (i * TAU) / prec;
      const nx = cx + rx * Math.cos(ang);
      const ny = cy + ry * Math.sin(ang);
      if (outline) this.g.gfx.line(px, py, c2, a, nx, ny, c2, a);
      else this.g.gfx.triangle(cx, cy, c1, a, px, py, c2, a, nx, ny, c2, a);
      px = nx;
      py = ny;
    }
  }

  roundrect(x1: number, y1: number, x2: number, y2: number, c1: number, c2: number, outline: boolean): void {
    const lx = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    const rx = !outline && maxX === Math.floor(maxX) ? maxX + 1 : maxX;
    const ty = Math.min(y1, y2);
    const maxY = Math.max(y1, y2);
    const by = !outline && maxY === Math.floor(maxY) ? maxY + 1 : maxY;
    const cx = (lx + rx) / 2;
    const cy = (ty + by) / 2;
    const w = rx - lx;
    const h = by - ty;
    const radX = Math.min(w, 10) / 2;
    const radY = Math.min(h, 10) / 2;
    const halfW = Math.max(0, w / 2 - radX);
    const halfH = Math.max(0, h / 2 - radY);
    const prec = this.circlePrecision;
    const quarter = prec / 4;
    const pts: [number, number][] = [];
    for (let q = 0; q < 4; q++) {
      const qx = cx + (q === 0 || q === 3 ? halfW : -halfW);
      const qy = cy + (q < 2 ? halfH : -halfH);
      for (let i = quarter * q; i <= quarter * (q + 1); i++) {
        const ang = (i * TAU) / prec;
        pts.push([qx + radX * Math.cos(ang), qy + radY * Math.sin(ang)]);
      }
    }
    pts.push([cx + halfW + radX, cy + halfH]);
    const a = this.alpha;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [px, py] = pts[i]!;
      const [nx, ny] = pts[i + 1]!;
      if (outline) this.g.gfx.line(px, py, c2, a, nx, ny, c2, a);
      else this.g.gfx.triangle(cx, cy, c1, a, px, py, c2, a, nx, ny, c2, a);
    }
  }

  arrow(x1: number, y1: number, x2: number, y2: number, size: number): void {
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (length === 0) return;
    const c = this.color;
    const a = this.alpha;
    this.g.gfx.line(x1, y1, c, a, x2, y2, c, a);
    const s = Math.min(size, length);
    const xo = ((x2 - x1) * s) / length;
    const yo = ((y2 - y1) * s) / length;
    this.g.gfx.triangle(
      x2 - xo - yo / 3, y2 - yo + xo / 3, c, a,
      x2, y2, c, a,
      x2 - xo + yo / 3, y2 - yo - xo / 3, c, a,
    );
  }

  setCirclePrecision(prec: number): void {
    this.circlePrecision = Math.max(4, Math.min(64, Math.trunc(prec))) & ~3;
  }

  primitiveBegin(kind: number): void {
    this.primKind = kind;
    this.primVerts = [];
  }

  vertex(x: number, y: number, color = this.color, alpha = this.alpha): void {
    this.primVerts.push({ x, y, color, alpha });
  }

  primitiveEnd(): void {
    const v = this.primVerts;
    const n = v.length;
    const gfx = this.g.gfx;
    switch (this.primKind) {
      case PR.POINTLIST:
        for (let i = 0; i < n; i++) {
          const p = v[i]!;
          gfx.point(p.x, p.y, p.color, p.alpha);
        }
        break;
      case PR.LINELIST:
        for (let i = 0; i + 1 < n; i += 2) {
          const p0 = v[i]!, p1 = v[i + 1]!;
          gfx.line(p0.x, p0.y, p0.color, p0.alpha, p1.x, p1.y, p1.color, p1.alpha);
        }
        break;
      case PR.LINESTRIP:
        for (let i = 0; i + 1 < n; i++) {
          const p0 = v[i]!, p1 = v[i + 1]!;
          gfx.line(p0.x, p0.y, p0.color, p0.alpha, p1.x, p1.y, p1.color, p1.alpha);
        }
        break;
      case PR.TRIANGLELIST:
        for (let i = 0; i + 2 < n; i += 3) {
          const p0 = v[i]!, p1 = v[i + 1]!, p2 = v[i + 2]!;
          gfx.triangle(p0.x, p0.y, p0.color, p0.alpha, p1.x, p1.y, p1.color, p1.alpha, p2.x, p2.y, p2.color, p2.alpha);
        }
        break;
      case PR.TRIANGLESTRIP:
        for (let i = 0; i + 2 < n; i++) {
          const p0 = v[i]!, p1 = v[i + 1]!, p2 = v[i + 2]!;
          if (i % 2 === 0) gfx.triangle(p0.x, p0.y, p0.color, p0.alpha, p1.x, p1.y, p1.color, p1.alpha, p2.x, p2.y, p2.color, p2.alpha);
          else gfx.triangle(p1.x, p1.y, p1.color, p1.alpha, p0.x, p0.y, p0.color, p0.alpha, p2.x, p2.y, p2.color, p2.alpha);
        }
        break;
      case PR.TRIANGLEFAN:
        if (n >= 3) {
          const p0 = v[0]!;
          for (let i = 1; i + 1 < n; i++) {
            const p1 = v[i]!, p2 = v[i + 1]!;
            gfx.triangle(p0.x, p0.y, p0.color, p0.alpha, p1.x, p1.y, p1.color, p1.alpha, p2.x, p2.y, p2.color, p2.alpha);
          }
        }
        break;
    }
    this.primVerts = [];
  }

  // ---- text ------------------------------------------------------------------------------------

  /** Returns the width and height of `text` in pixels using the current font. */
  stringSize(text: string, sep: number, maxWidth: number): { width: number; height: number } {
    return this.measureWithFont(this.g.fonts.resolve(this.font), text, sep, maxWidth);
  }

  /** Measures `text` with an explicit `PackFont` (used by `stringSize` and modal dialogs). */
  measureWithFont(font: PackFont, text: string, sep: number, maxWidth: number): { width: number; height: number } {
    if (text.length === 0) return { width: 0, height: 0 };
    const lineHeight = sep < 0 ? this.lineHeight(font) : sep;
    const lines = this.lines(font, text, maxWidth);
    let width = 0;
    for (const line of lines) if (line.width > width) width = line.width;
    return { width, height: lines.length * lineHeight };
  }

  /** Draws `text` with an explicit `PackFont` (used by modal dialogs without altering `draw.font`). */
  drawTextWithFont(font: PackFont, x: number, y: number, text: string, sep: number, width: number): void {
    this.textWithFont(font, x, y, text, sep, width, 1, 1, 0, undefined, this.alpha);
  }

  /**
   * `draw_text_ext_transformed` and its `*_color` variants. `sep` is the line height and `width`
   * the wrap width; a negative value means the font's own line height and no wrapping.
   */
  text(
    x: number, y: number, text: string, sep: number, width: number, xs: number, ys: number, angle: number,
    colors?: [number, number, number, number], alpha = this.alpha,
  ): void {
    this.textWithFont(this.g.fonts.resolve(this.font), x, y, text, sep, width, xs, ys, angle, colors, alpha);
  }

  private textWithFont(
    font: PackFont,
    x: number, y: number, text: string, sep: number, width: number, xs: number, ys: number, angle: number,
    colors?: [number, number, number, number], alpha = this.alpha,
  ): void {
    const lineHeight = sep < 0 ? this.lineHeight(font) : sep;
    const lines = this.lines(font, text, width);
    const sin = Math.sin(angle * DEG);
    const cos = Math.cos(angle * DEG);
    let cy = this.valign === 0 ? 0 : this.valign === 1 ? -Math.trunc((lines.length * lineHeight) / 2) : -lines.length * lineHeight;
    for (const line of lines) {
      const leftOffset = this.halign === 0 ? 0 : this.halign === 1 ? -Math.trunc(line.width / 2) : -line.width;
      let cx = leftOffset;
      for (const code of line.codes) {
        const glyph = font.glyphs[code];
        if (!glyph) {
          // A character the font lacks advances like the font's first character.
          cx += font.glyphs[font.rangeStart]?.[4] ?? 0;
          continue;
        }
        const [gx, gy, gw, gh, advance, offset] = glyph;
        const dx = (offset + cx) * xs;
        const dy = cy * ys;
        const img = font.glyphRects?.[code] ?? { page: font.image.page, x: font.image.x + gx, y: font.image.y + gy, w: gw, h: gh };
        let k0 = this.color, k1 = this.color, k2 = this.color, k3 = this.color;
        if (colors) {
          const [c1, c2, c3, c4] = colors;
          const t0 = line.width > 0 ? (cx - leftOffset) / line.width : 0;
          const t1 = line.width > 0 ? (cx - leftOffset + advance) / line.width : 0;
          k0 = lerpColor(c1, c2, t0);
          k1 = lerpColor(c1, c2, t1);
          k2 = lerpColor(c4, c3, t1);
          k3 = lerpColor(c4, c3, t0);
        }
        this.image(img, x + dx * cos + dy * sin, y + dy * cos - dx * sin, 0, 0, gw * xs, gh * ys, angle, k0, k1, k2, k3, alpha);
        cx += advance;
      }
      cy += lineHeight;
    }
  }

  private lineHeight(font: PackFont): number {
    let h = this.lineHeights.get(font);
    if (h === undefined) {
      h = 0;
      for (const g of font.glyphs) if (g && g[3] > h) h = g[3];
      this.lineHeights.set(font, h);
    }
    return h;
  }

  /** Splits text into lines at `#` (a `\#` is a literal `#`) and line breaks, wrapping words at `maxWidth` if it is not negative. */
  private lines(font: PackFont, text: string, maxWidth: number): { codes: number[]; width: number }[] {
    const advance = (code: number) => (font.glyphs[code] ?? font.glyphs[font.rangeStart])?.[4] ?? 0;
    const out: { codes: number[]; width: number }[] = [];
    let codes: number[] = [];
    let width = 0;
    let lastSpace = -1;
    const flush = () => {
      out.push({ codes, width });
      codes = [];
      width = 0;
      lastSpace = -1;
    };
    for (let i = 0; i < text.length; i++) {
      let c = text.charCodeAt(i);
      if (c === 13) continue;
      if (c === 92 && text[i + 1] === "#") {
        c = 35;
        i++;
      } else if (c === 35 || c === 10) {
        flush();
        continue;
      }
      if (c === 32) lastSpace = codes.length;
      codes.push(c);
      width += advance(c);
      if (maxWidth >= 0 && width > maxWidth && lastSpace >= 0) {
        const rest = codes.slice(lastSpace + 1);
        codes = codes.slice(0, lastSpace);
        width = codes.reduce((w, k) => w + advance(k), 0);
        flush();
        codes = rest;
        width = rest.reduce((w, k) => w + advance(k), 0);
      }
    }
    flush();
    return out;
  }
}

function lerpColor(c1: number, c2: number, t: number): number {
  const s = 1 - t;
  const r = gmRound((c1 & 0xff) * s + (c2 & 0xff) * t) & 0xff;
  const g = gmRound(((c1 >> 8) & 0xff) * s + ((c2 >> 8) & 0xff) * t) & 0xff;
  const b = gmRound(((c1 >> 16) & 0xff) * s + ((c2 >> 16) & 0xff) * t) & 0xff;
  return r | (g << 8) | (b << 16);
}
