import type { Builtin } from "../interp.ts";
import {
  mat4Identity,
  mat4RotationAxis,
  mat4RotationX,
  mat4RotationY,
  mat4RotationZ,
  mat4Scaling,
  mat4Translation,
} from "../d3d.ts";
import { argFlag as flag, argInt as int, argNum as num, type Value } from "../values.ts";

export const functions: Record<string, Builtin> = {
  // ---- Mode & State ----
  d3d_start: (g) => {
    g.d3d.setActive(true);
    return 1;
  },
  d3d_end: (g) => {
    g.d3d.setActive(false);
    return 1;
  },
  d3d_set_perspective: (g, _f, a) => {
    g.d3d.setPerspective(flag(a, 0));
  },
  d3d_set_hidden: (g, _f, a) => {
    g.d3d.setHidden(flag(a, 0));
  },
  d3d_set_depth: (g, _f, a) => {
    g.d3d.setDepth(num(a, 0));
  },
  d3d_set_zwriteenable: (g, _f, a) => {
    g.d3d.setZWrite(flag(a, 0));
  },
  d3d_set_lighting: (g, _f, a) => {
    g.d3d.setLighting(flag(a, 0));
  },
  d3d_set_shading: (g, _f, a) => {
    g.d3d.setShading(flag(a, 0));
  },
  d3d_set_fog: (g, _f, a) => {
    g.d3d.setFog(flag(a, 0), int(a, 1), num(a, 2), num(a, 3));
  },
  d3d_set_culling: (g, _f, a) => {
    g.d3d.setCulling(flag(a, 0));
  },

  // ---- Projections ----
  d3d_set_projection: (g, _f, a) => {
    g.d3d.setProjection(
      num(a, 0), num(a, 1), num(a, 2),
      num(a, 3), num(a, 4), num(a, 5),
      num(a, 6), num(a, 7), num(a, 8),
    );
  },
  d3d_set_projection_ext: (g, _f, a) => {
    g.d3d.setProjectionExt(
      num(a, 0), num(a, 1), num(a, 2),
      num(a, 3), num(a, 4), num(a, 5),
      num(a, 6), num(a, 7), num(a, 8),
      num(a, 9), num(a, 10), num(a, 11), num(a, 12),
    );
  },
  d3d_set_projection_ortho: (g, _f, a) => {
    g.d3d.setProjectionOrtho(num(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4));
  },
  d3d_set_projection_perspective: (g, _f, a) => {
    g.d3d.setProjectionPerspective(num(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4));
  },

  // ---- Transform Matrix & Stack ----
  d3d_transform_set_identity: (g) => {
    g.d3d.setModelMatrix(mat4Identity());
  },
  d3d_transform_set_translation: (g, _f, a) => {
    g.d3d.setModelMatrix(mat4Translation(num(a, 0), num(a, 1), num(a, 2)));
  },
  d3d_transform_set_scaling: (g, _f, a) => {
    g.d3d.setModelMatrix(mat4Scaling(num(a, 0), num(a, 1), num(a, 2)));
  },
  d3d_transform_set_rotation_x: (g, _f, a) => {
    g.d3d.setModelMatrix(mat4RotationX(num(a, 0)));
  },
  d3d_transform_set_rotation_y: (g, _f, a) => {
    g.d3d.setModelMatrix(mat4RotationY(num(a, 0)));
  },
  d3d_transform_set_rotation_z: (g, _f, a) => {
    g.d3d.setModelMatrix(mat4RotationZ(num(a, 0)));
  },
  d3d_transform_set_rotation_axis: (g, _f, a) => {
    g.d3d.setModelMatrix(mat4RotationAxis(num(a, 0), num(a, 1), num(a, 2), num(a, 3)));
  },
  d3d_transform_add_translation: (g, _f, a) => {
    g.d3d.multModelMatrix(mat4Translation(num(a, 0), num(a, 1), num(a, 2)));
  },
  d3d_transform_add_scaling: (g, _f, a) => {
    g.d3d.multModelMatrix(mat4Scaling(num(a, 0), num(a, 1), num(a, 2)));
  },
  d3d_transform_add_rotation_x: (g, _f, a) => {
    g.d3d.multModelMatrix(mat4RotationX(num(a, 0)));
  },
  d3d_transform_add_rotation_y: (g, _f, a) => {
    g.d3d.multModelMatrix(mat4RotationY(num(a, 0)));
  },
  d3d_transform_add_rotation_z: (g, _f, a) => {
    g.d3d.multModelMatrix(mat4RotationZ(num(a, 0)));
  },
  d3d_transform_add_rotation_axis: (g, _f, a) => {
    g.d3d.multModelMatrix(mat4RotationAxis(num(a, 0), num(a, 1), num(a, 2), num(a, 3)));
  },
  d3d_transform_stack_clear: (g) => {
    g.d3d.stackClear();
  },
  d3d_transform_stack_empty: (g) => (g.d3d.stackEmpty() ? 1 : 0),
  d3d_transform_stack_push: (g) => (g.d3d.stackPush() ? 1 : 0),
  d3d_transform_stack_pop: (g) => (g.d3d.stackPop() ? 1 : 0),
  d3d_transform_stack_top: (g) => (g.d3d.stackTop() ? 1 : 0),
  d3d_transform_stack_discard: (g) => (g.d3d.stackDiscard() ? 1 : 0),

  // ---- Lights ----
  d3d_light_define_ambient: (g, _f, a) => {
    g.d3d.setAmbient(int(a, 0));
  },
  d3d_light_define_direction: (g, _f, a) => {
    g.d3d.setLight(int(a, 0), false, num(a, 1), num(a, 2), num(a, 3), 0, int(a, 4));
  },
  d3d_light_define_point: (g, _f, a) => {
    g.d3d.setLight(int(a, 0), true, num(a, 1), num(a, 2), num(a, 3), num(a, 4), int(a, 5));
  },
  d3d_light_enable: (g, _f, a) => {
    g.d3d.setLightEnable(int(a, 0), flag(a, 1));
  },

  // ---- 3D Primitives ----
  d3d_primitive_begin: (g, _f, a) => {
    g.d3d.primitiveBegin(int(a, 0), -1);
  },
  d3d_primitive_begin_texture: (g, _f, a) => {
    g.d3d.primitiveBegin(int(a, 0), int(a, 1));
  },
  d3d_primitive_end: (g) => {
    g.d3d.primitiveEnd();
  },
  d3d_vertex: (g, _f, a) => {
    g.d3d.vertex(num(a, 0), num(a, 1), num(a, 2), 0, 0, 0, 0, 0, g.draw.color, g.draw.alpha);
  },
  d3d_vertex_color: (g, _f, a) => {
    g.d3d.vertex(num(a, 0), num(a, 1), num(a, 2), 0, 0, 0, 0, 0, int(a, 3), num(a, 4));
  },
  d3d_vertex_texture: (g, _f, a) => {
    g.d3d.vertex(num(a, 0), num(a, 1), num(a, 2), 0, 0, 0, num(a, 3), num(a, 4), g.draw.color, g.draw.alpha);
  },
  d3d_vertex_texture_color: (g, _f, a) => {
    g.d3d.vertex(num(a, 0), num(a, 1), num(a, 2), 0, 0, 0, num(a, 3), num(a, 4), int(a, 5), num(a, 6));
  },
  d3d_vertex_normal: (g, _f, a) => {
    g.d3d.vertex(num(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), num(a, 5), 0, 0, g.draw.color, g.draw.alpha);
  },
  d3d_vertex_normal_color: (g, _f, a) => {
    g.d3d.vertex(num(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), num(a, 5), 0, 0, int(a, 6), num(a, 7));
  },
  d3d_vertex_normal_texture: (g, _f, a) => {
    g.d3d.vertex(
      num(a, 0), num(a, 1), num(a, 2),
      num(a, 3), num(a, 4), num(a, 5),
      num(a, 6), num(a, 7),
      g.draw.color, g.draw.alpha,
    );
  },
  d3d_vertex_normal_texture_color: (g, _f, a) => {
    g.d3d.vertex(
      num(a, 0), num(a, 1), num(a, 2),
      num(a, 3), num(a, 4), num(a, 5),
      num(a, 6), num(a, 7),
      int(a, 8), num(a, 9),
    );
  },

  // ---- High-level 3D Shapes ----
  d3d_draw_block: (g, _f, a) => {
    g.d3d.drawBlock(
      num(a, 0), num(a, 1), num(a, 2),
      num(a, 3), num(a, 4), num(a, 5),
      int(a, 6), num(a, 7), num(a, 8),
    );
  },
  d3d_draw_cylinder: (g, _f, a) => {
    g.d3d.drawCylinder(
      num(a, 0), num(a, 1), num(a, 2),
      num(a, 3), num(a, 4), num(a, 5),
      int(a, 6), num(a, 7), num(a, 8),
      flag(a, 9), int(a, 10),
    );
  },
  d3d_draw_cone: (g, _f, a) => {
    g.d3d.drawCone(
      num(a, 0), num(a, 1), num(a, 2),
      num(a, 3), num(a, 4), num(a, 5),
      int(a, 6), num(a, 7), num(a, 8),
      flag(a, 9), int(a, 10),
    );
  },
  d3d_draw_ellipsoid: (g, _f, a) => {
    g.d3d.drawEllipsoid(
      num(a, 0), num(a, 1), num(a, 2),
      num(a, 3), num(a, 4), num(a, 5),
      int(a, 6), num(a, 7), num(a, 8),
      int(a, 9),
    );
  },
  d3d_draw_wall: (g, _f, a) => {
    g.d3d.drawWall(
      num(a, 0), num(a, 1), num(a, 2),
      num(a, 3), num(a, 4), num(a, 5),
      int(a, 6), num(a, 7), num(a, 8),
    );
  },
  d3d_draw_floor: (g, _f, a) => {
    g.d3d.drawFloor(
      num(a, 0), num(a, 1), num(a, 2),
      num(a, 3), num(a, 4), num(a, 5),
      int(a, 6), num(a, 7), num(a, 8),
    );
  },

  // ---- Textures ----
  sprite_get_texture: (g, f, a) => {
    const spr = int(a, 0);
    let sub = int(a, 1);
    if (sub < 0) sub = Math.floor(f.self.image_index);
    return g.d3d.spriteGetTexture(spr, sub);
  },
  background_get_texture: (g, _f, a) => g.d3d.backgroundGetTexture(int(a, 0)),
  texture_exists: (g, _f, a) => (g.d3d.textureExists(int(a, 0)) ? 1 : 0),
  texture_get_width: () => 1,
  texture_get_height: () => 1,
  texture_set_repeat: (g, _f, a) => {
    g.d3d.setTextureRepeat(flag(a, 0));
  },
  texture_set_blending: (g, _f, a) => {
    g.d3d.setTextureBlend(flag(a, 0));
  },
};
