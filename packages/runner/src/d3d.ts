import { PR } from "./draw.ts";
import type { Game } from "./game.ts";
import type { AtlasRect } from "./pack.ts";

const DEG = Math.PI / 180;

// ---- 4x4 Matrix Math (OpenGMK column-major / D3D row-vector convention) -----------------------

export function mat4Identity(): Float32Array {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
}

/**
 * Multiplies two 4x4 matrices in OpenGMK's convention (`render.rs:mat4mult`).
 * For column-major GLSL `M * v`, `mat4Multiply(m1, m2)` applies `m1` first and `m2` second (`m2 * m1`).
 */
export function mat4Multiply(m1: Float32Array, m2: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let r = 0; r < 4; r++) {
    const r4 = r * 4;
    const a0 = m1[r4]!, a1 = m1[r4 + 1]!, a2 = m1[r4 + 2]!, a3 = m1[r4 + 3]!;
    out[r4] = a0 * m2[0]! + a1 * m2[4]! + a2 * m2[8]! + a3 * m2[12]!;
    out[r4 + 1] = a0 * m2[1]! + a1 * m2[5]! + a2 * m2[9]! + a3 * m2[13]!;
    out[r4 + 2] = a0 * m2[2]! + a1 * m2[6]! + a2 * m2[10]! + a3 * m2[14]!;
    out[r4 + 3] = a0 * m2[3]! + a1 * m2[7]! + a2 * m2[11]! + a3 * m2[15]!;
  }
  return out;
}

export function mat4Translation(xt: number, yt: number, zt: number): Float32Array {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    xt, yt, zt, 1,
  ]);
}

export function mat4Scaling(xs: number, ys: number, zs: number): Float32Array {
  return new Float32Array([
    xs, 0, 0, 0,
    0, ys, 0, 0,
    0, 0, zs, 0,
    0, 0, 0, 1,
  ]);
}

export function mat4RotationX(angleDeg: number): Float32Array {
  const rad = angleDeg * DEG;
  const s = -Math.sin(rad);
  const c = Math.cos(rad);
  return new Float32Array([
    1, 0, 0, 0,
    0, c, s, 0,
    0, -s, c, 0,
    0, 0, 0, 1,
  ]);
}

export function mat4RotationY(angleDeg: number): Float32Array {
  const rad = angleDeg * DEG;
  const s = -Math.sin(rad);
  const c = Math.cos(rad);
  return new Float32Array([
    c, 0, -s, 0,
    0, 1, 0, 0,
    s, 0, c, 0,
    0, 0, 0, 1,
  ]);
}

export function mat4RotationZ(angleDeg: number): Float32Array {
  const rad = angleDeg * DEG;
  const s = -Math.sin(rad);
  const c = Math.cos(rad);
  return new Float32Array([
    c, s, 0, 0,
    -s, c, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
}

export function mat4RotationAxis(xa: number, ya: number, za: number, angleDeg: number): Float32Array {
  const len = Math.hypot(xa, ya, za);
  if (len === 0) return mat4Identity();
  const x = xa / len;
  const y = ya / len;
  const z = za / len;
  const rad = angleDeg * DEG;
  const s = -Math.sin(rad);
  const c = Math.cos(rad);
  const ac = 1 - c;
  const m00 = c + x * x * ac;
  const m01 = x * y * ac - z * s;
  const m02 = x * z * ac + y * s;
  const m10 = y * x * ac + z * s;
  const m11 = c + y * y * ac;
  const m12 = y * z * ac - x * s;
  const m20 = z * x * ac - y * s;
  const m21 = z * y * ac + x * s;
  const m22 = c + z * z * ac;
  return new Float32Array([
    m00, m10, m20, 0,
    m01, m11, m21, 0,
    m02, m12, m22, 0,
    0, 0, 0, 1,
  ]);
}

/** Left-handed look-at view matrix (OpenGMK `d3d_set_projection` / `d3d_set_projection_ext`). */
export function mat4LookAt(
  eyeX: number, eyeY: number, eyeZ: number,
  atX: number, atY: number, atZ: number,
  upX: number, upY: number, upZ: number,
): Float32Array {
  let zx = atX - eyeX;
  let zy = atY - eyeY;
  let zz = atZ - eyeZ;
  const zLen = Math.hypot(zx, zy, zz);
  if (zLen !== 0) {
    zx /= zLen;
    zy /= zLen;
    zz /= zLen;
  }
  let xx = upY * zz - upZ * zy;
  let xy = upZ * zx - upX * zz;
  let xz = upX * zy - upY * zx;
  const xLen = Math.hypot(xx, xy, xz);
  if (xLen !== 0) {
    xx /= xLen;
    xy /= xLen;
    xz /= xLen;
  }
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  const xw = -(xx * eyeX + xy * eyeY + xz * eyeZ);
  const yw = -(yx * eyeX + yy * eyeY + yz * eyeZ);
  const zw = -(zx * eyeX + zy * eyeY + zz * eyeZ);
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    xw, yw, zw, 1,
  ]);
}

/** Perspective projection matrix (OpenGMK `d3d_set_projection_ext`). */
export function mat4PerspectiveExt(angleDeg: number, aspect: number, znear: number, zfar: number): Float32Array {
  const half = (angleDeg * DEG) / 2;
  const sinH = Math.sin(half);
  const yscale = sinH !== 0 ? Math.cos(half) / sinH : 1;
  const xscale = aspect !== 0 ? yscale / aspect : yscale;
  const denom = zfar - znear;
  const upperZ = denom !== 0 ? zfar / denom : 1;
  const lowerZ = denom !== 0 ? (-znear * zfar) / denom : 0;
  return new Float32Array([
    xscale, 0, 0, 0,
    0, yscale, 0, 0,
    0, 0, upperZ, 1,
    0, 0, lowerZ, 0,
  ]);
}

/** View matrix for ortho/perspective 2D room projections (OpenGMK `make_view_matrix`). */
export function mat4MakeView(x: number, y: number, z: number, w: number, h: number, angleDeg: number): Float32Array {
  const rad = angleDeg * DEG;
  const s = -Math.sin(rad);
  const c = Math.cos(rad);
  const scx = -(x + w / 2);
  const scy = -(y + h / 2);
  const scz = -z;
  return mat4Multiply(
    new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      scx, scy, scz, 1,
    ]),
    new Float32Array([
      c, s, 0, 0,
      -s, c, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]),
  );
}

/** Orthographic projection matrix (OpenGMK `set_projection_ortho`). */
export function mat4Ortho(w: number, h: number): Float32Array {
  return new Float32Array([
    2 / w, 0, 0, 0,
    0, -2 / h, 0, 0,
    0, 0, 1 / 31999, 0,
    0, 0, -1 / 31999, 1,
  ]);
}

/** Default 3D perspective projection matrix (OpenGMK `set_projection_perspective`). */
export function mat4Perspective(w: number, h: number): Float32Array {
  return new Float32Array([
    2, 0, 0, 0,
    0, 2 * (w / h), 0, 0,
    0, 0, 32000 / 31999, 1,
    0, 0, -32000 / 31999, 0,
  ]);
}

// ---- 3D State & Geometry ----------------------------------------------------------------------

const PRIM_TRIANGLES = 0;
const PRIM_LINES = 1;
const PRIM_POINTS = 2;

interface Vertex3D {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  u: number;
  v: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface D3DLightState {
  enabled: boolean;
  isPoint: boolean;
  x: number;
  y: number;
  z: number;
  range: number;
  color: number;
}

export class D3D {
  active = false;
  perspective = false;
  hidden = false;
  zwrite = true;
  depth = 0;
  culling = false;
  lighting = false;
  gouraud = true;
  fogEnabled = false;
  fogColor = 0;
  fogBegin = 0;
  fogEnd = 0;
  ambientColor = 0;
  textureRepeat = false;
  textureBlend = true;
  modelMatrix: Float32Array = mat4Identity();
  readonly transformStack: Float32Array[] = [];
  readonly lights: D3DLightState[] = Array.from({ length: 8 }, () => ({
    enabled: false,
    isPoint: false,
    x: 0,
    y: 0,
    z: 0,
    range: 0,
    color: 0,
  }));

  private primKind: number = PR.POINTLIST;
  private primTex: AtlasRect | null = null;
  private primVerts: Vertex3D[] = [];

  private nextTexId = 1;
  private readonly texById = new Map<number, AtlasRect>();
  private readonly texIdByKey = new Map<string, number>();

  constructor(private readonly g: Game) {}

  // ---- Mode & State ----

  setActive(on: boolean): void {
    this.active = on;
    this.hidden = on;
    this.perspective = on;
    this.g.gfx.d3dSetActive(on);
  }

  setPerspective(on: boolean): void {
    this.perspective = on;
    this.g.gfx.d3dSetPerspective(on);
  }

  setHidden(on: boolean): void {
    this.hidden = on && this.active;
    this.g.gfx.d3dSetHidden(this.hidden);
  }

  setZWrite(on: boolean): void {
    if (!this.active) return;
    this.zwrite = on;
    this.g.gfx.d3dSetZWrite(on);
  }

  setDepth(depth: number): void {
    this.depth = this.active ? Math.max(-16000, Math.min(16000, depth)) : 0;
    this.g.gfx.d3dSetDepth(this.depth);
  }

  setCulling(on: boolean): void {
    this.culling = on;
    this.g.gfx.d3dSetCulling(on);
  }

  setLighting(on: boolean): void {
    this.lighting = on;
    this.g.gfx.d3dSetLighting(on);
  }

  setShading(gouraud: boolean): void {
    this.gouraud = gouraud;
    this.g.gfx.d3dSetShading(gouraud);
  }

  setFog(enabled: boolean, color: number, begin: number, end: number): void {
    this.fogEnabled = enabled;
    if (enabled) {
      this.fogColor = color & 0xffffff;
      this.fogBegin = begin;
      this.fogEnd = end;
    }
    this.g.gfx.d3dSetFog(enabled, this.fogColor, this.fogBegin, this.fogEnd);
  }

  setAmbient(color: number): void {
    this.ambientColor = color & 0xffffff;
    this.g.gfx.d3dSetAmbient(this.ambientColor);
  }

  setLight(id: number, isPoint: boolean, x: number, y: number, z: number, range: number, color: number): void {
    if (id < 0 || id >= 8) return;
    const l = this.lights[id]!;
    l.isPoint = isPoint;
    l.x = x;
    l.y = y;
    l.z = z;
    l.range = range;
    l.color = color & 0xffffff;
    this.g.gfx.d3dSetLight(id, isPoint, x, y, z, range, l.color);
  }

  setLightEnable(id: number, enabled: boolean): void {
    if (id < 0 || id >= 8) return;
    this.lights[id]!.enabled = enabled;
    this.g.gfx.d3dSetLightEnable(id, enabled);
  }

  setTextureRepeat(repeat: boolean): void {
    if (this.textureRepeat === repeat) return;
    this.textureRepeat = repeat;
    this.g.gfx.d3dSetTextureRepeat(repeat);
  }

  setTextureBlend(modulate: boolean): void {
    if (this.textureBlend === modulate) return;
    this.textureBlend = modulate;
    this.g.gfx.d3dSetTextureBlend(modulate);
  }

  // ---- Transforms ----

  setModelMatrix(m: Float32Array): void {
    this.modelMatrix = new Float32Array(m);
    this.g.gfx.d3dSetModelMatrix(this.modelMatrix);
  }

  multModelMatrix(m: Float32Array): void {
    this.modelMatrix = mat4Multiply(this.modelMatrix, m);
    this.g.gfx.d3dSetModelMatrix(this.modelMatrix);
  }

  stackClear(): void {
    this.transformStack.length = 0;
  }

  stackEmpty(): boolean {
    return this.transformStack.length === 0;
  }

  stackPush(): boolean {
    if (this.transformStack.length > 1000) return false;
    this.transformStack.push(new Float32Array(this.modelMatrix));
    return true;
  }

  stackPop(): boolean {
    const m = this.transformStack.pop();
    if (!m) return false;
    this.setModelMatrix(m);
    return true;
  }

  stackTop(): boolean {
    const m = this.transformStack[this.transformStack.length - 1];
    if (!m) return false;
    this.setModelMatrix(m);
    return true;
  }

  stackDiscard(): boolean {
    return this.transformStack.pop() !== undefined;
  }

  // ---- Projections ----

  setProjection(
    eyeX: number, eyeY: number, eyeZ: number,
    atX: number, atY: number, atZ: number,
    upX: number, upY: number, upZ: number,
  ): void {
    const view = mat4LookAt(eyeX, eyeY, eyeZ, atX, atY, atZ, upX, upY, upZ);
    this.g.gfx.d3dSetProjection(view, null);
  }

  setProjectionExt(
    eyeX: number, eyeY: number, eyeZ: number,
    atX: number, atY: number, atZ: number,
    upX: number, upY: number, upZ: number,
    angle: number, aspect: number, znear: number, zfar: number,
  ): void {
    const view = mat4LookAt(eyeX, eyeY, eyeZ, atX, atY, atZ, upX, upY, upZ);
    const proj = mat4PerspectiveExt(angle, aspect, znear, zfar);
    this.g.gfx.d3dSetProjection(view, proj);
  }

  setProjectionOrtho(x: number, y: number, w: number, h: number, angle: number): void {
    const view = mat4MakeView(x, y, -16000, w, h, angle);
    const proj = mat4Ortho(w, h);
    this.g.gfx.d3dSetProjection(view, proj);
  }

  setProjectionPerspective(x: number, y: number, w: number, h: number, angle: number): void {
    const view = mat4MakeView(x, y, -w, w, h, angle);
    const proj = mat4Perspective(w, h);
    this.g.gfx.d3dSetProjection(view, proj);
  }

  // ---- Textures ----

  registerTexture(rect: AtlasRect): number {
    const key = `${rect.page}:${rect.x}:${rect.y}:${rect.w}:${rect.h}`;
    const existing = this.texIdByKey.get(key);
    if (existing !== undefined) return existing;
    const id = this.nextTexId++;
    this.texIdByKey.set(key, id);
    this.texById.set(id, rect);
    return id;
  }

  getTexture(texId: number): AtlasRect | null {
    if (texId <= 0) return null;
    return this.texById.get(texId) ?? null;
  }

  textureExists(texId: number): boolean {
    return texId > 0 && this.texById.has(texId);
  }

  spriteGetTexture(spriteIndex: number, subimg: number): number {
    const s = this.g.sprites.get(spriteIndex);
    if (!s || s.frames.length === 0) return -1;
    const n = s.frames.length;
    const frame = s.frames[((Math.floor(subimg) % n) + n) % n]!;
    return this.registerTexture(frame);
  }

  backgroundGetTexture(bgIndex: number): number {
    const bg = this.g.pack.backgrounds[bgIndex];
    if (!bg || !bg.image) return -1;
    return this.registerTexture(bg.image);
  }

  // ---- 3D Primitives ----

  primitiveBegin(kind: number, texId: number): void {
    this.primKind = kind;
    this.primTex = this.getTexture(texId);
    this.primVerts.length = 0;
  }

  vertex(
    x: number, y: number, z: number,
    nx: number, ny: number, nz: number,
    u: number, v: number,
    color: number, alpha: number,
  ): void {
    const r = (color & 255) / 255;
    const g = ((color >> 8) & 255) / 255;
    const b = ((color >> 16) & 255) / 255;
    this.primVerts.push({ x, y, z, nx, ny, nz, u, v, r, g, b, a: alpha });
  }

  primitiveEnd(): void {
    const vs = this.primVerts;
    const n = vs.length;
    if (n === 0) return;

    const out: Vertex3D[] = [];
    let prim = PRIM_TRIANGLES;

    switch (this.primKind) {
      case PR.POINTLIST:
        prim = PRIM_POINTS;
        for (let i = 0; i < n; i++) out.push(vs[i]!);
        break;
      case PR.LINELIST:
        prim = PRIM_LINES;
        for (let i = 0; i + 1 < n; i += 2) out.push(vs[i]!, vs[i + 1]!);
        break;
      case PR.LINESTRIP:
        prim = PRIM_LINES;
        for (let i = 0; i + 1 < n; i++) out.push(vs[i]!, vs[i + 1]!);
        break;
      case PR.TRIANGLELIST:
        prim = PRIM_TRIANGLES;
        for (let i = 0; i + 2 < n; i += 3) out.push(vs[i]!, vs[i + 1]!, vs[i + 2]!);
        break;
      case PR.TRIANGLESTRIP:
        prim = PRIM_TRIANGLES;
        for (let i = 0; i + 2 < n; i++) {
          if ((i & 1) === 0) out.push(vs[i]!, vs[i + 1]!, vs[i + 2]!);
          else out.push(vs[i]!, vs[i + 2]!, vs[i + 1]!);
        }
        break;
      case PR.TRIANGLEFAN:
        prim = PRIM_TRIANGLES;
        for (let i = 1; i + 1 < n; i++) out.push(vs[0]!, vs[i]!, vs[i + 1]!);
        break;
      default:
        vs.length = 0;
        return;
    }

    vs.length = 0;
    if (out.length === 0) return;

    const data = new Float32Array(out.length * 12);
    for (let i = 0; i < out.length; i++) {
      const v = out[i]!;
      const o = i * 12;
      data[o] = v.x;
      data[o + 1] = v.y;
      data[o + 2] = v.z;
      data[o + 3] = v.nx;
      data[o + 4] = v.ny;
      data[o + 5] = v.nz;
      data[o + 6] = v.u;
      data[o + 7] = v.v;
      data[o + 8] = v.r;
      data[o + 9] = v.g;
      data[o + 10] = v.b;
      data[o + 11] = v.a;
    }
    this.g.gfx.d3dDraw(this.primTex, prim, data);
  }

  // ---- High-level 3D Shapes (OpenGMK game/model.rs) ----

  drawBlock(
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    texId: number, hrepeat: number, vrepeat: number,
  ): void {
    const col = this.g.draw.color;
    const alpha = this.g.draw.alpha;
    const oldRepeat = this.textureRepeat;
    this.setTextureRepeat(true);

    // -Z face
    this.primitiveBegin(PR.TRIANGLEFAN, texId);
    this.vertex(x1, y1, z1, 0, 0, -1, 0, 0, col, alpha);
    this.vertex(x1, y2, z1, 0, 0, -1, 0, vrepeat, col, alpha);
    this.vertex(x2, y2, z1, 0, 0, -1, hrepeat, vrepeat, col, alpha);
    this.vertex(x2, y1, z1, 0, 0, -1, hrepeat, 0, col, alpha);
    this.primitiveEnd();

    // +Z face
    this.primitiveBegin(PR.TRIANGLEFAN, texId);
    this.vertex(x1, y1, z2, 0, 0, 1, 0, 0, col, alpha);
    this.vertex(x2, y1, z2, 0, 0, 1, hrepeat, 0, col, alpha);
    this.vertex(x2, y2, z2, 0, 0, 1, hrepeat, vrepeat, col, alpha);
    this.vertex(x1, y2, z2, 0, 0, 1, 0, vrepeat, col, alpha);
    this.primitiveEnd();

    // +Y face
    this.primitiveBegin(PR.TRIANGLEFAN, texId);
    this.vertex(x1, y2, z1, 0, 1, 0, 0, 0, col, alpha);
    this.vertex(x1, y2, z2, 0, 1, 0, 0, vrepeat, col, alpha);
    this.vertex(x2, y2, z2, 0, 1, 0, hrepeat, vrepeat, col, alpha);
    this.vertex(x2, y2, z1, 0, 1, 0, hrepeat, 0, col, alpha);
    this.primitiveEnd();

    // +X face
    this.primitiveBegin(PR.TRIANGLEFAN, texId);
    this.vertex(x2, y2, z1, 1, 0, 0, 0, 0, col, alpha);
    this.vertex(x2, y2, z2, 1, 0, 0, 0, vrepeat, col, alpha);
    this.vertex(x2, y1, z2, 1, 0, 0, hrepeat, vrepeat, col, alpha);
    this.vertex(x2, y1, z1, 1, 0, 0, hrepeat, 0, col, alpha);
    this.primitiveEnd();

    // -Y face
    this.primitiveBegin(PR.TRIANGLEFAN, texId);
    this.vertex(x2, y1, z1, 0, -1, 0, 0, 0, col, alpha);
    this.vertex(x2, y1, z2, 0, -1, 0, 0, vrepeat, col, alpha);
    this.vertex(x1, y1, z2, 0, -1, 0, hrepeat, vrepeat, col, alpha);
    this.vertex(x1, y1, z1, 0, -1, 0, hrepeat, 0, col, alpha);
    this.primitiveEnd();

    // -X face
    this.primitiveBegin(PR.TRIANGLEFAN, texId);
    this.vertex(x1, y1, z1, -1, 0, 0, 0, 0, col, alpha);
    this.vertex(x1, y1, z2, -1, 0, 0, 0, vrepeat, col, alpha);
    this.vertex(x1, y2, z2, -1, 0, 0, hrepeat, vrepeat, col, alpha);
    this.vertex(x1, y2, z1, -1, 0, 0, hrepeat, 0, col, alpha);
    this.primitiveEnd();

    this.setTextureRepeat(oldRepeat);
  }

  drawCylinder(
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    texId: number, hrepeat: number, vrepeat: number,
    closed: boolean, rawSteps: number,
  ): void {
    const col = this.g.draw.color;
    const alpha = this.g.draw.alpha;
    const steps = Math.max(3, Math.min(128, Math.trunc(rawSteps)));
    const trigs: [number, number][] = [];
    for (let i = 0; i <= steps; i++) {
      const a = ((i * 360) / steps) * DEG;
      trigs.push([Math.cos(a), Math.sin(a)]);
    }
    const xc = (x2 + x1) / 2;
    const yc = (y2 + y1) / 2;
    const xr = (x2 - x1) / 2;
    const yr = (y2 - y1) / 2;
    const hStep = hrepeat / steps;
    const oldRepeat = this.textureRepeat;
    this.setTextureRepeat(true);

    if (closed) {
      this.primitiveBegin(PR.TRIANGLEFAN, texId);
      this.vertex(xc, yc, z2, 0, 0, 1, 0, vrepeat, col, alpha);
      for (const [cos, sin] of trigs) {
        this.vertex(xc + xr * cos, yc + yr * sin, z2, 0, 0, 1, 0, vrepeat, col, alpha);
      }
      this.primitiveEnd();
    }

    this.primitiveBegin(PR.TRIANGLESTRIP, texId);
    for (let i = 0; i <= steps; i++) {
      const [cos, sin] = trigs[i]!;
      this.vertex(xc + xr * cos, yc + yr * sin, z2, cos, sin, 0, hStep * i, vrepeat, col, alpha);
      this.vertex(xc + xr * cos, yc + yr * sin, z1, cos, sin, 0, hStep * i, 0, col, alpha);
    }
    this.primitiveEnd();

    if (closed) {
      this.primitiveBegin(PR.TRIANGLEFAN, texId);
      this.vertex(xc, yc, z1, 0, 0, -1, 0, 0, col, alpha);
      for (let i = steps; i >= 0; i--) {
        const [cos, sin] = trigs[i]!;
        this.vertex(xc + xr * cos, yc + yr * sin, z1, 0, 0, -1, 0, 0, col, alpha);
      }
      this.primitiveEnd();
    }

    this.setTextureRepeat(oldRepeat);
  }

  drawCone(
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    texId: number, hrepeat: number, vrepeat: number,
    closed: boolean, rawSteps: number,
  ): void {
    const col = this.g.draw.color;
    const alpha = this.g.draw.alpha;
    const steps = Math.max(3, Math.min(128, Math.trunc(rawSteps)));
    const trigs: [number, number][] = [];
    for (let i = 0; i <= steps; i++) {
      const a = ((i * 360) / steps) * DEG;
      trigs.push([Math.cos(a), Math.sin(a)]);
    }
    const xc = (x2 + x1) / 2;
    const yc = (y2 + y1) / 2;
    const xr = (x2 - x1) / 2;
    const yr = (y2 - y1) / 2;
    const hStep = hrepeat / steps;
    const oldRepeat = this.textureRepeat;
    this.setTextureRepeat(true);

    this.primitiveBegin(PR.TRIANGLESTRIP, texId);
    for (let i = 0; i <= steps; i++) {
      const [cos, sin] = trigs[i]!;
      this.vertex(xc, yc, z2, 0, 0, 1, hStep * i, vrepeat, col, alpha);
      this.vertex(xc + xr * cos, yc + yr * sin, z1, cos, sin, 0, hStep * i, 0, col, alpha);
    }
    this.primitiveEnd();

    if (closed) {
      this.primitiveBegin(PR.TRIANGLEFAN, texId);
      this.vertex(xc, yc, z1, 0, 0, -1, 0, 0, col, alpha);
      for (let i = steps; i >= 0; i--) {
        const [cos, sin] = trigs[i]!;
        this.vertex(xc + xr * cos, yc + yr * sin, z1, 0, 0, -1, 0, 0, col, alpha);
      }
      this.primitiveEnd();
    }

    this.setTextureRepeat(oldRepeat);
  }

  drawEllipsoid(
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    texId: number, hrepeat: number, vrepeat: number,
    rawSteps: number,
  ): void {
    const col = this.g.draw.color;
    const alpha = this.g.draw.alpha;
    const steps = Math.max(3, Math.min(128, Math.trunc(rawSteps)));
    const trigs: [number, number][] = [];
    for (let i = 0; i <= steps; i++) {
      const a = ((i * 360) / steps) * DEG;
      trigs.push([Math.cos(a), Math.sin(a)]);
    }
    const xc = (x2 + x1) / 2;
    const yc = (y2 + y1) / 2;
    const zc = (z2 + z1) / 2;
    const xr = (x2 - x1) / 2;
    const yr = (y2 - y1) / 2;
    const zr = (z2 - z1) / 2;
    const hStep = hrepeat / steps;
    const rowCount = Math.trunc((steps + 1) / 2);
    const vStep = vrepeat / rowCount;
    const oldRepeat = this.textureRepeat;
    this.setTextureRepeat(true);

    for (let row = 0; row < rowCount; row++) {
      const r1a = ((row * 360) / steps) * DEG;
      const r2a = (((row + 1) * 360) / steps) * DEG;
      const r1c = Math.cos(r1a), r1s = Math.sin(r1a);
      const r2c = Math.cos(r2a), r2s = Math.sin(r2a);
      this.primitiveBegin(PR.TRIANGLESTRIP, texId);
      for (let i = 0; i <= steps; i++) {
        const [cos, sin] = trigs[i]!;
        this.vertex(
          xc + xr * cos * r1s, yc + yr * sin * r1s, zc + zr * r1c,
          cos * r1s, sin * r1s, r1c,
          hStep * i, vStep * row, col, alpha,
        );
        this.vertex(
          xc + xr * cos * r2s, yc + yr * sin * r2s, zc + zr * r2c,
          cos * r2s, sin * r2s, r2c,
          hStep * i, vStep * (row + 1), col, alpha,
        );
      }
      this.primitiveEnd();
    }

    this.setTextureRepeat(oldRepeat);
  }

  drawWall(
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    texId: number, hrepeat: number, vrepeat: number,
  ): void {
    const col = this.g.draw.color;
    const alpha = this.g.draw.alpha;
    const oldRepeat = this.textureRepeat;
    this.setTextureRepeat(true);
    const diag = Math.hypot(x2 - x1, y2 - y1);
    if (diag !== 0) {
      const nx = (y2 - y1) / diag;
      const ny = -(x2 - x1) / diag;
      this.primitiveBegin(PR.TRIANGLEFAN, texId);
      this.vertex(x1, y1, z1, nx, ny, 0, 0, 0, col, alpha);
      this.vertex(x2, y2, z1, nx, ny, 0, hrepeat, 0, col, alpha);
      this.vertex(x2, y2, z2, nx, ny, 0, hrepeat, vrepeat, col, alpha);
      this.vertex(x1, y1, z2, nx, ny, 0, 0, vrepeat, col, alpha);
      this.primitiveEnd();
      this.setTextureRepeat(oldRepeat);
    }
  }

  drawFloor(
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    texId: number, hrepeat: number, vrepeat: number,
  ): void {
    const col = this.g.draw.color;
    const alpha = this.g.draw.alpha;
    const oldRepeat = this.textureRepeat;
    this.setTextureRepeat(true);
    this.primitiveBegin(PR.TRIANGLEFAN, texId);
    this.vertex(x1, y1, z1, 0, 0, 1, 0, 0, col, alpha);
    this.vertex(x1, y2, z1, 0, 0, 1, 0, vrepeat, col, alpha);
    this.vertex(x2, y2, z2, 0, 0, 1, hrepeat, vrepeat, col, alpha);
    this.vertex(x2, y1, z2, 0, 0, 1, hrepeat, 0, col, alpha);
    this.primitiveEnd();
    this.setTextureRepeat(oldRepeat);
  }
}
