import type { Game } from "../game.ts";
import type { Instance } from "../instance.ts";
import { ALL, NOONE, OTHER, SELF, type Builtin, type GlobalVar } from "../interp.ts";
import { argFlag as flag, argInt as int, argNum as num, gmRound, type Value } from "../values.ts";

const DEG = Math.PI / 180;
const bool = (b: boolean): number => (b ? 1 : 0);
const wrap360 = (d: number) => ((d % 360) + 360) % 360;

/** Runs `fn` with `inst` temporarily moved to `(x, y)`, restoring its original position afterwards. */
function atPosition<T>(inst: Instance, x: number, y: number, fn: () => T): T {
  const oldX = inst.x;
  const oldY = inst.y;
  inst.x = x;
  inst.y = y;
  inst.bboxStale = true;
  try {
    return fn();
  } finally {
    inst.x = oldX;
    inst.y = oldY;
    inst.bboxStale = true;
  }
}

export function moveContact(g: Game, inst: Instance, dir: number, maxdist: number, solidsOnly: boolean): void {
  const maxSteps = maxdist > 0 ? gmRound(maxdist) : 1000;
  const stepX = Math.cos(dir * DEG);
  const stepY = -Math.sin(dir * DEG);
  const hit = () => (solidsOnly ? g.checkCollisionSolid(inst) !== undefined : g.checkCollisionAny(inst) !== undefined);
  if (hit()) return;
  for (let i = 0; i < maxSteps; i++) {
    const oldX = inst.x;
    const oldY = inst.y;
    inst.x += stepX;
    inst.y += stepY;
    inst.bboxStale = true;
    if (hit()) {
      inst.x = oldX;
      inst.y = oldY;
      inst.bboxStale = true;
      return;
    }
  }
}

function moveOutside(g: Game, inst: Instance, dir: number, maxdist: number, solidsOnly: boolean): void {
  const maxSteps = maxdist > 0 ? gmRound(maxdist) : 1000;
  const stepX = Math.cos(dir * DEG);
  const stepY = -Math.sin(dir * DEG);
  const hit = () => (solidsOnly ? g.checkCollisionSolid(inst) !== undefined : g.checkCollisionAny(inst) !== undefined);
  if (!hit()) return;
  for (let i = 0; i < maxSteps; i++) {
    inst.x += stepX;
    inst.y += stepY;
    inst.bboxStale = true;
    if (!hit()) return;
  }
}

function bounceSimple(g: Game, inst: Instance, solidsOnly: boolean): void {
  const hit = () => (solidsOnly ? g.checkCollisionSolid(inst) !== undefined : g.checkCollisionAny(inst) !== undefined);
  if (hit()) {
    inst.x = inst.xprevious;
    inst.y = inst.yprevious;
    inst.bboxStale = true;
  }
  const oldX = inst.x;
  const oldY = inst.y;

  inst.x = oldX + inst.hspeed;
  inst.bboxStale = true;
  const xBounce = hit();

  inst.x = oldX;
  inst.y = oldY + inst.vspeed;
  inst.bboxStale = true;
  const yBounce = hit();

  if (xBounce) inst.setHspeed(-inst.hspeed);
  if (yBounce) inst.setVspeed(-inst.vspeed);

  if (!xBounce && !yBounce) {
    inst.x = oldX + inst.hspeed;
    inst.bboxStale = true;
    if (hit()) inst.setHV(-inst.hspeed, -inst.vspeed);
  }

  inst.x = oldX;
  inst.y = oldY;
  inst.bboxStale = true;
}

function bounceAdvanced(g: Game, inst: Instance, solidsOnly: boolean): void {
  const hit = () => (solidsOnly ? g.checkCollisionSolid(inst) !== undefined : g.checkCollisionAny(inst) !== undefined);
  let didBounce = false;
  if (hit()) {
    inst.x = inst.xprevious;
    inst.y = inst.yprevious;
    inst.bboxStale = true;
    didBounce = true;
  }
  const oldX = inst.x;
  const oldY = inst.y;
  const startAngle = gmRound(inst.direction / 10) * 10;

  const sideAngle = (step: number): number => {
    let angle = startAngle;
    for (let i = 0; i < 36; i++) {
      angle += step;
      inst.x = oldX + inst.speed * Math.cos(angle * DEG);
      inst.y = oldY - inst.speed * Math.sin(angle * DEG);
      inst.bboxStale = true;
      if (!hit()) break;
      didBounce = true;
    }
    return angle;
  };

  const cw = sideAngle(-10);
  const ccw = sideAngle(10);
  if (didBounce) inst.setDirection(wrap360(cw + ccw + 180 - startAngle));

  inst.x = oldX;
  inst.y = oldY;
  inst.bboxStale = true;
}

export function moveBounce(g: Game, inst: Instance, advanced: boolean, solidsOnly: boolean): void {
  if (advanced) bounceAdvanced(g, inst, solidsOnly);
  else bounceSimple(g, inst, solidsOnly);
}

export function moveSnap(inst: Instance, hsnap: number, vsnap: number): void {
  if (hsnap > 0) inst.x = gmRound(inst.x / hsnap) * hsnap;
  if (vsnap > 0) inst.y = gmRound(inst.y / vsnap) * vsnap;
  inst.bboxStale = true;
}

function bboxDistance(a: Instance, b: Instance): number {
  const dx = a.bboxLeft > b.bboxRight ? a.bboxLeft - b.bboxRight : b.bboxLeft > a.bboxRight ? b.bboxLeft - a.bboxRight : 0;
  const dy = a.bboxTop > b.bboxBottom ? a.bboxTop - b.bboxBottom : b.bboxTop > a.bboxBottom ? b.bboxTop - a.bboxBottom : 0;
  return dx === 0 ? dy : dy === 0 ? dx : Math.hypot(dx, dy);
}

function isOutsideRegion(g: Game, inst: Instance, left: number, top: number, width: number, height: number): boolean {
  if (g.hasMaskSprite(inst)) {
    g.refreshBbox(inst);
    return left > inst.bboxRight || top > inst.bboxBottom || left + width < inst.bboxLeft || top + height < inst.bboxTop;
  }
  return inst.x < left || inst.x > left + width || inst.y < top || inst.y > top + height;
}

function nearestOrFurthest(g: Game, x: number, y: number, obj: number, furthest: boolean): number {
  let list: Instance[] | undefined;
  if (obj === ALL) list = g.room.all;
  else if (obj >= 0 && obj < 100000) list = g.room.byFamily.get(obj);
  else return NOONE;
  if (!list) return NOONE;

  let best: Instance | undefined;
  let bestDist = furthest ? 0 : 10000000000;
  for (const inst of list) {
    if (!inst.isActive()) continue;
    const dx = inst.x - x;
    const dy = inst.y - y;
    const dist = dx * dx + dy * dy;
    if (furthest ? best === undefined || dist > bestDist : dist < bestDist) {
      bestDist = dist;
      best = inst;
    }
  }
  return best ? best.id : NOONE;
}

export const functions: Record<string, Builtin> = {
  // ---- place & position queries ----------------------------------------------------------------
  place_free: (g, f, a) => bool(atPosition(f.self, num(a, 0), num(a, 1), () => g.checkCollisionSolid(f.self) === undefined)),
  place_empty: (g, f, a) => bool(atPosition(f.self, num(a, 0), num(a, 1), () => g.checkCollisionAny(f.self) === undefined)),
  place_meeting: (g, f, a) => {
    const obj = int(a, 2);
    return bool(
      atPosition(f.self, num(a, 0), num(a, 1), () => {
        if (obj === SELF) return false;
        if (obj === OTHER) return f.other.isActive() && g.overlaps(f.self, f.other);
        return g.findInstanceWith(obj, (inst) => g.overlaps(f.self, inst)) !== undefined;
      }),
    );
  },
  position_empty: (g, _f, a) => {
    const x = num(a, 0), y = num(a, 1);
    return bool(g.findInstanceWith(ALL, (inst) => g.collidePoint(inst, x, y, true)) === undefined);
  },
  position_meeting: (g, f, a) => {
    const x = num(a, 0), y = num(a, 1), obj = int(a, 2);
    if (obj === SELF) return bool(g.collidePoint(f.self, x, y, true));
    if (obj === OTHER) return bool(f.other.isActive() && g.collidePoint(f.other, x, y, true));
    return bool(g.findInstanceWith(obj, (inst) => g.collidePoint(inst, x, y, true)) !== undefined);
  },
  position_destroy: (g, _f, a) => {
    const x = num(a, 0), y = num(a, 1);
    for (const inst of [...g.room.all]) {
      if (inst.isActive() && g.collidePoint(inst, x, y, true)) g.destroyInstance(inst);
    }
  },

  // ---- movement helpers ------------------------------------------------------------------------
  move_contact: (g, f, a) => moveContact(g, f.self, num(a, 0), -1, false),
  move_contact_solid: (g, f, a) => moveContact(g, f.self, num(a, 0), num(a, 1), true),
  move_contact_all: (g, f, a) => moveContact(g, f.self, num(a, 0), num(a, 1), false),
  move_outside_solid: (g, f, a) => moveOutside(g, f.self, num(a, 0), num(a, 1), true),
  move_outside_all: (g, f, a) => moveOutside(g, f.self, num(a, 0), num(a, 1), false),
  move_bounce_solid: (g, f, a) => moveBounce(g, f.self, int(a, 0) === 1, true),
  move_bounce_all: (g, f, a) => moveBounce(g, f.self, int(a, 0) === 1, false),
  move_snap: (_g, f, a) => moveSnap(f.self, num(a, 0), num(a, 1)),
  place_snapped: (_g, f, a) => {
    const hsnap = num(a, 0), vsnap = num(a, 1);
    return bool(
      (hsnap <= 0 || Math.abs(f.self.x - gmRound(f.self.x / hsnap) * hsnap) < 0.001) &&
        (vsnap <= 0 || Math.abs(f.self.y - gmRound(f.self.y / vsnap) * vsnap) < 0.001),
    );
  },
  move_towards_point: (_g, f, a) => {
    const x = num(a, 0), y = num(a, 1), spd = num(a, 2);
    f.self.direction = wrap360(Math.atan2(f.self.y - y, x - f.self.x) / DEG);
    f.self.setSpeed(spd);
  },
  move_wrap: (g, f, a) => {
    const hor = flag(a, 0), vert = flag(a, 1), margin = num(a, 2);
    const inst = f.self;
    let moved = false;
    if (hor) {
      const x = inst.x;
      if (x < -margin) {
        inst.x = g.room.width + x + 2 * margin;
        moved = true;
      } else if (x > g.room.width + margin) {
        inst.x = x - g.room.width - 2 * margin;
        moved = true;
      }
    }
    if (vert) {
      const y = inst.y;
      if (y < -margin) {
        inst.y = g.room.height + y + 2 * margin;
        moved = true;
      } else if (y > g.room.height + margin) {
        inst.y = y - g.room.height - 2 * margin;
        moved = true;
      }
    }
    if (moved) inst.bboxStale = true;
  },
  move_random: (g, f, a) => {
    const hsnap = int(a, 0), vsnap = int(a, 1);
    const inst = f.self;
    let left = 0, right = g.room.width, top = 0, bottom = g.room.height;
    if (g.hasMaskSprite(inst)) {
      g.refreshBbox(inst);
      left = gmRound(inst.x - inst.bboxLeft);
      right = gmRound(inst.x + right - inst.bboxRight);
      top = gmRound(inst.y - inst.bboxTop);
      bottom = gmRound(inst.y + bottom - inst.bboxBottom);
    }
    let rx = inst.x, ry = inst.y;
    const xSpan = Math.max(1, right - left);
    const ySpan = Math.max(1, bottom - top);
    for (let k = 0; k < 100; k++) {
      rx = Math.floor(g.rng.next() * xSpan) + left;
      if (hsnap > 0) rx = Math.floor(rx / hsnap) * hsnap;
      ry = Math.floor(g.rng.next() * ySpan) + top;
      if (vsnap > 0) ry = Math.floor(ry / vsnap) * vsnap;
      const free = atPosition(inst, rx, ry, () => g.checkCollisionSolid(inst) === undefined);
      if (free) break;
    }
    inst.x = rx;
    inst.y = ry;
    inst.bboxStale = true;
  },

  // ---- instance & distance queries -------------------------------------------------------------
  instance_nearest: (g, _f, a) => nearestOrFurthest(g, num(a, 0), num(a, 1), int(a, 2), false),
  instance_furthest: (g, _f, a) => nearestOrFurthest(g, num(a, 0), num(a, 1), int(a, 2), true),
  instance_place: (g, f, a) => {
    const obj = int(a, 2);
    const found = atPosition(f.self, num(a, 0), num(a, 1), () => {
      if (obj === OTHER) return f.other !== f.self && f.other.isActive() && g.overlaps(f.self, f.other) ? f.other : undefined;
      return g.findInstanceWith(obj, (inst) => inst !== f.self && g.overlaps(f.self, inst));
    });
    return found ? found.id : NOONE;
  },
  instance_position: (g, _f, a) => {
    const x = num(a, 0), y = num(a, 1), obj = int(a, 2);
    const found = g.findInstanceWith(obj, (inst) => g.collidePoint(inst, x, y, true));
    return found ? found.id : NOONE;
  },
  distance_to_point: (g, f, a) => {
    const x = num(a, 0), y = num(a, 1);
    const inst = f.self;
    g.refreshBbox(inst);
    const dx = x < inst.bboxLeft ? x - inst.bboxLeft : x > inst.bboxRight ? x - inst.bboxRight : 0;
    const dy = y < inst.bboxTop ? y - inst.bboxTop : y > inst.bboxBottom ? y - inst.bboxBottom : 0;
    return Math.hypot(dx, dy);
  },
  distance_to_object: (g, f, a) => {
    const obj = int(a, 0);
    const self = f.self;
    g.refreshBbox(self);
    if (obj === OTHER) {
      if (f.other === self || !f.other.isActive()) return 1000000;
      g.refreshBbox(f.other);
      return bboxDistance(self, f.other);
    }
    if (obj >= 100000) {
      const target = g.room.byId.get(obj);
      if (!target || target === self || !target.isActive()) return 1000000;
      g.refreshBbox(target);
      return bboxDistance(self, target);
    }
    const list = obj === ALL ? g.room.all : obj >= 0 ? g.room.byFamily.get(obj) : undefined;
    if (!list) return 1000000;
    let closest = 1000000;
    for (const target of list) {
      if (target === self || !target.isActive()) continue;
      g.refreshBbox(target);
      const d = bboxDistance(self, target);
      if (d < closest) closest = d;
    }
    return closest;
  },

  // ---- shape collision queries -----------------------------------------------------------------
  collision_point: (g, f, a) => {
    const x = num(a, 0), y = num(a, 1), obj = int(a, 2), prec = flag(a, 3), notme = flag(a, 4);
    const found = g.findInstanceWith(obj, (inst) => (!notme || inst !== f.self) && g.collidePoint(inst, x, y, prec));
    return found ? found.id : NOONE;
  },
  collision_rectangle: (g, f, a) => {
    const x1 = int(a, 0), y1 = int(a, 1), x2 = int(a, 2), y2 = int(a, 3);
    const obj = int(a, 4), prec = flag(a, 5), notme = flag(a, 6);
    const found = g.findInstanceWith(obj, (inst) => (!notme || inst !== f.self) && g.collideRectangle(inst, x1, y1, x2, y2, prec));
    return found ? found.id : NOONE;
  },
  collision_circle: (g, f, a) => {
    const x = num(a, 0), y = num(a, 1), r = num(a, 2);
    const obj = int(a, 3), prec = flag(a, 4), notme = flag(a, 5);
    const found = g.findInstanceWith(
      obj,
      (inst) => (!notme || inst !== f.self) && g.collideEllipse(inst, x - r, y - r, x + r, y + r, prec),
    );
    return found ? found.id : NOONE;
  },
  collision_ellipse: (g, f, a) => {
    const x1 = num(a, 0), y1 = num(a, 1), x2 = num(a, 2), y2 = num(a, 3);
    const obj = int(a, 4), prec = flag(a, 5), notme = flag(a, 6);
    const found = g.findInstanceWith(obj, (inst) => (!notme || inst !== f.self) && g.collideEllipse(inst, x1, y1, x2, y2, prec));
    return found ? found.id : NOONE;
  },
  collision_line: (g, f, a) => {
    const x1 = num(a, 0), y1 = num(a, 1), x2 = num(a, 2), y2 = num(a, 3);
    const obj = int(a, 4), prec = flag(a, 5), notme = flag(a, 6);
    const found = g.findInstanceWith(obj, (inst) => (!notme || inst !== f.self) && g.collideLine(inst, x1, y1, x2, y2, prec));
    return found ? found.id : NOONE;
  },

  // ---- instance activation / deactivation ------------------------------------------------------
  instance_deactivate_all: (g, f, a) => {
    const notme = flag(a, 0);
    for (const inst of g.room.all) {
      if (inst.exists && (!notme || inst !== f.self)) inst.active = false;
    }
  },
  instance_deactivate_object: (g, f, a) => {
    const obj = int(a, 0);
    if (obj === SELF) {
      f.self.active = false;
    } else if (obj === OTHER) {
      f.other.active = false;
    } else if (obj === ALL) {
      for (const inst of g.room.all) if (inst.exists) inst.active = false;
    } else if (obj >= 0 && obj < 100000) {
      for (const inst of g.room.byFamily.get(obj) ?? []) if (inst.exists) inst.active = false;
    } else if (obj >= 100000) {
      const inst = g.room.byId.get(obj);
      if (inst && inst.exists) inst.active = false;
    }
  },
  instance_deactivate_region: (g, f, a) => {
    const left = num(a, 0), top = num(a, 1), width = num(a, 2), height = num(a, 3);
    const inside = flag(a, 4), notme = flag(a, 5);
    for (const inst of g.room.all) {
      if (!inst.isActive()) continue;
      if (notme && inst === f.self) continue;
      if (isOutsideRegion(g, inst, left, top, width, height) !== inside) inst.active = false;
    }
  },
  instance_activate_all: (g) => {
    for (const inst of g.room.all) if (inst.exists) inst.active = true;
  },
  instance_activate_object: (g, f, a) => {
    const obj = int(a, 0);
    if (obj === SELF) {
      if (f.self.exists) f.self.active = true;
    } else if (obj === OTHER) {
      if (f.other.exists) f.other.active = true;
    } else if (obj === ALL) {
      for (const inst of g.room.all) if (inst.exists) inst.active = true;
    } else if (obj >= 0 && obj < 100000) {
      for (const inst of g.room.byFamily.get(obj) ?? []) if (inst.exists) inst.active = true;
    } else if (obj >= 100000) {
      const inst = g.room.byId.get(obj);
      if (inst && inst.exists) inst.active = true;
    }
  },
  instance_activate_region: (g, _f, a) => {
    const left = num(a, 0), top = num(a, 1), width = num(a, 2), height = num(a, 3);
    const inside = flag(a, 4);
    for (const inst of g.room.all) {
      if (!inst.exists || inst.active) continue;
      if (isOutsideRegion(g, inst, left, top, width, height) !== inside) inst.active = true;
    }
  },
};

export const globalVars: Record<string, GlobalVar> = {
  instance_count: { get: (g) => g.room.all.filter((i) => i.isActive()).length },
};
