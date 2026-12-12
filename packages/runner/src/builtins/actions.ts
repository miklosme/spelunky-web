import type { Game } from "../game.ts";
import { type Builtin } from "../interp.ts";
import { argInt as int, argNum as num, argStr as str, GmlError, truthy, type Value } from "../values.ts";
import { moveBounce, moveContact, moveSnap } from "./collision.ts";

const DEG = Math.PI / 180;
const bool = (b: boolean): number => (b ? 1 : 0);
const wrap360 = (d: number) => ((d % 360) + 360) % 360;

const MOVE_DIRS = [225, 270, 315, 180, 0, 0, 135, 90, 45];

function compare(lhs: Value, rhs: Value, op: number): boolean {
  if (typeof lhs === "number" && typeof rhs === "number") {
    if (op === 1) return lhs < rhs;
    if (op === 2) return lhs > rhs;
    return lhs === rhs;
  }
  if (typeof lhs === "string" && typeof rhs === "string") {
    if (op === 1) return lhs < rhs;
    if (op === 2) return lhs > rhs;
    return lhs === rhs;
  }
  throw new GmlError(`action_if_variable: invalid operands ${typeof lhs} and ${typeof rhs} (${JSON.stringify(lhs)}, ${JSON.stringify(rhs)})`);
}

function roomStep(g: Game, step: number): number {
  const at = g.pack.roomOrder.indexOf(g.room.index);
  const next = at < 0 ? -1 : (g.pack.roomOrder[at + step] ?? -1);
  if (next < 0) {
    throw new GmlError(step > 0 ? "Moving to next room after the last room" : "Moving to previous room before the first room");
  }
  return next;
}

export const functions: Record<string, Builtin> = {
  action_execute_script: (g, f, a) => g.callScript(int(a, 0), f, a.slice(1)),
  action_if: (_g, _f, a) => a[0],
  action_inherited: (g, f) => g.runInherited(f.self, f.other),
  action_color: (g, _f, a) => void (g.draw.color = int(a, 0)),
  action_fullscreen: (g, f, a) => {
    const mode = int(a, 0);
    const fullscreen = mode === 2 || (mode !== 1 && !g.window.fullscreen);
    g.functions.window_set_fullscreen!(g, f, [bool(fullscreen)]);
  },

  // ---- motion actions --------------------------------------------------------------------------
  action_move: (g, f, a) => {
    const dirs = str(a, 0);
    const speed = num(a, 1);
    if (dirs.length !== 9) throw new GmlError(`Invalid argument to action_move: ${dirs}`);
    const choices: number[] = [];
    for (let i = 0; i < 9; i++) if (dirs[i] === "1") choices.push(i);
    if (choices.length === 0) return;
    const pick = choices[Math.floor(g.rng.next() * choices.length)]!;
    const spd = pick === 4 ? 0 : speed;
    const dir = MOVE_DIRS[pick]!;
    if (g.actionRelative) {
      const rad = dir * DEG;
      f.self.setHV(f.self.hspeed + Math.cos(rad) * spd, f.self.vspeed - Math.sin(rad) * spd);
    } else {
      f.self.direction = dir;
      f.self.setSpeed(spd);
    }
  },
  action_set_motion: (g, f, a) => {
    const dir = num(a, 0), spd = num(a, 1);
    if (g.actionRelative) {
      const rad = dir * DEG;
      f.self.setHV(f.self.hspeed + Math.cos(rad) * spd, f.self.vspeed - Math.sin(rad) * spd);
    } else {
      f.self.direction = dir;
      f.self.setSpeed(spd);
    }
  },
  action_set_hspeed: (g, f, a) => {
    const v = num(a, 0);
    f.self.setHspeed(g.actionRelative ? f.self.hspeed + v : v);
  },
  action_set_vspeed: (g, f, a) => {
    const v = num(a, 0);
    f.self.setVspeed(g.actionRelative ? f.self.vspeed + v : v);
  },
  action_set_gravity: (g, f, a) => {
    const dir = num(a, 0), grav = num(a, 1);
    if (g.actionRelative) {
      f.self.gravity += grav;
      // GM quirk (OpenGMK kernel.rs:2650-2651): relative adds direction to the newly updated gravity.
      f.self.gravity_direction = dir + f.self.gravity;
    } else {
      f.self.gravity_direction = dir;
      f.self.gravity = grav;
    }
  },
  action_set_friction: (g, f, a) => {
    const v = num(a, 0);
    f.self.friction = g.actionRelative ? f.self.friction + v : v;
  },
  action_move_to: (g, f, a) => {
    const x = num(a, 0), y = num(a, 1);
    f.self.x = g.actionRelative ? f.self.x + x : x;
    f.self.y = g.actionRelative ? f.self.y + y : y;
    f.self.bboxStale = true;
  },
  action_move_start: (_g, f) => {
    f.self.x = f.self.xstart;
    f.self.y = f.self.ystart;
    f.self.bboxStale = true;
  },
  action_move_point: (g, f, a) => {
    const tx = g.actionRelative ? f.self.x + num(a, 0) : num(a, 0);
    const ty = g.actionRelative ? f.self.y + num(a, 1) : num(a, 1);
    const spd = num(a, 2);
    f.self.direction = wrap360(Math.atan2(f.self.y - ty, tx - f.self.x) / DEG);
    f.self.setSpeed(spd);
  },
  action_reverse_xdir: (_g, f) => f.self.setHspeed(-f.self.hspeed),
  action_reverse_ydir: (_g, f) => f.self.setVspeed(-f.self.vspeed),
  action_move_contact: (g, f, a) => moveContact(g, f.self, num(a, 0), num(a, 1), int(a, 2) === 0),
  action_bounce: (g, f, a) => moveBounce(g, f.self, int(a, 0) === 1, int(a, 1) === 0),
  action_snap: (_g, f, a) => moveSnap(f.self, num(a, 0), num(a, 1)),
  action_wrap: (g, f, a) => {
    const kind = int(a, 0);
    const hor = kind !== 1;
    const vert = kind !== 0;
    const inst = f.self;
    const spr = g.sprites.get(inst.sprite_index);
    const w = spr ? spr.width * inst.image_xscale : 0;
    const h = spr ? spr.height * inst.image_yscale : 0;
    let moved = false;
    if (hor) {
      if (inst.hspeed > 0 && inst.x > g.room.width) {
        inst.x -= g.room.width + w;
        moved = true;
      } else if (inst.hspeed < 0 && inst.x < 0) {
        inst.x += g.room.width + w;
        moved = true;
      }
    }
    if (vert) {
      if (inst.vspeed > 0 && inst.y > g.room.height) {
        inst.y -= g.room.height + h;
        moved = true;
      } else if (inst.vspeed < 0 && inst.y < 0) {
        inst.y += g.room.height + h;
        moved = true;
      }
    }
    if (moved) inst.bboxStale = true;
  },

  // ---- instance actions ------------------------------------------------------------------------
  action_create_object: (g, f, a) => {
    const obj = int(a, 0);
    const x = g.actionRelative ? f.self.x + num(a, 1) : num(a, 1);
    const y = g.actionRelative ? f.self.y + num(a, 2) : num(a, 2);
    g.createInstance(x, y, obj);
  },
  action_create_object_motion: (g, f, a) => {
    const obj = int(a, 0);
    const x = g.actionRelative ? f.self.x + num(a, 1) : num(a, 1);
    const y = g.actionRelative ? f.self.y + num(a, 2) : num(a, 2);
    const spd = num(a, 3);
    const dir = num(a, 4);
    g.createInstance(x, y, obj, (inst) => {
      inst.direction = dir;
      inst.setSpeed(spd);
    });
  },
  action_kill_position: (g, f, a) => {
    const x = g.actionRelative ? f.self.x + num(a, 0) : num(a, 0);
    const y = g.actionRelative ? f.self.y + num(a, 1) : num(a, 1);
    for (const inst of [...g.room.all]) {
      if (inst.isActive() && g.collidePoint(inst, x, y, true)) g.destroyInstance(inst);
    }
  },
  action_set_alarm: (g, f, a) => {
    const steps = int(a, 0), alarm = int(a, 1);
    if (alarm < 0) return;
    f.self.alarm[alarm] = g.actionRelative ? (f.self.alarm[alarm] ?? -1) + steps : steps;
  },

  // ---- sound actions ---------------------------------------------------------------------------
  action_sound: (g, _f, a) => {
    const index = int(a, 0);
    if (!g.pack.sounds[index]) throw new GmlError(`Sound ${index} does not exist`);
    g.audio.play(index, truthy(a[1] ?? 0));
  },
  action_if_sound: (g, _f, a) => bool(g.audio.isPlaying(int(a, 0))),

  // ---- room & game actions ---------------------------------------------------------------------
  action_next_room: (g) => g.requestRoom(roomStep(g, 1)),
  action_previous_room: (g) => g.requestRoom(roomStep(g, -1)),
  action_current_room: (g) => g.requestRoom(g.room.index),
  action_another_room: (g, _f, a) => g.requestRoom(int(a, 0)),
  action_if_next_room: (g) => bool(g.pack.roomOrder[g.pack.roomOrder.length - 1] !== g.room.index),
  action_if_previous_room: (g) => bool(g.pack.roomOrder[0] !== g.room.index),
  action_end_game: (g) => g.requestEnd(),
  action_restart_game: (g) => g.requestRestart(),

  // ---- control / score / misc actions ----------------------------------------------------------
  action_if_variable: (_g, _f, a) => bool(compare(a[0] ?? 0, a[1] ?? 0, int(a, 2))),
  action_if_number: (g, f, a) => bool(compare(g.targets(int(a, 0), f).length, int(a, 1), int(a, 2))),
  action_if_object: (g, f, a) => {
    const obj = int(a, 0);
    const x = g.actionRelative ? f.self.x + num(a, 1) : num(a, 1);
    const y = g.actionRelative ? f.self.y + num(a, 2) : num(a, 2);
    return g.functions.place_meeting!(g, f, [x, y, obj]);
  },
  action_if_dice: (g, _f, a) => bool(g.rng.next() * num(a, 0) < 1),
  action_if_aligned: (_g, f, a) => {
    const xs = num(a, 0), ys = num(a, 1);
    return bool((xs <= 0 || f.self.x % xs === 0) && (ys <= 0 || f.self.y % ys === 0));
  },
  action_set_score: (g, _f, a) => void (g.score = g.actionRelative ? g.score + int(a, 0) : int(a, 0)),
  action_if_score: (g, _f, a) => bool(compare(g.score, num(a, 0), int(a, 1))),
  // Online high-score URLs in these games are no longer live, and opening an external URL has no game-state effect.
  action_webpage: () => {},
};
