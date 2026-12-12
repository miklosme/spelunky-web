import type { Game } from "./game.ts";

const DEG = Math.PI / 180;

export interface SurfaceInfo {
  readonly id: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Offscreen render target state for `surface_*` and `draw_surface*` built-ins.
 * Follows Game Maker 6/7 semantics (matching OpenGMK without GM 8.1's `surface_fix`):
 * - `surface_set_target(id)` directs drawing to the surface with projection `(0, 0, w, h)`.
 * - `surface_reset_target()` restores the screen target and resets the view to `(0, 0, windowW, windowH)`.
 * - Surface contents persist across steps and rooms until `surface_free(id)`.
 * - Drawing or operating on a freed or missing surface is a silent no-op (width/height return -1).
 */
export class Surfaces {
  private readonly map = new Map<number, SurfaceInfo>();
  private nextId = 0;
  /** Currently targeted surface id, or null when targeting the screen. */
  target: number | null = null;

  constructor(private readonly g: Game) {}

  create(width: number, height: number): number {
    if (width <= 0 || height <= 0) return -1;
    const id = this.nextId++;
    this.map.set(id, { id, width, height });
    this.g.gfx.surfaceCreate(id, width, height);
    return id;
  }

  free(id: number): void {
    if (this.target === id) this.resetTarget();
    if (!this.map.delete(id)) return;
    this.g.gfx.surfaceFree(id);
  }

  exists(id: number): boolean {
    return this.map.has(id);
  }

  get(id: number): SurfaceInfo | undefined {
    return this.map.get(id);
  }

  setTarget(id: number): void {
    if (!this.map.has(id)) return;
    this.target = id;
    this.g.gfx.surfaceSetTarget(id);
  }

  resetTarget(): void {
    this.target = null;
    this.g.gfx.surfaceResetTarget();
    const [w, h] = this.g.windowSize();
    this.g.gfx.setView(0, 0, w, h, 0, 0, w, h, 0);
  }

  copy(dstId: number, dx: number, dy: number, srcId: number, sx: number, sy: number, w: number, h: number): void {
    if (!this.map.has(dstId) || !this.map.has(srcId)) return;
    this.g.gfx.surfaceCopy(dstId, dx, dy, srcId, sx, sy, w, h);
  }

  getPixel(id: number, x: number, y: number): number {
    const s = this.map.get(id);
    if (!s) return 0;
    const cx = Math.max(0, x);
    const cy = Math.max(0, y);
    if (cx >= s.width || cy >= s.height) return 0;
    return this.g.gfx.surfaceGetPixel(id, cx, cy);
  }

  /** Draws a sub-rectangle `(left, top, width, height)` of a surface at `(x, y)` with scale, rotation and per-corner colours. */
  drawGeneral(
    id: number,
    left: number, top: number, width: number, height: number,
    x: number, y: number,
    xs: number, ys: number,
    angle: number,
    c0: number, c1: number, c2: number, c3: number,
    alpha: number,
  ): void {
    if (!this.map.has(id) || width <= 0 || height <= 0) return;
    const sin = Math.sin(angle * DEG);
    const cos = Math.cos(angle * DEG);
    const r = width * xs;
    const b = height * ys;
    this.g.gfx.surfaceQuad(
      id,
      left, top, width, height,
      x, y,
      x + r * cos, y - r * sin,
      x + r * cos + b * sin, y - r * sin + b * cos,
      x + b * sin, y + b * cos,
      c0, c1, c2, c3,
      alpha,
    );
  }

  /** Tiles a surface across the current target (the active surface or the room). */
  drawTiled(id: number, x: number, y: number, xs: number, ys: number, color: number, alpha: number): void {
    const s = this.map.get(id);
    if (!s) return;
    const stepX = s.width * xs;
    const stepY = s.height * ys;
    if (stepX <= 0 || stepY <= 0) return;
    const target = this.target !== null ? this.map.get(this.target) : undefined;
    const endX = target ? target.width : this.g.room.width;
    const endY = target ? target.height : this.g.room.height;
    let startX = ((x % stepX) + stepX) % stepX;
    if (startX > 0) startX -= stepX;
    let curY = ((y % stepY) + stepY) % stepY;
    if (curY > 0) curY -= stepY;
    for (; curY < endY; curY += stepY) {
      for (let curX = startX; curX < endX; curX += stepX) {
        this.drawGeneral(id, 0, 0, s.width, s.height, curX, curY, xs, ys, 0, color, color, color, color, alpha);
      }
    }
  }
}
