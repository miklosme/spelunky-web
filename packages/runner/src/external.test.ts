import { describe, expect, test } from "bun:test";
import { fixtureGame, fixturePack, global, run } from "./fixture.ts";
import { Game } from "./game.ts";
import { NullGfx, SilentMusic } from "./ports.ts";
import { NotImplemented } from "./values.ts";

describe("external DLLs and MusicPort", () => {
  test("constants and window_handle", () => {
    const g = run(`
      global.c0 = dll_cdecl;
      global.c1 = dll_stdcall;
      global.t0 = ty_real;
      global.t1 = ty_string;
      global.hwnd = window_handle();
    `);
    expect(global(g, "c0")).toBe(0);
    expect(global(g, "c1")).toBe(1);
    expect(global(g, "t0")).toBe(0);
    expect(global(g, "t1")).toBe(1);
    expect(Number(global(g, "hwnd"))).toBeGreaterThan(0);
  });

  test("bgm.dll lifecycle, state readback, volume and fades", () => {
    const g = fixtureGame({
      objects: {
        ctrl: {
          events: {
            create: `
              dll = "bgm.dll";
              f_init = external_define(dll, "bgm_Init", dll_cdecl, ty_real, 5, ty_real, ty_real, ty_real, ty_real, ty_real);
              f_load = external_define(dll, "bgm_LoadMod", dll_cdecl, ty_real, 2, ty_string, ty_real);
              f_play = external_define(dll, "bgm_PlayById", dll_cdecl, ty_real, 2, ty_real, ty_real);
              f_pause = external_define(dll, "bgm_PauseById", dll_cdecl, ty_real, 1, ty_real);
              f_unpause = external_define(dll, "bgm_UnpauseById", dll_cdecl, ty_real, 1, ty_real);
              f_stop = external_define(dll, "bgm_StopById", dll_cdecl, ty_real, 1, ty_real);
              f_isp = external_define(dll, "bgm_IsPlayingById", dll_cdecl, ty_real, 1, ty_real);
              f_geta = external_define(dll, "bgm_GetAttrById", dll_cdecl, ty_string, 2, ty_real, ty_string);
              f_seta = external_define(dll, "bgm_SetAttrById", dll_cdecl, ty_real, 3, ty_real, ty_string, ty_string);
              f_fade = external_define(dll, "bgm_FadeVolById", dll_cdecl, ty_real, 3, ty_real, ty_real, ty_real);
              f_fading = external_define(dll, "bgm_VolIsFadingById", dll_cdecl, ty_real, 1, ty_real);
              f_close = external_define(dll, "bgm_Close", dll_cdecl, ty_real, 0);

              global.ok = external_call(f_init, -1, 44100, 0, 0, window_handle());
              song = external_call(f_load, "track.xm", 0);
              global.song = song;
              global.s0 = external_call(f_isp, song);
              external_call(f_play, song, 1);
              global.s1 = external_call(f_isp, song);
              external_call(f_pause, song);
              global.s2 = external_call(f_isp, song);
              external_call(f_unpause, song);
              global.s3 = external_call(f_isp, song);

              external_call(f_seta, song, "cvolume", "50");
              global.vol1 = real(external_call(f_geta, song, "cvolume"));
              external_call(f_fade, song, 0, 100);
              global.fadingStart = external_call(f_fading, song);
            `,
            step: `
              global.fadingNow = external_call(f_fading, song);
              global.volNow = real(external_call(f_geta, song, "cvolume"));
            `,
          },
        },
      },
      rooms: { r0: { speed: 30, instances: [["ctrl", 0, 0]] } },
    });
    expect(global(g, "ok")).toBe(1);
    expect(Number(global(g, "song"))).toBeGreaterThan(0);
    expect(global(g, "s0")).toBe(0); // stopped
    expect(global(g, "s1")).toBe(1); // playing
    expect(global(g, "s2")).toBe(3); // paused (BASS_ACTIVE_PAUSED = 3, bgm.dll:0x6d7446ed)
    expect(global(g, "s3")).toBe(1); // resumed
    expect(global(g, "vol1")).toBe(50);
    expect(global(g, "fadingStart")).toBe(1);

    // 4 steps at 30fps = 133ms > 100ms fade duration
    for (let i = 0; i < 4; i++) g.step();
    expect(global(g, "fadingNow")).toBe(0);
    expect(global(g, "volNow")).toBe(0);
  });

  test("jbfmod.dll loads, plays, sets master volume and reads spectrum", () => {
    const g = run(`
      dll = "jbfmod.dll";
      f_init = external_define(dll, "Init", dll_cdecl, ty_real, 2, ty_real, ty_real);
      f_load = external_define(dll, "LoadSong", dll_cdecl, ty_real, 2, ty_real, ty_string);
      f_play = external_define(dll, "PlaySong", dll_cdecl, ty_real, 1, ty_real);
      f_isp = external_define(dll, "IsPlaying", dll_cdecl, ty_real, 0);
      f_setv = external_define(dll, "SetMasterVolume", dll_cdecl, ty_real, 1, ty_real);
      f_getv = external_define(dll, "GetMasterVolume", dll_cdecl, ty_real, 0);
      f_ispec = external_define(dll, "InitSpectrum", dll_cdecl, ty_real, 0);
      f_gspec = external_define(dll, "GetSpectrum", dll_cdecl, ty_real, 1, ty_real);
      f_gspecm = external_define(dll, "GetSpectrum", dll_cdecl, ty_real, 2, ty_real, ty_real);
      f_stop = external_define(dll, "StopSong", dll_cdecl, ty_real, 0);
      f_close = external_define(dll, "Close", dll_cdecl, ty_real, 0);

      global.r_init = external_call(f_init, 3, 32);
      global.r_load = external_call(f_load, 1, "endless.mod");
      global.r_play = external_call(f_play, 1);
      global.playing = external_call(f_isp);
      external_call(f_setv, 180);
      global.vol = external_call(f_getv);
      external_call(f_ispec);
      global.spec1 = external_call(f_gspec, 4);
      global.specMean = external_call(f_gspecm, 0, 10);
      external_call(f_stop);
      global.afterStop = external_call(f_isp);
      external_call(f_close);
    `);
    expect(global(g, "r_init")).toBe(1);
    expect(global(g, "r_load")).toBe(1);
    expect(global(g, "r_play")).toBe(1);
    expect(global(g, "playing")).toBe(1);
    expect(global(g, "vol")).toBe(180);
    expect(global(g, "spec1")).toBe(0);
    expect(global(g, "specMean")).toBe(0);
    expect(global(g, "afterStop")).toBe(0);
  });

  test("supersound.dll uses string handles and DirectSound volume scale", () => {
    const g = run(`
      dll = "supersound.dll";
      f_init = external_define(dll, "SS_Init", dll_stdcall, ty_string, 0);
      f_load = external_define(dll, "SS_LoadSound", dll_stdcall, ty_string, 1, ty_string);
      f_loop = external_define(dll, "SS_LoopSound", dll_stdcall, ty_string, 1, ty_string);
      f_isp = external_define(dll, "SS_IsSoundPlaying", dll_stdcall, ty_string, 1, ty_string);
      f_isl = external_define(dll, "SS_IsSoundLooping", dll_stdcall, ty_string, 1, ty_string);
      f_setv = external_define(dll, "SS_SetSoundVol", dll_stdcall, ty_string, 2, ty_string, ty_string);
      f_getv = external_define(dll, "SS_GetSoundVol", dll_stdcall, ty_string, 1, ty_string);
      f_free = external_define(dll, "SS_FreeSound", dll_stdcall, ty_string, 1, ty_string);

      global.init = external_call(f_init);
      h = external_call(f_load, "s1lv3.ogg");
      external_call(f_loop, h);
      global.playing = external_call(f_isp, h);
      global.looping = external_call(f_isl, h);
      // Wrapper subtracts 10000: 7500 -> -2500
      external_call(f_setv, h, "-2500");
      global.vol = real(external_call(f_getv, h)) + 10000;
      external_call(f_free, h);
      global.afterFree = external_call(f_isp, h);
    `);
    expect(global(g, "init")).toBe("Yes");
    expect(global(g, "playing")).toBe("1");
    expect(global(g, "looping")).toBe("1");
    expect(global(g, "vol")).toBe(7500);
    expect(global(g, "afterFree")).toBe("-1");
  });

  test("SXMS-3.dll loads and plays Mother.mp3", () => {
    const g = run(`
      dll = "SXMS-3.dll";
      f_init = external_define(dll, "sxms_init", dll_cdecl, ty_real, 2, ty_real, ty_real);
      f_sc = external_define(dll, "sxfmod_system_create", dll_cdecl, ty_real, 0);
      f_so = external_define(dll, "sxfmod_system_setOutput", dll_cdecl, ty_real, 1, ty_real);
      f_si = external_define(dll, "sxfmod_system_init", dll_cdecl, ty_real, 3, ty_real, ty_real, ty_real);
      f_cs = external_define(dll, "sxfmod_system_createSound", dll_cdecl, ty_real, 4, ty_string, ty_real, ty_real, ty_real);
      f_lc = external_define(dll, "sxfmod_sound_setLoopCount", dll_cdecl, ty_real, 2, ty_real, ty_real);
      f_ps = external_define(dll, "sxfmod_system_playSound", dll_cdecl, ty_real, 3, ty_real, ty_real, ty_real);
      f_sv = external_define(dll, "sxfmod_channel_setVolume", dll_cdecl, ty_real, 2, ty_real, ty_real);
      f_gv = external_define(dll, "sxfmod_channel_getVolume", dll_cdecl, ty_real, 1, ty_real);
      f_ip = external_define(dll, "sxfmod_channel_isPlaying", dll_cdecl, ty_real, 1, ty_real);
      f_rel = external_define(dll, "sxfmod_system_release", dll_cdecl, ty_real, 0);

      external_call(f_init, window_handle(), 0);
      external_call(f_sc);
      external_call(f_so, 7);
      external_call(f_si, 2, 0, 0);
      global.created = external_call(f_cs, "Mother.mp3", 0, 0, 1);
      external_call(f_lc, 1, 10000);
      ch = external_call(f_ps, 1, 0, 0);
      global.ch = ch;
      global.playing = external_call(f_ip, ch);
      external_call(f_sv, ch, 0.75);
      global.vol = external_call(f_gv, ch);
      external_call(f_rel);
    `);
    expect(global(g, "created")).toBe(1);
    expect(global(g, "ch")).toBe(1); // SXMS-3.dll:0x6684331e increments chanIdx before storing
    expect(global(g, "playing")).toBe(1);
    expect(global(g, "vol")).toBe(0.75);
  });

  test("jbfmod.dll native return values: slot preservation on missing replacement, error codes, volume 0..256, MM:SS:CC", () => {
    const pack = fixturePack({
      objects: {
        ctrl: {
          events: {
            create: `
              dll = "jbfmod.dll";
              f_init = external_define(dll, "Init", dll_cdecl, ty_real, 2, ty_real, ty_real);
              f_load = external_define(dll, "LoadSong", dll_cdecl, ty_real, 2, ty_real, ty_string);
              f_play = external_define(dll, "PlaySong", dll_cdecl, ty_real, 1, ty_real);
              f_stop = external_define(dll, "StopSong", dll_cdecl, ty_real, 0);
              f_ex   = external_define(dll, "GetSongExists", dll_cdecl, ty_real, 1, ty_real);
              f_cur  = external_define(dll, "GetCurrentSong", dll_cdecl, ty_real, 0);
              f_name = external_define(dll, "GetName", dll_cdecl, ty_string, 1, ty_real);
              f_setv = external_define(dll, "SetMasterVolume", dll_cdecl, ty_real, 1, ty_real);
              f_getv = external_define(dll, "GetMasterVolume", dll_cdecl, ty_real, 0);
              f_tf   = external_define(dll, "GetTimeFormat", dll_cdecl, ty_string, 0);
              f_freq = external_define(dll, "GetFrequency", dll_cdecl, ty_real, 1, ty_real);
              f_spec = external_define(dll, "GetSpectrum", dll_cdecl, ty_real, 1, ty_real);
              f_ispc = external_define(dll, "InitSpectrum", dll_cdecl, ty_real, 0);
              f_ec   = external_define(dll, "GetErrorCode", dll_cdecl, ty_real, 0);
              f_em   = external_define(dll, "GetErrorMessage", dll_cdecl, ty_string, 0);

              // Invalid Init bounds: freq must be 1..3 (err 17), channels 1..512 (err 18)
              global.badFreq = external_call(f_init, 44100, 16);
              global.badFreqCode = external_call(f_ec);
              global.badCh = external_call(f_init, 3, 0);
              global.badChCode = external_call(f_ec);

              // Valid Init clears error code to 0
              global.okInit = external_call(f_init, 3, 16);
              global.okInitCode = external_call(f_ec);
              global.okInitMsg = external_call(f_em);

              // Slot bounds 1..128 (err 23)
              global.loadSlot0 = external_call(f_load, 0, "a.xm");
              global.loadSlot0Code = external_call(f_ec);
              global.loadSlot129 = external_call(f_load, 129, "a.xm");
              global.loadSlot129Code = external_call(f_ec);
              global.playSlot0 = external_call(f_play, 0);
              global.playSlot0Code = external_call(f_ec);

              // Empty valid slot -> err 8
              global.playEmpty = external_call(f_play, 5);
              global.playEmptyCode = external_call(f_ec);
              global.playEmptyMsg = external_call(f_em);

              // Occupied slot preserved when replacement file is missing (jbfmod.dll:0x409f1f..0x409f44)
              global.load1 = external_call(f_load, 1, "a.xm");
              global.play1 = external_call(f_play, 1);
              global.curWhilePlaying = external_call(f_cur);
              global.volAfterPlay = external_call(f_getv);
              global.loadMissingOver1 = external_call(f_load, 1, "missing.xm");
              global.missingCode = external_call(f_ec);
              global.missingMsg = external_call(f_em);
              global.stillExists1 = external_call(f_ex, 1);
              global.stillName1 = external_call(f_name, 1);

              // SetMasterVolume accepts 0..256; rejects 355 (god-came-to-the-cave/illegal-comm) and -1 without changing volume
              global.vol355Ret = external_call(f_setv, 355);
              global.vol355Code = external_call(f_ec);
              global.volAfter355 = external_call(f_getv);
              global.vol200Ret = external_call(f_setv, 200);
              global.volNegRet = external_call(f_setv, -5);
              global.volAfterNeg = external_call(f_getv);

              // GetErrorCode/GetErrorMessage do NOT clear error code
              global.codeStill25 = external_call(f_ec);

              // GetTimeFormat returns MM:SS:CC
              global.tf = external_call(f_tf);

              // GetFrequency checks channel range 0..channels-1
              global.freqBadCh = external_call(f_freq, 16);
              global.freqBadChCode = external_call(f_ec);

              // GetSpectrum before InitSpectrum -> err 9; out of range -> err 24
              global.specInactive = external_call(f_spec, 0);
              global.specInactiveCode = external_call(f_ec);
              external_call(f_ispc);
              global.specBadBand = external_call(f_spec, 512);
              global.specBadBandCode = external_call(f_ec);

              // GetCurrentSong returns 0 when stopped (not -1)
              external_call(f_stop);
              global.curStopped = external_call(f_cur);
            `,
          },
        },
      },
      rooms: { r0: { speed: 30, instances: [["ctrl", 0, 0]] } },
    });
    const g = new Game(pack, { gfx: new NullGfx(), music: new SilentMusic([{ name: "a.xm", file: "a.xm" }]), seed: 1 });
    g.start();

    expect(global(g, "badFreq")).toBe(0);
    expect(global(g, "badFreqCode")).toBe(17);
    expect(global(g, "badCh")).toBe(0);
    expect(global(g, "badChCode")).toBe(18);
    expect(global(g, "okInit")).toBe(1);
    expect(global(g, "okInitCode")).toBe(0);
    expect(global(g, "okInitMsg")).toBe("");

    expect(global(g, "loadSlot0")).toBe(0);
    expect(global(g, "loadSlot0Code")).toBe(23);
    expect(global(g, "loadSlot129")).toBe(0);
    expect(global(g, "loadSlot129Code")).toBe(23);
    expect(global(g, "playSlot0")).toBe(0);
    expect(global(g, "playSlot0Code")).toBe(23);

    expect(global(g, "playEmpty")).toBe(0);
    expect(global(g, "playEmptyCode")).toBe(8);
    expect(global(g, "playEmptyMsg")).toBe("Error 8 - No song in slot");

    expect(global(g, "load1")).toBe(1);
    expect(global(g, "play1")).toBe(1);
    expect(global(g, "curWhilePlaying")).toBe(1);
    expect(global(g, "volAfterPlay")).toBe(256);
    expect(global(g, "loadMissingOver1")).toBe(0);
    expect(global(g, "missingCode")).toBe(2);
    expect(global(g, "missingMsg")).toBe("Error 2 - File not found");
    expect(global(g, "stillExists1")).toBe(1);
    expect(global(g, "stillName1")).toBe("a.xm");

    expect(global(g, "vol355Ret")).toBe(0);
    expect(global(g, "vol355Code")).toBe(25);
    expect(global(g, "volAfter355")).toBe(256);
    expect(global(g, "vol200Ret")).toBe(1);
    expect(global(g, "volNegRet")).toBe(0);
    expect(global(g, "volAfterNeg")).toBe(200);
    expect(global(g, "codeStill25")).toBe(25);

    expect(global(g, "tf")).toBe("00:00:00");
    expect(global(g, "freqBadCh")).toBe(0);
    expect(global(g, "freqBadChCode")).toBe(18);
    expect(global(g, "specInactive")).toBe(0);
    expect(global(g, "specInactiveCode")).toBe(9);
    expect(global(g, "specBadBand")).toBe(0);
    expect(global(g, "specBadBandCode")).toBe(24);
    expect(global(g, "curStopped")).toBe(0);
  });

  test("supersound.dll native return values: No on failed load, 0 on Play/Loop/Stop/Free, paused list, -1 GetSoundVol", () => {
    const pack = fixturePack({
      objects: {
        ctrl: {
          events: {
            create: `
              dll = "supersound.dll";
              f_load  = external_define(dll, "SS_LoadSound", dll_stdcall, ty_string, 1, ty_string);
              f_play  = external_define(dll, "SS_PlaySound", dll_stdcall, ty_string, 1, ty_string);
              f_loop  = external_define(dll, "SS_LoopSound", dll_stdcall, ty_string, 1, ty_string);
              f_stop  = external_define(dll, "SS_StopSound", dll_stdcall, ty_string, 1, ty_string);
              f_free  = external_define(dll, "SS_FreeSound", dll_stdcall, ty_string, 1, ty_string);
              f_pause = external_define(dll, "SS_PauseSound", dll_stdcall, ty_string, 1, ty_string);
              f_ispau = external_define(dll, "SS_IsSoundPaused", dll_stdcall, ty_string, 1, ty_string);
              f_res   = external_define(dll, "SS_ResumeSound", dll_stdcall, ty_string, 1, ty_string);
              f_gvol  = external_define(dll, "SS_GetSoundVol", dll_stdcall, ty_string, 1, ty_string);
              f_spos  = external_define(dll, "SS_SetSoundPosition", dll_stdcall, ty_string, 2, ty_string, ty_string);

              global.missLoad = external_call(f_load, "missing.ogg");
              global.missPlay = external_call(f_play, global.missLoad);
              global.missPause = external_call(f_pause, global.missLoad);
              global.missIsPau = external_call(f_ispau, global.missLoad);
              global.missRes = external_call(f_res, global.missLoad);
              global.missGVol = external_call(f_gvol, global.missLoad);
              global.missSPos = external_call(f_spos, global.missLoad, "0");

              h = external_call(f_load, "ok.ogg");
              global.okLoop = external_call(f_loop, h);
              global.okSPos = external_call(f_spos, h, "100");
              global.pause1 = external_call(f_pause, h);
              global.pause2 = external_call(f_pause, h); // already paused -> "0"
              global.isPau1 = external_call(f_ispau, h);
              global.res1 = external_call(f_res, h);
              global.res2 = external_call(f_res, h); // not paused -> "0"
              global.okStop = external_call(f_stop, h);
              global.okFree = external_call(f_free, h);
            `,
          },
        },
      },
      rooms: { r0: { speed: 30, instances: [["ctrl", 0, 0]] } },
    });
    const g = new Game(pack, { gfx: new NullGfx(), music: new SilentMusic([{ name: "ok.ogg", file: "ok.ogg" }]), seed: 1 });
    g.start();

    expect(global(g, "missLoad")).toBe("No");
    expect(global(g, "missPlay")).toBe("0");
    expect(global(g, "missPause")).toBe("0");
    expect(global(g, "missIsPau")).toBe("0");
    expect(global(g, "missRes")).toBe("0");
    expect(global(g, "missGVol")).toBe("-1");
    expect(global(g, "missSPos")).toBe("0");

    expect(global(g, "okLoop")).toBe("0");
    expect(global(g, "okSPos")).toBe("1");
    expect(global(g, "pause1")).toBe("1");
    expect(global(g, "pause2")).toBe("0");
    expect(global(g, "isPau1")).toBe("1");
    expect(global(g, "res1")).toBe("1");
    expect(global(g, "res2")).toBe("0");
    expect(global(g, "okStop")).toBe("0");
    expect(global(g, "okFree")).toBe("0");
  });

  test("SXMS-3.dll native return values and sxfmod_sound_getFormat (Seizuredome example1)", () => {
    const pack = fixturePack({
      objects: {
        ctrl: {
          events: {
            create: `
              dll = "SXMS-3.dll";
              f_so   = external_define(dll, "sxfmod_system_setOutput", dll_cdecl, ty_real, 1, ty_real);
              f_cs   = external_define(dll, "sxfmod_system_createSound", dll_cdecl, ty_real, 4, ty_string, ty_real, ty_real, ty_real);
              f_rel  = external_define(dll, "sxfmod_sound_release", dll_cdecl, ty_real, 1, ty_real);
              f_len  = external_define(dll, "sxfmod_sound_getLength", dll_cdecl, ty_real, 2, ty_real, ty_real);
              f_fmt  = external_define(dll, "sxfmod_sound_getFormat", dll_cdecl, ty_real, 2, ty_real, ty_real);
              f_ps   = external_define(dll, "sxfmod_system_playSound", dll_cdecl, ty_real, 3, ty_real, ty_real, ty_real);
              f_stop = external_define(dll, "sxfmod_channel_stop", dll_cdecl, ty_real, 1, ty_real);
              f_gpau = external_define(dll, "sxfmod_channel_getPaused", dll_cdecl, ty_real, 1, ty_real);
              f_gvol = external_define(dll, "sxfmod_channel_getVolume", dll_cdecl, ty_real, 1, ty_real);
              f_gpan = external_define(dll, "sxfmod_channel_getPan", dll_cdecl, ty_real, 1, ty_real);
              f_gpos = external_define(dll, "sxfmod_channel_getPosition", dll_cdecl, ty_real, 2, ty_real, ty_real);
              f_ispl = external_define(dll, "sxfmod_channel_isPlaying", dll_cdecl, ty_real, 1, ty_real);
              f_sspc = external_define(dll, "sxfmod_system_getSpectrum", dll_cdecl, ty_real, 3, ty_real, ty_real, ty_real);
              f_stsp = external_define(dll, "sxfmod_system_getSpectrumStereo", dll_cdecl, ty_real, 2, ty_real, ty_real);

              // setOutput rejects <0 or >8
              global.badOut = external_call(f_so, 9);
              global.okOut = external_call(f_so, 7);

              // Invalid sound/channel returns
              global.invRel = external_call(f_rel, 9);
              global.invLen = external_call(f_len, 9, 1);
              global.invFmt = external_call(f_fmt, 9, 0);
              global.invStop = external_call(f_stop, 9);
              global.invPau = external_call(f_gpau, 9);
              global.invVol = external_call(f_gvol, 9);
              global.invPan = external_call(f_gpan, 9);
              global.invPos = external_call(f_gpos, 9, 1);
              global.invIsPl = external_call(f_ispl, 9);

              // Load Mother.mp3 and check sxfmod_sound_getFormat(0, 0..3) + out-of-range
              global.csOk = external_call(f_cs, "Mother.mp3", 0, 0, 0);
              global.fmtType = external_call(f_fmt, 0, 0);
              global.fmtFormat = external_call(f_fmt, 0, 1);
              global.fmtCh = external_call(f_fmt, 0, 2);
              global.fmtBits = external_call(f_fmt, 0, 3);
              global.fmtBad = external_call(f_fmt, 0, 4);
              global.fmtNeg = external_call(f_fmt, 0, -1);

              // Also check .xm and .ogg type codes
              external_call(f_cs, "track.xm", 0, 0, 1);
              global.fmtXm = external_call(f_fmt, 1, 0);
              external_call(f_cs, "loop.ogg", 0, 0, 2);
              global.fmtOgg = external_call(f_fmt, 2, 0);

              // Spectrum calls return 0 (fldz)
              global.ch1 = external_call(f_ps, 0, 0, 0);
              global.specRet = external_call(f_sspc, 64, 0, 0);
              global.stereoRet = external_call(f_stsp, 64, 0);
              global.okStop = external_call(f_stop, global.ch1);
              global.okRel = external_call(f_rel, 0);
            `,
          },
        },
      },
      rooms: { r0: { speed: 30, instances: [["ctrl", 0, 0]] } },
    });
    const g = new Game(pack, {
      gfx: new NullGfx(),
      music: new SilentMusic([
        { name: "Mother.mp3", file: "Mother.mp3" },
        { name: "track.xm", file: "track.xm" },
        { name: "loop.ogg", file: "loop.ogg" },
      ]),
      seed: 1,
    });
    g.start();

    expect(global(g, "badOut")).toBe(0);
    expect(global(g, "okOut")).toBe(1);
    expect(global(g, "invRel")).toBe(0);
    expect(global(g, "invLen")).toBe(-1);
    expect(global(g, "invFmt")).toBe(-1);
    expect(global(g, "invStop")).toBe(0);
    expect(global(g, "invPau")).toBe(-1);
    expect(global(g, "invVol")).toBe(-1);
    expect(global(g, "invPan")).toBe(-2);
    expect(global(g, "invPos")).toBe(-1);
    expect(global(g, "invIsPl")).toBe(-1);

    expect(global(g, "csOk")).toBe(1);
    expect(global(g, "fmtType")).toBe(13); // FMOD_SOUND_TYPE_MPEG
    expect(global(g, "fmtFormat")).toBe(2); // FMOD_SOUND_FORMAT_PCM16
    expect(global(g, "fmtCh")).toBe(2);
    expect(global(g, "fmtBits")).toBe(16);
    expect(global(g, "fmtBad")).toBe(-1);
    expect(global(g, "fmtNeg")).toBe(-1);
    expect(global(g, "fmtXm")).toBe(21); // FMOD_SOUND_TYPE_XM
    expect(global(g, "fmtOgg")).toBe(14); // FMOD_SOUND_TYPE_OGGVORBIS

    expect(global(g, "ch1")).toBe(1);
    expect(global(g, "specRet")).toBe(0);
    expect(global(g, "stereoRet")).toBe(0);
    expect(global(g, "okStop")).toBe(1);
    expect(global(g, "okRel")).toBe(1);
  });

  test("online DLLs fail as dead connections and SurfaceFix is a no-op", () => {
    const g = run(`
      f_dl = external_define("downloaddll.dll", "DownloadFile", dll_stdcall, ty_real, 2, ty_string, ty_string);
      f_nr = external_define("NetRead.dll", "NetRead", 1, 1, 2, 1, 1);
      f_sqi = external_define("GMSQL.DLL", "GMSQLInit", dll_cdecl, ty_real, 0);
      f_sqc = external_define("GMSQL.DLL", "GMSQLConnect", dll_cdecl, ty_real, 4, ty_string, ty_string, ty_string, ty_string);
      f_sf = external_define("SurfaceFix.dll", "FixSurfaces", dll_cdecl, ty_real, 0);

      global.dl = external_call(f_dl, "http://example.com/score", "result.txt");
      global.nr = external_call(f_nr, "http://example.com/list", "5000");
      global.sqi = external_call(f_sqi);
      global.sqc = external_call(f_sqc, "freesql.org", "u", "p", "db");
      global.sf = external_call(f_sf);
    `);
    expect(global(g, "dl")).toBe(0);
    expect(global(g, "nr")).toBe("");
    expect(global(g, "sqi")).toBe(1);
    expect(global(g, "sqc")).toBe(0);
    expect(global(g, "sf")).toBe(1);
  });

  test("unknown DLL or unimplemented function throws NotImplemented", () => {
    expect(() =>
      run(`
        f = external_define("unknown.dll", "DoThing", dll_cdecl, ty_real, 0);
        external_call(f);
      `),
    ).toThrow(NotImplemented);

    expect(() =>
      run(`
        f = external_define("bgm.dll", "bgm_NotARealFunc", dll_cdecl, ty_real, 0);
        external_call(f);
      `),
    ).toThrow(NotImplemented);
  });
});
