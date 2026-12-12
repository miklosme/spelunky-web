import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import {
  getBakedFont,
  rasterizeFontAtlas,
  type AtlasRect,
  type GamePack,
  type PackAction,
  type PackFont,
  type PackIncludedFile,
  type PackObject,
  type PackPath,
  type PackRoom,
  type PackSprite,
  type PackTimeline,
} from "@cactusquid/runner";
import { decodePng, encodePng, type Image } from "./png.ts";
import { parseMusicMeta } from "./music-meta.ts";
import { resolveResourceStems } from "./names.ts";

/** Atlas pages are this size unless a single image is larger. */
const PAGE = 2048;
/** Transparent pixels kept around every image so neighbours never bleed into it. */
const GUTTER = 1;

/** A built pack: the manifest plus the files that go next to it. */
export interface BuiltPack {
  pack: GamePack;
  /** Atlas pages as RGBA, in the order of `pack.atlas`. */
  pages: Image[];
  /** Sound files to copy: name inside `sounds/` and where it comes from. */
  sounds: { file: string; source: string }[];
  /** Music files to copy: name inside `music/` and where it comes from. */
  music: { file: string; source: string }[];
}

const MUSIC_EXTS = new Set([
  ".xm", ".mod", ".it", ".s3m", ".mp3", ".ogg", ".wav", ".mid", ".mo3", ".umx", ".mtm",
]);

function collectMusic(dump: string, codeTextLower: string): { file: string; source: string }[] {
  const out: { file: string; source: string }[] = [];
  const seen = new Set<string>();
  const scan = (dir: string, filterByCode: boolean) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile()) continue;
      if (!MUSIC_EXTS.has(extname(entry.name).toLowerCase())) continue;
      const key = entry.name.toLowerCase();
      if (seen.has(key)) continue;
      if (filterByCode && !codeTextLower.includes(key)) continue;
      seen.add(key);
      out.push({ file: entry.name, source: join(dir, entry.name) });
    }
  };
  // Included files first, then per-game loose music, then bundle-level loose music (only files this dump references).
  scan(join(dump, "included"), false);
  scan(join(dump, "..", "music"), false);
  scan(join(dump, "..", "..", "music"), true);
  return out;
}

// The dump stores text in the game's original single-byte encoding.
const readJson = (path: string): any => JSON.parse(readFileSync(path, "latin1"));

/** Places images on atlas pages, shelf by shelf, tallest first. */
export class Atlas {
  readonly pages: Image[] = [];
  private pending: { image: Image; rect: AtlasRect }[] = [];

  add(image: Image): AtlasRect {
    const rect: AtlasRect = { page: 0, x: 0, y: 0, w: image.width, h: image.height };
    this.pending.push({ image, rect });
    return rect;
  }

  build(): void {
    const items = this.pending
      .map((item, order) => ({ ...item, order }))
      .sort((a, b) => b.image.height - a.image.height || a.order - b.order);
    let page = -1, x = 0, y = 0, shelf = 0, size = PAGE;
    const placed: { image: Image; rect: AtlasRect }[][] = [];
    const sizes: number[] = [];
    for (const item of items) {
      const w = item.image.width + GUTTER * 2;
      const h = item.image.height + GUTTER * 2;
      if (page >= 0 && x + w > size) {
        x = 0;
        y += shelf;
        shelf = 0;
      }
      if (page < 0 || y + h > size) {
        page++;
        x = y = shelf = 0;
        size = Math.max(PAGE, w, h);
        sizes.push(size);
        placed.push([]);
      }
      item.rect.page = page;
      item.rect.x = x + GUTTER;
      item.rect.y = y + GUTTER;
      placed[page]!.push(item);
      x += w;
      shelf = Math.max(shelf, h);
    }
    placed.forEach((list, p) => {
      // Trim the page to the rows and columns in use.
      const width = Math.max(1, ...list.map((i) => i.rect.x + i.rect.w + GUTTER));
      const height = Math.max(1, ...list.map((i) => i.rect.y + i.rect.h + GUTTER));
      const data = new Uint8Array(width * height * 4);
      for (const { image, rect } of list) {
        for (let row = 0; row < image.height; row++) {
          const from = row * image.width * 4;
          data.set(image.data.subarray(from, from + image.width * 4), ((rect.y + row) * width + rect.x) * 4);
        }
      }
      this.pages[p] = { width, height, data };
    });
  }
}

/** One bit per pixel, set where the pixel is not fully transparent. */
export function maskOf(image: Image): string {
  const bits = new Uint8Array(Math.ceil((image.width * image.height) / 8));
  for (let i = 0, n = image.width * image.height; i < n; i++) {
    if (image.data[i * 4 + 3]! > 0) bits[i >> 3]! |= 1 << (i & 7);
  }
  return Buffer.from(bits).toString("base64");
}

function resourceList<T>(game: any, kind: string, dump: string, build: (json: any, dir: string) => T): (T | null)[] {
  const out: (T | null)[] = [];
  const dir = join(dump, kind);
  for (const entry of resolveResourceStems(game.resources?.[kind] ?? [])) {
    const path = join(dir, `${entry.stem}.json`);
    out[entry.index] = existsSync(path) ? build(readJson(path), dir) : null;
  }
  for (let i = 0; i < out.length; i++) out[i] ??= null;
  return out;
}

/** Reads a decompiled dump (`decompiled/<folder>/dump`) into a game pack. Nothing in the dump is executed. */
export function buildPack(dump: string): BuiltPack {
  const game = readJson(join(dump, "game.json"));
  const atlas = new Atlas();
  const image = (path: string) => decodePng(readFileSync(path));
  const sounds: BuiltPack["sounds"] = [];

  const sprites = resourceList<PackSprite>(game, "sprites", dump, (j, dir) => {
    const frames = (j.files as string[]).map((f) => image(join(dir, f)));
    return {
      name: j.name,
      width: j.width,
      height: j.height,
      originX: j.origin_x,
      originY: j.origin_y,
      bbox: { left: j.bbox_left, right: j.bbox_right, top: j.bbox_top, bottom: j.bbox_bottom },
      precise: !!j.precise_collision,
      frames: frames.map((f) => atlas.add(f)),
      masks: j.precise_collision ? frames.map(maskOf) : [],
    };
  });

  const backgrounds = resourceList(game, "backgrounds", dump, (j, dir) => ({
    name: j.name as string,
    width: j.width as number,
    height: j.height as number,
    image: j.file && existsSync(join(dir, j.file)) ? atlas.add(image(join(dir, j.file))) : null,
  }));

  const fonts = resourceList<PackFont>(game, "fonts", dump, (j, dir) => ({
    name: j.name,
    fontName: j.font_name,
    size: j.size,
    bold: !!j.bold,
    italic: !!j.italic,
    image: atlas.add(image(join(dir, j.atlas_file))),
    rangeStart: j.range_start,
    rangeEnd: j.range_end,
    glyphs: (j.glyphs as any[]).map((g, code) =>
      code >= j.range_start && code <= j.range_end ? [g.x, g.y, g.w, g.h, g.advance, g.offset] : null,
    ),
  }));

  // Bake GM 6/7's default font (Arial 12pt, approximated by metric-compatible Liberation Sans)
  // onto the pack's texture atlas so games that measure or draw text before `draw_set_font` work.
  const defaultRaster = rasterizeFontAtlas(getBakedFont("sansRegular"), {
    name: "default_font",
    fontName: "Arial",
    size: 12,
    bold: false,
    italic: false,
    rangeStart: 32,
    rangeEnd: 127,
  });
  const defaultFont: PackFont = {
    ...defaultRaster.font,
    image: atlas.add({ width: defaultRaster.width, height: defaultRaster.height, data: defaultRaster.rgba }),
  };

  const soundList = resourceList(game, "sounds", dump, (j, dir) => {
    const has = j.file && existsSync(join(dir, j.file));
    if (has) sounds.push({ file: j.file, source: join(dir, j.file) });
    return {
      name: j.name as string,
      kind: j.kind as number,
      file: has ? (j.file as string) : null,
      volume: j.volume as number,
      pan: j.pan as number,
      effects: j.effects as number,
    };
  });

  const scripts: GamePack["scripts"] = [];
  for (const entry of resolveResourceStems(game.resources?.scripts ?? [])) {
    const path = join(dump, "scripts", `${entry.stem}.gml`);
    scripts[entry.index] = existsSync(path) ? { name: entry.name, code: readFileSync(path, "latin1") } : null;
  }
  for (let i = 0; i < scripts.length; i++) scripts[i] ??= null;

  const mapAction = (a: any): PackAction => ({
    libId: a.lib_id,
    id: a.id,
    kind: a.kind,
    execType: a.exec_type,
    question: !!a.is_question,
    not: !!a.not,
    relative: !!a.relative,
    appliesTo: a.applies_to,
    function: a.function,
    code: a.code,
    args: (a.args as string[]).slice(0, Math.max(a.arg_count, a.kind === 7 ? 1 : 0)),
    argKinds: (a.arg_kinds as number[]).slice(0, a.arg_count),
  });

  const paths = resourceList<PackPath>(game, "paths", dump, (j) => ({
    name: j.name,
    kind: j.kind,
    closed: !!j.closed,
    precision: j.precision,
    points: ((j.points as any[]) ?? []).map((p) => ({ x: p.x, y: p.y, speed: p.speed })),
  }));

  const timelines = resourceList<PackTimeline>(game, "timelines", dump, (j) => ({
    name: j.name,
    moments: ((j.moments as any[]) ?? []).map((m) => ({
      step: m.step,
      actions: ((m.actions as any[]) ?? []).map(mapAction),
    })),
  }));

  const objects = resourceList<PackObject>(game, "objects", dump, (j) => ({
    name: j.name,
    sprite: j.sprite,
    mask: j.mask,
    // The dump writes "no parent" as -100.
    parent: j.parent < 0 ? -1 : j.parent,
    depth: j.depth,
    solid: !!j.solid,
    visible: !!j.visible,
    persistent: !!j.persistent,
    events: (j.events as any[]).map((e) => ({
      type: e.type,
      subtype: e.subtype,
      actions: (e.actions as any[]).map(mapAction),
    })),
  }));

  const rooms = resourceList<PackRoom>(game, "rooms", dump, (j) => ({
    name: j.name,
    caption: j.caption,
    width: j.width,
    height: j.height,
    speed: j.speed,
    persistent: !!j.persistent,
    bgColor: j.bg_color,
    drawBgColor: !!j.draw_bg_color,
    creationCode: j.creation_code ?? "",
    enableViews: !!j.enable_views,
    views: (j.views as any[]).map((v) => ({
      visible: !!v.visible,
      x: v.view_x, y: v.view_y, w: v.view_w, h: v.view_h,
      portX: v.port_x, portY: v.port_y, portW: v.port_w, portH: v.port_h,
      hborder: v.hborder, vborder: v.vborder, hspeed: v.hspeed, vspeed: v.vspeed,
      follow: v.follow,
    })),
    backgrounds: (j.backgrounds as any[]).map((b) => ({
      visible: !!b.visible,
      foreground: !!b.foreground,
      background: b.background,
      x: b.x, y: b.y,
      tileH: !!b.tile_h, tileV: !!b.tile_v,
      hspeed: b.hspeed, vspeed: b.vspeed,
      stretch: !!b.stretch,
    })),
    instances: (j.instances as any[]).map((i) => ({ id: i.id, x: i.x, y: i.y, object: i.object, creationCode: i.creation_code ?? "" })),
    tileCount: (j.tiles as any[]).length,
    tiles: (j.tiles as any[]).map((t) => ({
      id: t.id,
      x: t.x,
      y: t.y,
      background: t.background,
      tileX: t.tile_x,
      tileY: t.tile_y,
      width: t.width,
      height: t.height,
      depth: t.depth,
    })),
  }));

  const includedDir = join(dump, "included");
  // DLLs are native Windows binaries the browser never executes; included music is already served
  // once under `music/` by `collectMusic`. Keep presence, export metadata and byte size only.
  const omittedIncludedExts = new Set([".dll", ...MUSIC_EXTS]);
  const includedFiles: PackIncludedFile[] = [];
  for (const inc of (game.included_files as any[]) ?? []) {
    if (!inc.extracted && !inc.meta?.stored) continue;
    const name = String(inc.name);
    const ext = extname(name).toLowerCase();
    const filePath = join(includedDir, name);
    const hasFile = existsSync(filePath);
    const omitBytes = omittedIncludedExts.has(ext);
    const content = hasFile && !omitBytes ? readFileSync(filePath, "latin1") : undefined;
    const size = hasFile && omitBytes ? statSync(filePath).size : undefined;
    includedFiles.push({
      name,
      exportKind: inc.meta?.export_kind ?? 2,
      exportFolder: inc.meta?.export_folder ?? "",
      overwrite: !!inc.meta?.overwrite,
      removeAtEnd: !!inc.meta?.remove_at_end,
      ...(content !== undefined ? { content } : {}),
      ...(size !== undefined ? { size } : {}),
    });
  }

  atlas.build();
  const codeChunks: string[] = [];
  for (const s of scripts) if (s) codeChunks.push(s.code);
  for (const o of objects) {
    if (!o) continue;
    for (const e of o.events) for (const a of e.actions) codeChunks.push(a.code, ...a.args);
  }
  for (const r of rooms) {
    if (!r) continue;
    codeChunks.push(r.creationCode);
    for (const i of r.instances) codeChunks.push(i.creationCode);
  }
  for (const t of timelines) {
    if (!t) continue;
    for (const m of t.moments) for (const a of m.actions) codeChunks.push(a.code, ...a.args);
  }
  const music = collectMusic(dump, codeChunks.join("\n").toLowerCase());
  // The first settings integer is a format version; the next few have the same meaning in 6.x and 7.0.
  const raw: number[] = game.settings?.raw_ints ?? [];
  // Error and uninitialized-variable flags sit in raw_ints_3[0..3] for 7.0, and raw_ints_2[3..6] for 6.x.
  const raw3: number[] = game.settings?.raw_ints_3 ?? game.settings?.raw_ints_2?.slice(3) ?? [];
  const pack: GamePack = {
    format: 1,
    gmVersion: game.gm_version,
    settings: {
      startFullscreen: !!raw[1],
      interpolate: !!raw[2],
      showCursor: !!raw[4],
      displayErrors: raw3.length > 0 ? !!raw3[0] : true,
      abortOnError: !!raw3[2],
      zeroUninitializedVars: !!raw3[3],
      // In both GM 6.x (settings version 600, length 21) and GM 7.0 (version 702, length 23),
      // F4/F1/Esc/F5-F6 sit at raw[15..18] (GM 8 inserted disable_screensaver before F4).
      // GM 7.0 added F9 screenshot at raw[19] and treat-close-as-Esc at raw[20]; in GM 6.x those
      // two slots hold process priority and freeze-on-lose-focus instead.
      f4FullscreenToggle: !!raw[15],
      f1HelpMenu: !!raw[16],
      escCloseGame: !!raw[17],
      f5SaveF6Load: !!raw[18],
      f9Screenshot: (raw[0] ?? 0) >= 702 ? !!raw[19] : false,
      gameId: typeof game.game_id === "number" ? game.game_id : 0,
      raw,
    },
    constants: game.settings?.constants ?? [],
    roomOrder: (game.room_order as any[]).map((r) => r.index),
    atlas: atlas.pages.map((p, i) => ({ file: `atlas-${i}.png`, width: p.width, height: p.height })),
    sprites,
    backgrounds,
    sounds: soundList,
    fonts,
    defaultFont,
    scripts,
    objects,
    rooms,
    paths,
    timelines,
    music: music.map((m) => {
      const meta = parseMusicMeta(m.file, readFileSync(m.source));
      return meta ? { name: m.file, file: m.file, meta } : { name: m.file, file: m.file };
    }),
    includedFiles,
    unsupported: [],
  };
  return { pack, pages: atlas.pages, sounds, music };
}

export interface WritePackOptions {
  /** Shared folder for music files (used by standalone bundle builds). */
  musicDir?: string;
  /**
   * Shared content-addressed asset directory on disk. When set, atlas pages are written to
   * `<assetDir>/<hash>.png`, sounds to `<assetDir>/sounds/<hash><ext>`, and music to
   * `<assetDir>/music/<hash><ext>`, each stored once per distinct SHA-256 digest.
   */
  assetDir?: string;
  /** Base URL written to `pack.assetBase` (defaults to the relative path from `outDir` to `assetDir`). */
  assetBase?: string;
  /** When true (with `assetDir`), write assets into `assetDir` and return the pack without creating `outDir/game.json`. */
  skipGameJson?: boolean;
}

function writeContentAddressed(assetDir: string, subdir: string, ext: string, bytes: Uint8Array): string {
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
  const file = `${hash}${ext.toLowerCase()}`;
  const dir = subdir ? join(assetDir, subdir) : assetDir;
  const dest = join(dir, file);
  if (!existsSync(dest)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(dest, bytes);
  }
  return file;
}

/** Builds a pack and writes it to a folder: `game.json`, the atlas pages, `sounds/` and `music/`. */
export function writePack(dump: string, outDir: string, options?: WritePackOptions): GamePack {
  const built = buildPack(dump);
  if (options?.assetDir) {
    const { assetDir } = options;
    built.pages.forEach((page, i) => {
      built.pack.atlas[i]!.file = writeContentAddressed(assetDir, "", ".png", encodePng(page));
    });
    const soundSources = new Map(built.sounds.map((s) => [s.file, s.source]));
    for (const s of built.pack.sounds) {
      if (!s?.file) continue;
      const source = soundSources.get(s.file);
      if (!source) continue;
      s.file = writeContentAddressed(assetDir, "sounds", extname(s.file), readFileSync(source));
    }
    const musicSources = new Map(built.music.map((m) => [m.file, m.source]));
    for (const m of built.pack.music ?? []) {
      const source = musicSources.get(m.file);
      if (!source) continue;
      m.file = writeContentAddressed(assetDir, "music", extname(m.file), readFileSync(source));
    }
    const rel = options.assetBase ?? `${relative(outDir, assetDir).replaceAll("\\", "/")}/`;
    built.pack.assetBase = rel.endsWith("/") ? rel : `${rel}/`;
    if (!options.skipGameJson) {
      rmSync(outDir, { recursive: true, force: true });
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "game.json"), JSON.stringify(built.pack));
    }
    return built.pack;
  }
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, "sounds"), { recursive: true });
  writeFileSync(join(outDir, "game.json"), JSON.stringify(built.pack));
  built.pages.forEach((page, i) => writeFileSync(join(outDir, built.pack.atlas[i]!.file), encodePng(page)));
  for (const s of built.sounds) writeFileSync(join(outDir, "sounds", s.file), readFileSync(s.source));
  if (built.music.length > 0) {
    const musicOut = options?.musicDir ?? join(outDir, "music");
    mkdirSync(musicOut, { recursive: true });
    for (const m of built.music) {
      const dest = join(musicOut, m.file);
      if (!existsSync(dest)) writeFileSync(dest, readFileSync(m.source));
    }
  }
  return built.pack;
}

/** Every `dump` folder under a directory, for tools that look at all games. */
export function findDumps(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(dir, entry.name);
      if (entry.name === "dump") out.push(path);
      else if (depth < 4) walk(path, depth + 1);
    }
  };
  walk(root, 0);
  return out.sort();
}
