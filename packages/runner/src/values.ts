/** A GML value: Game Maker 6/7 has only reals and strings. */
export type Value = number | string;

/** A variable holds one value or, once indexed, an array of them (`a` then means `a[0]`). */
export type Slot = Value | Value[];

/** A runtime error in game code, reported the way the original runner would name it. */
export class GmlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GmlError";
  }
}

/** An engine feature the runner does not have yet. Thrown instead of guessing a behaviour. */
export class NotImplemented extends GmlError {
  constructor(feature: string) {
    super(`Not implemented in the runner: ${feature}`);
    this.name = "NotImplemented";
  }
}

/** GML truth: a real of 0.5 or more. */
export const truthy = (v: Value): boolean => typeof v === "number" && v >= 0.5;

/** Game Maker's `round`: halves go to the even neighbour (Delphi's banker's rounding). */
export function gmRound(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}

export function toNumber(v: Value, what = "a real"): number {
  if (typeof v !== "number") throw new GmlError(`Expected ${what}, got the string ${JSON.stringify(v)}`);
  return v;
}

export function toInt(v: Value, what?: string): number {
  return gmRound(toNumber(v, what));
}

/**
 * Built-in function argument coercion, matching OpenGMK (`gml/kernel.rs` `_arg_into!`,
 * `gml/value.rs` `From<Value>`): a string where a real/int is expected yields 0, and a real
 * where a string/bytes is expected yields `""`.
 */
export const coerceNum = (v: Value | undefined): number => (typeof v === "number" ? v : 0);
export const coerceInt = (v: Value | undefined): number => (typeof v === "number" ? gmRound(v) : 0);
export const coerceStr = (v: Value | undefined): string => (typeof v === "string" ? v : "");

export const argNum = (a: Value[], i: number): number => coerceNum(a[i]);
export const argInt = (a: Value[], i: number): number => coerceInt(a[i]);
export const argStr = (a: Value[], i: number): string => coerceStr(a[i]);
export const argFlag = (a: Value[], i: number): boolean => truthy(a[i] ?? 0);

/** `string(x)`: whole numbers print without decimals, others with two. */
export function gmString(v: Value): string {
  if (typeof v === "string") return v;
  if (Number.isInteger(v)) return String(v);
  return v.toFixed(2);
}

/**
 * The game's random number generator. Game Maker 6/7 seeds from the clock, so no fixed sequence is
 * "the original"; this linear congruential generator uses Delphi's constants and is seedable so
 * tests are reproducible.
 */
export class Rng {
  private state: number;
  private readonly deterministic: boolean;
  constructor(seed?: number) {
    this.deterministic = seed !== undefined;
    this.state = (seed ?? (Date.now() ^ ((Math.random() * 0x100000000) >>> 0))) >>> 0;
  }
  /** A real in [0, 1). */
  next(): number {
    this.state = (Math.imul(this.state, 0x08088405) + 1) >>> 0;
    return this.state / 0x100000000;
  }
  seed(seed: number): void {
    this.state = seed >>> 0;
  }
  getSeed(): number {
    return this.state | 0;
  }
  randomize(): number {
    if (this.deterministic) {
      this.state = (Math.imul(this.state ^ 0x9e3779b9, 0x85ebca6b) + 1) >>> 0;
    } else {
      this.state = (Date.now() ^ ((Math.random() * 0x100000000) >>> 0)) >>> 0;
    }
    return this.state | 0;
  }
}
