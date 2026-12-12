import { describe, expect, test } from "bun:test";
import {
  mat4Identity,
  mat4LookAt,
  mat4Multiply,
  mat4Ortho,
  mat4Perspective,
  mat4PerspectiveExt,
  mat4RotationAxis,
  mat4RotationX,
  mat4RotationY,
  mat4RotationZ,
  mat4Scaling,
  mat4Translation,
} from "./d3d.ts";
import { fixturePack, global } from "./fixture.ts";
import { Game } from "./game.ts";
import type { AtlasRect } from "./pack.ts";
import { NullGfx } from "./ports.ts";

class Recording3DGfx extends NullGfx {
  readonly log: { kind: string; args: unknown[] }[] = [];
  readonly draws3d: { img: AtlasRect | null; prim: number; vertices: Float32Array }[] = [];

  override d3dSetActive(on: boolean): void {
    this.log.push({ kind: "active", args: [on] });
  }
  override d3dSetPerspective(on: boolean): void {
    this.log.push({ kind: "perspective", args: [on] });
  }
  override d3dSetHidden(on: boolean): void {
    this.log.push({ kind: "hidden", args: [on] });
  }
  override d3dSetZWrite(on: boolean): void {
    this.log.push({ kind: "zwrite", args: [on] });
  }
  override d3dSetDepth(depth: number): void {
    this.log.push({ kind: "depth", args: [depth] });
  }
  override d3dSetCulling(on: boolean): void {
    this.log.push({ kind: "culling", args: [on] });
  }
  override d3dSetLighting(on: boolean): void {
    this.log.push({ kind: "lighting", args: [on] });
  }
  override d3dSetShading(gouraud: boolean): void {
    this.log.push({ kind: "shading", args: [gouraud] });
  }
  override d3dSetFog(enabled: boolean, color: number, begin: number, end: number): void {
    this.log.push({ kind: "fog", args: [enabled, color, begin, end] });
  }
  override d3dSetAmbient(color: number): void {
    this.log.push({ kind: "ambient", args: [color] });
  }
  override d3dSetLight(id: number, isPoint: boolean, x: number, y: number, z: number, range: number, color: number): void {
    this.log.push({ kind: "light", args: [id, isPoint, x, y, z, range, color] });
  }
  override d3dSetLightEnable(id: number, enabled: boolean): void {
    this.log.push({ kind: "lightEnable", args: [id, enabled] });
  }
  override d3dSetModelMatrix(m: Float32Array): void {
    this.log.push({ kind: "model", args: [Array.from(m)] });
  }
  override d3dSetProjection(view: Float32Array, proj: Float32Array | null): void {
    this.log.push({ kind: "projection", args: [Array.from(view), proj ? Array.from(proj) : null] });
  }
  override d3dSetTextureRepeat(repeat: boolean): void {
    this.log.push({ kind: "repeat", args: [repeat] });
  }
  override d3dSetTextureBlend(modulate: boolean): void {
    this.log.push({ kind: "blend", args: [modulate] });
  }
  override d3dClearDepth(): void {
    this.log.push({ kind: "clearDepth", args: [] });
  }
  override d3dDraw(img: AtlasRect | null, prim: number, vertices: Float32Array): void {
    super.d3dDraw(img, prim, vertices);
    this.draws3d.push({ img, prim, vertices: new Float32Array(vertices) });
    this.log.push({ kind: "d3dDraw", args: [img, prim, vertices.length / 12] });
  }
}

function expectMatClose(actual: Float32Array, expected: number[], tol = 1e-5): void {
  expect(actual.length).toBe(16);
  for (let i = 0; i < 16; i++) {
    expect(Math.abs(actual[i]! - expected[i]!)).toBeLessThanOrEqual(tol);
  }
}

describe("3D matrix math (OpenGMK formulas)", () => {
  test("translation, scaling, and OpenGMK multiplication order", () => {
    // OpenGMK d3d_transform_add_scaling after d3d_transform_set_translation:
    // mat4mult(translate(10, 20, 30), scale(2, 3, 4)) scales the translation too.
    const t = mat4Translation(10, 20, 30);
    const s = mat4Scaling(2, 3, 4);
    const ts = mat4Multiply(t, s);
    expectMatClose(ts, [
      2, 0, 0, 0,
      0, 3, 0, 0,
      0, 0, 4, 0,
      20, 60, 120, 1,
    ]);
  });

  test("rotation matrices match OpenGMK negated-sin convention", () => {
    expectMatClose(mat4RotationX(90), [
      1, 0, 0, 0,
      0, 0, -1, 0,
      0, 1, 0, 0,
      0, 0, 0, 1,
    ]);
    expectMatClose(mat4RotationY(90), [
      0, 0, 1, 0,
      0, 1, 0, 0,
      -1, 0, 0, 0,
      0, 0, 0, 1,
    ]);
    expectMatClose(mat4RotationZ(90), [
      0, -1, 0, 0,
      1, 0, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]);
    // Axis rotation around Z by 90 matches RotationZ(90).
    expectMatClose(mat4RotationAxis(0, 0, 1, 90), Array.from(mat4RotationZ(90)));
  });

  test("lookAt and perspectiveExt match OpenGMK formulas", () => {
    // Camera at (0, 10, 0) looking at (0, 0, 0), up = (0, 0, 1).
    // za = (0, -1, 0), xa = cross((0,0,1), (0,-1,0)) = (1, 0, 0), ya = cross((0,-1,0), (1,0,0)) = (0, 0, 1).
    // xw = 0, yw = 0, zw = -((0)*0 + (-1)*10 + 0) = +10.
    const v = mat4LookAt(0, 10, 0, 0, 0, 0, 0, 0, 1);
    expectMatClose(v, [
      1, 0, 0, 0,
      0, 0, -1, 0,
      0, 1, 0, 0,
      0, 0, 10, 1,
    ]);

    const p = mat4PerspectiveExt(90, 2, 1, 101);
    expectMatClose(p, [
      0.5, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 101 / 100, 1,
      0, 0, -101 / 100, 0,
    ]);

    expectMatClose(mat4Ortho(320, 240), [
      2 / 320, 0, 0, 0,
      0, -2 / 240, 0, 0,
      0, 0, 1 / 31999, 0,
      0, 0, -1 / 31999, 1,
    ]);

    expectMatClose(mat4Perspective(320, 240), [
      2, 0, 0, 0,
      0, 2 * (320 / 240), 0, 0,
      0, 0, 32000 / 31999, 1,
      0, 0, -32000 / 31999, 0,
    ]);
  });
});

describe("3D state, transform stack, textures, and geometry", () => {
  test("d3d_start/end, depth clamping, zwrite guard, fog, lights, and culling", () => {
    const gfx = new Recording3DGfx();
    const pack = fixturePack({
      objects: {
        ctrl: {
          events: {
            create: `
              global.s1 = d3d_start()
              d3d_set_depth(99999)
              d3d_set_zwriteenable(0)
              d3d_set_culling(1)
              d3d_set_lighting(1)
              d3d_set_shading(0)
              d3d_set_fog(1, $ff0000, 10, 200)
              d3d_light_define_ambient($112233)
              d3d_light_define_point(1, 10, 20, 30, 500, c_white)
              d3d_light_define_direction(2, 0, 0, -1, $00ff00)
              d3d_light_enable(1, 1)
              d3d_light_enable(2, 1)
              global.s2 = d3d_end()
              d3d_set_depth(500)
              d3d_set_zwriteenable(1)
            `,
          },
        },
      },
      rooms: { r: { instances: [["ctrl", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    expect(global(g, "s1")).toBe(1);
    expect(global(g, "s2")).toBe(1);
    expect(g.d3d.active).toBe(false);
    expect(g.d3d.depth).toBe(0);
    // zwriteenable(1) after d3d_end() is ignored per OpenGMK.
    expect(g.d3d.zwrite).toBe(false);
    expect(gfx.log).toContainEqual({ kind: "depth", args: [16000] });
    expect(gfx.log).toContainEqual({ kind: "zwrite", args: [false] });
    expect(gfx.log).toContainEqual({ kind: "culling", args: [true] });
    expect(gfx.log).toContainEqual({ kind: "lighting", args: [true] });
    expect(gfx.log).toContainEqual({ kind: "shading", args: [false] });
    expect(gfx.log).toContainEqual({ kind: "fog", args: [true, 0xff0000, 10, 200] });
    expect(gfx.log).toContainEqual({ kind: "ambient", args: [0x112233] });
    expect(gfx.log).toContainEqual({ kind: "light", args: [1, true, 10, 20, 30, 500, 0xffffff] });
    expect(gfx.log).toContainEqual({ kind: "light", args: [2, false, 0, 0, -1, 0, 0x00ff00] });
    expect(gfx.log).toContainEqual({ kind: "lightEnable", args: [1, true] });
    expect(gfx.log).toContainEqual({ kind: "lightEnable", args: [2, true] });
  });

  test("transform stack push/pop/top/discard/empty/clear", () => {
    const gfx = new Recording3DGfx();
    const pack = fixturePack({
      objects: {
        ctrl: {
          events: {
            create: `
              global.e0 = d3d_transform_stack_empty()
              d3d_transform_set_translation(5, 6, 7)
              global.p1 = d3d_transform_stack_push()
              global.e1 = d3d_transform_stack_empty()
              d3d_transform_add_translation(1, 2, 3)
              global.t1 = d3d_transform_stack_top()
              d3d_transform_set_identity()
              global.pop1 = d3d_transform_stack_pop()
              global.pop2 = d3d_transform_stack_pop()
            `,
          },
        },
      },
      rooms: { r: { instances: [["ctrl", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    expect(global(g, "e0")).toBe(1);
    expect(global(g, "p1")).toBe(1);
    expect(global(g, "e1")).toBe(0);
    expect(global(g, "t1")).toBe(1);
    expect(global(g, "pop1")).toBe(1);
    expect(global(g, "pop2")).toBe(0);
    expectMatClose(g.d3d.modelMatrix, Array.from(mat4Translation(5, 6, 7)));
  });

  test("d3d_draw_block, wall, floor, cylinder, cone, ellipsoid emit OpenGMK geometry", () => {
    const gfx = new Recording3DGfx();
    const pack = fixturePack({
      sprites: [
        {
          name: "sprWall",
          width: 16,
          height: 16,
          originX: 0,
          originY: 0,
          bbox: { left: 0, right: 15, top: 0, bottom: 15 },
          precise: false,
          masks: [],
          frames: [{ page: 0, x: 4, y: 8, w: 16, h: 16 }],
        },
      ],
      objects: {
        ctrl: {
          sprite: 0,
          events: {
            create: `
              image_index = 0
              global.tex = sprite_get_texture(sprWall, -1)
              global.texOk = texture_exists(global.tex)
              draw_set_color(c_white)
              d3d_draw_block(0, 0, 0, 10, 20, 30, -1, 1, 1)
              d3d_draw_wall(0, 0, 10, 10, 0, 0, global.tex, 2, 3)
              d3d_draw_floor(0, 0, 0, 10, 10, 0, global.tex, 4, 5)
              d3d_draw_cylinder(0, 0, 0, 10, 10, 20, -1, 1, 1, 1, 8)
              d3d_draw_cone(0, 0, 0, 10, 10, 20, -1, 1, 1, 1, 8)
              d3d_draw_ellipsoid(0, 0, 0, 10, 10, 10, -1, 1, 1, 6)
            `,
          },
        },
      },
      rooms: { r: { instances: [["ctrl", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    expect(global(g, "tex")).toBe(1);
    expect(global(g, "texOk")).toBe(1);
    // Block emits 6 faces * 6 triangle vertices = 36 verts across 6 draws.
    const blockVerts = gfx.draws3d.slice(0, 6).reduce((acc, d) => acc + d.vertices.length / 12, 0);
    expect(blockVerts).toBe(36);
    // Wall is draw index 6: 2 triangles = 6 vertices, textured with sprWall's AtlasRect.
    const wall = gfx.draws3d[6]!;
    expect(wall.img).toEqual({ page: 0, x: 4, y: 8, w: 16, h: 16 });
    expect(wall.vertices.length / 12).toBe(6);
    // Wall normal for (0,0)->(10,0): nx = 0, ny = -1, nz = 0.
    expect(wall.vertices[3]).toBeCloseTo(0);
    expect(wall.vertices[4]).toBeCloseTo(-1);
    expect(wall.vertices[5]).toBeCloseTo(0);
    // Floor is draw index 7: 6 vertices, normal (0, 0, 1).
    const floor = gfx.draws3d[7]!;
    expect(floor.vertices.length / 12).toBe(6);
    expect(floor.vertices[5]).toBeCloseTo(1);
    // Cylinder (closed, 8 steps): top cap + side strip + bottom cap = 3 draws.
    // Cone (closed, 8 steps): side strip + bottom cap = 2 draws.
    // Ellipsoid (6 steps): rowCount = 3 strips = 3 draws.
    expect(gfx.draws3d.length).toBe(6 + 1 + 1 + 3 + 2 + 3);
  });

  test("drawRoom sets depth per instance when 3D is active", () => {
    const gfx = new Recording3DGfx();
    const pack = fixturePack({
      objects: {
        a: {
          events: {
            create: "d3d_start(); depth = 100",
            draw: "d3d_draw_wall(0, 0, 10, 10, 0, 0, -1, 1, 1)",
          },
        },
        b: {
          events: {
            create: "depth = -50",
            draw: "d3d_draw_wall(0, 0, 10, 10, 0, 0, -1, 1, 1)",
          },
        },
      },
      rooms: { r: { instances: [["b", 0, 0], ["a", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    gfx.log.length = 0;
    g.drawRoom();
    const depths = gfx.log.filter((e) => e.kind === "depth").map((e) => e.args[0]);
    // Background (12000), instance a (100), instance b (-50), foreground (-12000).
    expect(depths).toEqual([12000, 100, -50, -12000]);
  });
});
