import type { PackObject } from "./pack.ts";
import { gmRound, type Slot } from "./values.ts";

const DEG = Math.PI / 180;
/** Speeds this close to a whole number snap to it, as in the original runner. */
const SNAP = 0.0001;
const snap = (v: number) => (Math.abs(gmRound(v) - v) < SNAP ? gmRound(v) : v);

export const BBOX_NONE = -100000;

/** One instance of an object in a room. Built-in variables are fields; the game's own are in `vars`. */
export class Instance {
  x: number;
  y: number;
  xprevious: number;
  yprevious: number;
  xstart: number;
  ystart: number;
  hspeed = 0;
  vspeed = 0;
  speed = 0;
  direction = 0;
  friction = 0;
  gravity = 0;
  gravity_direction = 270;
  sprite_index: number;
  mask_index: number;
  image_index = 0;
  image_speed = 1;
  image_xscale = 1;
  image_yscale = 1;
  image_angle = 0;
  image_alpha = 1;
  image_blend = 0xffffff;
  depth: number;
  solid: boolean;
  visible: boolean;
  persistent: boolean;
  alarm: number[] = new Array(12).fill(-1);
  path_index = -1;
  path_position = 0;
  path_positionprevious = 0;
  path_speed = 0;
  path_scale = 1;
  path_orientation = 0;
  path_endaction = 0;
  path_xstart = 0;
  path_ystart = 0;
  timeline_index = -1;
  timeline_position = 0;
  timeline_speed = 1;
  vars: Record<string, Slot> = Object.create(null);

  /** False once destroyed. A destroyed instance stays readable until the end of the step. */
  exists = true;
  /** False while deactivated (`instance_deactivate_*`). Inactive instances skip events and queries. */
  active = true;
  bboxStale = true;
  bboxLeft = BBOX_NONE;
  bboxRight = BBOX_NONE;
  bboxTop = BBOX_NONE;
  bboxBottom = BBOX_NONE;

  isActive(): boolean {
    return this.exists && this.active;
  }

  constructor(
    readonly id: number,
    public object: number,
    def: PackObject,
    x: number,
    y: number,
  ) {
    this.x = this.xprevious = this.xstart = x;
    this.y = this.yprevious = this.ystart = y;
    this.sprite_index = def.sprite;
    this.mask_index = def.mask;
    this.depth = def.depth;
    this.solid = def.solid;
    this.visible = def.visible;
    this.persistent = def.persistent;
  }

  setSpeed(v: number): void {
    this.speed = v;
    this.updateHV();
  }
  setDirection(v: number): void {
    this.direction = v;
    this.updateHV();
  }
  setHspeed(v: number): void {
    if (this.hspeed === v) return;
    this.hspeed = v;
    this.updateSpeedDirection();
  }
  setVspeed(v: number): void {
    if (this.vspeed === v) return;
    this.vspeed = v;
    this.updateSpeedDirection();
  }
  setHV(h: number, v: number): void {
    if (this.hspeed === h && this.vspeed === v) return;
    this.hspeed = h;
    this.vspeed = v;
    this.updateSpeedDirection();
  }
  /** Direction is counter-clockwise with 0 pointing right, on a screen whose y grows downward. */
  private updateHV(): void {
    this.hspeed = snap(Math.cos(this.direction * DEG) * this.speed);
    this.vspeed = snap(-Math.sin(this.direction * DEG) * this.speed);
  }
  private updateSpeedDirection(): void {
    const d = (((Math.atan2(-this.vspeed, this.hspeed) / DEG) % 360) + 360) % 360;
    this.direction = Math.abs(d - gmRound(d)) < SNAP ? gmRound(d) : d;
    this.speed = Math.sqrt(this.hspeed * this.hspeed + this.vspeed * this.vspeed);
  }
}
