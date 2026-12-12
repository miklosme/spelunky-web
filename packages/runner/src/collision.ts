import { BBOX_NONE, type Instance } from "./instance.ts";
import type { PackSprite } from "./pack.ts";
import { gmRound } from "./values.ts";

/**
 * Collision geometry, following OpenGMK's reimplementation of the Game Maker 8 runner (the nearest
 * documented relative of the 6/7 runners): an inclusive bounding box of the scaled and rotated
 * mask, then a per-pixel test over the overlap of the two boxes.
 */

const DEG = Math.PI / 180;

/** A sprite's collision mask: one bitmap per frame for precise sprites, the bounding box otherwise. */
export class Mask {
  private readonly frames: Uint8Array[];

  constructor(readonly sprite: PackSprite) {
    this.frames = sprite.masks.map((b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  }

  /** Whether pixel `(x, y)` of the given frame is solid. */
  solid(frame: number, x: number, y: number): boolean {
    const s = this.sprite;
    if (x < s.bbox.left || x > s.bbox.right || y < s.bbox.top || y > s.bbox.bottom) return false;
    if (!s.precise) return true;
    const n = this.frames.length;
    if (n === 0) return false;
    const bits = this.frames[((frame % n) + n) % n]!;
    const i = y * s.width + x;
    return ((bits[i >> 3]! >> (i & 7)) & 1) === 1;
  }
}

/** Recomputes an instance's bounding box in room coordinates from its mask sprite. */
export function updateBbox(inst: Instance, sprite: PackSprite | null): void {
  if (!inst.bboxStale) return;
  inst.bboxStale = false;
  if (!sprite) {
    inst.bboxLeft = inst.bboxRight = inst.bboxTop = inst.bboxBottom = BBOX_NONE;
    return;
  }
  const { x, y, image_xscale: xs, image_yscale: ys } = inst;
  let left = x - sprite.originX * xs + sprite.bbox.left * xs;
  let top = y - sprite.originY * ys + sprite.bbox.top * ys;
  let right = left + (sprite.bbox.right + 1 - sprite.bbox.left) * xs - 1;
  let bottom = top + (sprite.bbox.bottom + 1 - sprite.bbox.top) * ys - 1;
  if (xs <= 0) [left, right] = [right, left];
  if (ys <= 0) [top, bottom] = [bottom, top];
  const a = -inst.image_angle * DEG;
  const sin = Math.sin(a);
  const cos = Math.cos(a);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [cx, cy] of [[left, top], [right, top], [left, bottom], [right, bottom]] as const) {
    const dx = cx - x;
    const dy = cy - y;
    const rx = x + dx * cos - dy * sin;
    const ry = y + dx * sin + dy * cos;
    if (rx < minX) minX = rx;
    if (rx > maxX) maxX = rx;
    if (ry < minY) minY = ry;
    if (ry > maxY) maxY = ry;
  }
  inst.bboxLeft = gmRound(minX);
  inst.bboxRight = gmRound(maxX);
  inst.bboxTop = gmRound(minY);
  inst.bboxBottom = gmRound(maxY);
}

/** Whether room pixel `(px, py)` lands on a solid pixel of the instance's mask. */
function hits(inst: Instance, mask: Mask, px: number, py: number, sin: number, cos: number): boolean {
  const dx = px - gmRound(inst.x);
  const dy = py - gmRound(inst.y);
  const lx = Math.floor(mask.sprite.originX + (dx * cos - dy * sin) / inst.image_xscale);
  const ly = Math.floor(mask.sprite.originY + (dx * sin + dy * cos) / inst.image_yscale);
  // A scale of zero leaves no pixels to hit.
  if (!Number.isFinite(lx) || !Number.isFinite(ly)) return false;
  return mask.solid(Math.floor(inst.image_index), lx, ly);
}

/** Whether two instances overlap. Both bounding boxes must be up to date. */
export function collide(a: Instance, ma: Mask | null, b: Instance, mb: Mask | null): boolean {
  if (a === b) return false;
  if (a.bboxRight < b.bboxLeft || b.bboxRight < a.bboxLeft || a.bboxBottom < b.bboxTop || b.bboxBottom < a.bboxTop) {
    return false;
  }
  if (!ma || !mb) return false;
  const sinA = Math.sin(a.image_angle * DEG), cosA = Math.cos(a.image_angle * DEG);
  const sinB = Math.sin(b.image_angle * DEG), cosB = Math.cos(b.image_angle * DEG);
  const top = Math.max(a.bboxTop, b.bboxTop);
  const bottom = Math.min(a.bboxBottom, b.bboxBottom);
  const left = Math.max(a.bboxLeft, b.bboxLeft);
  const right = Math.min(a.bboxRight, b.bboxRight);
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      if (hits(a, ma, x, y, sinA, cosA) && hits(b, mb, x, y, sinB, cosB)) return true;
    }
  }
  return false;
}

/** Whether an instance collides with point `(x, y)`. Bounding box must be up to date. */
export function collidePoint(inst: Instance, mask: Mask | null, x: number, y: number, precise: boolean): boolean {
  if (!mask) return false;
  if (inst.bboxRight < x || x < inst.bboxLeft || inst.bboxBottom < y || y < inst.bboxTop) return false;
  if (!precise) return true;
  const sin = Math.sin(inst.image_angle * DEG), cos = Math.cos(inst.image_angle * DEG);
  return hits(inst, mask, gmRound(x), gmRound(y), sin, cos);
}

/** Whether an instance collides with rectangle `(x1, y1)-(x2, y2)`. Bounding box must be up to date. */
export function collideRectangle(
  inst: Instance,
  mask: Mask | null,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  precise: boolean,
): boolean {
  if (!mask) return false;
  const rectLeft = Math.min(x1, x2);
  const rectRight = Math.max(x1, x2);
  const rectTop = Math.min(y1, y2);
  const rectBottom = Math.max(y1, y2);
  if (inst.bboxRight < rectLeft || rectRight < inst.bboxLeft || inst.bboxBottom < rectTop || rectBottom < inst.bboxTop) {
    return false;
  }
  if (!precise) return true;
  const sin = Math.sin(inst.image_angle * DEG), cos = Math.cos(inst.image_angle * DEG);
  const top = Math.max(inst.bboxTop, rectTop);
  const bottom = Math.min(inst.bboxBottom, rectBottom);
  const left = Math.max(inst.bboxLeft, rectLeft);
  const right = Math.min(inst.bboxRight, rectRight);
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      if (hits(inst, mask, x, y, sin, cos)) return true;
    }
  }
  return false;
}

/** Whether an instance collides with ellipse inscribed in `(x1, y1)-(x2, y2)`. Bounding box must be up to date. */
export function collideEllipse(
  inst: Instance,
  mask: Mask | null,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  precise: boolean,
): boolean {
  if (!mask) return false;
  const rectLeft = Math.min(x1, x2);
  const rectRight = Math.max(x1, x2);
  const rectTop = Math.min(y1, y2);
  const rectBottom = Math.max(y1, y2);
  if (
    inst.bboxRight + 1 <= rectLeft ||
    rectRight < inst.bboxLeft ||
    inst.bboxBottom + 1 <= rectTop ||
    rectBottom < inst.bboxTop
  ) {
    return false;
  }
  const rl = gmRound(rectLeft);
  const rr = gmRound(rectRight);
  const rt = gmRound(rectTop);
  const rb = gmRound(rectBottom);
  const cx = (rr + rl) / 2;
  const cy = (rb + rt) / 2;
  const rx = (rr - rl) / 2;
  const ry = (rb - rt) / 2;
  const pointInEllipse = (px: number, py: number): boolean => {
    const xd = rx === 0 ? (px === cx ? 0 : 2) : (px - cx) / rx;
    const yd = ry === 0 ? (py === cy ? 0 : 2) : (py - cy) / ry;
    return xd * xd + yd * yd <= 1;
  };
  if ((cx < inst.bboxLeft || cx > inst.bboxRight) && (cy < inst.bboxTop || cy > inst.bboxBottom)) {
    if (
      !pointInEllipse(inst.bboxLeft, inst.bboxTop) &&
      !pointInEllipse(inst.bboxLeft, inst.bboxBottom) &&
      !pointInEllipse(inst.bboxRight, inst.bboxTop) &&
      !pointInEllipse(inst.bboxRight, inst.bboxBottom)
    ) {
      return false;
    }
  }
  if (!precise) return true;
  const sin = Math.sin(inst.image_angle * DEG), cos = Math.cos(inst.image_angle * DEG);
  const top = Math.max(inst.bboxTop, rt);
  const bottom = Math.min(inst.bboxBottom, rb);
  const left = Math.max(inst.bboxLeft, rl);
  const right = Math.min(inst.bboxRight, rr);
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      if (pointInEllipse(x, y) && hits(inst, mask, x, y, sin, cos)) return true;
    }
  }
  return false;
}

/** Whether an instance collides with line segment `(x1, y1)-(x2, y2)`. Bounding box must be up to date. */
export function collideLine(
  inst: Instance,
  mask: Mask | null,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  precise: boolean,
): boolean {
  if (!mask) return false;
  const rectLeft = Math.min(x1, x2);
  const rectRight = Math.max(x1, x2);
  const rectTop = Math.min(y1, y2);
  const rectBottom = Math.max(y1, y2);
  if (
    inst.bboxRight + 1 <= rectLeft ||
    rectRight < inst.bboxLeft ||
    inst.bboxBottom + 1 <= rectTop ||
    rectBottom < inst.bboxTop
  ) {
    return false;
  }
  let lx1 = x1, ly1 = y1, lx2 = x2, ly2 = y2;
  if (lx2 < lx1) [lx1, ly1, lx2, ly2] = [lx2, ly2, lx1, ly1];
  if (lx1 < inst.bboxLeft) {
    ly1 = ((ly2 - ly1) * (inst.bboxLeft - lx1)) / (lx2 - lx1) + ly1;
    lx1 = inst.bboxLeft;
  }
  if (lx2 > inst.bboxRight + 1) {
    const newX2 = inst.bboxRight + 1;
    ly2 = ((ly2 - ly1) * (newX2 - lx2)) / (lx2 - lx1) + ly2;
    lx2 = newX2;
  }
  if ((inst.bboxTop > ly1 && inst.bboxTop > ly2) || (ly1 >= inst.bboxBottom + 1 && ly2 >= inst.bboxBottom + 1)) {
    return false;
  }
  if (!precise) return true;

  const sin = Math.sin(inst.image_angle * DEG), cos = Math.cos(inst.image_angle * DEG);
  let rx1 = gmRound(lx1);
  let ry1 = gmRound(ly1);
  let rx2 = gmRound(lx2);
  let ry2 = gmRound(ly2);
  const iterVert = Math.abs(rx2 - rx1) < Math.abs(ry2 - ry1);
  if (iterVert && ry2 < ry1) [rx1, ry1, rx2, ry2] = [rx2, ry2, rx1, ry1];
  const pointCount = (iterVert ? ry2 - ry1 : rx2 - rx1) + 1;
  const instX = gmRound(inst.x);
  const instY = gmRound(inst.y);
  for (let i = 0; i < pointCount; i++) {
    let px: number, py: number;
    if (pointCount === 1) {
      px = rx1;
      py = ry1;
    } else if (iterVert) {
      px = rx1 + (i * (rx2 - rx1)) / (ry2 - ry1);
      py = ry1 + i;
    } else {
      px = rx1 + i;
      py = ry1 + (i * (ry2 - ry1)) / (rx2 - rx1);
    }
    const dx = px - instX;
    const dy = py - instY;
    const mx = mask.sprite.originX + Math.floor((dx * cos - dy * sin) / inst.image_xscale);
    const my = mask.sprite.originY + Math.floor((dx * sin + dy * cos) / inst.image_yscale);
    if (Number.isFinite(mx) && Number.isFinite(my) && mask.solid(Math.floor(inst.image_index), mx, my)) {
      return true;
    }
  }
  return false;
}
