import type { Game, RoomState } from "./game.ts";
import { Instance } from "./instance.ts";
import type { GamePack } from "./pack.ts";
import type { RoomBackground, RoomTile, RoomView } from "./rooms.ts";
import { GmlError, type Slot, type Value } from "./values.ts";

const SAVE_MAGIC = "GMSV";
const SAVE_VERSION = 3;

/** Lossless JSON representation of any IEEE-754 number, including `Infinity`, `-Infinity`, and `NaN`. */
type SavedNumber = number | { $n: "Inf" | "-Inf" | "NaN" };
type SavedValue = SavedNumber | string;

/**
 * Serialized sparse array slot. GML 2D arrays use `row * 32000 + col` flat indices, so storing
 * only populated entries plus the array length keeps save files compact and preserves sparsity.
 */
interface SavedArraySlot {
  $a: [number, SavedValue][];
  l: number;
}

type SavedSlot = SavedValue | SavedArraySlot;

/**
 * Variable tables are stored as `[name, slot]` entry lists rather than JSON objects so names like
 * `"__proto__"` round-trip without triggering JavaScript prototype mutation during `JSON.parse`.
 */
type SavedVarEntry = [string, SavedSlot];

interface SavedView {
  visible: boolean;
  x: SavedNumber;
  y: SavedNumber;
  w: SavedNumber;
  h: SavedNumber;
  portX: SavedNumber;
  portY: SavedNumber;
  portW: SavedNumber;
  portH: SavedNumber;
  angle: SavedNumber;
  hborder: SavedNumber;
  vborder: SavedNumber;
  hspeed: SavedNumber;
  vspeed: SavedNumber;
  follow: SavedNumber;
}

interface SavedBackground {
  visible: boolean;
  foreground: boolean;
  background: SavedNumber;
  x: SavedNumber;
  y: SavedNumber;
  tileH: boolean;
  tileV: boolean;
  hspeed: SavedNumber;
  vspeed: SavedNumber;
  xscale: SavedNumber;
  yscale: SavedNumber;
  blend: SavedNumber;
  alpha: SavedNumber;
}

interface SavedTile {
  id: SavedNumber;
  background: SavedNumber;
  tileX: SavedNumber;
  tileY: SavedNumber;
  width: SavedNumber;
  height: SavedNumber;
  x: SavedNumber;
  y: SavedNumber;
  depth: SavedNumber;
  visible: boolean;
  xscale: SavedNumber;
  yscale: SavedNumber;
  blend: SavedNumber;
  alpha: SavedNumber;
}

interface SavedInstance {
  id: number;
  object: number;
  x: SavedNumber;
  y: SavedNumber;
  xprevious: SavedNumber;
  yprevious: SavedNumber;
  xstart: SavedNumber;
  ystart: SavedNumber;
  hspeed: SavedNumber;
  vspeed: SavedNumber;
  speed: SavedNumber;
  direction: SavedNumber;
  friction: SavedNumber;
  gravity: SavedNumber;
  gravity_direction: SavedNumber;
  sprite_index: number;
  mask_index: number;
  image_index: SavedNumber;
  image_speed: SavedNumber;
  image_xscale: SavedNumber;
  image_yscale: SavedNumber;
  image_angle: SavedNumber;
  image_alpha: SavedNumber;
  image_blend: number;
  depth: SavedNumber;
  solid: boolean;
  visible: boolean;
  persistent: boolean;
  alarm: [number, number][];
  path_index: number;
  path_position: SavedNumber;
  path_positionprevious: SavedNumber;
  path_speed: SavedNumber;
  path_scale: SavedNumber;
  path_orientation: SavedNumber;
  path_endaction: number;
  path_xstart: SavedNumber;
  path_ystart: SavedNumber;
  timeline_index: number;
  timeline_position: SavedNumber;
  timeline_speed: SavedNumber;
  exists: boolean;
  active: boolean;
  vars: SavedVarEntry[];
}

interface SavedRoomState {
  index: number;
  width: SavedNumber;
  height: SavedNumber;
  speed: SavedNumber;
  persistent: boolean;
  bgColor: number;
  showColor: boolean;
  caption: string;
  viewsEnabled: boolean;
  views: SavedView[];
  backgrounds: SavedBackground[];
  tiles: SavedTile[];
  instances: SavedInstance[];
  byObjectOrder: [number, number[]][];
  byFamilyOrder: [number, number[]][];
}

interface SavedGameData {
  magic: typeof SAVE_MAGIC;
  version: typeof SAVE_VERSION;
  fingerprint: string;
  room: SavedRoomState;
  stored: SavedRoomState[];
  globals: SavedVarEntry[];
  globalNames: string[];
  score: SavedNumber;
  lives: SavedNumber;
  health: SavedNumber;
  nextId: number;
  nextTileId: number;
  autoDraw: boolean;
  cursorSprite: number;
  cursorSpriteFrame: number;
}

function packFingerprint(pack: GamePack): string {
  const rooms = pack.rooms.map((r) => r?.name ?? "").join(",");
  const gameId = pack.settings.gameId ?? 0;
  return `${gameId}|${pack.roomOrder.join(",")}|${pack.objects.length}|${rooms}`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function encodeNumber(n: number): SavedNumber {
  if (Number.isFinite(n)) return n;
  if (Number.isNaN(n)) return { $n: "NaN" };
  return { $n: n > 0 ? "Inf" : "-Inf" };
}

function decodeNumber(v: unknown, label: string): number {
  if (typeof v === "number") return v;
  if (isRecord(v) && "$n" in v && Object.keys(v).length === 1) {
    if (v.$n === "Inf") return Infinity;
    if (v.$n === "-Inf") return -Infinity;
    if (v.$n === "NaN") return Number.NaN;
  }
  throw new GmlError(`Invalid save file: expected number for ${label}`);
}

function decodeInt(v: unknown, label: string): number {
  if (typeof v !== "number" || !Number.isInteger(v)) {
    throw new GmlError(`Invalid save file: expected integer for ${label}`);
  }
  return v;
}

function decodeBool(v: unknown, label: string): boolean {
  if (typeof v !== "boolean") {
    throw new GmlError(`Invalid save file: expected boolean for ${label}`);
  }
  return v;
}

function decodeStr(v: unknown, label: string): string {
  if (typeof v !== "string") {
    throw new GmlError(`Invalid save file: expected string for ${label}`);
  }
  return v;
}

function encodeValue(v: Value): SavedValue {
  return typeof v === "number" ? encodeNumber(v) : v;
}

function decodeValue(v: unknown, label: string): Value {
  if (typeof v === "string") return v;
  return decodeNumber(v, label);
}

function serializeSlot(slot: Slot): SavedSlot {
  if (!Array.isArray(slot)) return encodeValue(slot);
  const entries: [number, SavedValue][] = [];
  for (const key of Object.keys(slot)) {
    const idx = Number(key);
    const v = slot[idx];
    if (Number.isInteger(idx) && idx >= 0 && v !== undefined) {
      entries.push([idx, encodeValue(v)]);
    }
  }
  return { $a: entries, l: slot.length };
}

function deserializeSlot(raw: unknown, label: string): Slot {
  if (typeof raw === "string" || typeof raw === "number") return raw;
  if (isRecord(raw) && "$n" in raw) return decodeNumber(raw, label);
  if (isRecord(raw) && "$a" in raw) {
    if (!Array.isArray(raw.$a)) {
      throw new GmlError(`Invalid save file: malformed array entries for ${label}`);
    }
    const len = decodeInt(raw.l, `${label}.length`);
    if (len < 0) throw new GmlError(`Invalid save file: negative array length for ${label}`);
    const arr: Value[] = new Array<Value>(len);
    for (const entry of raw.$a) {
      if (!Array.isArray(entry) || entry.length !== 2) {
        throw new GmlError(`Invalid save file: malformed array element for ${label}`);
      }
      const idx = decodeInt(entry[0], `${label} index`);
      if (idx < 0) throw new GmlError(`Invalid save file: negative array index for ${label}`);
      arr[idx] = decodeValue(entry[1], `${label}[${idx}]`);
    }
    return arr;
  }
  throw new GmlError(`Invalid save file: invalid slot value for ${label}`);
}

function serializeVars(vars: Record<string, Slot>): SavedVarEntry[] {
  const out: SavedVarEntry[] = [];
  for (const k of Object.keys(vars)) {
    const v = vars[k];
    if (v !== undefined) out.push([k, serializeSlot(v)]);
  }
  return out;
}

function deserializeVarEntries(raw: unknown, label: string): [string, Slot][] {
  if (!Array.isArray(raw)) {
    throw new GmlError(`Invalid save file: expected variable list for ${label}`);
  }
  const out: [string, Slot][] = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new GmlError(`Invalid save file: malformed variable entry in ${label}`);
    }
    const key = decodeStr(entry[0], `${label} key`);
    const slot = deserializeSlot(entry[1], `${label}.${key}`);
    out.push([key, slot]);
  }
  return out;
}

function entriesToNullProto(entries: [string, Slot][]): Record<string, Slot> {
  const out: Record<string, Slot> = Object.create(null);
  for (const [k, v] of entries) out[k] = v;
  return out;
}

function serializeView(v: RoomView): SavedView {
  return {
    visible: v.visible,
    x: encodeNumber(v.x),
    y: encodeNumber(v.y),
    w: encodeNumber(v.w),
    h: encodeNumber(v.h),
    portX: encodeNumber(v.portX),
    portY: encodeNumber(v.portY),
    portW: encodeNumber(v.portW),
    portH: encodeNumber(v.portH),
    angle: encodeNumber(v.angle),
    hborder: encodeNumber(v.hborder),
    vborder: encodeNumber(v.vborder),
    hspeed: encodeNumber(v.hspeed),
    vspeed: encodeNumber(v.vspeed),
    follow: encodeNumber(v.follow),
  };
}

function deserializeView(raw: unknown): RoomView {
  if (!isRecord(raw)) throw new GmlError("Invalid save file: malformed view");
  return {
    visible: decodeBool(raw.visible, "view.visible"),
    x: decodeNumber(raw.x, "view.x"),
    y: decodeNumber(raw.y, "view.y"),
    w: decodeNumber(raw.w, "view.w"),
    h: decodeNumber(raw.h, "view.h"),
    portX: decodeNumber(raw.portX, "view.portX"),
    portY: decodeNumber(raw.portY, "view.portY"),
    portW: decodeNumber(raw.portW, "view.portW"),
    portH: decodeNumber(raw.portH, "view.portH"),
    angle: decodeNumber(raw.angle, "view.angle"),
    hborder: decodeNumber(raw.hborder, "view.hborder"),
    vborder: decodeNumber(raw.vborder, "view.vborder"),
    hspeed: decodeNumber(raw.hspeed, "view.hspeed"),
    vspeed: decodeNumber(raw.vspeed, "view.vspeed"),
    follow: decodeNumber(raw.follow, "view.follow"),
  };
}

function serializeBackground(b: RoomBackground): SavedBackground {
  return {
    visible: b.visible,
    foreground: b.foreground,
    background: encodeNumber(b.background),
    x: encodeNumber(b.x),
    y: encodeNumber(b.y),
    tileH: b.tileH,
    tileV: b.tileV,
    hspeed: encodeNumber(b.hspeed),
    vspeed: encodeNumber(b.vspeed),
    xscale: encodeNumber(b.xscale),
    yscale: encodeNumber(b.yscale),
    blend: encodeNumber(b.blend),
    alpha: encodeNumber(b.alpha),
  };
}

function deserializeBackground(raw: unknown): RoomBackground {
  if (!isRecord(raw)) throw new GmlError("Invalid save file: malformed background");
  return {
    visible: decodeBool(raw.visible, "background.visible"),
    foreground: decodeBool(raw.foreground, "background.foreground"),
    background: decodeNumber(raw.background, "background.background"),
    x: decodeNumber(raw.x, "background.x"),
    y: decodeNumber(raw.y, "background.y"),
    tileH: decodeBool(raw.tileH, "background.tileH"),
    tileV: decodeBool(raw.tileV, "background.tileV"),
    hspeed: decodeNumber(raw.hspeed, "background.hspeed"),
    vspeed: decodeNumber(raw.vspeed, "background.vspeed"),
    xscale: decodeNumber(raw.xscale, "background.xscale"),
    yscale: decodeNumber(raw.yscale, "background.yscale"),
    blend: decodeNumber(raw.blend, "background.blend"),
    alpha: decodeNumber(raw.alpha, "background.alpha"),
  };
}

function serializeTile(t: RoomTile): SavedTile {
  return {
    id: encodeNumber(t.id),
    background: encodeNumber(t.background),
    tileX: encodeNumber(t.tileX),
    tileY: encodeNumber(t.tileY),
    width: encodeNumber(t.width),
    height: encodeNumber(t.height),
    x: encodeNumber(t.x),
    y: encodeNumber(t.y),
    depth: encodeNumber(t.depth),
    visible: t.visible,
    xscale: encodeNumber(t.xscale),
    yscale: encodeNumber(t.yscale),
    blend: encodeNumber(t.blend),
    alpha: encodeNumber(t.alpha),
  };
}

function deserializeTile(raw: unknown): RoomTile {
  if (!isRecord(raw)) throw new GmlError("Invalid save file: malformed tile");
  return {
    id: decodeNumber(raw.id, "tile.id"),
    background: decodeNumber(raw.background, "tile.background"),
    tileX: decodeNumber(raw.tileX, "tile.tileX"),
    tileY: decodeNumber(raw.tileY, "tile.tileY"),
    width: decodeNumber(raw.width, "tile.width"),
    height: decodeNumber(raw.height, "tile.height"),
    x: decodeNumber(raw.x, "tile.x"),
    y: decodeNumber(raw.y, "tile.y"),
    depth: decodeNumber(raw.depth, "tile.depth"),
    visible: decodeBool(raw.visible, "tile.visible"),
    xscale: decodeNumber(raw.xscale, "tile.xscale"),
    yscale: decodeNumber(raw.yscale, "tile.yscale"),
    blend: decodeNumber(raw.blend, "tile.blend"),
    alpha: decodeNumber(raw.alpha, "tile.alpha"),
  };
}

function serializeInstance(i: Instance): SavedInstance {
  const alarm: [number, number][] = [];
  for (const key of Object.keys(i.alarm)) {
    const idx = Number(key);
    const val = i.alarm[idx];
    if (Number.isInteger(idx) && idx >= 0 && val !== undefined && (idx < 12 || val !== -1)) {
      alarm.push([idx, val]);
    }
  }
  return {
    id: i.id,
    object: i.object,
    x: encodeNumber(i.x),
    y: encodeNumber(i.y),
    xprevious: encodeNumber(i.xprevious),
    yprevious: encodeNumber(i.yprevious),
    xstart: encodeNumber(i.xstart),
    ystart: encodeNumber(i.ystart),
    hspeed: encodeNumber(i.hspeed),
    vspeed: encodeNumber(i.vspeed),
    speed: encodeNumber(i.speed),
    direction: encodeNumber(i.direction),
    friction: encodeNumber(i.friction),
    gravity: encodeNumber(i.gravity),
    gravity_direction: encodeNumber(i.gravity_direction),
    sprite_index: i.sprite_index,
    mask_index: i.mask_index,
    image_index: encodeNumber(i.image_index),
    image_speed: encodeNumber(i.image_speed),
    image_xscale: encodeNumber(i.image_xscale),
    image_yscale: encodeNumber(i.image_yscale),
    image_angle: encodeNumber(i.image_angle),
    image_alpha: encodeNumber(i.image_alpha),
    image_blend: i.image_blend,
    depth: encodeNumber(i.depth),
    solid: i.solid,
    visible: i.visible,
    persistent: i.persistent,
    alarm,
    path_index: i.path_index,
    path_position: encodeNumber(i.path_position),
    path_positionprevious: encodeNumber(i.path_positionprevious),
    path_speed: encodeNumber(i.path_speed),
    path_scale: encodeNumber(i.path_scale),
    path_orientation: encodeNumber(i.path_orientation),
    path_endaction: i.path_endaction,
    path_xstart: encodeNumber(i.path_xstart),
    path_ystart: encodeNumber(i.path_ystart),
    timeline_index: i.timeline_index,
    timeline_position: encodeNumber(i.timeline_position),
    timeline_speed: encodeNumber(i.timeline_speed),
    exists: i.exists,
    active: i.active,
    vars: serializeVars(i.vars),
  };
}

function deserializeInstance(raw: unknown, g: Game): Instance {
  if (!isRecord(raw)) throw new GmlError("Invalid save file: malformed instance");
  const id = decodeInt(raw.id, "instance.id");
  const object = decodeInt(raw.object, "instance.object");
  // Look up against the live game's object table so instances of `object_add` objects
  // round-trip within the same session (while resource changes themselves remain unsaved,
  // matching the GM 6/7 manual).
  const def = g.objects[object];
  if (!def) throw new GmlError(`Save file references missing object ${object}`);
  const x = decodeNumber(raw.x, "instance.x");
  const y = decodeNumber(raw.y, "instance.y");
  const i = new Instance(id, object, def, x, y);
  i.xprevious = decodeNumber(raw.xprevious, "instance.xprevious");
  i.yprevious = decodeNumber(raw.yprevious, "instance.yprevious");
  i.xstart = decodeNumber(raw.xstart, "instance.xstart");
  i.ystart = decodeNumber(raw.ystart, "instance.ystart");
  i.hspeed = decodeNumber(raw.hspeed, "instance.hspeed");
  i.vspeed = decodeNumber(raw.vspeed, "instance.vspeed");
  i.speed = decodeNumber(raw.speed, "instance.speed");
  i.direction = decodeNumber(raw.direction, "instance.direction");
  i.friction = decodeNumber(raw.friction, "instance.friction");
  i.gravity = decodeNumber(raw.gravity, "instance.gravity");
  i.gravity_direction = decodeNumber(raw.gravity_direction, "instance.gravity_direction");
  i.sprite_index = decodeInt(raw.sprite_index, "instance.sprite_index");
  i.mask_index = decodeInt(raw.mask_index, "instance.mask_index");
  i.image_index = decodeNumber(raw.image_index, "instance.image_index");
  i.image_speed = decodeNumber(raw.image_speed, "instance.image_speed");
  i.image_xscale = decodeNumber(raw.image_xscale, "instance.image_xscale");
  i.image_yscale = decodeNumber(raw.image_yscale, "instance.image_yscale");
  i.image_angle = decodeNumber(raw.image_angle, "instance.image_angle");
  i.image_alpha = decodeNumber(raw.image_alpha, "instance.image_alpha");
  i.image_blend = decodeInt(raw.image_blend, "instance.image_blend");
  i.depth = decodeNumber(raw.depth, "instance.depth");
  i.solid = decodeBool(raw.solid, "instance.solid");
  i.visible = decodeBool(raw.visible, "instance.visible");
  i.persistent = decodeBool(raw.persistent, "instance.persistent");
  if (!Array.isArray(raw.alarm)) throw new GmlError("Invalid save file: expected alarm array");
  i.alarm = new Array(12).fill(-1);
  for (const entry of raw.alarm) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new GmlError("Invalid save file: malformed alarm entry");
    }
    const idx = decodeInt(entry[0], "alarm index");
    const val = decodeInt(entry[1], "alarm value");
    if (idx < 0) throw new GmlError("Invalid save file: negative alarm index");
    i.alarm[idx] = val;
  }
  i.path_index = decodeInt(raw.path_index, "instance.path_index");
  i.path_position = decodeNumber(raw.path_position, "instance.path_position");
  i.path_positionprevious = decodeNumber(raw.path_positionprevious, "instance.path_positionprevious");
  i.path_speed = decodeNumber(raw.path_speed, "instance.path_speed");
  i.path_scale = decodeNumber(raw.path_scale, "instance.path_scale");
  i.path_orientation = decodeNumber(raw.path_orientation, "instance.path_orientation");
  i.path_endaction = decodeInt(raw.path_endaction, "instance.path_endaction");
  i.path_xstart = decodeNumber(raw.path_xstart, "instance.path_xstart");
  i.path_ystart = decodeNumber(raw.path_ystart, "instance.path_ystart");
  i.timeline_index = decodeInt(raw.timeline_index, "instance.timeline_index");
  i.timeline_position = decodeNumber(raw.timeline_position, "instance.timeline_position");
  i.timeline_speed = decodeNumber(raw.timeline_speed, "instance.timeline_speed");
  i.exists = decodeBool(raw.exists, "instance.exists");
  i.active = decodeBool(raw.active, "instance.active");
  i.bboxStale = true;
  i.vars = entriesToNullProto(deserializeVarEntries(raw.vars, `instance(${id}).vars`));
  return i;
}

function serializeRoom(room: RoomState): SavedRoomState {
  const byObjectOrder: [number, number[]][] = [];
  for (const [obj, list] of room.byObject) {
    if (list.length > 0) byObjectOrder.push([obj, list.map((i) => i.id)]);
  }
  const byFamilyOrder: [number, number[]][] = [];
  for (const [obj, list] of room.byFamily) {
    if (list.length > 0) byFamilyOrder.push([obj, list.map((i) => i.id)]);
  }
  return {
    index: room.index,
    width: encodeNumber(room.width),
    height: encodeNumber(room.height),
    speed: encodeNumber(room.speed),
    persistent: room.persistent,
    bgColor: room.bgColor,
    showColor: room.showColor,
    caption: room.caption,
    viewsEnabled: room.viewsEnabled,
    views: room.views.map(serializeView),
    backgrounds: room.backgrounds.map(serializeBackground),
    tiles: room.tiles.map(serializeTile),
    instances: room.all.map(serializeInstance),
    byObjectOrder,
    byFamilyOrder,
  };
}

function deserializeOrderMap(
  raw: unknown,
  byId: Map<number, Instance>,
  label: string,
): Map<number, Instance[]> {
  if (!Array.isArray(raw)) throw new GmlError(`Invalid save file: expected ${label} array`);
  const out = new Map<number, Instance[]>();
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length !== 2 || !Array.isArray(entry[1])) {
      throw new GmlError(`Invalid save file: malformed ${label} entry`);
    }
    const obj = decodeInt(entry[0], `${label} key`);
    const list: Instance[] = [];
    for (const rawId of entry[1]) {
      const id = decodeInt(rawId, `${label} instance id`);
      const inst = byId.get(id);
      if (inst) list.push(inst);
    }
    if (list.length > 0) out.set(obj, list);
  }
  return out;
}

function deserializeRoom(raw: unknown, g: Game): RoomState {
  if (!isRecord(raw)) throw new GmlError("Invalid save file: malformed room");
  const index = decodeInt(raw.index, "room.index");
  if (!g.rooms.get(index)) throw new GmlError(`Save file references missing room ${index}`);
  if (!Array.isArray(raw.instances)) throw new GmlError("Invalid save file: expected room.instances");
  if (!Array.isArray(raw.views)) throw new GmlError("Invalid save file: expected room.views");
  if (!Array.isArray(raw.backgrounds)) throw new GmlError("Invalid save file: expected room.backgrounds");
  if (!Array.isArray(raw.tiles)) throw new GmlError("Invalid save file: expected room.tiles");

  const width = decodeNumber(raw.width, "room.width");
  const height = decodeNumber(raw.height, "room.height");
  const speed = decodeNumber(raw.speed, "room.speed");
  const persistent = decodeBool(raw.persistent, "room.persistent");
  const bgColor = decodeInt(raw.bgColor, "room.bgColor");
  const showColor = decodeBool(raw.showColor, "room.showColor");
  const caption = decodeStr(raw.caption, "room.caption");
  const viewsEnabled = decodeBool(raw.viewsEnabled, "room.viewsEnabled");
  const views = raw.views.map(deserializeView);
  const backgrounds = raw.backgrounds.map(deserializeBackground);
  const tiles = raw.tiles.map(deserializeTile);

  const all = raw.instances.map((inst) => deserializeInstance(inst, g));
  const byId = new Map<number, Instance>();
  for (const inst of all) byId.set(inst.id, inst);

  const byObject = deserializeOrderMap(raw.byObjectOrder, byId, "byObjectOrder");
  const byFamily = deserializeOrderMap(raw.byFamilyOrder, byId, "byFamilyOrder");

  const tilesById = new Map<number, RoomTile>();
  for (const t of tiles) tilesById.set(t.id, t);

  return {
    index,
    width,
    height,
    speed,
    persistent,
    bgColor,
    showColor,
    caption,
    viewsEnabled,
    views,
    backgrounds,
    tiles,
    tilesById,
    all,
    byObject,
    byFamily,
    byId,
  };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Saves the game's mutable state to `filename` in the virtual file system (`game_save` / F5).
 *
 * Matches Game Maker 6.x (`0x4cd7f0`) and 7.0 (`0x4d8ec0`) `DoSaveGame`:
 * saves format version, game identity (`game_id`), current room and stored `room_persistent`
 * rooms (with views, backgrounds, tiles, active and deactivated instances, alarms, paths,
 * timelines and instance variables), `score`, `lives`, `health`, `cursor_sprite`,
 * `cursor_sprite_frame`, `automatic_draw`, global variables and `globalvar` names,
 * `next_instance_id` and `next_tile_id`. (`transition_kind` is also written by GM 6/7 but is
 * unimplemented and unused by all 72 dumps.)
 *
 * As in GM 6/7, the following are NOT saved or restored:
 * - Data structures (`ds_*`), surfaces (`surface_*`), particle systems (`part_*`)
 * - Random seed (`RandSeed`), draw state (`draw_set_*`), window cursor/color/caption (`window_set_*`)
 * - Runtime-created or modified resources (sprites, backgrounds, fonts, paths, timelines, objects, rooms)
 * - Open file / INI handles
 * - External DLL / tracker music state and active sound playback
 */
export function saveGame(g: Game, filename: string): void {
  const data: SavedGameData = {
    magic: SAVE_MAGIC,
    version: SAVE_VERSION,
    fingerprint: packFingerprint(g.pack),
    room: serializeRoom(g.room),
    stored: g.getStoredRooms().map(serializeRoom),
    globals: serializeVars(g.globals),
    globalNames: [...g.globalNames],
    score: encodeNumber(g.score),
    lives: encodeNumber(g.lives),
    health: encodeNumber(g.health),
    nextId: g.getNextId(),
    nextTileId: g.rooms.getNextTileId(),
    autoDraw: g.timing.autoDraw,
    cursorSprite: g.window.cursorSprite,
    cursorSpriteFrame: g.window.cursorSpriteFrame,
  };
  g.files.writeBytes(filename, encoder.encode(JSON.stringify(data)));
}

/**
 * Loads a previously saved game state from `filename` (`game_load` / F6).
 *
 * Matches Game Maker 6.x (`0x4cd508`) and 7.0 (`0x4d8be0`) `DoLoadGame`:
 * - If `filename` does not exist, silently returns `false` without error.
 * - If `filename` exists but is unreadable/corrupt, wrong version, or for another game, throws
 *   `GmlError` with GM 6/7's error text without mutating live game state.
 * - Does not call `io_clear()` itself: deferred `game_load()` clears input before calling this
 *   (GM 7.0 `0x5406ff`), while F6 calls `DoLoadGame` directly (GM 7.0 `0x53ff26`).
 * - `draw` false (F6): the step that called this goes on and draws the loaded room itself, so
 *   drawing here too would run every Draw event twice in one step.
 */
export function loadGame(g: Game, filename: string, draw = true): boolean {
  const bytes = g.files.readBytes(filename);
  if (!bytes) return false;

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new GmlError(`Failed to load game from file ${filename}`);
  }
  if (!isRecord(parsed) || parsed.magic !== SAVE_MAGIC) {
    throw new GmlError(`Failed to load game from file ${filename}`);
  }
  if (parsed.version !== SAVE_VERSION) {
    throw new GmlError("Cannot load game saved with other version.");
  }
  if (parsed.fingerprint !== packFingerprint(g.pack)) {
    throw new GmlError("This is a save file for a different game!");
  }

  // ---- Deserialize and validate everything before mutating `g` ---------------------------------
  const nextRoom = deserializeRoom(parsed.room, g);
  if (!Array.isArray(parsed.stored)) throw new GmlError("Invalid save file: expected stored rooms array");
  const nextStored = parsed.stored.map((r) => deserializeRoom(r, g));
  const nextGlobals = deserializeVarEntries(parsed.globals, "globals");
  if (!Array.isArray(parsed.globalNames)) throw new GmlError("Invalid save file: expected globalNames");
  const nextGlobalNames = parsed.globalNames.map((n) => decodeStr(n, "globalNames"));

  const nextScore = decodeNumber(parsed.score, "score");
  const nextLives = decodeNumber(parsed.lives, "lives");
  const nextHealth = decodeNumber(parsed.health, "health");
  const nextId = decodeInt(parsed.nextId, "nextId");
  const nextTileId = decodeInt(parsed.nextTileId, "nextTileId");
  const nextAutoDraw = decodeBool(parsed.autoDraw, "autoDraw");
  const nextCursorSprite = decodeInt(parsed.cursorSprite, "cursorSprite");
  const nextCursorSpriteFrame = decodeInt(parsed.cursorSpriteFrame, "cursorSpriteFrame");

  // ---- Commit atomically -----------------------------------------------------------------------
  g.room = nextRoom;
  g.setStoredRooms(nextStored);
  g.setAnyDeleted(nextRoom.all.some((i) => !i.exists));

  for (const k of Object.keys(g.globals)) delete g.globals[k];
  for (const [k, v] of nextGlobals) g.globals[k] = v;

  g.globalNames.clear();
  for (const n of nextGlobalNames) g.globalNames.add(n);

  g.score = nextScore;
  g.lives = nextLives;
  g.health = nextHealth;
  g.setNextId(nextId);
  g.rooms.setNextTileId(nextTileId);

  g.timing.autoDraw = nextAutoDraw;
  g.window.cursorSprite = nextCursorSprite;
  g.window.cursorSpriteFrame = nextCursorSpriteFrame;

  // Match GM 6/7 post-load window resize (`0x4d8e00` -> `0x4c0a50`).
  const [w, h] = g.windowSize();
  g.window.syncRoom(w, h, g.room.caption);
  g.gfx.frameBegin(w, h);
  g.gfx.setView(0, 0, w, h, 0, 0, w, h, 0);
  if (draw && g.timing.autoDraw && !g.dialogs.isOpen) {
    g.drawRoom();
    g.gfx.frameEnd();
  }
  return true;
}
