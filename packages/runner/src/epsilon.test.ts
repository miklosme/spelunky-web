import { describe, expect, test } from "bun:test";
import { global, run } from "./fixture.ts";

describe("real comparison epsilon (1e-13)", () => {
  test("all six comparison operators at and around the 1e-13 boundary", () => {
    const g = run(`
      var eps, half_eps, just_in, boss_spd;
      eps = 0.0000000000001;      // 1e-13
      half_eps = eps * 0.5;       // 5e-14
      just_in = eps * 0.9;        // 9e-14
      boss_spd = eps * 0.012;     // 1.2e-15

      // Within epsilon (|a - b| < 1e-13): treated as equal
      global.eq_in = (1.0 == 1.0 + half_eps);
      global.ne_in = (1.0 != 1.0 + half_eps);
      global.lt_in = (1.0 < 1.0 + half_eps);
      global.le_in = (1.0 <= 1.0 + half_eps);
      global.gt_in = (1.0 + half_eps > 1.0);
      global.ge_in = (1.0 >= 1.0 + half_eps);

      // Exactly at +1e-13 boundary (a - b == 1e-13 and b - a == -1e-13)
      global.eq_at = (eps == 0);
      global.ne_at = (eps != 0);
      global.gt_at = (eps > 0);
      global.le_at = (eps <= 0);
      global.lt_at = (0 < eps);
      global.ge_at = (0 >= eps);

      // Just inside boundary (9e-14 < 1e-13)
      global.eq_just_in = (just_in == 0);
      global.ne_just_in = (just_in != 0);
      global.gt_just_in = (just_in > 0);
      global.le_just_in = (just_in <= 0);
      global.lt_just_in = (0 < just_in);
      global.ge_just_in = (0 >= just_in);

      // Negative side: exactly at -1e-13
      global.eq_neg_at = (-eps == 0);
      global.ne_neg_at = (-eps != 0);
      global.lt_neg_at = (-eps < 0);
      global.ge_neg_at = (-eps >= 0);
      global.gt_neg_at = (0 > -eps);
      global.le_neg_at = (0 <= -eps);

      // Negative side: just inside (-9e-14)
      global.eq_neg_in = (-just_in == 0);
      global.ne_neg_in = (-just_in != 0);
      global.lt_neg_in = (-just_in < 0);
      global.ge_neg_in = (-just_in >= 0);
      global.gt_neg_in = (0 > -just_in);
      global.le_neg_in = (0 <= -just_in);

      // Protoganda: Strings boss deceleration case (~1.2e-15 > 0 is false)
      global.boss_stopped = !(boss_spd > 0);
    `);

    expect(global(g, "eq_in")).toBe(1);
    expect(global(g, "ne_in")).toBe(0);
    expect(global(g, "lt_in")).toBe(0);
    expect(global(g, "le_in")).toBe(1);
    expect(global(g, "gt_in")).toBe(0);
    expect(global(g, "ge_in")).toBe(1);

    expect(global(g, "eq_at")).toBe(0);
    expect(global(g, "ne_at")).toBe(1);
    expect(global(g, "gt_at")).toBe(1);
    expect(global(g, "le_at")).toBe(0);
    expect(global(g, "lt_at")).toBe(1);
    expect(global(g, "ge_at")).toBe(0);

    expect(global(g, "eq_just_in")).toBe(1);
    expect(global(g, "ne_just_in")).toBe(0);
    expect(global(g, "gt_just_in")).toBe(0);
    expect(global(g, "le_just_in")).toBe(1);
    expect(global(g, "lt_just_in")).toBe(0);
    expect(global(g, "ge_just_in")).toBe(1);

    expect(global(g, "eq_neg_at")).toBe(0);
    expect(global(g, "ne_neg_at")).toBe(1);
    expect(global(g, "lt_neg_at")).toBe(1);
    expect(global(g, "ge_neg_at")).toBe(0);
    expect(global(g, "gt_neg_at")).toBe(1);
    expect(global(g, "le_neg_at")).toBe(0);

    expect(global(g, "eq_neg_in")).toBe(1);
    expect(global(g, "ne_neg_in")).toBe(0);
    expect(global(g, "lt_neg_in")).toBe(0);
    expect(global(g, "ge_neg_in")).toBe(1);
    expect(global(g, "gt_neg_in")).toBe(0);
    expect(global(g, "le_neg_in")).toBe(1);

    expect(global(g, "boss_stopped")).toBe(1);
  });

  test("sign() uses 1e-13 tolerance", () => {
    const g = run(`
      var eps, just_in;
      eps = 0.0000000000001;
      just_in = eps * 0.9;
      global.s_pos_at = sign(eps);
      global.s_pos_in = sign(just_in);
      global.s_zero = sign(0);
      global.s_neg_in = sign(-just_in);
      global.s_neg_at = sign(-eps);
      global.s_big_pos = sign(42);
      global.s_big_neg = sign(-0.5);
    `);
    expect(global(g, "s_pos_at")).toBe(1);
    expect(global(g, "s_pos_in")).toBe(0);
    expect(global(g, "s_zero")).toBe(0);
    expect(global(g, "s_neg_in")).toBe(0);
    expect(global(g, "s_neg_at")).toBe(-1);
    expect(global(g, "s_big_pos")).toBe(1);
    expect(global(g, "s_big_neg")).toBe(-1);
  });

  test("switch, truthiness, min/max, and string comparisons remain exact", () => {
    const g = run(`
      var tiny;
      tiny = 0.00000000000001; // 1e-14
      switch (tiny) {
        case 0: global.sw = "matched_zero"; break;
        default: global.sw = "default"; break;
      }
      if (0.5 - tiny) global.truth_below = 1; else global.truth_below = 0;
      if (0.5) global.truth_at = 1; else global.truth_at = 0;
      global.min_exact = min(0, tiny);
      global.max_exact = max(0, tiny);
      global.str_eq = ("abc" == "abc");
      global.str_lt = ("a" < "b");
    `);
    expect(global(g, "sw")).toBe("default");
    expect(global(g, "truth_below")).toBe(0);
    expect(global(g, "truth_at")).toBe(1);
    expect(global(g, "min_exact")).toBe(0);
    expect(global(g, "max_exact")).toBe(1e-14);
    expect(global(g, "str_eq")).toBe(1);
    expect(global(g, "str_lt")).toBe(1);
  });
});
