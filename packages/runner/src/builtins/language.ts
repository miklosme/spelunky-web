import { DS_TYPE, dsCmp, dsEq } from "../ds.ts";
import type { Builtin, GlobalVar } from "../interp.ts";
import { argInt as int, argNum as num, argStr as str, coerceNum, GmlError, gmString, truthy, type Slot, type Value } from "../values.ts";

const bool = (b: boolean): number => (b ? 1 : 0);

const MAX_ARRAY = 32000;

function readSlotSafe(vars: Record<string, Slot>, name: string, idx: number): Value {
  if (idx < 0) return 0;
  const s = vars[name];
  if (s === undefined) return 0;
  if (typeof s !== "object") return idx === 0 ? s : 0;
  return s[idx] ?? 0;
}

function writeSlotSafe(vars: Record<string, Slot>, name: string, idx: number, v: Value): void {
  if (idx < -1) return;
  const s = vars[name];
  if (idx < 0) {
    if (typeof s === "object") s[0] = v;
    else vars[name] = v;
  } else if (typeof s === "object") {
    s[idx] = v;
  } else {
    const arr: Value[] = s === undefined ? [] : [s];
    arr[idx] = v;
    vars[name] = arr;
  }
}

function array2Index(i1: number, i2: number): number {
  if (i1 < 0 || i1 >= MAX_ARRAY || i2 < 0 || i2 >= MAX_ARRAY) return -2;
  return i1 * MAX_ARRAY + i2;
}

export const functions: Record<string, Builtin> = {
  // ---- variable reflection ---------------------------------------------------------------------
  variable_global_exists: (g, _f, a) => bool(str(a, 0) in g.globals),
  variable_global_get: (g, _f, a) => readSlotSafe(g.globals, str(a, 0), 0),
  variable_global_array_get: (g, _f, a) => readSlotSafe(g.globals, str(a, 0), int(a, 1)),
  variable_global_array2_get: (g, _f, a) => readSlotSafe(g.globals, str(a, 0), array2Index(int(a, 1), int(a, 2))),
  variable_global_set: (g, _f, a) => writeSlotSafe(g.globals, str(a, 0), -1, a[1] ?? 0),
  variable_global_array_set: (g, _f, a) => {
    const idx = int(a, 1);
    if (idx >= 0) writeSlotSafe(g.globals, str(a, 0), idx, a[2] ?? 0);
  },
  variable_global_array2_set: (g, _f, a) => {
    const idx = array2Index(int(a, 1), int(a, 2));
    if (idx >= 0) writeSlotSafe(g.globals, str(a, 0), idx, a[3] ?? 0);
  },

  variable_local_exists: (g, f, a) => {
    const name = str(a, 0);
    return bool(name in g.instVars || name in f.self.vars);
  },
  variable_local_get: (g, f, a) => {
    const name = str(a, 0);
    const iv = g.instVars[name];
    return iv ? iv.get(f.self, g, -1) : readSlotSafe(f.self.vars, name, 0);
  },
  variable_local_array_get: (g, f, a) => {
    const name = str(a, 0);
    const idx = int(a, 1);
    const iv = g.instVars[name];
    return iv ? iv.get(f.self, g, idx) : readSlotSafe(f.self.vars, name, idx);
  },
  variable_local_array2_get: (g, f, a) => {
    const name = str(a, 0);
    const idx = array2Index(int(a, 1), int(a, 2));
    const iv = g.instVars[name];
    return iv ? iv.get(f.self, g, idx) : readSlotSafe(f.self.vars, name, idx);
  },
  variable_local_set: (g, f, a) => {
    const name = str(a, 0);
    const v = a[1] ?? 0;
    const iv = g.instVars[name];
    if (iv) iv.set?.(f.self, v, g, -1);
    else writeSlotSafe(f.self.vars, name, -1, v);
  },
  variable_local_array_set: (g, f, a) => {
    const name = str(a, 0);
    const idx = int(a, 1);
    const v = a[2] ?? 0;
    const iv = g.instVars[name];
    if (iv) iv.set?.(f.self, v, g, idx);
    else if (idx >= 0) writeSlotSafe(f.self.vars, name, idx, v);
  },
  variable_local_array2_set: (g, f, a) => {
    const name = str(a, 0);
    const idx = array2Index(int(a, 1), int(a, 2));
    const v = a[3] ?? 0;
    const iv = g.instVars[name];
    if (iv) iv.set?.(f.self, v, g, idx);
    else if (idx >= 0) writeSlotSafe(f.self.vars, name, idx, v);
  },

  // ---- dynamic code execution ------------------------------------------------------------------
  execute_string: (g, f, a) => {
    const src = a[0];
    if (typeof src !== "string") return 0;
    const code = g.interp.compile(src, "execute_string");
    return g.interp.run(code, f.self, f.other, a.slice(1));
  },

  // ---- random ----------------------------------------------------------------------------------
  randomize: (g) => g.rng.randomize(),
  random_set_seed: (g, _f, a) => g.rng.seed(int(a, 0)),
  random_get_seed: (g) => g.rng.getSeed(),
  random_range: (g, _f, a) => {
    const lo = num(a, 0);
    const hi = num(a, 1);
    return Math.min(lo, hi) + g.rng.next() * Math.abs(hi - lo);
  },
  irandom: (g, _f, a) => {
    const bound = Math.trunc(num(a, 0));
    if (bound >= 0) return Math.floor(g.rng.next() * (bound + 1));
    return -Math.floor(g.rng.next() * (-bound + 1));
  },
  irandom_range: (g, _f, a) => {
    const x1 = Math.trunc(num(a, 0));
    const x2 = Math.trunc(num(a, 1));
    const lo = Math.min(x1, x2);
    const hi = Math.max(x1, x2);
    return lo + Math.floor(g.rng.next() * (hi - lo + 1));
  },

  // ---- data structures -------------------------------------------------------------------------
  ds_exists: (g, _f, a) => bool(g.ds.exists(int(a, 0), int(a, 1))),
  ds_set_precision: (g, _f, a) => void (g.ds.precision = num(a, 0)),
  ds_list_create: (g) => g.ds.createList(),
  ds_list_destroy: (g, _f, a) => g.ds.destroyList(int(a, 0)),
  ds_list_clear: (g, _f, a) => void (g.ds.getList(int(a, 0), "ds_list_clear").length = 0),
  ds_list_copy: (g, _f, a) => {
    const dst = g.ds.getList(int(a, 0), "ds_list_copy");
    const src = g.ds.getList(int(a, 1), "ds_list_copy");
    dst.length = 0;
    dst.push(...src);
  },
  ds_list_size: (g, _f, a) => g.ds.getList(int(a, 0), "ds_list_size").length,
  ds_list_empty: (g, _f, a) => bool(g.ds.getList(int(a, 0), "ds_list_empty").length === 0),
  ds_list_add: (g, _f, a) => {
    const list = g.ds.getList(int(a, 0), "ds_list_add");
    for (let i = 1; i < a.length; i++) list.push(a[i]!);
  },
  ds_list_insert: (g, _f, a) => {
    const list = g.ds.getList(int(a, 0), "ds_list_insert");
    const pos = int(a, 1);
    if (pos >= 0 && pos <= list.length) list.splice(pos, 0, a[2] ?? 0);
  },
  ds_list_replace: (g, _f, a) => {
    const list = g.ds.getList(int(a, 0), "ds_list_replace");
    const pos = int(a, 1);
    if (pos >= 0 && pos < list.length) list[pos] = a[2] ?? 0;
  },
  ds_list_delete: (g, _f, a) => {
    const list = g.ds.getList(int(a, 0), "ds_list_delete");
    const pos = int(a, 1);
    if (pos >= 0 && pos < list.length) list.splice(pos, 1);
  },
  ds_list_find_index: (g, _f, a) => {
    const list = g.ds.getList(int(a, 0), "ds_list_find_index");
    const val = a[1] ?? 0;
    return list.findIndex((x) => dsEq(x, val, g.ds.precision));
  },
  ds_list_find_value: (g, _f, a) => {
    const list = g.ds.getList(int(a, 0), "ds_list_find_value");
    const pos = int(a, 1);
    return pos >= 0 && pos < list.length ? list[pos]! : 0;
  },
  ds_list_sort: (g, _f, a) => {
    const list = g.ds.getList(int(a, 0), "ds_list_sort");
    const asc = truthy(a[1] ?? 0);
    const prec = g.ds.precision;
    list.sort((x, y) => (asc ? dsCmp(x, y, prec) : dsCmp(y, x, prec)));
  },
  ds_list_shuffle: (g, _f, a) => {
    const list = g.ds.getList(int(a, 0), "ds_list_shuffle");
    for (let i = 1; i < list.length; i++) {
      const id1 = Math.floor(g.rng.next() * list.length);
      const id2 = Math.floor(g.rng.next() * list.length);
      const tmp = list[id1]!;
      list[id1] = list[id2]!;
      list[id2] = tmp;
    }
  },

  // ---- room resources --------------------------------------------------------------------------
  room_exists: (g, _f, a) => bool(!!g.rooms.get(int(a, 0))),
  room_get_name: (g, _f, a) => g.rooms.get(int(a, 0))?.name ?? "<undefined>",
  room_set_width: (g, _f, a) => {
    const r = g.rooms.get(int(a, 0));
    if (r) r.width = int(a, 1);
  },
  room_set_height: (g, _f, a) => {
    const r = g.rooms.get(int(a, 0));
    if (r) r.height = int(a, 1);
  },
  room_set_caption: (g, _f, a) => {
    const r = g.rooms.get(int(a, 0));
    if (r) r.caption = str(a, 1);
  },
  room_set_persistent: (g, _f, a) => {
    const r = g.rooms.get(int(a, 0));
    if (r) r.persistent = truthy(a[1] ?? 0);
  },
  room_set_code: (g, _f, a) => {
    const r = g.rooms.get(int(a, 0));
    if (r) r.creationCode = str(a, 1);
  },
  room_set_background_color: (g, _f, a) => {
    const r = g.rooms.get(int(a, 0));
    if (r) {
      r.bgColor = int(a, 1);
      r.drawBgColor = truthy(a[2] ?? 0);
    }
  },
  room_set_view_enabled: (g, _f, a) => {
    const r = g.rooms.get(int(a, 0));
    if (r) r.enableViews = truthy(a[1] ?? 0);
  },
  room_set_view: (g, _f, a) => {
    const r = g.rooms.get(int(a, 0));
    const vind = int(a, 1);
    if (!r || vind < 0 || vind >= 8) return;
    while (r.views.length <= vind) {
      r.views.push({
        visible: false, x: 0, y: 0, w: 640, h: 480, portX: 0, portY: 0, portW: 640, portH: 480,
        hborder: 32, vborder: 32, hspeed: -1, vspeed: -1, follow: -1,
      });
    }
    r.views[vind] = {
      visible: truthy(a[2] ?? 0),
      x: int(a, 3),
      y: int(a, 4),
      w: int(a, 5),
      h: int(a, 6),
      portX: int(a, 7),
      portY: int(a, 8),
      portW: int(a, 9),
      portH: int(a, 10),
      hborder: int(a, 11),
      vborder: int(a, 12),
      hspeed: int(a, 13),
      vspeed: int(a, 14),
      follow: int(a, 15),
    };
  },
  room_add: (g) => g.rooms.add(),
  room_duplicate: (g, _f, a) => g.rooms.duplicate(int(a, 0)),
  room_assign: (g, _f, a) => g.rooms.assign(int(a, 0), int(a, 1)),
  room_instance_add: (g, _f, a) => {
    const r = g.rooms.get(int(a, 0));
    if (!r) return -1;
    const id = 100001 + r.instances.length;
    r.instances.push({ id, x: num(a, 1), y: num(a, 2), object: int(a, 3), creationCode: "" });
    return id;
  },
  room_instance_clear: (g, _f, a) => {
    const r = g.rooms.get(int(a, 0));
    if (r) r.instances.length = 0;
  },

  // ---- object resources ------------------------------------------------------------------------
  object_exists: (g, _f, a) => bool(!!g.objects[int(a, 0)]),
  object_get_name: (g, _f, a) => g.objects[int(a, 0)]?.name ?? "<undefined>",
  object_get_sprite: (g, _f, a) => g.objects[int(a, 0)]?.sprite ?? -1,
  object_get_solid: (g, _f, a) => bool(!!g.objects[int(a, 0)]?.solid),
  object_get_visible: (g, _f, a) => bool(!!g.objects[int(a, 0)]?.visible),
  object_get_depth: (g, _f, a) => g.objects[int(a, 0)]?.depth ?? 0,
  object_get_persistent: (g, _f, a) => bool(!!g.objects[int(a, 0)]?.persistent),
  object_get_mask: (g, _f, a) => g.objects[int(a, 0)]?.mask ?? -1,
  object_get_parent: (g, _f, a) => g.objects[int(a, 0)]?.parent ?? -100,
  object_is_ancestor: (g, _f, a) => {
    const child = int(a, 0);
    const anc = int(a, 1);
    if (!g.objects[child]) return -1;
    let cur = g.objects[child]!.parent;
    while (cur >= 0) {
      if (cur === anc) return 1;
      cur = g.objects[cur]?.parent ?? -1;
    }
    return 0;
  },
  object_set_sprite: (g, _f, a) => {
    const o = g.objects[int(a, 0)];
    if (o) o.sprite = int(a, 1);
  },
  object_set_solid: (g, _f, a) => {
    const o = g.objects[int(a, 0)];
    if (o) o.solid = truthy(a[1] ?? 0);
  },
  object_set_visible: (g, _f, a) => {
    const o = g.objects[int(a, 0)];
    if (o) o.visible = truthy(a[1] ?? 0);
  },
  object_set_depth: (g, _f, a) => {
    const o = g.objects[int(a, 0)];
    if (o) o.depth = int(a, 1);
  },
  object_set_persistent: (g, _f, a) => {
    const o = g.objects[int(a, 0)];
    if (o) o.persistent = truthy(a[1] ?? 0);
  },
  object_set_mask: (g, _f, a) => {
    const o = g.objects[int(a, 0)];
    if (o) o.mask = int(a, 1);
  },
  object_set_parent: (g, _f, a) => {
    const o = g.objects[int(a, 0)];
    if (o) {
      const p = int(a, 1);
      o.parent = p < 0 ? -1 : p;
      g.rebuildObjects();
    }
  },
  object_add: (g) => g.addObject(),
  object_delete: (g, _f, a) => g.deleteObject(int(a, 0)),
  object_event_add: (g, _f, a) => g.addObjectEvent(int(a, 0), int(a, 1), int(a, 2), str(a, 3)),
  object_event_clear: (g, _f, a) => g.clearObjectEvent(int(a, 0), int(a, 1), int(a, 2)),

  // ---- scripts, events, instances --------------------------------------------------------------
  script_exists: (g, _f, a) => bool(!!g.pack.scripts[int(a, 0)]),
  script_get_name: (g, _f, a) => g.pack.scripts[int(a, 0)]?.name ?? "<undefined>",
  script_get_text: (g, _f, a) => g.pack.scripts[int(a, 0)]?.code ?? "",
  script_execute: (g, f, a) => g.callScript(int(a, 0), f, a.slice(1)),
  event_perform_object: (g, f, a) => g.runEventOfObject(f.self, int(a, 0), int(a, 1), int(a, 2), f.other),
  instance_change: (g, f, a) => g.changeInstance(f.self, int(a, 0), truthy(a[1] ?? 0)),
  instance_copy: (g, f, a) => g.copyInstance(f.self, truthy(a[0] ?? 0)).id,

  // ---- string, filename, maths, misc -----------------------------------------------------------
  string_format: (_g, _f, a) => {
    if (typeof a[0] === "string") return a[0];
    const val = num(a, 0);
    const tot = Math.max(0, int(a, 1));
    const dec = Math.max(0, int(a, 2));
    const neg = val < 0;
    const absStr = Math.abs(val).toFixed(dec);
    const dot = absStr.indexOf(".");
    const intPart = (neg ? "-" : "") + (dot < 0 ? absStr : absStr.slice(0, dot));
    const fracPart = dot < 0 ? "" : absStr.slice(dot);
    return intPart.padStart(tot, " ") + fracPart;
  },
  string_byte_length: (_g, _f, a) => str(a, 0).length,
  string_byte_at: (_g, _f, a) => {
    const s = str(a, 0);
    const pos = int(a, 1) - 1;
    return pos >= 0 && pos < s.length ? s.charCodeAt(pos) : 0;
  },
  logn: (_g, _f, a) => {
    const n = num(a, 0);
    const x = num(a, 1);
    const r = Math.log(x) / Math.log(n);
    if (!Number.isFinite(r)) throw new GmlError(`logn: can't get log base ${n} of ${x}`);
    return r;
  },
  median: (_g, _f, a) => {
    if (a.length === 0) return 0;
    const half = a.length / 2;
    for (const v of a) {
      const rv = coerceNum(v);
      let less = 0;
      let lessEq = 0;
      for (const arg of a) {
        const ra = coerceNum(arg);
        if (ra <= rv) {
          lessEq++;
          if (ra !== rv) less++;
        }
      }
      if (less < half && lessEq >= half) return v;
    }
    return 0;
  },
  clamp: (_g, _f, a) => Math.min(Math.max(num(a, 0), num(a, 1)), num(a, 2)),
  lerp: (_g, _f, a) => {
    const x = num(a, 0);
    return x + (num(a, 1) - x) * num(a, 2);
  },
  show_debug_message: (g, _f, a) => {
    g.host.debugMessage(gmString(a[0] ?? ""));
    return 0;
  },
};

export const globalVars: Record<string, GlobalVar> = {
  current_time: { get: (g) => g.clock.nowMs() },
  current_year: { get: (g) => g.clock.date().getFullYear() },
  current_month: { get: (g) => g.clock.date().getMonth() + 1 },
  current_day: { get: (g) => g.clock.date().getDate() },
  current_weekday: { get: (g) => g.clock.date().getDay() + 1 },
  current_hour: { get: (g) => g.clock.date().getHours() },
  current_minute: { get: (g) => g.clock.date().getMinutes() },
  current_second: { get: (g) => g.clock.date().getSeconds() },
};

export const constants: [string, Value][] = [
  ["ds_type_map", DS_TYPE.MAP],
  ["ds_type_list", DS_TYPE.LIST],
  ["ds_type_stack", DS_TYPE.STACK],
  ["ds_type_queue", DS_TYPE.QUEUE],
  ["ds_type_grid", DS_TYPE.GRID],
  ["ds_type_priority", DS_TYPE.PRIORITY],
];
