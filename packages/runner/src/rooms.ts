import type { Game } from "./game.ts";
import type { AtlasRect, PackRoom } from "./pack.ts";
import { GmlError, gmRound } from "./values.ts";

const DEG = Math.PI / 180;
const LAYER_COUNT = 8;
const VIEW_COUNT = 8;

/** Live state of one of a room's eight background layers. */
export interface RoomBackground {
  visible: boolean;
  foreground: boolean;
  background: number;
  x: number;
  y: number;
  tileH: boolean;
  tileV: boolean;
  hspeed: number;
  vspeed: number;
  xscale: number;
  yscale: number;
  blend: number;
  alpha: number;
}

/** Live state of one of a room's eight views. */
export interface RoomView {
  visible: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  portX: number;
  portY: number;
  portW: number;
  portH: number;
  angle: number;
  hborder: number;
  vborder: number;
  hspeed: number;
  vspeed: number;
  follow: number;
}

/** Live state of a room tile. */
export interface RoomTile {
  id: number;
  background: number;
  tileX: number;
  tileY: number;
  width: number;
  height: number;
  x: number;
  y: number;
  depth: number;
  visible: boolean;
  xscale: number;
  yscale: number;
  blend: number;
  alpha: number;
}

function defaultPackRoom(name: string): PackRoom {
  return {
    name,
    caption: "",
    width: 640,
    height: 480,
    speed: 30,
    persistent: false,
    bgColor: 0xc0c0c0,
    drawBgColor: true,
    creationCode: "",
    enableViews: false,
    views: Array.from({ length: 8 }, () => ({
      visible: false,
      x: 0,
      y: 0,
      w: 640,
      h: 480,
      portX: 0,
      portY: 0,
      portW: 640,
      portH: 480,
      hborder: 32,
      vborder: 32,
      hspeed: -1,
      vspeed: -1,
      follow: -1,
    })),
    backgrounds: Array.from({ length: 8 }, () => ({
      visible: false,
      foreground: false,
      background: -1,
      x: 0,
      y: 0,
      tileH: true,
      tileV: true,
      hspeed: 0,
      vspeed: 0,
      stretch: false,
    })),
    instances: [],
    tileCount: 0,
  };
}

function clonePackRoom(src: PackRoom, name = src.name): PackRoom {
  return {
    ...src,
    name,
    views: src.views.map((v) => ({ ...v })),
    backgrounds: src.backgrounds.map((b) => ({ ...b })),
    instances: src.instances.map((i) => ({ ...i })),
    tiles: src.tiles?.map((t) => ({ ...t })),
  };
}

/**
 * Runtime state and helpers for room resources, backgrounds, tiles and views.
 * Keeps a private mutable copy of `pack.rooms` so `room_set_*` / `room_add` never leak across
 * games sharing one `GamePack`. Per-room live arrays stay on `RoomState` for persistence.
 */
export class Rooms {
  /** Index of the view currently being drawn (`view_current`), 0 outside multi-view drawing. */
  viewCurrent = 0;
  private readonly entries: (PackRoom | null)[];
  private nextTileId: number;

  constructor(private readonly g: Game) {
    this.entries = g.pack.rooms.map((r) => (r ? clonePackRoom(r) : null));
    let maxTileId = 10_000_000;
    for (const r of this.entries) {
      for (const t of r?.tiles ?? []) {
        if (t.id > maxTileId) maxTileId = t.id;
      }
    }
    this.nextTileId = maxTileId + 1;
  }

  getNextTileId(): number {
    return this.nextTileId;
  }

  setNextTileId(id: number): void {
    this.nextTileId = id;
  }

  get(index: number): PackRoom | null {
    return this.entries[index] ?? null;
  }

  add(): number {
    const id = this.entries.length;
    this.entries.push(defaultPackRoom(`__newroom${id}`));
    return id;
  }

  duplicate(srcIndex: number): number {
    const src = this.entries[srcIndex];
    if (!src) throw new GmlError(`room_duplicate: room ${srcIndex} does not exist`);
    const id = this.entries.length;
    this.entries.push(clonePackRoom(src, `__newroom${id}`));
    return id;
  }

  assign(dstIndex: number, srcIndex: number): void {
    const dst = this.entries[dstIndex];
    const src = this.entries[srcIndex];
    if (dst && src) this.entries[dstIndex] = clonePackRoom(src, dst.name);
  }

  initBackgrounds(r: PackRoom): RoomBackground[] {
    const out: RoomBackground[] = [];
    for (let i = 0; i < LAYER_COUNT; i++) {
      const b = r.backgrounds[i];
      if (b) {
        const asset = this.g.pack.backgrounds[b.background];
        const xscale = b.stretch ? (asset && asset.width > 0 ? r.width / asset.width : r.width) : 1;
        const yscale = b.stretch ? (asset && asset.height > 0 ? r.height / asset.height : r.height) : 1;
        out.push({
          visible: b.visible,
          foreground: b.foreground,
          background: b.background,
          x: b.x,
          y: b.y,
          tileH: b.tileH,
          tileV: b.tileV,
          hspeed: b.hspeed,
          vspeed: b.vspeed,
          xscale,
          yscale,
          blend: 0xffffff,
          alpha: 1,
        });
      } else {
        out.push({
          visible: false,
          foreground: false,
          background: -1,
          x: 0,
          y: 0,
          tileH: true,
          tileV: true,
          hspeed: 0,
          vspeed: 0,
          xscale: 1,
          yscale: 1,
          blend: 0xffffff,
          alpha: 1,
        });
      }
    }
    return out;
  }

  initViews(r: PackRoom): RoomView[] {
    const out: RoomView[] = [];
    for (let i = 0; i < VIEW_COUNT; i++) {
      const v = r.views[i];
      if (v) {
        out.push({
          visible: v.visible,
          x: v.x,
          y: v.y,
          w: v.w,
          h: v.h,
          portX: v.portX,
          portY: v.portY,
          portW: v.portW,
          portH: v.portH,
          angle: 0,
          hborder: v.hborder,
          vborder: v.vborder,
          hspeed: v.hspeed,
          vspeed: v.vspeed,
          follow: v.follow,
        });
      } else {
        out.push({
          visible: false,
          x: 0,
          y: 0,
          w: 640,
          h: 480,
          portX: 0,
          portY: 0,
          portW: 640,
          portH: 480,
          angle: 0,
          hborder: 32,
          vborder: 32,
          hspeed: -1,
          vspeed: -1,
          follow: -1,
        });
      }
    }
    return out;
  }

  initTiles(r: PackRoom): { tiles: RoomTile[]; tilesById: Map<number, RoomTile> } {
    const tiles: RoomTile[] = [];
    const tilesById = new Map<number, RoomTile>();
    for (const t of r.tiles ?? []) {
      const tile: RoomTile = {
        id: t.id,
        background: t.background,
        tileX: t.tileX,
        tileY: t.tileY,
        width: t.width,
        height: t.height,
        x: t.x,
        y: t.y,
        depth: t.depth,
        visible: true,
        xscale: 1,
        yscale: 1,
        blend: 0xffffff,
        alpha: 1,
      };
      tiles.push(tile);
      tilesById.set(tile.id, tile);
    }
    return { tiles, tilesById };
  }

  /** Updates visible views that follow an object or instance, matching OpenGMK `game/draw.rs`. */
  updateViews(): void {
    const r = this.g.room;
    for (const v of r.views) {
      if (!v.visible || v.follow < 0) continue;
      let inst = undefined;
      if (v.follow >= 100000) {
        const candidate = r.byId.get(v.follow);
        if (candidate?.exists) inst = candidate;
      } else {
        const list = r.byFamily.get(v.follow);
        if (list) {
          for (const candidate of list) {
            if (candidate.exists) {
              inst = candidate;
              break;
            }
          }
        }
      }
      if (!inst) continue;

      const x = gmRound(inst.x);
      const y = gmRound(inst.y);
      if (v.hborder < Math.trunc(v.w / 2)) {
        const left = x - v.hborder;
        const right = x + v.hborder;
        if (left < v.x) {
          v.x = v.hspeed < 0 ? left : v.x - Math.min(v.x - left, v.hspeed);
        } else if (right > v.x + v.w) {
          v.x = v.hspeed < 0 ? right - v.w : v.x + Math.min(right - (v.x + v.w), v.hspeed);
        }
      } else {
        v.x = x - Math.trunc(v.w / 2);
      }
      v.x = Math.min(Math.max(0, v.x), r.width - v.w);

      if (v.vborder < Math.trunc(v.h / 2)) {
        const top = y - v.vborder;
        const bottom = y + v.vborder;
        if (top < v.y) {
          v.y = v.vspeed < 0 ? top : v.y - Math.min(v.y - top, v.vspeed);
        } else if (bottom > v.y + v.h) {
          v.y = v.vspeed < 0 ? bottom - v.h : v.y + Math.min(bottom - (v.y + v.h), v.vspeed);
        }
      } else {
        v.y = y - Math.trunc(v.h / 2);
      }
      v.y = Math.min(Math.max(0, v.y), r.height - v.h);
    }
  }

  /** Advances room backgrounds by their hspeed/vspeed once per step, after drawing. */
  scrollBackgrounds(): void {
    for (const bg of this.g.room.backgrounds) {
      bg.x += bg.hspeed;
      bg.y += bg.vspeed;
    }
  }

  // ---- drawing -------------------------------------------------------------------------------

  /** Draws either background (`foreground = false`) or foreground (`foreground = true`) room layers. */
  drawRoomBackgrounds(foreground: boolean, vx: number, vy: number, vw: number, vh: number, angle: number): void {
    const [minX, minY, maxX, maxY] = viewBounds(vx, vy, vw, vh, angle);
    for (const bg of this.g.room.backgrounds) {
      if (!bg.visible || bg.foreground !== foreground || bg.background < 0) continue;
      this.drawBackgroundTiled(
        bg.background,
        bg.x,
        bg.y,
        bg.xscale,
        bg.yscale,
        bg.blend,
        bg.alpha,
        bg.tileH,
        bg.tileV,
        minX,
        minY,
        maxX,
        maxY,
        false,
      );
    }
  }

  drawTile(t: RoomTile): void {
    if (!t.visible) return;
    const bg = this.g.pack.backgrounds[t.background];
    if (!bg?.image) return;
    this.drawPartRect(bg.image, bg.width, bg.height, t.tileX, t.tileY, t.width, t.height, t.x, t.y, t.xscale, t.yscale, 0, t.blend, t.blend, t.blend, t.blend, t.alpha);
  }

  drawBackgroundExt(
    bgIndex: number,
    x: number,
    y: number,
    xs: number,
    ys: number,
    angle: number,
    color: number,
    alpha: number,
  ): void {
    const bg = this.requireBackground(bgIndex);
    if (!bg.image) return;
    this.drawQuad(bg.image, x, y, 0, 0, bg.width * xs, bg.height * ys, angle, color, color, color, color, alpha);
  }

  drawBackgroundStretched(
    bgIndex: number,
    x: number,
    y: number,
    w: number,
    h: number,
    color: number,
    alpha: number,
  ): void {
    const bg = this.requireBackground(bgIndex);
    if (!bg.image) return;
    this.drawQuad(bg.image, x, y, 0, 0, w, h, 0, color, color, color, color, alpha);
  }

  drawBackgroundGeneral(
    bgIndex: number,
    left: number,
    top: number,
    width: number,
    height: number,
    x: number,
    y: number,
    xs: number,
    ys: number,
    angle: number,
    c0: number,
    c1: number,
    c2: number,
    c3: number,
    alpha: number,
  ): void {
    const bg = this.requireBackground(bgIndex);
    if (!bg.image) return;
    this.drawPartRect(bg.image, bg.width, bg.height, left, top, width, height, x, y, xs, ys, angle, c0, c1, c2, c3, alpha);
  }

  drawBackgroundTiled(
    bgIndex: number,
    x: number,
    y: number,
    xs: number,
    ys: number,
    color: number,
    alpha: number,
    tileH: boolean,
    tileV: boolean,
    minX?: number,
    minY?: number,
    maxX?: number,
    maxY?: number,
    strict = true,
  ): void {
    const bg = strict ? this.requireBackground(bgIndex) : this.g.pack.backgrounds[bgIndex];
    if (!bg?.image) return;
    const w = bg.width * xs;
    const h = bg.height * ys;
    const stepX = Math.abs(w);
    const stepY = Math.abs(h);
    if (stepX === 0 || stepY === 0) return;

    if (minX === undefined || minY === undefined || maxX === undefined || maxY === undefined) {
      const r = this.g.room;
      if (r.viewsEnabled) {
        const v = r.views[this.viewCurrent] ?? r.views[0]!;
        [minX, minY, maxX, maxY] = viewBounds(v.x, v.y, v.w, v.h, v.angle);
      } else {
        minX = 0;
        minY = 0;
        maxX = r.width;
        maxY = r.height;
      }
    }

    let startX = x;
    if (tileH) {
      startX = ((((x - minX) % stepX) + stepX) % stepX) + minX;
      if (startX > minX) startX -= stepX;
    }
    let startY = y;
    if (tileV) {
      startY = ((((y - minY) % stepY) + stepY) % stepY) + minY;
      if (startY > minY) startY -= stepY;
    }

    let cy = startY;
    do {
      let cx = startX;
      do {
        this.drawQuad(bg.image, cx, cy, 0, 0, w, h, 0, color, color, color, color, alpha);
        cx += stepX;
      } while (tileH && cx < maxX);
      cy += stepY;
    } while (tileV && cy < maxY);
  }

  private drawPartRect(
    img: AtlasRect,
    bgW: number,
    bgH: number,
    left: number,
    top: number,
    width: number,
    height: number,
    x: number,
    y: number,
    xs: number,
    ys: number,
    angle: number,
    c0: number,
    c1: number,
    c2: number,
    c3: number,
    alpha: number,
  ): void {
    if (width <= 0 || height <= 0) return;
    const cl = Math.max(0, Math.min(bgW, left));
    const ct = Math.max(0, Math.min(bgH, top));
    const cr = Math.max(0, Math.min(bgW, left + width));
    const cb = Math.max(0, Math.min(bgH, top + height));
    const cw = cr - cl;
    const ch = cb - ct;
    if (cw <= 0 || ch <= 0) return;
    const sub: AtlasRect = { page: img.page, x: img.x + cl, y: img.y + ct, w: cw, h: ch };
    const dl = (cl - left) * xs;
    const dt = (ct - top) * ys;
    this.drawQuad(sub, x, y, dl, dt, dl + cw * xs, dt + ch * ys, angle, c0, c1, c2, c3, alpha);
  }

  private drawQuad(
    img: AtlasRect,
    x: number,
    y: number,
    l: number,
    t: number,
    r: number,
    b: number,
    angle: number,
    c0: number,
    c1: number,
    c2: number,
    c3: number,
    alpha: number,
  ): void {
    if (angle === 0) {
      this.g.gfx.quad(img, x + l, y + t, x + r, y + t, x + r, y + b, x + l, y + b, c0, c1, c2, c3, alpha);
      return;
    }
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

  private requireBackground(index: number) {
    const bg = this.g.pack.backgrounds[index];
    if (!bg) throw new GmlError(`Background ${index} does not exist`);
    return bg;
  }

  // ---- tiles ---------------------------------------------------------------------------------

  addTile(background: number, tileX: number, tileY: number, width: number, height: number, x: number, y: number, depth: number): number {
    this.requireBackground(background);
    const id = this.nextTileId++;
    const tile: RoomTile = {
      id,
      background,
      tileX,
      tileY,
      width,
      height,
      x,
      y,
      depth,
      visible: true,
      xscale: 1,
      yscale: 1,
      blend: 0xffffff,
      alpha: 1,
    };
    this.g.room.tiles.push(tile);
    this.g.room.tilesById.set(id, tile);
    return id;
  }

  requireTile(id: number, fn: string): RoomTile {
    const tile = this.g.room.tilesById.get(id);
    if (!tile) throw new GmlError(`${fn}: tile ${id} does not exist`);
    return tile;
  }

  deleteTile(id: number): void {
    const tile = this.requireTile(id, "tile_delete");
    this.g.room.tilesById.delete(tile.id);
    const idx = this.g.room.tiles.indexOf(tile);
    if (idx >= 0) this.g.room.tiles.splice(idx, 1);
  }

  findTileInLayer(depth: number, x: number, y: number): number {
    for (const t of this.g.room.tiles) {
      if (t.depth === depth && x >= t.x && x < t.x + t.width && y >= t.y && y < t.y + t.height) {
        return t.id;
      }
    }
    return -1;
  }

  deleteTilesInLayer(depth: number): void {
    const r = this.g.room;
    r.tiles = r.tiles.filter((t) => {
      if (t.depth === depth) {
        r.tilesById.delete(t.id);
        return false;
      }
      return true;
    });
  }

  deleteTilesInLayerAt(depth: number, x: number, y: number): void {
    const r = this.g.room;
    r.tiles = r.tiles.filter((t) => {
      if (t.depth === depth && x >= t.x && x < t.x + t.width && y >= t.y && y < t.y + t.height) {
        r.tilesById.delete(t.id);
        return false;
      }
      return true;
    });
  }
}

function viewBounds(vx: number, vy: number, vw: number, vh: number, angle: number): [number, number, number, number] {
  if (angle === 0) return [vx, vy, vx + vw, vy + vh];
  const cx = vx + vw / 2;
  const cy = vy + vh / 2;
  const r = Math.hypot(vw, vh) / 2;
  return [cx - r, cy - r, cx + r, cy + r];
}
