import { describe, expect, test } from "bun:test";
import { global, run } from "./fixture.ts";

describe("bgm.dll native return values and error messages", () => {
  test("empty QP node succeeds on unload/stop/pause/unpause while invalid handles and QP fade set native errors", () => {
    const g = run(`
      dll = "bgm.dll";
      f_init = external_define(dll, "bgm_Init", dll_cdecl, ty_real, 5, ty_real, ty_real, ty_real, ty_real, ty_real);
      f_unload_id = external_define(dll, "bgm_UnloadById", dll_cdecl, ty_real, 1, ty_real);
      f_unload_fn = external_define(dll, "bgm_UnloadByFname", dll_cdecl, ty_real, 1, ty_string);
      f_stop_id = external_define(dll, "bgm_StopById", dll_cdecl, ty_real, 1, ty_real);
      f_stop_fn = external_define(dll, "bgm_StopByFname", dll_cdecl, ty_real, 1, ty_string);
      f_pause_id = external_define(dll, "bgm_PauseById", dll_cdecl, ty_real, 1, ty_real);
      f_pause_fn = external_define(dll, "bgm_PauseByFname", dll_cdecl, ty_real, 1, ty_string);
      f_unpause_id = external_define(dll, "bgm_UnpauseById", dll_cdecl, ty_real, 1, ty_real);
      f_unpause_fn = external_define(dll, "bgm_UnpauseByFname", dll_cdecl, ty_real, 1, ty_string);
      f_play_id = external_define(dll, "bgm_PlayById", dll_cdecl, ty_real, 2, ty_real, ty_real);
      f_fade_id = external_define(dll, "bgm_FadeVolById", dll_cdecl, ty_real, 3, ty_real, ty_real, ty_real);
      f_ispl_id = external_define(dll, "bgm_IsPlayingById", dll_cdecl, ty_real, 1, ty_real);
      f_geta_id = external_define(dll, "bgm_GetAttrById", dll_cdecl, ty_string, 2, ty_real, ty_string);
      f_seta_id = external_define(dll, "bgm_SetAttrById", dll_cdecl, ty_real, 3, ty_real, ty_string, ty_string);
      f_err = external_define(dll, "bgm_Error", dll_cdecl, ty_string, 0);

      external_call(f_init, -1, 44100, 0, 0, window_handle());

      // Empty QP node (id 0 / "") returns 1 with no error on unload, stop, pause, unpause
      // (verified at bgm.dll:0x6d743f37, 0x6d744359, 0x6d7444fe, 0x6d7445f7).
      global.r_u0 = external_call(f_unload_id, 0);
      global.r_s0 = external_call(f_stop_id, 0);
      global.r_p0 = external_call(f_pause_id, 0);
      global.r_up0 = external_call(f_unpause_id, 0);
      global.r_ispl0 = external_call(f_ispl_id, 0);

      // Invalid IDs / filenames return 0 and set exact native errors
      global.r_u9 = external_call(f_unload_id, 99);
      global.e_u9 = external_call(f_err);
      global.e_u9_cleared = external_call(f_err); // second read clears body only
      global.r_uf = external_call(f_unload_fn, "missing.mod");
      global.e_uf = external_call(f_err);

      global.r_s9 = external_call(f_stop_id, 99);
      global.e_s9 = external_call(f_err);
      global.r_sf = external_call(f_stop_fn, "missing.mod");
      global.e_sf = external_call(f_err);

      global.r_pf = external_call(f_pause_fn, "missing.mod");
      global.e_pf = external_call(f_err);

      global.r_upf = external_call(f_unpause_fn, "missing.mod");
      global.e_upf = external_call(f_err);

      // bgm_PlayById does NOT resolve id 0 to QP (bgm.dll:0x6d7440a5)
      global.r_pl0 = external_call(f_play_id, 0, 1);
      global.e_pl0 = external_call(f_err);
      global.r_pl = external_call(f_play_id, 99, 1);
      global.e_pl = external_call(f_err);

      // bgm_FadeVolById(0, ...) sets "QP song not loaded." (bgm.dll:0x6d74206d)
      global.r_fd = external_call(f_fade_id, 0, 0, 500);
      global.e_fd = external_call(f_err);

      // bgm_IsPlayingById(99) returns 0xffffffff (zero-extended DWORD -1, bgm.dll:0x6d744734)
      global.r_ispl99 = external_call(f_ispl_id, 99);
      global.e_ispl99 = external_call(f_err);

      // bgm_GetAttrById / SetAttrById on invalid song or unknown attr
      global.a_inv = external_call(f_geta_id, 99, "cvolume");
      global.e_ainv = external_call(f_err);
      global.a_unk = external_call(f_geta_id, 0, "bogus");
      global.e_aunk = external_call(f_err);
      global.sa_inv = external_call(f_seta_id, 99, "cvolume", "50");
      global.sa_rng = external_call(f_seta_id, 0, "cvolume", "200");
      global.e_sarng = external_call(f_err);
    `);

    expect(global(g, "r_u0")).toBe(1);
    expect(global(g, "r_s0")).toBe(1);
    expect(global(g, "r_p0")).toBe(1);
    expect(global(g, "r_up0")).toBe(1);
    expect(global(g, "r_ispl0")).toBe(0);

    expect(global(g, "r_u9")).toBe(0);
    expect(global(g, "e_u9")).toBe("Failed to unload song - Invalid ID or filename.");
    expect(global(g, "e_u9_cleared")).toBe("Failed to unload song - ");
    expect(global(g, "r_uf")).toBe(0);
    expect(global(g, "e_uf")).toBe("Failed to unload song - Invalid ID or filename.");

    expect(global(g, "r_s9")).toBe(0);
    expect(global(g, "e_s9")).toBe("Failed to stop song - Invalid song ID or filename.");
    expect(global(g, "r_sf")).toBe(0);
    expect(global(g, "e_sf")).toBe("Failed to stop song - Invalid song ID or filename.");

    expect(global(g, "r_pf")).toBe(0);
    expect(global(g, "e_pf")).toBe("Failed to pause song - Invalid song ID or filename.");

    expect(global(g, "r_upf")).toBe(0);
    expect(global(g, "e_upf")).toBe("Failed to unpause song - Invalid song ID or filename.");

    expect(global(g, "r_pl0")).toBe(0);
    expect(global(g, "e_pl0")).toBe("Failed to play song - Invalid song ID.");
    expect(global(g, "r_pl")).toBe(0);
    expect(global(g, "e_pl")).toBe("Failed to play song - Invalid song ID.");

    expect(global(g, "r_fd")).toBe(0);
    expect(global(g, "e_fd")).toBe("Failed to fade volume - QP song not loaded.");

    expect(global(g, "r_ispl99")).toBe(0xffffffff);
    expect(global(g, "e_ispl99")).toBe("Failed to get playing status of song - Invalid song ID or filename.");

    expect(global(g, "a_inv")).toBe("-1000000");
    expect(global(g, "e_ainv")).toBe("Failed to access attribute - Invalid song ID or filename.");
    expect(global(g, "a_unk")).toBe("-1000000");
    expect(global(g, "e_aunk")).toBe('Failed to access attribute - "bogus" is not a valid attribute name.');
    expect(global(g, "sa_inv")).toBe(0);
    expect(global(g, "sa_rng")).toBe(0);
    expect(global(g, "e_sarng")).toBe("Failed to set channel volume - Value (200) not between 0 and 100.");
  });
});
