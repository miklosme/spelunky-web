import type { Builtin, InstVar } from "../interp.ts";
import { setterInt, setterReal } from "../setters.ts";
import { argInt as int, argNum as num, argStr as str, toInt, toNumber, truthy, type Value } from "../values.ts";

const bool = (b: boolean): number => (b ? 1 : 0);

const DEG = Math.PI / 180;

export const constants: [string, Value][] = [
  ["path_action_stop", 0],
  ["path_action_restart", 1],
  ["path_action_continue", 2],
  ["path_action_reverse", 3],
];

export const instVars: Record<string, InstVar> = {
  // `path_index` is read-only in Game Maker; change it via `path_start` / `path_end`.
  path_index: { get: (i) => i.path_index },
  path_position: {
    get: (i) => i.path_position,
    set: (i, v) => {
      i.path_position = Math.max(0, Math.min(1, setterReal(v)));
    },
  },
  path_positionprevious: {
    get: (i) => i.path_positionprevious,
    set: (i, v) => {
      i.path_positionprevious = setterReal(v);
    },
  },
  path_speed: {
    get: (i) => i.path_speed,
    set: (i, v) => {
      i.path_speed = setterReal(v);
    },
  },
  path_scale: {
    get: (i) => i.path_scale,
    set: (i, v) => {
      i.path_scale = setterReal(v);
    },
  },
  path_orientation: {
    get: (i) => i.path_orientation,
    set: (i, v) => {
      i.path_orientation = setterReal(v);
    },
  },
  path_endaction: {
    get: (i) => i.path_endaction,
    set: (i, v) => {
      i.path_endaction = setterInt(v);
    },
  },
  timeline_index: {
    get: (i) => i.timeline_index,
    set: (i, v) => {
      i.timeline_index = setterInt(v);
    },
  },
  timeline_position: {
    get: (i) => i.timeline_position,
    set: (i, v) => {
      i.timeline_position = setterReal(v);
    },
  },
  timeline_speed: {
    get: (i) => i.timeline_speed,
    set: (i, v) => {
      i.timeline_speed = setterReal(v);
    },
  },
};

export const functions: Record<string, Builtin> = {
  // ---- path movement ---------------------------------------------------------------------------
  path_start: (g, f, a) => {
    g.paths.start(f.self, int(a, 0), num(a, 1), int(a, 2), truthy(a[3] ?? 0));
  },
  path_end: (g, f) => {
    g.paths.end(f.self);
  },

  // ---- path queries ----------------------------------------------------------------------------
  path_exists: (g, _f, a) => bool(g.paths.get(int(a, 0)) !== null),
  path_get_name: (g, _f, a) => g.paths.get(int(a, 0))?.name ?? "<undefined>",
  path_get_length: (g, _f, a) => g.paths.get(int(a, 0))?.length ?? -1,
  path_get_kind: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    return p ? bool(p.curve) : -1;
  },
  path_get_closed: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    return p ? bool(p.closed) : -1;
  },
  path_get_precision: (g, _f, a) => g.paths.get(int(a, 0))?.precision ?? -1,
  path_get_number: (g, _f, a) => g.paths.get(int(a, 0))?.points.length ?? -1,
  path_get_point_x: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (!p) return -1;
    const n = int(a, 1);
    return n >= 0 && n < p.points.length ? p.points[n]!.x : 0;
  },
  path_get_point_y: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (!p) return -1;
    const n = int(a, 1);
    return n >= 0 && n < p.points.length ? p.points[n]!.y : 0;
  },
  path_get_point_speed: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (!p) return -1;
    const n = int(a, 1);
    return n >= 0 && n < p.points.length ? p.points[n]!.speed : 1;
  },
  path_get_x: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    return p ? p.getPoint(num(a, 1)).x : -1;
  },
  path_get_y: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    return p ? p.getPoint(num(a, 1)).y : -1;
  },
  path_get_speed: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    return p ? p.getPoint(num(a, 1)).speed : -1;
  },

  // ---- path mutation ---------------------------------------------------------------------------
  path_set_kind: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (p) {
      p.curve = int(a, 1) === 1;
      p.update();
    }
  },
  path_set_closed: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (p) {
      p.closed = int(a, 1) !== 0;
      p.update();
    }
  },
  path_set_precision: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (p) {
      p.precision = Math.max(0, Math.min(8, int(a, 1)));
      p.update();
    }
  },
  path_add: (g) => g.paths.add(),
  path_duplicate: (g, _f, a) => g.paths.duplicate(int(a, 0)),
  path_assign: (g, _f, a) => {
    g.paths.assign(int(a, 0), int(a, 1));
  },
  path_append: (g, _f, a) => {
    g.paths.append(int(a, 0), int(a, 1));
  },
  path_delete: (g, _f, a) => {
    g.paths.delete(int(a, 0));
  },
  path_add_point: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (p) {
      p.points.push({ x: num(a, 1), y: num(a, 2), speed: num(a, 3) });
      p.update();
    }
  },
  path_insert_point: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (p) {
      const n = Math.max(0, Math.min(p.points.length, int(a, 1)));
      p.points.splice(n, 0, { x: num(a, 2), y: num(a, 3), speed: num(a, 4) });
      p.update();
    }
  },
  path_change_point: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    const n = int(a, 1);
    if (p && n >= 0 && n < p.points.length) {
      p.points[n] = { x: num(a, 2), y: num(a, 3), speed: num(a, 4) };
      p.update();
    }
  },
  path_delete_point: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    const n = int(a, 1);
    if (p && n >= 0 && n < p.points.length) {
      p.points.splice(n, 1);
      p.update();
    }
  },
  path_clear_points: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (p) {
      p.points = [];
      p.update();
    }
  },
  path_reverse: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (p) {
      p.points.reverse();
      p.update();
    }
  },
  path_mirror: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (p) {
      const [cx] = p.center();
      for (const pt of p.points) pt.x = cx - (pt.x - cx);
      p.update();
    }
  },
  path_flip: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (p) {
      const [, cy] = p.center();
      for (const pt of p.points) pt.y = cy - (pt.y - cy);
      p.update();
    }
  },
  path_rotate: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (p) {
      const rad = num(a, 1) * DEG;
      const sin = -Math.sin(rad);
      const cos = Math.cos(rad);
      const [cx, cy] = p.center();
      for (const pt of p.points) {
        const dx = pt.x - cx;
        const dy = pt.y - cy;
        pt.x = cx + dx * cos - dy * sin;
        pt.y = cy + dx * sin + dy * cos;
      }
      p.update();
    }
  },
  path_scale: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (p) {
      const xs = num(a, 1);
      const ys = num(a, 2);
      const [cx, cy] = p.center();
      for (const pt of p.points) {
        pt.x = cx + xs * (pt.x - cx);
        pt.y = cy + ys * (pt.y - cy);
      }
      p.update();
    }
  },
  path_shift: (g, _f, a) => {
    const p = g.paths.get(int(a, 0));
    if (p) {
      const dx = num(a, 1);
      const dy = num(a, 2);
      for (const pt of p.points) {
        pt.x += dx;
        pt.y += dy;
      }
      p.update();
    }
  },

  // ---- timelines -------------------------------------------------------------------------------
  timeline_exists: (g, _f, a) => bool(g.timelines.get(int(a, 0)) !== null),
  timeline_get_name: (g, _f, a) => g.timelines.get(int(a, 0))?.name ?? "<undefined>",
  timeline_add: (g) => g.timelines.add(),
  timeline_delete: (g, _f, a) => {
    g.timelines.delete(int(a, 0));
  },
  timeline_clear: (g, _f, a) => {
    g.timelines.clear(int(a, 0));
  },
  timeline_moment_clear: (g, _f, a) => {
    g.timelines.momentClear(int(a, 0), int(a, 1));
  },
  timeline_moment_add: (g, _f, a) => {
    g.timelines.momentAdd(int(a, 0), int(a, 1), str(a, 2));
  },
};
