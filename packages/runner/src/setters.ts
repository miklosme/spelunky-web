import { GmlError, gmRound, type Value } from "./values.ts";

/**
 * Type conversions for built-in variable setters, matching OpenGMK's `set_instance_var`
 * (`gml/runtime.rs:1245-1558`) and `From<Value>` / `Value::round` / `Value::is_truthy`
 * (`gml/value.rs:150-172, 487-535`).
 *
 * Game Maker silently coerces wrong-typed assignments to built-in variables instead of throwing:
 * - Numeric (real) setters coerce strings to `0`.
 * - Integer setters round reals with banker's rounding (`gmRound`) and coerce strings to `0`.
 * - Boolean setters treat reals `>= 0.5` as true and everything else (including strings) as false.
 * - String setters coerce reals to `""` (not `"0"`).
 */

/** Real built-in variable setter (`Real::from(value)` / `f64::from(value)`): strings become `0`. */
export const setterReal = (v: Value): number => (typeof v === "number" ? v : 0);

/**
 * Integer built-in variable setter (`i32::from(value)` / `value.round().to_i32()`):
 * banker's rounding wrapped to signed 32-bit integer range (matching Rust `as i64 as i32`),
 * strings become `0`.
 */
export const setterInt = (v: Value): number => {
  if (typeof v !== "number") return 0;
  const r = gmRound(v);
  if (Number.isNaN(r)) return 0;
  if (r >= 9223372036854775808) return -1; // i64::MAX as i32
  if (r <= -9223372036854775808) return 0; // i64::MIN as i32
  return r | 0;
};

/** Boolean built-in variable setter (`value.is_truthy()`): reals `>= 0.5`, strings are `false`. */
export const setterBool = (v: Value): boolean => typeof v === "number" && v >= 0.5;

/** String built-in variable setter (`gml::String::from(value)`): reals become `""`. */
export const setterString = (v: Value): string => (typeof v === "string" ? v : "");

/** `room_speed` setter (`gml/runtime.rs:1390-1396`): rounds to integer, throws if `<= 0`. */
export const setterRoomSpeed = (v: Value): number => {
  const speed = setterInt(v);
  if (speed <= 0) throw new GmlError(`Invalid room speed: ${speed}`);
  return speed;
};

/** `keyboard_key` / `keyboard_lastkey` setter (`gml/runtime.rs:1529-1540`): `u8` in `0..=255`, else ignored. */
export const setterKeyCode = (v: Value): number | null => {
  const code = setterInt(v);
  return code >= 0 && code <= 255 ? code : null;
};

/** `mouse_button` / `mouse_lastbutton` setter (`gml/runtime.rs:1513-1528`): `1 | 2 | 3`, else ignored. */
export const setterMouseButton = (v: Value): number | null => {
  const mb = setterInt(v);
  return mb === 1 || mb === 2 || mb === 3 ? mb : null;
};
