import type { Instance } from "./instance.ts";
import type { PackPath, PackPathPoint } from "./pack.ts";

export interface PathPoint {
  x: number;
  y: number;
  speed: number;
}

export interface ControlNode {
  point: PathPoint;
  distance: number;
}

const DEG = Math.PI / 180;

function pointDistance(a: PathPoint, b: PathPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function halfway(a: PathPoint, b: PathPoint): PathPoint {
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    speed: (a.speed + b.speed) / 2,
  };
}

/** A live Game Maker path (from the pack or created at run time). */
export class RuntimePath {
  name: string;
  points: PathPoint[];
  controlNodes: ControlNode[] = [];
  length = 0;
  curve: boolean;
  closed: boolean;
  precision: number;
  start: PathPoint = { x: 0, y: 0, speed: 0 };
  end: PathPoint = { x: 0, y: 0, speed: 0 };

  constructor(name: string, curve: boolean, closed: boolean, precision: number, points: PathPoint[]) {
    this.name = name;
    this.curve = curve;
    this.closed = closed;
    this.precision = Math.max(0, Math.min(8, precision));
    this.points = points.map((p) => ({ x: p.x, y: p.y, speed: p.speed }));
    this.update();
  }

  static fromPack(p: PackPath): RuntimePath {
    return new RuntimePath(p.name, p.kind === 1, p.closed, p.precision, p.points);
  }

  /** Rebuilds control nodes, start/end points and total length, matching OpenGMK `asset/path.rs`. */
  update(): void {
    this.controlNodes = [];
    this.length = 0;
    this.start = { x: 0, y: 0, speed: 0 };
    this.end = { x: 0, y: 0, speed: 0 };

    const n = this.points.length;
    if (n === 0) return;

    if (this.curve) {
      const first = this.points[0]!;
      const last = this.points[n - 1]!;
      if (!this.closed) this.pushControlNode(first);

      const loopCount = this.closed ? n : Math.max(0, n - 2);
      for (let i = 0; i < loopCount; i++) {
        const p0 = this.points[i % n]!;
        const p1 = this.points[(i + 1) % n]!;
        const p2 = this.points[(i + 2) % n]!;
        this.generateSmooth(this.precision, halfway(p0, p1), p1, halfway(p1, p2));
      }

      if (this.closed) {
        this.pushControlNode(this.controlNodes[0]?.point ?? first);
      } else {
        this.pushControlNode(last);
      }
    } else {
      for (let i = 0; i < n; i++) this.pushControlNode(this.points[i]!);
      if (this.closed) this.pushControlNode(this.points[0]!);
    }
  }

  private pushControlNode(point: PathPoint): void {
    const prev = this.controlNodes[this.controlNodes.length - 1];
    const distance = prev ? prev.distance + pointDistance(prev.point, point) : 0;
    const copy: PathPoint = { x: point.x, y: point.y, speed: point.speed };
    if (this.controlNodes.length === 0) this.start = copy;
    this.end = copy;
    this.controlNodes.push({ point: copy, distance });
    this.length = distance;
  }

  private generateSmooth(precision: number, p1: PathPoint, p2: PathPoint, p3: PathPoint): void {
    if (precision <= 0) return;
    const avg: PathPoint = {
      x: (p1.x + p2.x + p2.x + p3.x) / 4,
      y: (p1.y + p2.y + p2.y + p3.y) / 4,
      speed: (p1.speed + p2.speed + p2.speed + p3.speed) / 4,
    };
    if (pointDistance(p1, p2) > 4) {
      this.generateSmooth(precision - 1, p1, halfway(p1, p2), avg);
    }
    this.pushControlNode(avg);
    if (pointDistance(p2, p3) > 4) {
      this.generateSmooth(precision - 1, avg, halfway(p2, p3), p3);
    }
  }

  /** Bounding-box center of the path's control points (OpenGMK `Path::center`). */
  center(): [number, number] {
    let left = 100000000;
    let right = -100000000;
    let top = 100000000;
    let bottom = -100000000;
    for (const p of this.points) {
      if (p.x < left) left = p.x;
      if (p.x > right) right = p.x;
      if (p.y < top) top = p.y;
      if (p.y > bottom) bottom = p.y;
    }
    return [(left + right) / 2, (top + bottom) / 2];
  }

  /** Samples the path at normalised offset `0..1`. */
  getPoint(offset: number): PathPoint {
    const nodes = this.controlNodes;
    if (nodes.length === 0) return { x: 0, y: 0, speed: 0 };
    if (nodes.length === 1) return { ...nodes[0]!.point };
    const distance = offset * this.length;
    if (distance <= 0) return { ...this.start };
    for (let i = 0; i < nodes.length - 1; i++) {
      const a = nodes[i]!;
      const b = nodes[i + 1]!;
      if (distance >= a.distance && distance <= b.distance) {
        const span = b.distance - a.distance;
        if (span === 0) return { ...a.point };
        const t = (distance - a.distance) / span;
        return {
          x: a.point.x + (b.point.x - a.point.x) * t,
          y: a.point.y + (b.point.y - a.point.y) * t,
          speed: a.point.speed + (b.point.speed - a.point.speed) * t,
        };
      }
    }
    return { ...this.end };
  }
}

/** Holds every path in a running game and drives per-step path movement. */
export class PathStore {
  readonly list: (RuntimePath | null)[];

  constructor(packPaths: (PackPath | null)[]) {
    this.list = packPaths.map((p) => (p ? RuntimePath.fromPack(p) : null));
  }

  get(id: number): RuntimePath | null {
    return id >= 0 && id < this.list.length ? (this.list[id] ?? null) : null;
  }

  add(): number {
    const id = this.list.length;
    this.list.push(new RuntimePath(`__newpath${id}`, false, false, 4, []));
    return id;
  }

  duplicate(id: number): number {
    const src = this.get(id);
    if (!src) return -1;
    const next = this.list.length;
    this.list.push(new RuntimePath(`__newpath${next}`, src.curve, src.closed, src.precision, src.points));
    return next;
  }

  assign(destId: number, srcId: number): void {
    const dest = this.get(destId);
    const src = this.get(srcId);
    if (!dest || !src) return;
    dest.curve = src.curve;
    dest.closed = src.closed;
    dest.precision = src.precision;
    dest.points = src.points.map((p) => ({ ...p }));
    dest.update();
  }

  append(destId: number, srcId: number): void {
    const dest = this.get(destId);
    const src = this.get(srcId);
    if (!dest || !src) return;
    const pts = src === dest ? src.points.map((p) => ({ ...p })) : src.points;
    for (const p of pts) dest.points.push({ ...p });
    dest.update();
  }

  delete(id: number): boolean {
    if (!this.get(id)) return false;
    this.list[id] = null;
    return true;
  }

  /** `path_start(ind, speed, endaction, absolute)`. */
  start(inst: Instance, pathId: number, speed: number, endAction: number, absolute: boolean): void {
    const path = this.get(pathId);
    if (path && path.length > 0) {
      inst.path_index = pathId;
      inst.path_speed = speed;
      inst.path_endaction = endAction;
      const forwards = speed >= 0;
      inst.path_position = forwards ? 0 : 1;
      inst.path_positionprevious = inst.path_position;
      inst.path_scale = 1;
      inst.path_orientation = 0;
      if (absolute) {
        const anchor = forwards ? path.start : path.end;
        inst.x = anchor.x;
        inst.y = anchor.y;
        inst.bboxStale = true;
      }
      // OpenGMK gml/kernel.rs:4832-4833 stores instance x/y directly in both directions.
      inst.path_xstart = inst.x;
      inst.path_ystart = inst.y;
    } else {
      inst.path_index = Math.min(pathId, -1);
    }
  }

  /** `path_end()`. */
  end(inst: Instance): void {
    inst.path_index = -1;
  }

  /**
   * Advances `inst` along its active path for one step. Returns `true` if the path reached an
   * endpoint and the End of Path event should fire.
   */
  advance(inst: Instance): boolean {
    const path = this.get(inst.path_index);
    if (!path || path.length === 0 || inst.path_speed === 0 || inst.path_scale === 0) return false;

    const rad = inst.path_orientation * DEG;
    // Counter-clockwise rotation on a screen whose y grows downward.
    const sin = -Math.sin(rad);
    const cos = Math.cos(rad);

    const pointSpeed = path.getPoint(inst.path_position).speed;
    const offset = (inst.path_speed * (pointSpeed / 100)) / (path.length * inst.path_scale);
    const newPos = inst.path_position + offset;

    let runEvent = false;
    if (newPos <= 0 || newPos >= 1) {
      const reversed = newPos < 0;
      const oppositePos = reversed ? newPos + 1 : newPos - 1;
      switch (inst.path_endaction) {
        case 1:
          // Continue from start
          inst.path_position = oppositePos;
          break;
        case 2: {
          // Continue from current position
          const startPos = reversed ? 1 : 0;
          const endPos = reversed ? 0 : 1;
          inst.path_position = oppositePos;
          const sp = path.getPoint(startPos);
          const ep = path.getPoint(endPos);
          const dx = ep.x - sp.x;
          const dy = ep.y - sp.y;
          const rx = dx * cos - dy * sin;
          const ry = dx * sin + dy * cos;
          inst.path_xstart += rx * inst.path_scale;
          inst.path_ystart += ry * inst.path_scale;
          break;
        }
        case 3:
          // Reverse
          inst.path_position = 1 - oppositePos;
          inst.path_speed = reversed ? Math.abs(inst.path_speed) : -Math.abs(inst.path_speed);
          break;
        default:
          // Stop (OpenGMK game/movement.rs:109 sets path_position to 1 even when reversed).
          inst.path_position = 1;
          inst.path_index = -1;
          break;
      }
      runEvent = true;
    } else {
      inst.path_position = newPos;
    }

    const pt = path.getPoint(inst.path_position);
    const sx = (pt.x - path.start.x) * inst.path_scale;
    const sy = (pt.y - path.start.y) * inst.path_scale;
    const rx = sx * cos - sy * sin;
    const ry = sx * sin + sy * cos;
    const newX = rx + inst.path_xstart;
    const newY = ry + inst.path_ystart;

    const dir = (((Math.atan2(inst.y - newY, newX - inst.x) / DEG) % 360) + 360) % 360;
    inst.setDirection(dir);
    inst.setSpeed(0);
    inst.x = newX;
    inst.y = newY;
    inst.bboxStale = true;

    return runEvent;
  }
}

export type { PackPathPoint };
