import type { Game } from "./game.ts";
import type { Instance } from "./instance.ts";
import { ALL, CMP_EPSILON, GLOBAL, LOCAL, NOONE, OTHER, SELF, type Builtin, type Frame, type GlobalVar, type InstVar } from "./interp.ts";
import { BM } from "./ports.ts";
import { EV } from "./pack.ts";
import { setterBool, setterInt, setterReal, setterRoomSpeed, setterString } from "./setters.ts";
import { argInt as int, argNum as num, argStr as str, coerceNum, GmlError, gmRound, gmString, toInt, toNumber, type Value } from "./values.ts";

/**
 * The built-in functions, variables and constants of Game Maker 6/7 that the runner has so far.
 * A name missing here fails loudly when a game reaches it; `bun run audit` lists what each game
 * still needs.
 */

const DEG = Math.PI / 180;
const bool = (b: boolean): number => (b ? 1 : 0);
const wrap360 = (d: number) => ((d % 360) + 360) % 360;
const REAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const ASCII_EDGE_WS_RE = /^[\x01-\x20]+|[\x01-\x20]+$/g;

function finiteLog(name: string, r: number, x: number): number {
  if (!Number.isFinite(r)) throw new GmlError(`${name}: can't get ${name} of ${x}`);
  return r;
}

/**
 * Parses a GML value as a real per Game Maker 6/7 (Delphi 7/2007 `SysUtils.StrToFloat` with
 * locale-invariant `.` decimal separator, plus GM's empty/blank string -> 0 rule).
 * Accepts leading/trailing ASCII blanks, optional `+`/`-`, decimal digits with optional `.`,
 * and `e`/`E` exponents; rejects hex (`$`/`0x`), decimal commas, `inf`/`nan`, overflow,
 * internal spaces, and trailing garbage.
 */
function parseReal(v: Value): number {
  if (typeof v === "number") return v;
  const s = v.replace(ASCII_EDGE_WS_RE, "");
  if (s.length === 0) return 0;
  if (!REAL_RE.test(s)) throw new GmlError(`real: can't convert ${JSON.stringify(v)}`);
  const n = Number(s);
  if (!Number.isFinite(n)) throw new GmlError(`real: can't convert ${JSON.stringify(v)}`);
  return n === 0 ? 0 : n;
}

/** OpenGMK `Value::min` / `Value::max` (`gml/value.rs:78-132`). */
function gmMin(a: Value, b: Value): Value {
  if (typeof a === "number" && typeof b === "number") return a > b ? b : a;
  if (typeof a === "string" && typeof b === "string") return a > b ? b : a;
  if (typeof a === "number") return a > 0 ? b : a;
  return b;
}

function gmMax(a: Value, b: Value): Value {
  if (typeof a === "number" && typeof b === "number") return a > b ? a : b;
  if (typeof a === "string" && typeof b === "string") return a > b ? a : b;
  if (typeof a === "number") return a < 0 ? b : a;
  return a;
}

/** Game Maker colours are BGR integers. */
const rgb = (r: number, g: number, b: number): number => (r & 255) | ((g & 255) << 8) | ((b & 255) << 16);

function hsv(h: number, s: number, v: number): number {
  const hh = ((h & 255) / 255) * 6;
  const ss = (s & 255) / 255;
  const vv = (v & 255) / 255;
  const i = Math.floor(hh) % 6;
  const f = hh - Math.floor(hh);
  const p = vv * (1 - ss);
  const q = vv * (1 - f * ss);
  const t = vv * (1 - (1 - f) * ss);
  const [r, g, b] = [[vv, t, p], [q, vv, p], [p, vv, t], [p, q, vv], [t, p, vv], [vv, p, q]][i]!;
  return rgb(Math.round(r! * 255), Math.round(g! * 255), Math.round(b! * 255));
}

function existsTarget(g: Game, f: Frame, t: number): boolean {
  return g.target(t, f) !== undefined;
}

export const functions: Record<string, Builtin> = {
  // ---- maths -----------------------------------------------------------------------------------
  abs: (_g, _f, a) => Math.abs(num(a, 0)),
  sign: (_g, _f, a) => {
    const x = num(a, 0);
    return x >= CMP_EPSILON ? 1 : x <= -CMP_EPSILON ? -1 : 0;
  },
  round: (_g, _f, a) => gmRound(num(a, 0)),
  floor: (_g, _f, a) => Math.floor(num(a, 0)),
  ceil: (_g, _f, a) => Math.ceil(num(a, 0)),
  frac: (_g, _f, a) => num(a, 0) - Math.trunc(num(a, 0)),
  sqrt: (_g, _f, a) => Math.sqrt(num(a, 0)),
  sqr: (_g, _f, a) => num(a, 0) * num(a, 0),
  power: (_g, _f, a) => Math.pow(num(a, 0), num(a, 1)),
  exp: (_g, _f, a) => Math.exp(num(a, 0)),
  ln: (_g, _f, a) => {
    const x = num(a, 0);
    return finiteLog("ln", Math.log(x), x);
  },
  log2: (_g, _f, a) => {
    const x = num(a, 0);
    return finiteLog("log2", Math.log2(x), x);
  },
  log10: (_g, _f, a) => {
    const x = num(a, 0);
    return finiteLog("log10", Math.log10(x), x);
  },
  sin: (_g, _f, a) => Math.sin(num(a, 0)),
  cos: (_g, _f, a) => Math.cos(num(a, 0)),
  tan: (_g, _f, a) => Math.tan(num(a, 0)),
  arcsin: (_g, _f, a) => Math.asin(num(a, 0)),
  arccos: (_g, _f, a) => Math.acos(num(a, 0)),
  arctan: (_g, _f, a) => Math.atan(num(a, 0)),
  arctan2: (_g, _f, a) => Math.atan2(num(a, 0), num(a, 1)),
  degtorad: (_g, _f, a) => num(a, 0) * DEG,
  radtodeg: (_g, _f, a) => num(a, 0) / DEG,
  min: (_g, _f, a) => (a.length === 0 ? 0 : a.reduce(gmMin)),
  max: (_g, _f, a) => (a.length === 0 ? 0 : a.reduce(gmMax)),
  mean: (_g, _f, a) => a.reduce<number>((s, v) => s + coerceNum(v), 0) / Math.max(1, a.length),
  random: (g, _f, a) => g.rng.next() * num(a, 0),
  choose: (g, _f, a) => a[Math.floor(g.rng.next() * a.length)] ?? 0,
  is_real: (_g, _f, a) => bool(typeof a[0] === "number"),
  is_string: (_g, _f, a) => bool(typeof a[0] === "string"),
  point_distance: (_g, _f, a) => Math.hypot(num(a, 2) - num(a, 0), num(a, 3) - num(a, 1)),
  point_direction: (_g, _f, a) => wrap360(Math.atan2(num(a, 1) - num(a, 3), num(a, 2) - num(a, 0)) / DEG),
  lengthdir_x: (_g, _f, a) => num(a, 0) * Math.cos(num(a, 1) * DEG),
  lengthdir_y: (_g, _f, a) => -num(a, 0) * Math.sin(num(a, 1) * DEG),

  // ---- strings (positions count from 1) --------------------------------------------------------
  string: (_g, _f, a) => gmString(a[0] ?? 0),
  real: (_g, _f, a) => parseReal(a[0] ?? 0),
  chr: (_g, _f, a) => String.fromCharCode(int(a, 0)),
  ord: (_g, _f, a) => str(a, 0).charCodeAt(0) || 0,
  string_length: (_g, _f, a) => str(a, 0).length,
  string_pos: (_g, _f, a) => str(a, 1).indexOf(str(a, 0)) + 1,
  string_copy: (_g, _f, a) => str(a, 0).substr(Math.max(0, int(a, 1) - 1), Math.max(0, int(a, 2))),
  string_char_at: (_g, _f, a) => str(a, 0).charAt(Math.max(0, int(a, 1) - 1)),
  string_delete: (_g, _f, a) => {
    const s = str(a, 0);
    const at = Math.max(0, int(a, 1) - 1);
    return s.slice(0, at) + s.slice(at + Math.max(0, int(a, 2)));
  },
  string_insert: (_g, _f, a) => {
    const s = str(a, 1);
    const at = Math.max(0, int(a, 2) - 1);
    return s.slice(0, at) + str(a, 0) + s.slice(at);
  },
  string_replace: (_g, _f, a) => str(a, 0).replace(str(a, 1), () => str(a, 2)),
  string_replace_all: (_g, _f, a) => (str(a, 1) === "" ? str(a, 0) : str(a, 0).split(str(a, 1)).join(str(a, 2))),
  string_count: (_g, _f, a) => (str(a, 0) === "" ? 0 : str(a, 1).split(str(a, 0)).length - 1),
  string_lower: (_g, _f, a) => str(a, 0).toLowerCase(),
  string_upper: (_g, _f, a) => str(a, 0).toUpperCase(),
  string_repeat: (_g, _f, a) => str(a, 0).repeat(Math.max(0, int(a, 1))),
  string_letters: (_g, _f, a) => str(a, 0).replace(/[^A-Za-z]/g, ""),
  string_digits: (_g, _f, a) => str(a, 0).replace(/[^0-9]/g, ""),
  string_lettersdigits: (_g, _f, a) => str(a, 0).replace(/[^A-Za-z0-9]/g, ""),

  // ---- colours ---------------------------------------------------------------------------------
  make_color_rgb: (_g, _f, a) => rgb(int(a, 0), int(a, 1), int(a, 2)),
  make_color_hsv: (_g, _f, a) => hsv(int(a, 0), int(a, 1), int(a, 2)),
  color_get_red: (_g, _f, a) => int(a, 0) & 255,
  color_get_green: (_g, _f, a) => (int(a, 0) >> 8) & 255,
  color_get_blue: (_g, _f, a) => (int(a, 0) >> 16) & 255,
  merge_color: (_g, _f, a) => {
    const c1 = int(a, 0);
    const c2 = int(a, 1);
    const t = num(a, 2);
    const mix = (shift: number) => gmRound(((c1 >> shift) & 255) * (1 - t) + ((c2 >> shift) & 255) * t) & 255;
    return mix(0) | (mix(8) << 8) | (mix(16) << 16);
  },

  // ---- instances -------------------------------------------------------------------------------
  instance_create: (g, _f, a) => g.createInstance(num(a, 0), num(a, 1), int(a, 2)).id,
  instance_destroy: (g, f) => g.destroyInstance(f.self),
  instance_exists: (g, f, a) => bool(existsTarget(g, f, int(a, 0))),
  instance_number: (g, f, a) => g.targets(int(a, 0), f).length,
  instance_find: (g, f, a) => g.targets(int(a, 0), f)[int(a, 1)]?.id ?? NOONE,
  event_inherited: (g, f) => g.runInherited(f.self, f.other),
  event_perform: (g, f, a) => g.runEvent(f.self, int(a, 0), int(a, 1), f.other),
  event_user: (g, f, a) => g.runEvent(f.self, EV.OTHER, 10 + int(a, 0), f.other),
  motion_set: (_g, f, a) => {
    f.self.direction = num(a, 0);
    f.self.setSpeed(num(a, 1));
  },
  motion_add: (_g, f, a) => {
    const d = num(a, 0) * DEG;
    f.self.setHV(f.self.hspeed + num(a, 1) * Math.cos(d), f.self.vspeed - num(a, 1) * Math.sin(d));
  },
  action_kill_object: (g, f) => g.destroyInstance(f.self),

  // ---- rooms and game --------------------------------------------------------------------------
  room_goto: (g, _f, a) => g.requestRoom(int(a, 0)),
  room_goto_next: (g) => g.requestRoom(roomAfter(g, g.room.index, 1)),
  room_goto_previous: (g) => g.requestRoom(roomAfter(g, g.room.index, -1)),
  room_restart: (g) => g.requestRoom(g.room.index),
  room_next: (g, _f, a) => neighbour(g, int(a, 0), 1),
  room_previous: (g, _f, a) => neighbour(g, int(a, 0), -1),
  highscore_value: (g, _f, a) => g.highscores[int(a, 0) - 1]?.score ?? 0,
  highscore_name: (g, _f, a) => g.highscores[int(a, 0) - 1]?.name ?? "",
  highscore_clear: (g) => g.saveHighscores([]),
  highscore_add: (g, _f, a) => {
    const scores = [...g.highscores, { name: str(a, 0), score: num(a, 1) }];
    g.saveHighscores(scores.sort((a, b) => b.score - a.score).slice(0, 10));
  },
  game_end: (g) => g.requestEnd(),
  game_restart: (g) => g.requestRestart(),

  // ---- sound -----------------------------------------------------------------------------------
  sound_play: (g, _f, a) => g.audio.play(sound(g, a), false),
  sound_loop: (g, _f, a) => g.audio.play(sound(g, a), true),
  sound_stop: (g, _f, a) => g.audio.stop(int(a, 0)),
  sound_stop_all: (g) => g.audio.stopAll(),
  sound_isplaying: (g, _f, a) => bool(g.audio.isPlaying(int(a, 0))),
  sound_volume: (g, _f, a) => g.audio.setVolume(int(a, 0), num(a, 1)),

  // ---- drawing ---------------------------------------------------------------------------------
  draw_set_color: (g, _f, a) => void (g.draw.color = int(a, 0)),
  draw_get_color: (g) => g.draw.color,
  draw_set_alpha: (g, _f, a) => void (g.draw.alpha = num(a, 0)),
  draw_get_alpha: (g) => g.draw.alpha,
  draw_set_font: (g, _f, a) => void (g.draw.font = int(a, 0)),
  draw_set_halign: (g, _f, a) => void (g.draw.halign = int(a, 0)),
  draw_set_valign: (g, _f, a) => void (g.draw.valign = int(a, 0)),
  draw_set_blend_mode_ext: (g, _f, a) => {
    const src = int(a, 0), dst = int(a, 1);
    if (src < 1 || src > 11 || dst < 1 || dst > 11) throw new GmlError("Invalid blend factor");
    g.gfx.setBlendMode(BM.EXTENDED | (src << 4) | dst);
  },
  draw_set_blend_mode: (g, _f, a) => g.gfx.setBlendMode(int(a, 0)),
  draw_sprite: (g, f, a) => {
    const sub = num(a, 1);
    g.draw.sprite(int(a, 0), sub < 0 ? f.self.image_index : sub, num(a, 2), num(a, 3), 1, 1, 0, 0xffffff, 1);
  },
  draw_sprite_ext: (g, f, a) => {
    const sub = num(a, 1);
    g.draw.sprite(int(a, 0), sub < 0 ? f.self.image_index : sub, num(a, 2), num(a, 3), num(a, 4), num(a, 5), num(a, 6), int(a, 7), num(a, 8));
  },
  draw_text: (g, _f, a) => g.draw.text(num(a, 0), num(a, 1), gmString(a[2] ?? ""), -1, -1, 1, 1, 0),
  draw_text_ext: (g, _f, a) => g.draw.text(num(a, 0), num(a, 1), gmString(a[2] ?? ""), num(a, 3), num(a, 4), 1, 1, 0),
  draw_text_transformed: (g, _f, a) => g.draw.text(num(a, 0), num(a, 1), gmString(a[2] ?? ""), -1, -1, num(a, 3), num(a, 4), num(a, 5)),
  draw_text_ext_transformed: (g, _f, a) =>
    g.draw.text(num(a, 0), num(a, 1), gmString(a[2] ?? ""), num(a, 3), num(a, 4), num(a, 5), num(a, 6), num(a, 7)),
};

function sound(g: Game, a: Value[]): number {
  const index = int(a, 0);
  if (!g.pack.sounds[index]) throw new GmlError(`Sound ${index} does not exist`);
  return index;
}

function neighbour(g: Game, room: number, step: number): number {
  const at = g.pack.roomOrder.indexOf(room);
  return at < 0 ? -1 : (g.pack.roomOrder[at + step] ?? -1);
}

function roomAfter(g: Game, room: number, step: number): number {
  const next = neighbour(g, room, step);
  if (next < 0) throw new GmlError(step > 0 ? "Moving to next room after the last room" : "Moving to previous room before the first room");
  return next;
}

// ---- built-in variables ------------------------------------------------------------------------

type Field = Exclude<{ [K in keyof Instance]: Instance[K] extends number ? K : never }[keyof Instance], "id">;

/** A plain numeric field; `stale` marks fields whose change moves the collision mask. */
const field = (name: Field, stale = false): InstVar => ({
  get: (i) => i[name],
  set: (i, v) => {
    i[name] = setterReal(v);
    if (stale) i.bboxStale = true;
  },
});
const intField = (name: Field, stale = false): InstVar => ({
  get: (i) => i[name],
  set: (i, v) => {
    i[name] = setterInt(v);
    if (stale) i.bboxStale = true;
  },
});
const flag = (name: "solid" | "visible" | "persistent"): InstVar => ({
  get: (i) => bool(i[name]),
  set: (i, v) => void (i[name] = setterBool(v)),
});
const bbox = (name: "bboxLeft" | "bboxRight" | "bboxTop" | "bboxBottom"): InstVar => ({
  get: (i, g) => {
    g.refreshBbox(i);
    return i[name];
  },
});
const spriteOf = (i: Instance, g: Game) => g.sprites.get(i.sprite_index);

export const instVars: Record<string, InstVar> = {
  x: field("x", true),
  y: field("y", true),
  xprevious: field("xprevious"),
  yprevious: field("yprevious"),
  xstart: field("xstart"),
  ystart: field("ystart"),
  hspeed: { get: (i) => i.hspeed, set: (i, v) => i.setHspeed(setterReal(v)) },
  vspeed: { get: (i) => i.vspeed, set: (i, v) => i.setVspeed(setterReal(v)) },
  speed: { get: (i) => i.speed, set: (i, v) => i.setSpeed(setterReal(v)) },
  direction: { get: (i) => i.direction, set: (i, v) => i.setDirection(setterReal(v)) },
  friction: field("friction"),
  gravity: field("gravity"),
  gravity_direction: field("gravity_direction"),
  object_index: { get: (i) => i.object },
  id: { get: (i) => i.id },
  alarm: {
    get: (i, _g, idx) => i.alarm[Math.max(0, idx)] ?? -1,
    set: (i, v, _g, idx) => {
      i.alarm[Math.max(0, idx)] = setterInt(v);
    },
  },
  solid: flag("solid"),
  visible: flag("visible"),
  persistent: flag("persistent"),
  depth: field("depth"),
  bbox_left: bbox("bboxLeft"),
  bbox_right: bbox("bboxRight"),
  bbox_top: bbox("bboxTop"),
  bbox_bottom: bbox("bboxBottom"),
  sprite_index: intField("sprite_index", true),
  mask_index: intField("mask_index", true),
  image_index: field("image_index"),
  image_speed: field("image_speed"),
  image_xscale: field("image_xscale", true),
  image_yscale: field("image_yscale", true),
  image_angle: field("image_angle", true),
  image_alpha: field("image_alpha"),
  image_blend: intField("image_blend"),
  image_number: { get: (i, g) => spriteOf(i, g)?.frames.length ?? 0 },
  sprite_width: { get: (i, g) => (spriteOf(i, g)?.width ?? 0) * i.image_xscale },
  sprite_height: { get: (i, g) => (spriteOf(i, g)?.height ?? 0) * i.image_yscale },
  sprite_xoffset: { get: (i, g) => (spriteOf(i, g)?.originX ?? 0) * i.image_xscale },
  sprite_yoffset: { get: (i, g) => (spriteOf(i, g)?.originY ?? 0) * i.image_yscale },
};

const argument = (n: number): GlobalVar => ({
  get: (_g, f) => f.ctx.args[n] ?? 0,
  set: (_g, v, f) => void (f.ctx.args[n] = v),
});

export const globalVars: Record<string, GlobalVar> = {
  room: { get: (g) => g.room.index, set: (g, v) => g.requestRoom(setterInt(v)) },
  room_first: { get: (g) => g.pack.roomOrder[0] ?? -1 },
  room_last: { get: (g) => g.pack.roomOrder[g.pack.roomOrder.length - 1] ?? -1 },
  room_width: { get: (g) => g.room.width },
  room_height: { get: (g) => g.room.height },
  room_speed: { get: (g) => g.room.speed, set: (g, v) => void (g.room.speed = setterRoomSpeed(v)) },
  room_persistent: { get: (g) => bool(g.room.persistent), set: (g, v) => void (g.room.persistent = setterBool(v)) },
  room_caption: { get: (g) => g.room.caption, set: (g, v) => void (g.room.caption = setterString(v)) },
  background_color: { get: (g) => g.room.bgColor, set: (g, v) => void (g.room.bgColor = setterInt(v)) },
  background_showcolor: { get: (g) => bool(g.room.showColor), set: (g, v) => void (g.room.showColor = setterBool(v)) },
  score: { get: (g) => g.score, set: (g, v) => void (g.score = setterInt(v)) },
  lives: {
    get: (g) => g.lives,
    set: (g, v) => {
      const old = g.lives;
      g.lives = setterInt(v);
      if (old > 0 && g.lives <= 0) g.runOtherEvent(6);
    },
  },
  health: {
    get: (g) => g.health,
    set: (g, v) => {
      const old = g.health;
      g.health = setterReal(v);
      if (old > 0 && g.health <= 0) g.runOtherEvent(9);
    },
  },
  fps: { get: (g) => g.room.speed },
  argument: {
    get: (_g, f, idx) => f.ctx.args[Math.max(0, idx)] ?? 0,
    set: (_g, v, f, idx) => void (f.ctx.args[Math.max(0, idx)] = v),
  },
  argument_count: { get: (_g, f) => f.ctx.args.length },
  argument_relative: { get: (g) => bool(g.actionRelative) },
  gamemaker_registered: { get: () => 1 },
  gamemaker_pro: { get: () => 1 },
};
for (let n = 0; n < 16; n++) globalVars[`argument${n}`] = argument(n);

// ---- constants ---------------------------------------------------------------------------------

export const builtinConstants: [string, Value][] = [
  ["self", SELF], ["other", OTHER], ["all", ALL], ["noone", NOONE], ["global", GLOBAL], ["local", LOCAL],
  ["true", 1], ["false", 0], ["pi", Math.PI],
  ["c_aqua", 0xffff00], ["c_black", 0], ["c_blue", 0xff0000], ["c_dkgray", 0x404040], ["c_fuchsia", 0xff00ff],
  ["c_gray", 0x808080], ["c_green", 0x008000], ["c_lime", 0x00ff00], ["c_ltgray", 0xc0c0c0], ["c_maroon", 0x000080],
  ["c_navy", 0x800000], ["c_olive", 0x008080], ["c_orange", 0x40a0ff], ["c_purple", 0x800080], ["c_red", 0x0000ff],
  ["c_silver", 0xc0c0c0], ["c_teal", 0x808000], ["c_white", 0xffffff], ["c_yellow", 0x00ffff],
  ["fa_left", 0], ["fa_center", 1], ["fa_right", 2], ["fa_top", 0], ["fa_middle", 1], ["fa_bottom", 2],
  ["bm_zero", 1], ["bm_one", 2], ["bm_src_color", 3], ["bm_inv_src_color", 4],
  ["bm_src_alpha", 5], ["bm_inv_src_alpha", 6], ["bm_dest_alpha", 7], ["bm_inv_dest_alpha", 8],
  ["bm_dest_color", 9], ["bm_inv_dest_color", 10], ["bm_src_alpha_sat", 11],
  ["bm_normal", 0], ["bm_add", 1], ["bm_max", 2], ["bm_subtract", 3],
  ["ev_create", 0], ["ev_destroy", 1], ["ev_alarm", 2], ["ev_step", 3], ["ev_collision", 4], ["ev_keyboard", 5],
  ["ev_mouse", 6], ["ev_other", 7], ["ev_draw", 8], ["ev_keypress", 9], ["ev_keyrelease", 10],
  ["ev_step_normal", 0], ["ev_step_begin", 1], ["ev_step_end", 2],
  ["ev_outside", 0], ["ev_boundary", 1], ["ev_game_start", 2], ["ev_game_end", 3], ["ev_room_start", 4],
  ["ev_room_end", 5], ["ev_no_more_lives", 6], ["ev_animation_end", 7], ["ev_end_of_path", 8], ["ev_no_more_health", 9],
  ...Array.from({ length: 16 }, (_, n): [string, Value] => [`ev_user${n}`, 10 + n]),
  ["vk_nokey", 0], ["vk_anykey", 1], ["vk_backspace", 8], ["vk_tab", 9], ["vk_enter", 13], ["vk_return", 13],
  ["vk_shift", 16], ["vk_control", 17], ["vk_alt", 18], ["vk_pause", 19], ["vk_escape", 27], ["vk_space", 32],
  ["vk_pageup", 33], ["vk_pagedown", 34], ["vk_end", 35], ["vk_home", 36], ["vk_left", 37], ["vk_up", 38],
  ["vk_right", 39], ["vk_down", 40], ["vk_printscreen", 44], ["vk_insert", 45], ["vk_delete", 46],
  ...Array.from({ length: 10 }, (_, n): [string, Value] => [`vk_numpad${n}`, 96 + n]),
  ["vk_multiply", 106], ["vk_add", 107], ["vk_subtract", 109], ["vk_decimal", 110], ["vk_divide", 111],
  ...Array.from({ length: 12 }, (_, n): [string, Value] => [`vk_f${n + 1}`, 112 + n]),
  ["vk_lshift", 160], ["vk_rshift", 161], ["vk_lcontrol", 162], ["vk_rcontrol", 163], ["vk_lalt", 164], ["vk_ralt", 165],
  ["mb_any", -1], ["mb_none", 0], ["mb_left", 1], ["mb_right", 2], ["mb_middle", 3],
];

/** Registers built-in entries, throwing if a name is defined by more than one module. */
export function registerBuiltins<T>(target: Record<string, T>, source: Record<string, T>, kind = "built-in"): void {
  for (const [k, v] of Object.entries(source)) {
    if (Object.prototype.hasOwnProperty.call(target, k)) {
      throw new Error(`Duplicate ${kind}: ${k}`);
    }
    target[k] = v;
  }
}

const seenConstants = new Set<string>(builtinConstants.map(([k]) => k));
export function registerConstants(entries: [string, Value][]): void {
  for (const entry of entries) {
    if (seenConstants.has(entry[0])) throw new Error(`Duplicate built-in constant: ${entry[0]}`);
    seenConstants.add(entry[0]);
    builtinConstants.push(entry);
  }
}

// ---- language ----
import * as language from "./builtins/language.ts";
registerBuiltins(functions, language.functions, "function");
registerBuiltins(globalVars, language.globalVars, "global variable");
registerConstants(language.constants);
// ---- collision ----
import * as collision from "./builtins/collision.ts";
registerBuiltins(functions, collision.functions, "function");
registerBuiltins(globalVars, collision.globalVars, "global variable");

// ---- actions ----
import * as actions from "./builtins/actions.ts";
registerBuiltins(functions, actions.functions, "function");
// ---- surface ----
import * as surface from "./builtins/surface.ts";
registerBuiltins(functions, surface.functions, "function");
// ---- rooms ----
import * as rooms from "./builtins/rooms.ts";
registerBuiltins(functions, rooms.functions, "function");
registerBuiltins(globalVars, rooms.globalVars, "global variable");
// ---- timing ----
import * as timing from "./builtins/timing.ts";
registerBuiltins(functions, timing.functions, "function");
// ---- external ----
import * as external from "./builtins/external.ts";
registerBuiltins(functions, external.functions, "function");
registerConstants(external.constants);
// ---- files ----
import * as files from "./builtins/files.ts";
registerBuiltins(functions, files.functions, "function");
registerBuiltins(globalVars, files.globalVars, "global variable");
registerConstants(files.constants);
// ---- input ----
import * as inputBuiltins from "./builtins/input.ts";
registerBuiltins(functions, inputBuiltins.functions, "function");
registerBuiltins(globalVars, inputBuiltins.globalVars, "global variable");
registerConstants(inputBuiltins.constants);

// ---- window ----
import * as windowBuiltins from "./builtins/window.ts";
registerBuiltins(functions, windowBuiltins.functions, "function");
registerBuiltins(globalVars, windowBuiltins.globalVars, "global variable");
registerConstants(windowBuiltins.constants);
// ---- draw ----
import * as draw from "./builtins/draw.ts";
registerBuiltins(functions, draw.functions, "function");
registerConstants(draw.constants);
// ---- paths ----
import * as paths from "./builtins/paths.ts";
registerBuiltins(functions, paths.functions, "function");
registerBuiltins(instVars, paths.instVars, "instance variable");
registerConstants(paths.constants);
// ---- fonts ----
import * as fonts from "./builtins/fonts.ts";
registerBuiltins(functions, fonts.functions, "function");
// ---- dialogs ----
import * as dialogs from "./builtins/dialogs.ts";
registerBuiltins(functions, dialogs.functions, "function");
registerBuiltins(globalVars, dialogs.globalVars, "global variable");
// ---- sprites ----
import * as sprites from "./builtins/sprites.ts";
registerBuiltins(functions, sprites.functions, "function");
// ---- d3d ----
import * as d3d from "./builtins/d3d.ts";
registerBuiltins(functions, d3d.functions, "function");
// ---- savegame ----
import * as savegame from "./builtins/savegame.ts";
registerBuiltins(functions, savegame.functions, "function");

// ---- process ----
import * as process from "./builtins/process.ts";
registerBuiltins(functions, process.functions, "function");

// ---- arity enforcement (OpenGMK expect_args! / GM 6/7 fixed arity) ----
import { builtinArities } from "./builtins/arities.ts";
for (const [name, expected] of Object.entries(builtinArities)) {
  const fn = functions[name];
  if (!fn) continue;
  if (typeof expected === "number") {
    functions[name] = (g, f, a) => {
      if (a.length !== expected) {
        throw new GmlError(`${name}: wrong argument count (expected: ${expected}, got: ${a.length})`);
      }
      return fn(g, f, a);
    };
  } else {
    functions[name] = (g, f, a) => {
      if (!expected.includes(a.length)) {
        throw new GmlError(`${name}: wrong argument count (expected: ${expected.join(" or ")}, got: ${a.length})`);
      }
      return fn(g, f, a);
    };
  }
}
