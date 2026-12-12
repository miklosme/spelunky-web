import { getBakedFont, resolveSystemFont } from "./fonts-data.ts";
import type { Game } from "./game.ts";
import type { AtlasRect, PackFont } from "./pack.ts";
import { rasterizeFontAtlas } from "./ttf.ts";
import { GmlError, NotImplemented } from "./values.ts";

interface FontEntry {
  font: PackFont;
  /** Runtime image id passed to `Gfx.imageCreate`, or null if the font lives on a pack atlas page. */
  imageId: number | null;
}

export interface GdiRasterSelection {
  /** Canonical lowercase Windows raster face name. */
  face: string;
  /** Native 1x em height in pixels (`tmHeight - tmInternalLeading` at 96 DPI). */
  emPx: number;
  /** Native 1x cell height in pixels (`tmHeight` at 96 DPI). */
  cellPx: number;
  /** Integer GDI raster scale factor `k >= 1`. */
  scale: number;
}

interface RasterFaceSpec {
  /** Native 96-DPI raster sizes `(emPx, cellPx)` shipped with Windows. */
  sizes: readonly { emPx: number; cellPx: number }[];
  /** True for faces with only a single intrinsic weight on Windows (e.g. `System` is always bold). */
  singleWeight?: boolean;
}

/**
 * Windows GDI raster/bitmap font families (96 DPI).
 *
 * Native `(emPx, cellPx)` metrics are from Windows' `.fon` files (`vgasys.fon`, `vgafix.fon`,
 * `vgaoem.fon`/`dosapp.fon`, `smalle.fon`, `sserife.fon`, `serife.fon`, `coure.fon`) and
 * verified against 14 Game Maker 6/7 baked font dumps across `decompiled/`.
 */
const WINDOWS_RASTER_FACES: Record<string, RasterFaceSpec> = {
  system: { sizes: [{ emPx: 13, cellPx: 16 }], singleWeight: true },
  fixedsys: { sizes: [{ emPx: 12, cellPx: 15 }] },
  terminal: {
    sizes: [
      { emPx: 8, cellPx: 8 },
      { emPx: 12, cellPx: 12 },
      { emPx: 16, cellPx: 16 },
    ],
  },
  "small fonts": {
    sizes: [
      { emPx: 5, cellPx: 6 },
      { emPx: 7, cellPx: 8 },
      { emPx: 8, cellPx: 10 },
      { emPx: 9, cellPx: 11 },
    ],
  },
  "ms sans serif": {
    sizes: [
      { emPx: 11, cellPx: 13 },
      { emPx: 13, cellPx: 16 },
      { emPx: 16, cellPx: 20 },
    ],
  },
  "ms serif": {
    sizes: [
      { emPx: 11, cellPx: 13 },
      { emPx: 13, cellPx: 16 },
      { emPx: 16, cellPx: 20 },
    ],
  },
  courier: {
    sizes: [
      { emPx: 13, cellPx: 16 },
      { emPx: 16, cellPx: 20 },
      { emPx: 20, cellPx: 25 },
    ],
  },
};

/**
 * Selects the native size and integer scale factor `k >= 1` that Windows GDI's raster font
 * mapper chooses for a negative `lfHeight = -MulDiv(sizePt, 96, 72)`.
 *
 * Per MSDN "Windows Font Mapping" (Ron Gery), GDI only scales raster fonts by integer multiples
 * and penalises taller-than-requested heights (`HeightLarger` = 600/px) 4x more heavily than
 * shorter-than-requested heights (`HeightSmaller` = 150/px).
 */
export function selectGdiRasterSize(fontName: string, sizePt: number): GdiRasterSelection | null {
  const face = fontName.trim().toLowerCase();
  const spec = WINDOWS_RASTER_FACES[face];
  if (!spec) return null;
  const reqPx = Math.max(1, Math.round((Math.max(1, sizePt) * 96) / 72));
  let best: GdiRasterSelection | null = null;
  let bestPenalty = Infinity;
  for (const s of spec.sizes) {
    const kFloor = Math.max(1, Math.floor(reqPx / s.emPx));
    for (const k of [kFloor, kFloor + 1]) {
      const actual = s.emPx * k;
      const diff = reqPx - actual;
      const penalty = (diff >= 0 ? diff * 150 : -diff * 600) + (k - 1) * 200;
      // Tie-break toward smaller scale factor (native 1x preferred over scaled).
      if (penalty < bestPenalty || (penalty === bestPenalty && best && k < best.scale)) {
        bestPenalty = penalty;
        best = { face, emPx: s.emPx, cellPx: s.cellPx, scale: k };
      }
    }
  }
  return best;
}

function bakedFontHeight(font: PackFont): number {
  for (const g of font.glyphs) {
    if (g && g[3] > 0) return g[3];
  }
  return 0;
}

/**
 * Runtime font table and default-font provider for a `Game`.
 *
 * Clones `pack.fonts` so `font_add`, `font_replace`, and `font_delete` never mutate the shared
 * `GamePack`. Runtime image ids start at `100_000` so they stay disjoint from dynamic sprite ids.
 */
export class Fonts {
  private readonly entries: (FontEntry | null)[];
  private defaultFont: FontEntry | null = null;
  private nextImageId = 100_000;

  constructor(private readonly g: Game) {
    this.entries = g.pack.fonts.map((f) => (f ? { font: f, imageId: null } : null));
  }

  /** Returns the built-in default font (Arial 12pt via Liberation Sans). */
  getDefault(): PackFont {
    if (this.defaultFont) return this.defaultFont.font;
    if (this.g.pack.defaultFont) {
      this.defaultFont = { font: this.g.pack.defaultFont, imageId: null };
      return this.defaultFont.font;
    }
    const imageId = this.nextImageId++;
    const raster = rasterizeFontAtlas(getBakedFont("sansRegular"), {
      name: "default_font",
      fontName: "Arial",
      size: 12,
      bold: false,
      italic: false,
      rangeStart: 32,
      rangeEnd: 127,
      page: -1 - imageId,
    });
    this.g.gfx.imageCreate(imageId, raster.width, raster.height, raster.rgba);
    this.defaultFont = { font: raster.font, imageId };
    return raster.font;
  }

  /** Resolves a font index for drawing/measuring; falls back to the default font if `-1` or absent. */
  resolve(index: number): PackFont {
    if (index >= 0 && index < this.entries.length) {
      const entry = this.entries[index];
      if (entry) return entry.font;
    }
    return this.getDefault();
  }

  get(index: number): PackFont | null {
    if (index < 0 || index >= this.entries.length) return null;
    return this.entries[index]?.font ?? null;
  }

  exists(index: number): boolean {
    return this.get(index) !== null;
  }

  /**
   * Finds a baked font in `g.pack.fonts` that matches the requested face/style, either at the
   * exact size or (for a Windows raster face) at another integer multiple of the same native size.
   */
  private findBakedMatch(
    fontName: string,
    size: number,
    bold: boolean,
    italic: boolean,
    raster: GdiRasterSelection | null,
  ): { baked: PackFont; scale: number; bakedScale: number } | null {
    const norm = fontName.trim().toLowerCase();
    const spec = raster ? WINDOWS_RASTER_FACES[raster.face] : undefined;
    let rasterFallback: { baked: PackFont; scale: number; bakedScale: number } | null = null;
    for (const f of this.g.pack.fonts) {
      if (!f || !f.fontName) continue;
      if (f.fontName.trim().toLowerCase() !== norm) continue;
      if (!!f.italic !== italic) continue;
      const weightMatches = !!spec?.singleWeight || !!f.bold === bold;
      if (!weightMatches) continue;
      const h = bakedFontHeight(f);
      if (h <= 0) continue;
      if (f.size === size) {
        const bakedScale = raster && h % raster.cellPx === 0 ? Math.max(1, h / raster.cellPx) : 1;
        return { baked: f, scale: 1, bakedScale };
      }
      if (raster && !rasterFallback) {
        // Verify the baked font came from the same native cell height (`h === bakedK * cellPx`).
        if (h % raster.cellPx === 0) {
          const bakedScale = Math.max(1, h / raster.cellPx);
          rasterFallback = { baked: f, scale: raster.scale / bakedScale, bakedScale };
        }
      }
    }
    return rasterFallback;
  }

  /** Creates a runtime `PackFont` + GPU image from a Windows font face name, returning its entry. */
  createDynamic(
    resourceName: string,
    fontName: string,
    size: number,
    bold: boolean,
    italic: boolean,
    first: number,
    last: number,
  ): FontEntry {
    const rangeStart = Math.max(0, Math.min(255, Math.trunc(first)));
    const rangeEnd = Math.max(rangeStart, Math.min(255, Math.trunc(last)));
    const sizePt = Math.max(1, size);
    const rasterSpec = selectGdiRasterSize(fontName, sizePt);
    const match = this.findBakedMatch(fontName, sizePt, bold, italic, rasterSpec);

    if (match) {
      const { baked, scale, bakedScale } = match;
      const glyphs: PackFont["glyphs"] = new Array(256).fill(null);
      const glyphRects: (AtlasRect | null)[] = new Array(256).fill(null);
      const covered = new Set<number>();
      for (let code = rangeStart; code <= rangeEnd; code++) {
        const bg = baked.glyphs[code];
        if (!bg) continue;
        const [bgx, bgy, bgw, bgh, bAdv, bOff] = bg;
        // Strip GM's empty 1px right padding when rescaling integer-scaled raster blocks so
        // nearest-neighbour scaling maps each k x k block cleanly to targetK x targetK.
        const srcW =
          scale !== 1 && bgw === bAdv + 1 && bAdv > 0 && bAdv % bakedScale === 0 ? bAdv : bgw;
        const drawW = srcW > 0 ? Math.max(1, Math.round(srcW * scale)) : 0;
        const drawH = Math.max(1, Math.round(bgh * scale));
        const adv = Math.round(bAdv * scale);
        const off = Math.round(bOff * scale);
        glyphs[code] = [0, 0, drawW, drawH, adv, off];
        glyphRects[code] = {
          page: baked.image.page,
          x: baked.image.x + bgx,
          y: baked.image.y + bgy,
          w: srcW,
          h: bgh,
        };
        covered.add(code);
      }

      if (covered.size === rangeEnd - rangeStart + 1) {
        return {
          font: {
            name: resourceName,
            fontName,
            size: sizePt,
            bold,
            italic,
            image: baked.image,
            rangeStart,
            rangeEnd,
            glyphs,
            glyphRects,
          },
          imageId: null,
        };
      }

      // Some requested codes (e.g. 128..255 in Norrland) fall outside the baked font's range:
      // rasterise only the uncovered codes using a matching pixel font (for raster faces) or
      // Liberation stand-in (for outline faces).
      const imageId = this.nextImageId++;
      const outline = resolveSystemFont(fontName, bold);
      const fallback = rasterizeFontAtlas(outline, {
        name: resourceName,
        fontName,
        size: sizePt,
        bold,
        italic,
        rangeStart,
        rangeEnd,
        page: -1 - imageId,
        skipCodes: covered,
        ...(rasterSpec
          ? {
              monochrome: true,
              pixelScale: rasterSpec.scale,
              nativeEmPx: rasterSpec.emPx,
              nativeCellPx: rasterSpec.cellPx,
            }
          : {}),
      });
      this.g.gfx.imageCreate(imageId, fallback.width, fallback.height, fallback.rgba);
      for (let code = rangeStart; code <= rangeEnd; code++) {
        if (!covered.has(code) && fallback.font.glyphs[code]) {
          glyphs[code] = fallback.font.glyphs[code]!;
        }
      }
      return {
        font: {
          name: resourceName,
          fontName,
          size: sizePt,
          bold,
          italic,
          image: fallback.font.image,
          rangeStart,
          rangeEnd,
          glyphs,
          glyphRects,
        },
        imageId,
      };
    }

    const imageId = this.nextImageId++;
    const outline = resolveSystemFont(fontName, bold);
    const raster = rasterizeFontAtlas(outline, {
      name: resourceName,
      fontName,
      size: sizePt,
      bold,
      italic,
      rangeStart,
      rangeEnd,
      page: -1 - imageId,
      ...(rasterSpec
        ? {
            monochrome: true,
            pixelScale: rasterSpec.scale,
            nativeEmPx: rasterSpec.emPx,
            nativeCellPx: rasterSpec.cellPx,
          }
        : {}),
    });
    this.g.gfx.imageCreate(imageId, raster.width, raster.height, raster.rgba);
    return { font: raster.font, imageId };
  }

  freeEntry(entry: FontEntry | null): void {
    if (entry && entry.imageId !== null) {
      this.g.gfx.imageFree(entry.imageId);
      entry.imageId = null;
    }
  }

  addSprite(spriteId: number, first: number, proportional: boolean, separation: number): number {
    if (proportional) throw new NotImplemented("proportional sprite fonts");
    const sprite = this.g.sprites.get(spriteId);
    if (!sprite?.frames.length) throw new GmlError(`Missing font sprite ${spriteId}`);
    const id = this.entries.length;
    const rangeStart = Math.max(0, Math.min(255, first));
    const rangeEnd = Math.min(255, rangeStart + sprite.frames.length - 1);
    const glyphs: PackFont["glyphs"] = new Array(256).fill(null);
    const glyphRects: (AtlasRect | null)[] = new Array(256).fill(null);
    for (let code = rangeStart; code <= rangeEnd; code++) {
      const frame = sprite.frames[code - rangeStart]!;
      glyphRects[code] = frame;
      glyphs[code] = [0, 0, frame.w, frame.h, frame.w + separation, 0];
    }
    const font = { name: `__newfont${id}`, size: 12, image: sprite.frames[0]!, rangeStart, rangeEnd, glyphs, glyphRects };
    this.entries.push({ font, imageId: null });
    return id;
  }

  add(fontName: string, size: number, bold: boolean, italic: boolean, first: number, last: number): number {
    const id = this.entries.length;
    const entry = this.createDynamic(`__newfont${id}`, fontName, size, bold, italic, first, last);
    this.entries.push(entry);
    return id;
  }

  replace(index: number, fontName: string, size: number, bold: boolean, italic: boolean, first: number, last: number): void {
    const existing = index >= 0 && index < this.entries.length ? this.entries[index] : null;
    if (!existing) throw new GmlError(`Font ${index} does not exist`);
    this.freeEntry(existing);
    this.entries[index] = this.createDynamic(existing.font.name, fontName, size, bold, italic, first, last);
  }

  delete(index: number): void {
    const existing = index >= 0 && index < this.entries.length ? this.entries[index] : null;
    if (!existing) throw new GmlError(`Trying to delete non-existing font ${index}`);
    this.freeEntry(existing);
    this.entries[index] = null;
  }
}
