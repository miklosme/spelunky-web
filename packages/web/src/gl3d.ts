import { mat4Identity, mat4MakeView, mat4Multiply, mat4Ortho, mat4Perspective } from "@cactusquid/runner";

const LIGHTING_GLSL = `
struct Light {
  vec3 pos;
  vec3 color;
  int enabled;
  int isPoint;
  float range;
};
uniform Light uLights[8];
uniform vec3 uAmbient;
uniform int uLighting;
uniform int uGouraud;

vec3 evalLights(vec3 worldPos, vec3 worldNormal) {
  vec3 lightCol = vec3(0.0);
  vec3 n = -worldNormal;
  for (int i = 0; i < 8; i++) {
    if (uLights[i].enabled != 0) {
      vec3 lcol = uLights[i].color;
      vec3 ray = uLights[i].pos;
      if (uLights[i].isPoint != 0) {
        ray = worldPos - ray;
        float dist = length(ray);
        if (dist < uLights[i].range && uLights[i].range > 0.0) {
          lcol /= 1.0 + (4.0 / uLights[i].range) * dist;
        } else {
          lcol = vec3(0.0);
        }
      }
      float rlen = length(ray);
      if (rlen > 0.0) {
        lightCol += lcol * clamp(dot(ray / rlen, n), 0.0, 1.0);
      }
    }
  }
  return lightCol;
}
`;

const VERT_3D = `#version 300 es
in vec3 aPosition;
in vec3 aNormal;
in vec2 aUv;
in vec4 aColor;

uniform mat4 uModel;
uniform mat4 uViewProj;
uniform float uFlipY;
uniform int uTexBlend;
uniform int uHasTexture;
uniform float uPointSize;
${LIGHTING_GLSL}

out vec2 vUv;
out vec4 vColor;
flat out vec4 vFlatColor;
out float vFogZ;

void main() {
  vec4 worldPos = uModel * vec4(aPosition, 1.0);
  vUv = aUv;
  vFlatColor = vec4(1.0);
  vColor = (uHasTexture != 0 && uTexBlend == 0) ? vec4(1.0) : aColor;

  if (uLighting != 0) {
    vec3 worldNormal = (uModel * vec4(aNormal, 0.0)).xyz;
    vec3 lightCol = evalLights(worldPos.xyz, worldNormal);
    if (uGouraud != 0) {
      vColor.rgb = vColor.rgb * lightCol + uAmbient;
    } else {
      vFlatColor.rgb = vFlatColor.rgb * lightCol + uAmbient;
    }
  }

  vec4 clip = uViewProj * worldPos;
  vFogZ = clip.z;
  gl_Position = vec4(clip.x, clip.y * uFlipY, 2.0 * clip.z - clip.w, clip.w);
  gl_PointSize = uPointSize;
}`;

const FRAG_3D = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUv;
in vec4 vColor;
flat in vec4 vFlatColor;
in float vFogZ;

uniform sampler2D uTexture;
uniform int uHasTexture;
uniform vec4 uAtlasRect;
uniform int uTexRepeat;
uniform int uTexLerp;
uniform int uAlphaTest;
uniform int uFogEnabled;
uniform float uFogBegin;
uniform float uFogEnd;
uniform vec3 uFogColor;

out vec4 outColor;

void main() {
  vec4 texCol = vec4(1.0);
  if (uHasTexture != 0) {
    vec2 texSize = vec2(textureSize(uTexture, 0));
    if (uTexRepeat != 0) {
      vec2 sc = fract(vUv) * uAtlasRect.zw;
      if (uTexLerp != 0) {
        vec2 fc = floor(sc - 0.5);
        vec2 tl = (uAtlasRect.xy + mod(fc + 0.5, uAtlasRect.zw)) / texSize;
        vec2 br = (uAtlasRect.xy + mod(fc + 1.5, uAtlasRect.zw)) / texSize;
        vec4 sTL = texture(uTexture, tl);
        vec4 sTR = texture(uTexture, vec2(br.x, tl.y));
        vec4 sBL = texture(uTexture, vec2(tl.x, br.y));
        vec4 sBR = texture(uTexture, br);
        vec2 f = fract(sc + 0.5);
        texCol = mix(mix(sTL, sTR, f.x), mix(sBL, sBR, f.x), f.y);
      } else {
        vec2 c = clamp(sc, vec2(0.5), uAtlasRect.zw - 0.5);
        texCol = texture(uTexture, (uAtlasRect.xy + c) / texSize);
      }
    } else {
      vec2 c = clamp(vUv * uAtlasRect.zw, vec2(0.5), uAtlasRect.zw - 0.5);
      texCol = texture(uTexture, (uAtlasRect.xy + c) / texSize);
    }
  }

  vec4 col = texCol * vColor * vFlatColor;
  if (uFogEnabled != 0) {
    float f = (uFogEnd > uFogBegin)
      ? clamp((uFogEnd - vFogZ) / (uFogEnd - uFogBegin), 0.0, 1.0)
      : (vFogZ < uFogBegin ? 1.0 : 0.0);
    col.rgb = mix(uFogColor, col.rgb, f);
  }
  if (uAlphaTest != 0 && col.a <= 0.0) {
    discard;
  }
  outColor = col;
}`;

const VERT_2D3D = `#version 300 es
in vec2 aPosition;
in vec2 aUv;
in vec4 aColor;

uniform mat4 uModel;
uniform mat4 uViewProj;
uniform float uDepth2d;
uniform float uFlipY;
uniform float uPointSize;
uniform int uTexBlend;
uniform int uHasTexture;
${LIGHTING_GLSL}

out vec2 vUv;
out vec4 vColor;
flat out vec4 vFlatColor;
out float vFogZ;

void main() {
  vec4 worldPos = uModel * vec4(aPosition, uDepth2d, 1.0);
  vUv = aUv;
  vFlatColor = vec4(1.0);
  vColor = (uHasTexture != 0 && uTexBlend == 0) ? vec4(1.0) : aColor;

  if (uLighting != 0) {
    // OpenGMK gives 2D primitives a (0,0,0) normal (render/opengl.rs:1895), so they receive ambient light only.
    vec3 worldNormal = (uModel * vec4(0.0, 0.0, 0.0, 0.0)).xyz;
    vec3 lightCol = evalLights(worldPos.xyz, worldNormal);
    if (uGouraud != 0) {
      vColor.rgb = vColor.rgb * lightCol + uAmbient;
    } else {
      vFlatColor.rgb = vFlatColor.rgb * lightCol + uAmbient;
    }
  }

  vec4 clip = uViewProj * worldPos;
  vFogZ = clip.z;
  gl_Position = vec4(clip.x, clip.y * uFlipY, 2.0 * clip.z - clip.w, clip.w);
  gl_PointSize = uPointSize;
}`;

const FRAG_2D3D = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUv;
in vec4 vColor;
flat in vec4 vFlatColor;
in float vFogZ;

uniform sampler2D uTexture;
uniform int uAlphaTest;
uniform int uFogEnabled;
uniform float uFogBegin;
uniform float uFogEnd;
uniform vec3 uFogColor;

out vec4 outColor;

void main() {
  vec4 col = texture(uTexture, vUv) * vColor * vFlatColor;
  if (uFogEnabled != 0) {
    float f = (uFogEnd > uFogBegin)
      ? clamp((uFogEnd - vFogZ) / (uFogEnd - uFogBegin), 0.0, 1.0)
      : (vFogZ < uFogBegin ? 1.0 : 0.0);
    col.rgb = mix(uFogColor, col.rgb, f);
  }
  if (uAlphaTest != 0 && col.a <= 0.0) {
    discard;
  }
  outColor = col;
}`;

interface LightLocs {
  pos: WebGLUniformLocation | null;
  color: WebGLUniformLocation | null;
  enabled: WebGLUniformLocation | null;
  isPoint: WebGLUniformLocation | null;
  range: WebGLUniformLocation | null;
}

interface CommonLocs {
  uModel: WebGLUniformLocation | null;
  uViewProj: WebGLUniformLocation | null;
  uFlipY: WebGLUniformLocation | null;
  uPointSize: WebGLUniformLocation | null;
  uTexBlend: WebGLUniformLocation | null;
  uHasTexture: WebGLUniformLocation | null;
  uLighting: WebGLUniformLocation | null;
  uGouraud: WebGLUniformLocation | null;
  uAmbient: WebGLUniformLocation | null;
  uAlphaTest: WebGLUniformLocation | null;
  uFogEnabled: WebGLUniformLocation | null;
  uFogBegin: WebGLUniformLocation | null;
  uFogEnd: WebGLUniformLocation | null;
  uFogColor: WebGLUniformLocation | null;
  lights: LightLocs[];
}

interface GpuLight {
  enabled: boolean;
  isPoint: boolean;
  x: number;
  y: number;
  z: number;
  range: number;
  r: number;
  g: number;
  b: number;
}

/** 12 floats = 48 bytes per 3D vertex: pos3, norm3, uv2, color4. */
const VERTEX3D_STRIDE = 48;

function compileProgram(
  gl: WebGL2RenderingContext,
  vertSrc: string,
  fragSrc: string,
  attribs: [number, string][],
): WebGLProgram {
  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader) ?? "3D shader failed to compile");
    }
    return shader;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, vertSrc));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fragSrc));
  for (const [loc, name] of attribs) gl.bindAttribLocation(prog, loc, name);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(prog) ?? "3D program failed to link");
  }
  return prog;
}

function getCommonLocs(gl: WebGL2RenderingContext, prog: WebGLProgram): CommonLocs {
  const lights: LightLocs[] = [];
  for (let i = 0; i < 8; i++) {
    lights.push({
      pos: gl.getUniformLocation(prog, `uLights[${i}].pos`),
      color: gl.getUniformLocation(prog, `uLights[${i}].color`),
      enabled: gl.getUniformLocation(prog, `uLights[${i}].enabled`),
      isPoint: gl.getUniformLocation(prog, `uLights[${i}].isPoint`),
      range: gl.getUniformLocation(prog, `uLights[${i}].range`),
    });
  }
  return {
    uModel: gl.getUniformLocation(prog, "uModel"),
    uViewProj: gl.getUniformLocation(prog, "uViewProj"),
    uFlipY: gl.getUniformLocation(prog, "uFlipY"),
    uPointSize: gl.getUniformLocation(prog, "uPointSize"),
    uTexBlend: gl.getUniformLocation(prog, "uTexBlend"),
    uHasTexture: gl.getUniformLocation(prog, "uHasTexture"),
    uLighting: gl.getUniformLocation(prog, "uLighting"),
    uGouraud: gl.getUniformLocation(prog, "uGouraud"),
    uAmbient: gl.getUniformLocation(prog, "uAmbient"),
    uAlphaTest: gl.getUniformLocation(prog, "uAlphaTest"),
    uFogEnabled: gl.getUniformLocation(prog, "uFogEnabled"),
    uFogBegin: gl.getUniformLocation(prog, "uFogBegin"),
    uFogEnd: gl.getUniformLocation(prog, "uFogEnd"),
    uFogColor: gl.getUniformLocation(prog, "uFogColor"),
    lights,
  };
}

/**
 * WebGL2 3D rendering helper owned by `WebGLGfx`.
 * Holds GPU-side 3D state (projection, model matrix, depth, culling, fog, lights) and compiles
 * both the 3D primitive shader and the 2D-in-3D shader (used for 2D draws when 3D or fog is active).
 */
export class GL3D {
  active = false;
  perspective = false;
  hidden = false;
  zwrite = true;
  depth = 0;
  culling = false;
  lighting = false;
  gouraud = true;
  fogEnabled = false;
  fogR = 0;
  fogG = 0;
  fogB = 0;
  fogBegin = 0;
  fogEnd = 0;
  ambR = 0;
  ambG = 0;
  ambB = 0;
  textureRepeat = false;
  textureBlend = true;
  modelMatrix: Float32Array = mat4Identity();
  viewMatrix: Float32Array = mat4Identity();
  projMatrix: Float32Array = mat4Identity();
  viewProjMatrix: Float32Array = mat4Identity();
  readonly lights: GpuLight[] = Array.from({ length: 8 }, () => ({
    enabled: false,
    isPoint: false,
    x: 0,
    y: 0,
    z: 0,
    range: 0,
    r: 0,
    g: 0,
    b: 0,
  }));

  private prog3d!: WebGLProgram;
  private locs3d!: CommonLocs;
  private uAtlasRect!: WebGLUniformLocation | null;
  private uTexRepeat!: WebGLUniformLocation | null;
  private uTexLerp!: WebGLUniformLocation | null;

  private prog2d3d!: WebGLProgram;
  private locs2d3d!: CommonLocs;
  private uDepth2d!: WebGLUniformLocation | null;

  private vao3d!: WebGLVertexArrayObject;
  private vbo3d!: WebGLBuffer;
  private flatScratch = new Float32Array(0);

  init(gl: WebGL2RenderingContext): void {
    this.prog3d = compileProgram(gl, VERT_3D, FRAG_3D, [
      [0, "aPosition"],
      [1, "aNormal"],
      [2, "aUv"],
      [3, "aColor"],
    ]);
    this.locs3d = getCommonLocs(gl, this.prog3d);
    this.uAtlasRect = gl.getUniformLocation(this.prog3d, "uAtlasRect");
    this.uTexRepeat = gl.getUniformLocation(this.prog3d, "uTexRepeat");
    this.uTexLerp = gl.getUniformLocation(this.prog3d, "uTexLerp");

    this.prog2d3d = compileProgram(gl, VERT_2D3D, FRAG_2D3D, [
      [0, "aPosition"],
      [1, "aUv"],
      [2, "aColor"],
    ]);
    this.locs2d3d = getCommonLocs(gl, this.prog2d3d);
    this.uDepth2d = gl.getUniformLocation(this.prog2d3d, "uDepth2d");

    this.vao3d = gl.createVertexArray()!;
    this.vbo3d = gl.createBuffer()!;
    gl.bindVertexArray(this.vao3d);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo3d);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.enableVertexAttribArray(2);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, VERTEX3D_STRIDE, 0);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, VERTEX3D_STRIDE, 12);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, VERTEX3D_STRIDE, 24);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, VERTEX3D_STRIDE, 32);
    gl.bindVertexArray(null);
  }

  private isModelIdentity(): boolean {
    const m = this.modelMatrix;
    return (
      m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 0 &&
      m[4] === 0 && m[5] === 1 && m[6] === 0 && m[7] === 0 &&
      m[8] === 0 && m[9] === 0 && m[10] === 1 && m[11] === 0 &&
      m[12] === 0 && m[13] === 0 && m[14] === 0 && m[15] === 1
    );
  }

  needs3dPipeline(): boolean {
    return (
      this.active ||
      this.fogEnabled ||
      this.lighting ||
      this.culling ||
      !this.textureBlend ||
      !this.isModelIdentity()
    );
  }

  setActive(on: boolean): void {
    this.active = on;
    this.hidden = on;
    this.perspective = on;
  }

  setFog(enabled: boolean, color: number, begin: number, end: number): void {
    this.fogEnabled = enabled;
    if (enabled) {
      this.fogR = (color & 255) / 255;
      this.fogG = ((color >> 8) & 255) / 255;
      this.fogB = ((color >> 16) & 255) / 255;
      this.fogBegin = begin;
      this.fogEnd = end;
    }
  }

  setAmbient(color: number): void {
    this.ambR = (color & 255) / 255;
    this.ambG = ((color >> 8) & 255) / 255;
    this.ambB = ((color >> 16) & 255) / 255;
  }

  setLight(id: number, isPoint: boolean, x: number, y: number, z: number, range: number, color: number): void {
    const l = this.lights[id];
    if (!l) return;
    l.isPoint = isPoint;
    l.x = x;
    l.y = y;
    l.z = z;
    l.range = range;
    l.r = (color & 255) / 255;
    l.g = ((color >> 8) & 255) / 255;
    l.b = ((color >> 16) & 255) / 255;
  }

  setLightEnable(id: number, enabled: boolean): void {
    const l = this.lights[id];
    if (l) l.enabled = enabled;
  }

  setProjection(view: Float32Array, proj: Float32Array | null): void {
    this.viewMatrix = view;
    if (proj) this.projMatrix = proj;
    this.viewProjMatrix = mat4Multiply(this.viewMatrix, this.projMatrix);
  }

  setView(x: number, y: number, w: number, h: number, angle: number): void {
    if (this.active && this.perspective) {
      this.viewMatrix = mat4MakeView(x, y, -w, w, h, angle);
      this.projMatrix = mat4Perspective(w, h);
    } else {
      this.viewMatrix = mat4MakeView(x, y, -16000, w, h, angle);
      this.projMatrix = mat4Ortho(w, h);
    }
    this.viewProjMatrix = mat4Multiply(this.viewMatrix, this.projMatrix);
  }

  setOrtho(x: number, y: number, w: number, h: number, angle: number): void {
    this.viewMatrix = mat4MakeView(x, y, -16000, w, h, angle);
    this.projMatrix = mat4Ortho(w, h);
    this.viewProjMatrix = mat4Multiply(this.viewMatrix, this.projMatrix);
  }

  private applyGlState(gl: WebGL2RenderingContext, isSurface: boolean): boolean {
    const depthTest = this.hidden && this.active;
    if (depthTest) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(this.zwrite);
    } else {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
    }
    if (this.culling) {
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      // Direct3D/GM front faces are CW in clip space (+Y up). OpenGMK multiplies every viewproj
      // by diag(1,-1,1,1) (render/opengl.rs:155-165), flipping CW to GL's default CCW. Here we
      // only flip Y (uFlipY = -1) on surfaces, so front faces are CW on screen and CCW on surfaces.
      gl.frontFace(isSurface ? gl.CCW : gl.CW);
    } else {
      gl.disable(gl.CULL_FACE);
    }
    return depthTest;
  }

  private uploadCommonUniforms(
    gl: WebGL2RenderingContext,
    locs: CommonLocs,
    isSurface: boolean,
    pointSize: number,
    hasTexture: boolean,
    depthTest: boolean,
  ): void {
    gl.uniformMatrix4fv(locs.uModel, false, this.modelMatrix);
    gl.uniformMatrix4fv(locs.uViewProj, false, this.viewProjMatrix);
    gl.uniform1f(locs.uFlipY, isSurface ? -1 : 1);
    gl.uniform1f(locs.uPointSize, pointSize);
    gl.uniform1i(locs.uTexBlend, this.textureBlend ? 1 : 0);
    gl.uniform1i(locs.uHasTexture, hasTexture ? 1 : 0);
    gl.uniform1i(locs.uLighting, this.lighting ? 1 : 0);
    gl.uniform1i(locs.uGouraud, this.gouraud ? 1 : 0);
    gl.uniform3f(locs.uAmbient, this.ambR, this.ambG, this.ambB);
    gl.uniform1i(locs.uAlphaTest, depthTest ? 1 : 0);
    gl.uniform1i(locs.uFogEnabled, this.fogEnabled ? 1 : 0);
    gl.uniform1f(locs.uFogBegin, this.fogBegin);
    gl.uniform1f(locs.uFogEnd, this.fogEnd);
    gl.uniform3f(locs.uFogColor, this.fogR, this.fogG, this.fogB);
    if (this.lighting) {
      for (let i = 0; i < 8; i++) {
        const l = this.lights[i]!;
        const ll = locs.lights[i]!;
        gl.uniform1i(ll.enabled, l.enabled ? 1 : 0);
        if (l.enabled) {
          gl.uniform3f(ll.pos, l.x, l.y, l.z);
          gl.uniform3f(ll.color, l.r, l.g, l.b);
          gl.uniform1i(ll.isPoint, l.isPoint ? 1 : 0);
          gl.uniform1f(ll.range, l.range);
        }
      }
    }
  }

  /** Draws a 2D batch (from WebGLGfx's default VAO + 20-byte VBO) through the 3D/fog pipeline. */
  draw2d(
    gl: WebGL2RenderingContext,
    mode: number,
    first: number,
    count: number,
    isSurface: boolean,
    pointSize: number,
    hasTexture: boolean,
  ): void {
    const depthTest = this.applyGlState(gl, isSurface);
    gl.useProgram(this.prog2d3d);
    gl.uniform1f(this.uDepth2d, this.active ? this.depth : 0);
    this.uploadCommonUniforms(gl, this.locs2d3d, isSurface, pointSize, hasTexture, depthTest);
    gl.drawArrays(mode, first, count);
  }

  /** Draws a 3D primitive batch (`vertices`: 12 floats per vertex). */
  draw3d(
    gl: WebGL2RenderingContext,
    mode: number,
    vertices: Float32Array,
    isSurface: boolean,
    pointSize: number,
    hasTexture: boolean,
    atlasX: number,
    atlasY: number,
    atlasW: number,
    atlasH: number,
    linear: boolean,
  ): void {
    const vertCount = Math.floor(vertices.length / 12);
    if (vertCount === 0) return;
    const depthTest = this.applyGlState(gl, isSurface);
    gl.useProgram(this.prog3d);
    this.uploadCommonUniforms(gl, this.locs3d, isSurface, pointSize, hasTexture, depthTest);
    gl.uniform4f(this.uAtlasRect, atlasX, atlasY, atlasW, atlasH);
    gl.uniform1i(this.uTexRepeat, this.textureRepeat ? 1 : 0);
    gl.uniform1i(this.uTexLerp, linear ? 1 : 0);

    // WebGL2 always uses LAST_VERTEX_CONVENTION for `flat` varyings, whereas D3D/OpenGMK use
    // FIRST_VERTEX_CONVENTION (render/opengl.rs:485). Cyclically rotating each triangle
    // (v0,v1,v2) -> (v1,v2,v0) puts v0 in the provoking last slot while preserving winding.
    let upload = vertices;
    if (this.lighting && !this.gouraud && (mode === gl.TRIANGLES || mode === gl.LINES)) {
      const need = vertCount * 12;
      if (this.flatScratch.length < need) this.flatScratch = new Float32Array(need);
      const out = this.flatScratch.subarray(0, need);
      if (mode === gl.TRIANGLES) {
        const triCount = Math.floor(vertCount / 3);
        for (let t = 0; t < triCount; t++) {
          const b = t * 36;
          out.set(vertices.subarray(b + 12, b + 36), b);
          out.set(vertices.subarray(b, b + 12), b + 24);
        }
        const rem = triCount * 36;
        if (rem < need) out.set(vertices.subarray(rem, need), rem);
      } else {
        const lineCount = Math.floor(vertCount / 2);
        for (let l = 0; l < lineCount; l++) {
          const b = l * 24;
          out.set(vertices.subarray(b + 12, b + 24), b);
          out.set(vertices.subarray(b, b + 12), b + 12);
        }
        const rem = lineCount * 24;
        if (rem < need) out.set(vertices.subarray(rem, need), rem);
      }
      upload = out;
    }

    gl.bindVertexArray(this.vao3d);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo3d);
    gl.bufferData(gl.ARRAY_BUFFER, upload, gl.STREAM_DRAW);
    gl.drawArrays(mode, 0, vertCount);
    gl.bindVertexArray(null);
  }
}
