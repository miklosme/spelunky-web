import type { MusicPort } from "./ports.ts";
import { argInt as int, argNum as num, argStr as str, coerceNum, coerceStr, NotImplemented, type Value } from "./values.ts";

interface ExternalDef {
  id: number;
  dllRaw: string;
  dllKey: string;
  fn: string;
  callConv: number;
  resType: number;
  argTypes: number[];
}

interface BgmSong {
  id: number;
  handle: number;
  fname: string;
  kind: "mod" | "sample" | "stream";
}

interface JbfmodSlot {
  handle: number;
  name: string;
  volume: number; // 0..256
  panSep: number; // 0..1
  looping: boolean;
}

interface SuperSoundPaused {
  posBytes: number;
  wasLooping: boolean;
}

interface SxmsSound {
  handle: number;
  loopCount: number;
  fname: string;
}

// Verified from jbfmod.dll jump table at 0x40a014 (GetErrorMessage at 0x409fd8).
const JBFMOD_ERROR_TEXT: Record<number, string> = {
  1: "Initialisation failed",
  2: "File not found",
  3: "Cannot open file",
  4: "Error reading file",
  5: "Not a known module file type",
  6: "Invalid game executable",
  7: "Pack file entry empty",
  8: "No song in slot",
  9: "Spectrum not active",
  10: "Error playing song",
  11: "Failed to set looping",
  12: "Failed to set order",
  13: "Failed to set pan seperation",
  14: "Failed to set pausing",
  15: "Failed to set volume",
  16: "Invalid parameter",
  17: "Invalid frequency",
  18: "Invalid channel",
  19: "Invalid instrument",
  20: "Invalid order",
  21: "Invalid pack file entry",
  22: "Invalid seperation",
  23: "Invalid slot",
  24: "Invalid spectrum entry or range",
  25: "Invalid volume",
  26: "Invalid ZXX command",
};

// Verified from bgm.dll attribute table at 0x6d7471c0 (stride 0x30).
const BGM_ATTR_SCOPE: Record<string, 0 | 1 | 2> = {
  amplify: 0,
  bpm: 0,
  cfreq: 2,
  cpanning: 2,
  cvolume: 2,
  filename: 0,
  id: 0,
  ivolume: 0,
  loop: 0,
  minstrument: 0,
  mmessage: 0,
  msample: 0,
  mtitle: 0,
  mvolume: 0,
  pansep: 0,
  speed: 0,
  tvolume: 0,
  type: 0,
  stream: 1,
  volume: 1,
};

const BGM_MOD_EXTS = new Set([".mo3", ".it", ".xm", ".s3m", ".mod", ".mtm"]);
const BGM_SAMPLE_EXTS = new Set([".wav", ".aiff", ".mp3", ".mp2", ".mp1", ".ogg"]);

function sxmsSoundTypeFromName(fname: string): number {
  const dot = fname.lastIndexOf(".");
  const ext = dot >= 0 ? fname.slice(dot).toLowerCase() : "";
  switch (ext) {
    case ".aac":
      return 1; // FMOD_SOUND_TYPE_AAC
    case ".aif":
    case ".aiff":
      return 2; // FMOD_SOUND_TYPE_AIFF
    case ".asf":
    case ".wma":
      return 3; // FMOD_SOUND_TYPE_ASF
    case ".flac":
      return 7; // FMOD_SOUND_TYPE_FLAC
    case ".fsb":
      return 8; // FMOD_SOUND_TYPE_FSB
    case ".it":
      return 10; // FMOD_SOUND_TYPE_IT
    case ".mid":
    case ".midi":
      return 11; // FMOD_SOUND_TYPE_MIDI
    case ".mod":
      return 12; // FMOD_SOUND_TYPE_MOD
    case ".mp3":
    case ".mp2":
    case ".mp1":
      return 13; // FMOD_SOUND_TYPE_MPEG
    case ".ogg":
      return 14; // FMOD_SOUND_TYPE_OGGVORBIS
    case ".s3m":
      return 17; // FMOD_SOUND_TYPE_S3M
    case ".wav":
      return 20; // FMOD_SOUND_TYPE_WAV
    case ".xm":
      return 21; // FMOD_SOUND_TYPE_XM
    default:
      return 0; // FMOD_SOUND_TYPE_UNKNOWN
  }
}

/** PureBasic `Val()` (supersound.dll:0x10003130): leading signed decimal integer, 0 if non-numeric. */
function pbVal(s: string): number {
  const m = /^\s*[+-]?\d+/.exec(s);
  return m ? Number.parseInt(m[0], 10) : 0;
}

/** C `atoi()` used by bgm.dll attribute setters. */
function cAtoi(s: string): number {
  const m = /^\s*[+-]?\d+/.exec(s);
  return m ? Number.parseInt(m[0], 10) : 0;
}

function normalizeDll(path: string): string {
  const base = path.replace(/\\/g, "/").split("/").pop() ?? path;
  return base.toLowerCase();
}

function normalizeFname(path: string): string {
  return path.replace(/\\/g, "/").toLowerCase();
}

// Coercion helpers matching OpenGMK external_call (`game.rs:2113-2120`): string -> 0, real -> "".

/**
 * Holds external DLL definitions (`external_define`) and dispatches `external_call` to TypeScript
 * implementations for the DLLs shipped with the games (music libraries, online-score DLLs,
 * SurfaceFix). Unknown DLLs or unimplemented functions throw `NotImplemented`.
 */
export class ExternalState {
  private nextId = 1;
  private readonly defs = new Map<number, ExternalDef>();

  // ---- bgm.dll (BASS/BGM) state ----
  private bgmNextSongId = 1;
  private readonly bgmSongs = new Map<number, BgmSong>();
  private readonly bgmByFname = new Map<string, number>();
  private readonly bgmFailedIds = new Map<number, { head: string; body: string }>();
  private readonly bgmFailedFnames = new Map<string, { head: string; body: string }>();
  private bgmQuickPlayId = 0;
  private bgmErrHead = "";
  private bgmErrBody = "";
  private bgmLastAttrType = 1; // 1 = real, 0 = string
  private bgmStreamDefault = 0;
  private bgmQpFreq = 44100;
  private bgmQpVol = 100;
  private bgmQpPan = 0;
  private readonly bgmAttrs = new Map<string, string>();

  // ---- jbfmod.dll (FMOD) state ----
  private readonly jbfmodSlots = new Map<number, JbfmodSlot>();
  private jbfmodCurrentSlot = 1; // Init sets current_slot = 1 (jbfmod.dll:0x409d84)
  private jbfmodMaxChannelIndex = 15; // channels - 1 (jbfmod.dll:0x40ea68)
  private jbfmodSpectrumOpen = false;
  private jbfmodLastErrorCode = 0; // Cleared only by Init (jbfmod.dll:0x409d73)

  // ---- supersound.dll (PureBasic / DirectSound) state ----
  private readonly ssPaused = new Map<number, SuperSoundPaused>();

  // ---- SXMS-3.dll (FMOD Ex) state ----
  private readonly sxmsSounds = new Map<number, SxmsSound>();
  private readonly sxmsChannels = new Map<number, number>();
  private readonly sxmsFmodSlots = new Map<number, number>(); // non-negative FMOD channelid -> soundIndex
  private sxmsNextChannel = 0; // Incremented before storing (SXMS-3.dll:0x6684331e), first returned handle is 1
  private sxmsSpectrum: number[] = [];

  constructor(private readonly music: MusicPort) {}

  define(dll: string, fn: string, callConv: number, resType: number, argTypes: number[]): number {
    const id = this.nextId++;
    this.defs.set(id, {
      id,
      dllRaw: dll,
      dllKey: normalizeDll(dll),
      fn,
      callConv,
      resType,
      argTypes,
    });
    return id;
  }

  free(dll: string): void {
    const key = normalizeDll(dll);
    for (const [id, def] of this.defs) {
      if (def.dllKey === key) this.defs.delete(id);
    }
    if (key === "bgm.dll") this.bgmClose();
    else if (key === "jbfmod.dll") this.jbfmodClose();
    else if (key === "sxms-3.dll") this.sxmsClose();
  }

  call(id: number, args: Value[]): Value {
    const def = this.defs.get(id);
    if (!def || args.length !== def.argTypes.length) return 0;
    const converted: Value[] = def.argTypes.map((t, i) => (t === 0 ? coerceNum(args[i]) : coerceStr(args[i])));

    switch (def.dllKey) {
      case "bgm.dll":
        return this.callBgm(def.fn, converted);
      case "jbfmod.dll":
        return this.callJbfmod(def.fn, converted);
      case "supersound.dll":
        return this.callSuperSound(def.fn, converted);
      case "sxms-3.dll":
        return this.callSxms(def.fn, converted);
      case "downloaddll.dll":
        return this.callDownloadDll(def.fn);
      case "netread.dll":
        return this.callNetRead(def.fn);
      case "gmsql.dll":
        return this.callGmsql(def.fn);
      case "surfacefix.dll":
        return this.callSurfaceFix(def.fn);
      default:
        throw new NotImplemented(`external_call(${def.dllRaw}, ${def.fn})`);
    }
  }

  // ---- bgm.dll (BASS/BGM) ----------------------------------------------------------------------

  private bgmSetError(head: string, body: string): void {
    this.bgmErrHead = head;
    this.bgmErrBody = body;
  }

  private bgmLookupId(id: number): { isQp: boolean; song: BgmSong | undefined } {
    if (id === 0) {
      return {
        isQp: true,
        song: this.bgmQuickPlayId > 0 ? this.bgmSongs.get(this.bgmQuickPlayId) : undefined,
      };
    }
    return { isQp: false, song: id > 0 ? this.bgmSongs.get(id) : undefined };
  }

  private bgmLookupFname(fname: string): { isQp: boolean; song: BgmSong | undefined } {
    if (fname === "") {
      return {
        isQp: true,
        song: this.bgmQuickPlayId > 0 ? this.bgmSongs.get(this.bgmQuickPlayId) : undefined,
      };
    }
    const id = this.bgmByFname.get(normalizeFname(fname));
    const song = id !== undefined ? this.bgmSongs.get(id) : undefined;
    return { isQp: song !== undefined && song.id === this.bgmQuickPlayId, song };
  }

  private static bgmLoadErrorHead(kind: "mod" | "sample" | "stream"): string {
    if (kind === "mod") return "Failed to load module";
    if (kind === "sample") return "Failed to load sample";
    return "Failed to create file stream";
  }

  /**
   * Prunes tracks whose asynchronous browser load (fetch, decode, or module player start-up)
   * failed after `bgmLoad*` already returned a synchronous song ID.
   *
   * Accepted difference: files absent from the pack fail synchronously in `bgmLoad*` (returning `0`
   * with the native `bgm.dll` error so the game's missing-file GML branch runs as in the original
   * DLL), whereas a pack-listed file that fails late over the network or decoder cannot re-run that
   * branch retroactively; the track stays silent and subsequent `bgm.dll` calls see an
   * unloaded/errored handle.
   */
  private bgmPruneFailed(): void {
    for (const [id, song] of this.bgmSongs) {
      if (!this.music.isLoaded(song.handle)) {
        const err = { head: ExternalState.bgmLoadErrorHead(song.kind), body: "Could not open file." };
        this.bgmSetError(err.head, err.body);
        this.bgmFailedIds.set(id, err);
        this.bgmFailedFnames.set(normalizeFname(song.fname), err);
        this.bgmSongs.delete(id);
        const key = normalizeFname(song.fname);
        if (this.bgmByFname.get(key) === id) this.bgmByFname.delete(key);
        if (this.bgmQuickPlayId === id) this.bgmQuickPlayId = 0;
      }
    }
  }

  private bgmLoadKind(fname: string, kind: "mod" | "sample" | "stream", qp: boolean): number {
    this.bgmFailedFnames.delete(normalizeFname(fname));
    const handle = this.music.load(fname);
    if (handle <= 0) {
      this.bgmSetError(ExternalState.bgmLoadErrorHead(kind), "Could not open file.");
      return 0;
    }
    if (qp && this.bgmQuickPlayId > 0) {
      this.bgmUnloadSong(this.bgmSongs.get(this.bgmQuickPlayId));
    }
    const id = this.bgmNextSongId++;
    this.bgmSongs.set(id, { id, handle, fname, kind });
    this.bgmByFname.set(normalizeFname(fname), id);
    if (qp) this.bgmQuickPlayId = id;
    return id;
  }

  private bgmLoadAuto(fname: string, stream: boolean, qp: boolean): number {
    const low = fname.toLowerCase();
    if (low.startsWith("http://") || low.startsWith("ftp://")) {
      this.bgmSetError("Failed to create internet stream", "No connection.");
      return 0;
    }
    const dot = fname.lastIndexOf(".");
    const ext = dot >= 0 ? fname.slice(dot) : "";
    if (BGM_MOD_EXTS.has(ext)) return this.bgmLoadKind(fname, "mod", qp);
    if (BGM_SAMPLE_EXTS.has(ext)) return this.bgmLoadKind(fname, stream ? "stream" : "sample", qp);
    this.bgmSetError("Failed to load song", `Cannot determine type of file "${fname}".`);
    return 0;
  }

  private bgmUnloadSong(song: BgmSong | undefined): number {
    if (!song) return 0;
    this.music.unload(song.handle);
    this.bgmSongs.delete(song.id);
    const key = normalizeFname(song.fname);
    if (this.bgmByFname.get(key) === song.id) this.bgmByFname.delete(key);
    if (this.bgmQuickPlayId === song.id) this.bgmQuickPlayId = 0;
    return 1;
  }

  private bgmClose(): void {
    for (const song of this.bgmSongs.values()) this.music.unload(song.handle);
    this.bgmSongs.clear();
    this.bgmByFname.clear();
    this.bgmFailedIds.clear();
    this.bgmFailedFnames.clear();
    this.bgmQuickPlayId = 0;
  }

  private bgmIsPlayingSong(song: BgmSong): number {
    // BASS_ChannelIsActive (bgm.dll:0x6d7446ed): 0=STOPPED, 1=PLAYING, 3=PAUSED.
    if (this.music.isPaused(song.handle)) return 3;
    if (this.music.isPlaying(song.handle)) return 1;
    return 0;
  }

  private bgmParseAttrName(rawAttr: string): { base: string; index: number } {
    const low = rawAttr.slice(0, 31).toLowerCase();
    const m = /^(.*?)(\d+)$/.exec(low);
    if (m) return { base: m[1]!, index: Number.parseInt(m[2]!, 10) };
    return { base: low, index: 0 };
  }

  private bgmGetAttr(lookup: { isQp: boolean; song: BgmSong | undefined }, rawAttr: string): string {
    if (!lookup.isQp && !lookup.song) {
      this.bgmSetError("Failed to access attribute", "Invalid song ID or filename.");
      this.bgmLastAttrType = 1;
      return "-1000000";
    }
    const { base } = this.bgmParseAttrName(rawAttr);
    const scope = BGM_ATTR_SCOPE[base];
    if (scope === undefined) {
      this.bgmSetError("Failed to access attribute", `"${rawAttr}" is not a valid attribute name.`);
      this.bgmLastAttrType = 1;
      return "-1000000";
    }
    const song = lookup.song;
    if (base === "volume") {
      this.bgmLastAttrType = 1;
      return String(Math.round(this.music.getMasterVolume() * 100));
    }
    if (base === "stream") {
      this.bgmLastAttrType = 1;
      return String(this.bgmStreamDefault);
    }
    if (base === "cvolume") {
      this.bgmLastAttrType = 1;
      return String(song ? Math.round(this.music.getVolume(song.handle) * 100) : this.bgmQpVol);
    }
    if (base === "cpanning") {
      this.bgmLastAttrType = 1;
      return String(song ? Math.round(this.music.getPan(song.handle) * 100) : this.bgmQpPan);
    }
    if (base === "cfreq") {
      this.bgmLastAttrType = 1;
      return String(song ? Math.round(this.music.getFrequency(song.handle)) : this.bgmQpFreq);
    }
    if (!song) {
      this.bgmSetError("Failed to access attribute", "QP song not loaded.");
      this.bgmLastAttrType = 1;
      return "-1000000";
    }
    if (base === "filename") {
      this.bgmLastAttrType = 0;
      return song.fname;
    }
    if (base === "id") {
      this.bgmLastAttrType = 1;
      return String(song.id);
    }
    if (base === "loop") {
      this.bgmLastAttrType = 1;
      return this.music.isLooping(song.handle) ? "1" : "0";
    }
    if (base === "type") {
      this.bgmLastAttrType = 1;
      return song.kind === "sample" ? "0" : song.kind === "stream" ? "1" : "2";
    }
    if (base === "bpm") {
      this.bgmLastAttrType = 1;
      return String(Math.round(this.music.getBpm(song.handle)));
    }
    if (base === "speed") {
      this.bgmLastAttrType = 1;
      return String(Math.round(this.music.getSpeed(song.handle)));
    }
    if (base === "mtitle" || base === "mmessage" || base === "minstrument" || base === "msample") {
      this.bgmLastAttrType = 0;
      return "";
    }
    this.bgmLastAttrType = 1;
    return this.bgmAttrs.get(`${song.id}:${base}`) ?? "0";
  }

  private bgmSetAttr(lookup: { isQp: boolean; song: BgmSong | undefined }, rawAttr: string, value: string): number {
    if (!lookup.isQp && !lookup.song) {
      this.bgmSetError("Failed to access attribute", "Invalid song ID or filename.");
      this.bgmLastAttrType = 1;
      return 0;
    }
    const { base } = this.bgmParseAttrName(rawAttr);
    const scope = BGM_ATTR_SCOPE[base];
    if (scope === undefined) {
      this.bgmSetError("Failed to access attribute", `"${rawAttr}" is not a valid attribute name.`);
      this.bgmLastAttrType = 1;
      return 0;
    }
    const iv = cAtoi(value);
    const song = lookup.song;
    if (base === "volume") {
      if (iv < 0 || iv > 100) {
        this.bgmSetError("Failed to set global volume", `Value (${iv}) is not between 0 and 100.`);
        return 0;
      }
      this.music.setMasterVolume(iv / 100);
      return 1;
    }
    if (base === "stream") {
      this.bgmStreamDefault = iv !== 0 ? 1 : 0;
      return 1;
    }
    if (base === "cvolume") {
      if (iv < 0 || iv > 100) {
        this.bgmSetError("Failed to set channel volume", `Value (${iv}) not between 0 and 100.`);
        return 0;
      }
      if (song) this.music.setVolume(song.handle, iv / 100);
      else this.bgmQpVol = iv;
      return 1;
    }
    if (base === "cpanning") {
      if (iv < -100 || iv > 100) {
        this.bgmSetError("Failed to change channel panning", `Value (${iv}) not between -100 and 100.`);
        return 0;
      }
      if (song) this.music.setPan(song.handle, iv / 100);
      else this.bgmQpPan = iv;
      return 1;
    }
    if (base === "cfreq") {
      if (iv !== 0 && (iv < 100 || iv > 100000)) {
        this.bgmSetError("Failed to change channel frequency", `Value (${iv}) not between 100 and 100000.`);
        return 0;
      }
      if (song) this.music.setFrequency(song.handle, iv === 0 ? 44100 : iv);
      else this.bgmQpFreq = iv;
      return 1;
    }
    if (!song) {
      this.bgmSetError("Failed to access attribute", "QP song not loaded.");
      return 0;
    }
    if (base === "filename" || base === "id" || base === "type" || base === "mtitle" || base === "mmessage" || base === "minstrument" || base === "msample") {
      const roHeads: Record<string, string> = {
        filename: "Cannot change song filename",
        id: "Cannot change song ID",
        type: "Cannot change song type",
        mtitle: "Cannot change module title",
        mmessage: "Cannot change module message",
        minstrument: "Cannot change module instrument name",
        msample: "Cannot change module sample name",
      };
      this.bgmSetError(roHeads[base]!, "Attribute is read-only.");
      return 0;
    }
    if (base === "loop") {
      this.music.setLooping(song.handle, iv !== 0);
      return 1;
    }
    if (base === "pansep") {
      if (iv < 0 || iv > 100) {
        this.bgmSetError("Failed to set module panning speration", `Value (${iv}) not between 0 and 100.`);
        return 0;
      }
      this.music.setPanSeparation(song.handle, iv / 100);
      this.bgmAttrs.set(`${song.id}:${base}`, String(iv));
      return 1;
    }
    const ranges: Record<string, [number, number, string]> = {
      amplify: [0, 100, "Failed to set module amplification level"],
      bpm: [1, 255, "Failed to set module BPM"],
      speed: [0, 255, "Failed to set module speed"],
      mvolume: [0, 128, "Failed to set module global volume"],
      tvolume: [0, 100, "Failed to set track volume"],
      ivolume: [0, 100, "Failed to set module instrument volume"],
    };
    const r = ranges[base];
    if (r && (iv < r[0] || iv > r[1])) {
      this.bgmSetError(r[2], `Value (${iv}) not between ${r[0]} and ${r[1]}.`);
      return 0;
    }
    this.bgmAttrs.set(`${song.id}:${base}`, String(iv));
    return 1;
  }

  private callBgm(fn: string, args: Value[]): Value {
    this.bgmPruneFailed();
    switch (fn) {
      case "bgm_Init":
        this.bgmSetError("Failed to initialize BGM", "");
        return 1;
      case "bgm_Close":
        this.bgmClose();
        return 1;
      case "bgm_Load":
        return this.bgmLoadAuto(str(args, 0), num(args, 1) !== 0, num(args, 2) !== 0);
      case "bgm_LoadMod":
        return this.bgmLoadKind(str(args, 0), "mod", num(args, 1) !== 0);
      case "bgm_LoadSample":
        return this.bgmLoadKind(str(args, 0), "sample", num(args, 1) !== 0);
      case "bgm_LoadStream":
        return this.bgmLoadKind(str(args, 0), "stream", num(args, 1) !== 0);
      case "bgm_LoadNetStream":
        // Online network streams are unavailable; behave as a failed connection.
        this.bgmSetError("Failed to create internet stream", "No connection.");
        return 0;
      case "bgm_UnloadById": {
        const id = int(args, 0);
        const { isQp, song } = this.bgmLookupId(id);
        // Empty QP node returns 1 without error (bgm.dll:0x6d743f2f..0x6d743f3e).
        if (isQp && !song) return 1;
        if (!song) {
          const prev = this.bgmFailedIds.get(id);
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to unload song", "Invalid ID or filename.");
          return 0;
        }
        return this.bgmUnloadSong(song);
      }
      case "bgm_UnloadByFname": {
        const fname = str(args, 0);
        const { isQp, song } = this.bgmLookupFname(fname);
        if (isQp && !song) return 1;
        if (!song) {
          const prev = this.bgmFailedFnames.get(normalizeFname(fname));
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to unload song", "Invalid ID or filename.");
          return 0;
        }
        return this.bgmUnloadSong(song);
      }
      case "bgm_IsLoadedById": {
        const { song } = this.bgmLookupId(int(args, 0));
        if (!song) return 0;
        (this.music as { holdHandle?: (h: number) => void }).holdHandle?.(song.handle);
        return 1;
      }
      case "bgm_IsLoadedByFname": {
        const { song } = this.bgmLookupFname(str(args, 0));
        if (!song) return 0;
        (this.music as { holdHandle?: (h: number) => void }).holdHandle?.(song.handle);
        return 1;
      }
      case "bgm_PlayById": {
        // bgm_PlayById passes id directly to BASS_ChannelGetInfo without findById (bgm.dll:0x6d7440a5),
        // so id === 0 fails with "Failed to play song - Invalid song ID." (not QP).
        const id = int(args, 0);
        const song = id > 0 ? this.bgmSongs.get(id) : undefined;
        if (!song) {
          const prev = this.bgmFailedIds.get(id);
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to play song", "Invalid song ID.");
          return 0;
        }
        this.music.play(song.handle, num(args, 1) !== 0);
        return 1;
      }
      case "bgm_PlayByFname": {
        const fname = str(args, 0);
        const loop = num(args, 1) !== 0;
        const { isQp, song: found } = this.bgmLookupFname(fname);
        let song = !isQp ? found : undefined;
        if (!song) {
          const id = this.bgmLoadAuto(fname, this.bgmStreamDefault !== 0, true);
          if (!id) return 0;
          song = this.bgmSongs.get(id)!;
        }
        this.music.play(song.handle, loop);
        return 1;
      }
      case "bgm_StopById": {
        const id = int(args, 0);
        const { isQp, song } = this.bgmLookupId(id);
        // QP node delegates to bgm_UnloadById(qp->handle) (bgm.dll:0x6d74433b..0x6d744359).
        if (isQp || (song && song.id === this.bgmQuickPlayId)) {
          if (song) this.bgmUnloadSong(song);
          return 1;
        }
        if (!song) {
          const prev = this.bgmFailedIds.get(id);
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to stop song", "Invalid song ID or filename.");
          return 0;
        }
        this.music.stop(song.handle);
        return 1;
      }
      case "bgm_StopByFname": {
        const fname = str(args, 0);
        const { isQp, song } = this.bgmLookupFname(fname);
        if (isQp || (song && song.id === this.bgmQuickPlayId)) {
          if (song) this.bgmUnloadSong(song);
          return 1;
        }
        if (!song) {
          const prev = this.bgmFailedFnames.get(normalizeFname(fname));
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to stop song", "Invalid song ID or filename.");
          return 0;
        }
        this.music.stop(song.handle);
        return 1;
      }
      case "bgm_PauseById": {
        const id = int(args, 0);
        const { isQp, song } = this.bgmLookupId(id);
        if (isQp && !song) return 1;
        if (!song) {
          const prev = this.bgmFailedIds.get(id);
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to pause song", "Invalid song ID or filename.");
          return 0;
        }
        this.music.pause(song.handle);
        return 1;
      }
      case "bgm_PauseByFname": {
        const fname = str(args, 0);
        const { isQp, song } = this.bgmLookupFname(fname);
        if (isQp && !song) return 1;
        if (!song) {
          const prev = this.bgmFailedFnames.get(normalizeFname(fname));
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to pause song", "Invalid song ID or filename.");
          return 0;
        }
        this.music.pause(song.handle);
        return 1;
      }
      case "bgm_UnpauseById": {
        const id = int(args, 0);
        const { isQp, song } = this.bgmLookupId(id);
        if (isQp && !song) return 1;
        if (!song) {
          const prev = this.bgmFailedIds.get(id);
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to unpause song", "Invalid song ID or filename.");
          return 0;
        }
        this.music.resume(song.handle);
        return 1;
      }
      case "bgm_UnpauseByFname": {
        const fname = str(args, 0);
        const { isQp, song } = this.bgmLookupFname(fname);
        if (isQp && !song) return 1;
        if (!song) {
          const prev = this.bgmFailedFnames.get(normalizeFname(fname));
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to unpause song", "Invalid song ID or filename.");
          return 0;
        }
        this.music.resume(song.handle);
        return 1;
      }
      case "bgm_IsPlayingById": {
        const id = int(args, 0);
        const { isQp, song } = this.bgmLookupId(id);
        if (isQp && !song) return 0;
        if (!song) {
          const prev = this.bgmFailedIds.get(id);
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to get playing status of song", "Invalid song ID or filename.");
          // Unsigned DWORD -1 zero-extended via fildll (bgm.dll:0x6d744734).
          return 0xffffffff;
        }
        return this.bgmIsPlayingSong(song);
      }
      case "bgm_IsPlayingByFname": {
        const fname = str(args, 0);
        const { isQp, song } = this.bgmLookupFname(fname);
        if (isQp && !song) return 0;
        if (!song) {
          const prev = this.bgmFailedFnames.get(normalizeFname(fname));
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to get playing status of song", "Invalid song ID or filename.");
          return 0xffffffff;
        }
        return this.bgmIsPlayingSong(song);
      }
      case "bgm_GetLenById": {
        const id = int(args, 0);
        const { isQp, song } = this.bgmLookupId(id);
        if (isQp && !song) return 0;
        if (!song) {
          const prev = this.bgmFailedIds.get(id);
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to get song length", "Invalid ID or filename.");
          return -1;
        }
        return Math.trunc(this.music.getDuration(song.handle));
      }
      case "bgm_GetLenByFname": {
        const fname = str(args, 0);
        const { isQp, song } = this.bgmLookupFname(fname);
        if (isQp && !song) return 0;
        if (!song) {
          const prev = this.bgmFailedFnames.get(normalizeFname(fname));
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to get song length", "Invalid ID or filename.");
          return -1;
        }
        return Math.trunc(this.music.getDuration(song.handle));
      }
      case "bgm_GetPosById": {
        const id = int(args, 0);
        const { isQp, song } = this.bgmLookupId(id);
        if (isQp && !song) return 0;
        if (!song) {
          const prev = this.bgmFailedIds.get(id);
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to get song position", "Invalid ID or filename.");
          return -1;
        }
        return Math.trunc(this.music.getPosition(song.handle));
      }
      case "bgm_GetPosByFname": {
        const fname = str(args, 0);
        const { isQp, song } = this.bgmLookupFname(fname);
        if (isQp && !song) return 0;
        if (!song) {
          const prev = this.bgmFailedFnames.get(normalizeFname(fname));
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to get song position", "Invalid ID or filename.");
          return -1;
        }
        return Math.trunc(this.music.getPosition(song.handle));
      }
      case "bgm_GetOrderById":
      case "bgm_GetRowById": {
        // Original DLL quirk: bgm_GetRowById (0x6d744c2e) calls getOrder (0x6d744a61).
        const id = int(args, 0);
        const { isQp, song } = this.bgmLookupId(id);
        if (isQp && !song) return 0;
        if (!song) {
          const prev = this.bgmFailedIds.get(id);
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to get current module order", "Invalid ID or filename.");
          return 0xffffffff;
        }
        return this.music.getOrder(song.handle);
      }
      case "bgm_GetOrderByFname": {
        const fname = str(args, 0);
        const { isQp, song } = this.bgmLookupFname(fname);
        if (isQp && !song) return 0;
        if (!song) {
          const prev = this.bgmFailedFnames.get(normalizeFname(fname));
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to get current module order", "Invalid ID or filename.");
          return 0xffffffff;
        }
        return this.music.getOrder(song.handle);
      }
      case "bgm_GetRowByFname": {
        const fname = str(args, 0);
        const { isQp, song } = this.bgmLookupFname(fname);
        if (isQp && !song) return 0;
        if (!song) {
          const prev = this.bgmFailedFnames.get(normalizeFname(fname));
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to get current module row", "Invalid ID or filename.");
          return 0xffffffff;
        }
        return this.music.getRow(song.handle);
      }
      case "bgm_GetAttrById":
        return this.bgmGetAttr(this.bgmLookupId(int(args, 0)), str(args, 1));
      case "bgm_GetAttrByFname":
        return this.bgmGetAttr(this.bgmLookupFname(str(args, 0)), str(args, 1));
      case "bgm_GetAttrTypeLast":
        return this.bgmLastAttrType;
      case "bgm_SetAttrById":
        return this.bgmSetAttr(this.bgmLookupId(int(args, 0)), str(args, 1), str(args, 2));
      case "bgm_SetAttrByFname":
        return this.bgmSetAttr(this.bgmLookupFname(str(args, 0)), str(args, 1), str(args, 2));
      case "bgm_FadeVolById": {
        const id = int(args, 0);
        const { isQp, song } = this.bgmLookupId(id);
        if (!song) {
          const prev = this.bgmFailedIds.get(id);
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to fade volume", isQp ? "QP song not loaded." : "Invalid ID or filename.");
          return 0;
        }
        this.music.fadeVolume(song.handle, num(args, 1) / 100, num(args, 2));
        return 1;
      }
      case "bgm_FadeVolByFname": {
        const fname = str(args, 0);
        const { isQp, song } = this.bgmLookupFname(fname);
        if (!song) {
          const prev = this.bgmFailedFnames.get(normalizeFname(fname));
          if (prev) this.bgmSetError(prev.head, prev.body);
          else this.bgmSetError("Failed to fade volume", isQp ? "QP song not loaded." : "Invalid ID or filename.");
          return 0;
        }
        this.music.fadeVolume(song.handle, num(args, 1) / 100, num(args, 2));
        return 1;
      }
      case "bgm_VolIsFadingById": {
        const { song } = this.bgmLookupId(int(args, 0));
        return song && this.music.isFading(song.handle) ? 1 : 0;
      }
      case "bgm_VolIsFadingByFname": {
        const { song } = this.bgmLookupFname(str(args, 0));
        return song && this.music.isFading(song.handle) ? 1 : 0;
      }
      case "bgm_Error": {
        // Formats "%s - %s" and clears only errBody (bgm.dll:0x6d742df0).
        const err = `${this.bgmErrHead} - ${this.bgmErrBody}`;
        this.bgmErrBody = "";
        return err;
      }
      case "bgm_SetReportErrors":
        return 1;
      default:
        throw new NotImplemented(`external_call(bgm.dll, ${fn})`);
    }
  }

  // ---- jbfmod.dll (FMOD) -----------------------------------------------------------------------

  private jbfmodCurrentEntry(): JbfmodSlot | undefined {
    return this.jbfmodSlots.get(this.jbfmodCurrentSlot);
  }

  private jbfmodCurrentHandle(): number {
    return this.jbfmodCurrentEntry()?.handle ?? 0;
  }

  private jbfmodClose(): void {
    for (const slot of this.jbfmodSlots.values()) this.music.unload(slot.handle);
    this.jbfmodSlots.clear();
    this.jbfmodSpectrumOpen = false;
  }

  /**
   * Prunes slots whose asynchronous browser load failed after `LoadSong` already returned `1`.
   * Files absent from the pack fail synchronously in `LoadSong` (`0` + code `2` "File not found",
   * preserving any occupied slot, per jbfmod.dll:0x409f1f..0x409f44); late network/decode/start-up
   * failures leave the track silent (accepted difference), set code `5` ("Not a known module file
   * type", matching FMUSIC_LoadSong failure at jbfmod.dll:0x409f96), and clear the slot for
   * subsequent calls.
   */
  private jbfmodPruneFailed(): void {
    for (const [slot, entry] of this.jbfmodSlots) {
      if (!this.music.isLoaded(entry.handle)) {
        this.jbfmodLastErrorCode = 5;
        this.jbfmodSlots.delete(slot);
      }
    }
  }

  private jbfmodLookupSlotForQuery(rawSlot: number): JbfmodSlot | undefined {
    // Query exports (GetName/GetType/GetNum*) check 0 <= slot <= 128 (jbfmod.dll:0x40b048..0x40b380).
    if (rawSlot < 0 || rawSlot > 128) {
      this.jbfmodLastErrorCode = 23;
      return undefined;
    }
    const entry = this.jbfmodSlots.get(Math.round(rawSlot));
    if (!entry) {
      this.jbfmodLastErrorCode = 8;
      return undefined;
    }
    return entry;
  }

  private callJbfmod(fn: string, args: Value[]): Value {
    this.jbfmodPruneFailed();
    switch (fn) {
      case "Init": {
        const freq = num(args, 0);
        const channels = num(args, 1);
        // Verified at jbfmod.dll:0x409d64..0x409dc9: freq in [1, 3], channels in [1, 512].
        if (freq < 1 || freq > 3) {
          this.jbfmodLastErrorCode = 17;
          return 0;
        }
        if (channels < 1 || channels > 512) {
          this.jbfmodLastErrorCode = 18;
          return 0;
        }
        this.jbfmodClose();
        this.jbfmodLastErrorCode = 0; // Only Init clears err_code (jbfmod.dll:0x409d73)
        this.jbfmodCurrentSlot = 1; // jbfmod.dll:0x409d84
        this.jbfmodMaxChannelIndex = Math.round(channels) - 1;
        return 1;
      }
      case "Close":
        this.jbfmodClose();
        return 1;
      case "LoadSong": {
        const rawSlot = num(args, 0);
        const fname = str(args, 1);
        // Valid slots are 1..128 (jbfmod.dll:0x409eef..0x409f1d).
        if (rawSlot < 1 || rawSlot > 128) {
          this.jbfmodLastErrorCode = 23;
          return 0;
        }
        const slot = Math.round(rawSlot);
        // File existence is checked BEFORE freeing any existing song in the slot
        // (jbfmod.dll:0x409f1f..0x409f44): missing file sets code 2 and preserves the old slot.
        const handle = this.music.load(fname);
        if (handle <= 0) {
          this.jbfmodLastErrorCode = 2;
          return 0;
        }
        const prev = this.jbfmodSlots.get(slot);
        if (prev) {
          this.music.unload(prev.handle);
        }
        this.jbfmodSlots.set(slot, { handle, name: fname, volume: 256, panSep: 1, looping: true });
        return 1;
      }
      case "PlaySong": {
        const rawSlot = num(args, 0);
        if (rawSlot < 1 || rawSlot > 128) {
          this.jbfmodLastErrorCode = 23;
          return 0;
        }
        const slot = Math.round(rawSlot);
        const entry = this.jbfmodSlots.get(slot);
        if (!entry) {
          this.jbfmodLastErrorCode = 8;
          return 0;
        }
        // StopAllSongs, PlaySong, set current_slot, pan sep 1.0, master volume 256 (jbfmod.dll:0x40acaa..0x40acf8).
        for (const s of this.jbfmodSlots.values()) {
          if (s.handle !== entry.handle) this.music.stop(s.handle);
        }
        this.jbfmodCurrentSlot = slot;
        entry.panSep = 1;
        entry.volume = 256;
        this.music.play(entry.handle, entry.looping);
        this.music.setPanSeparation(entry.handle, 1);
        this.music.setMasterVolume(1);
        return 1;
      }
      case "StopSong": {
        for (const s of this.jbfmodSlots.values()) this.music.stop(s.handle);
        return 1;
      }
      case "SetLooping": {
        const v = num(args, 0);
        if (v < 0 || v > 1) {
          this.jbfmodLastErrorCode = 16;
          return 0;
        }
        const entry = this.jbfmodCurrentEntry();
        if (!entry) {
          this.jbfmodLastErrorCode = 11;
          return 0;
        }
        entry.looping = v === 1;
        this.music.setLooping(entry.handle, entry.looping);
        return 1;
      }
      case "SetPaused": {
        const v = num(args, 0);
        if (v < 0 || v > 1) {
          this.jbfmodLastErrorCode = 16;
          return 0;
        }
        const cur = this.jbfmodCurrentHandle();
        if (!cur || (!this.music.isPlaying(cur) && !this.music.isPaused(cur))) return 0;
        if (v === 1) this.music.pause(cur);
        else this.music.resume(cur);
        return 1;
      }
      case "GetPaused": {
        const cur = this.jbfmodCurrentHandle();
        return cur && this.music.isPaused(cur) ? 1 : 0;
      }
      case "IsPlaying": {
        const cur = this.jbfmodCurrentHandle();
        return cur && this.music.isPlaying(cur) ? 1 : 0;
      }
      case "IsFinished": {
        const cur = this.jbfmodCurrentHandle();
        return cur && !this.music.isPlaying(cur) && !this.music.isPaused(cur) ? 1 : 0;
      }
      case "SetMasterVolume": {
        const v = num(args, 0);
        // Valid range is [0, 256] (jbfmod.dll:0x40af69..0x40af84); invalid leaves volume unchanged.
        if (v < 0 || v > 256) {
          this.jbfmodLastErrorCode = 25;
          return 0;
        }
        const entry = this.jbfmodCurrentEntry();
        if (!entry) {
          this.jbfmodLastErrorCode = 15;
          return 0;
        }
        entry.volume = Math.round(v);
        this.music.setMasterVolume(entry.volume / 256);
        return 1;
      }
      case "GetMasterVolume": {
        const entry = this.jbfmodCurrentEntry();
        return entry ? entry.volume : 0;
      }
      case "SetOrder": {
        const o = num(args, 0);
        if (o < 0 || o > 255) {
          this.jbfmodLastErrorCode = 20;
          return 0;
        }
        const cur = this.jbfmodCurrentHandle();
        if (!cur) {
          this.jbfmodLastErrorCode = 12;
          return 0;
        }
        this.music.setOrder(cur, Math.round(o));
        return 1;
      }
      case "GetOrder": {
        const cur = this.jbfmodCurrentHandle();
        return cur && this.music.isPlaying(cur) ? this.music.getOrder(cur) : 0;
      }
      case "GetPattern": {
        const cur = this.jbfmodCurrentHandle();
        return cur && this.music.isPlaying(cur) ? this.music.getPattern(cur) : 0;
      }
      case "GetPatternLength": {
        const cur = this.jbfmodCurrentHandle();
        return cur && this.music.isPlaying(cur) ? this.music.getPatternLength(cur) : 0;
      }
      case "GetRow": {
        const cur = this.jbfmodCurrentHandle();
        return cur && this.music.isPlaying(cur) ? this.music.getRow(cur) : 0;
      }
      case "GetBPM": {
        const cur = this.jbfmodCurrentHandle();
        return cur && this.music.isPlaying(cur) ? this.music.getBpm(cur) : 0;
      }
      case "GetSpeed": {
        const cur = this.jbfmodCurrentHandle();
        return cur && this.music.isPlaying(cur) ? this.music.getSpeed(cur) : 0;
      }
      case "GetTime": {
        const cur = this.jbfmodCurrentHandle();
        return cur && this.music.isPlaying(cur) ? Math.round(this.music.getPosition(cur) * 1000) : 0;
      }
      case "GetTimeFormat": {
        // Formats "MM:SS:CC" (minutes:seconds:centiseconds, jbfmod.dll:0x40b6f0).
        const cur = this.jbfmodCurrentHandle();
        const ms = cur && this.music.isPlaying(cur) ? Math.max(0, Math.round(this.music.getPosition(cur) * 1000)) : 0;
        const m = Math.floor(ms / 60000);
        const s = Math.floor((ms % 60000) / 1000);
        const c = Math.floor((ms % 1000) / 10);
        return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}:${String(c).padStart(2, "0")}`;
      }
      case "GetCurrentSong": {
        const cur = this.jbfmodCurrentHandle();
        return cur && this.music.isPlaying(cur) ? this.jbfmodCurrentSlot : 0;
      }
      case "GetSongExists": {
        const rawSlot = num(args, 0);
        if (rawSlot < 0 || rawSlot > 128) {
          this.jbfmodLastErrorCode = 23;
          return 0;
        }
        const slot = Math.round(rawSlot);
        const entry = slot >= 1 ? this.jbfmodSlots.get(slot) : undefined;
        if (!entry) return 0;
        (this.music as { holdHandle?: (h: number) => void }).holdHandle?.(entry.handle);
        return 1;
      }
      case "GetName": {
        const entry = this.jbfmodLookupSlotForQuery(num(args, 0));
        return entry ? entry.name : "";
      }
      case "GetNumOrders": {
        const entry = this.jbfmodLookupSlotForQuery(num(args, 0));
        return entry ? this.music.getNumOrders(entry.handle) : 0;
      }
      case "GetNumPatterns": {
        const entry = this.jbfmodLookupSlotForQuery(num(args, 0));
        return entry ? this.music.getNumPatterns(entry.handle) : 0;
      }
      case "GetNumChannels": {
        const entry = this.jbfmodLookupSlotForQuery(num(args, 0));
        return entry ? this.music.getNumChannels(entry.handle) : 0;
      }
      case "GetNumInstruments": {
        const entry = this.jbfmodLookupSlotForQuery(num(args, 0));
        return entry ? this.music.getNumInstruments(entry.handle) : 0;
      }
      case "GetNumSamples": {
        const entry = this.jbfmodLookupSlotForQuery(num(args, 0));
        return entry ? this.music.getNumSamples(entry.handle) : 0;
      }
      case "GetChannelsPlaying": {
        const cur = this.jbfmodCurrentHandle();
        return cur && this.music.isPlaying(cur) ? this.music.getPlayingChannels(cur) : 0;
      }
      case "GetFrequency": {
        // Argument is FSOUND channel index in [0, max_channels - 1] (jbfmod.dll:0x40b8a0).
        const ch = num(args, 0);
        if (ch < 0 || ch > this.jbfmodMaxChannelIndex) {
          this.jbfmodLastErrorCode = 18;
          return 0;
        }
        const cur = this.jbfmodCurrentHandle();
        return cur ? this.music.getFrequency(cur) : 0;
      }
      case "SetPanSeperation": {
        const v = num(args, 0);
        if (v < 0 || v > 1) {
          this.jbfmodLastErrorCode = 22;
          return 0;
        }
        const entry = this.jbfmodCurrentEntry();
        if (!entry) {
          this.jbfmodLastErrorCode = 13;
          return 0;
        }
        entry.panSep = v;
        this.music.setPanSeparation(entry.handle, v);
        return 1;
      }
      case "InitSpectrum":
        this.jbfmodSpectrumOpen = true;
        return 1;
      case "CloseSpectrum":
        this.jbfmodSpectrumOpen = false;
        return 1;
      case "GetSpectrum":
      case "GetSpectrumMean": {
        if (!this.jbfmodSpectrumOpen) {
          this.jbfmodLastErrorCode = 9;
          return 0;
        }
        if (fn === "GetSpectrumMean" || args.length >= 2) {
          const a = num(args, 0);
          const b = num(args, 1);
          if (a < 0 || a > 511 || b < 0 || b > 511 || b < a) {
            this.jbfmodLastErrorCode = 24;
            return 0;
          }
          const lo = Math.round(a);
          const hi = Math.round(b);
          let sum = 0;
          for (let i = lo; i <= hi; i++) sum += this.music.getSpectrum(i);
          return sum / (hi - lo + 1);
        }
        const band = num(args, 0);
        if (band < 0 || band > 511) {
          this.jbfmodLastErrorCode = 24;
          return 0;
        }
        return this.music.getSpectrum(Math.round(band));
      }
      case "GetErrorCode":
        return this.jbfmodLastErrorCode;
      case "GetErrorMessage": {
        const code = this.jbfmodLastErrorCode;
        if (code === 0) return "";
        return `Error ${code} - ${JBFMOD_ERROR_TEXT[code] ?? ""}`;
      }
      case "GetType": {
        const entry = this.jbfmodLookupSlotForQuery(num(args, 0));
        return entry ? this.music.getType(entry.handle) : 0;
      }
      case "GetCPUUsage":
      case "GetJBInfo":
      case "GetPackInfo":
        throw new NotImplemented(`external_call(jbfmod.dll, ${fn})`);
      default:
        throw new NotImplemented(`external_call(jbfmod.dll, ${fn})`);
    }
  }

  // ---- supersound.dll --------------------------------------------------------------------------
  // Verified from supersound.dll (PureBasic / DirectSound):
  // - Files absent from the pack return `"No"` synchronously from `SS_LoadSound` (0x1000112f).
  // - If a pack-listed file fails asynchronously after a positive handle string was returned, the
  //   game's load-time check cannot re-run and the track stays silent (accepted difference);
  //   subsequent calls observe `valid === false` via `music.isLoaded(h)` and return the DLL's
  //   invalid-handle strings (`"0"`, `"-1"`).

  private callSuperSound(fn: string, args: Value[]): Value {
    const h = pbVal(str(args, 0));
    const valid = h > 0 && this.music.isLoaded(h);
    // Prune any paused entry whose underlying sound failed asynchronously.
    if (!valid && h > 0) this.ssPaused.delete(h);

    switch (fn) {
      case "SS_Init":
        return "Yes";
      case "SS_LoadSound": {
        const handle = this.music.load(str(args, 0));
        return handle > 0 ? String(handle) : "No";
      }
      case "SS_FreeSound":
        this.ssPaused.delete(h);
        if (valid) this.music.unload(h);
        return "0";
      case "SS_PlaySound":
        this.ssPaused.delete(h);
        if (valid) this.music.play(h, false);
        return "0";
      case "SS_LoopSound":
        this.ssPaused.delete(h);
        if (valid) this.music.play(h, true);
        return "0";
      case "SS_StopSound":
        this.ssPaused.delete(h);
        if (valid) this.music.stop(h);
        return "0";
      case "SS_PauseSound": {
        if (!valid || this.ssPaused.has(h)) return "0";
        const posBytes = Math.round(this.music.getPosition(h) * 44100 * 4);
        const wasLooping = this.music.isPlaying(h) && this.music.isLooping(h);
        this.ssPaused.set(h, { posBytes, wasLooping });
        this.music.pause(h);
        return "1";
      }
      case "SS_ResumeSound": {
        const paused = this.ssPaused.get(h);
        if (!valid || !paused) return "0";
        this.ssPaused.delete(h);
        this.music.resume(h);
        return "1";
      }
      case "SS_IsSoundPlaying":
        return !valid ? "-1" : !this.ssPaused.has(h) && this.music.isPlaying(h) ? "1" : "0";
      case "SS_IsSoundPaused":
        // Returns "1" iff in paused list, "0" otherwise (including invalid handles, 0x10001ef6).
        return valid && this.ssPaused.has(h) ? "1" : "0";
      case "SS_IsSoundLooping":
        return !valid ? "-1" : !this.ssPaused.has(h) && this.music.isPlaying(h) && this.music.isLooping(h) ? "1" : "0";
      case "SS_SetSoundVol": {
        if (!valid) return "0";
        // Wrapper subtracts 10000: -10000 is muted, 0 is full volume.
        const db = pbVal(str(args, 1));
        this.music.setVolume(h, (db + 10000) / 10000);
        return "1";
      }
      case "SS_GetSoundVol":
        // Native DLL returns "-1" on invalid handle (0x10001752).
        return !valid ? "-1" : String(Math.round(this.music.getVolume(h) * 10000 - 10000));
      case "SS_SetSoundPan":
        if (!valid) return "0";
        this.music.setPan(h, pbVal(str(args, 1)) / 10000);
        return "1";
      case "SS_GetSoundPan":
        return !valid ? "0" : String(Math.round(this.music.getPan(h) * 10000));
      case "SS_SetSoundFreq":
        if (!valid) return "0";
        this.music.setFrequency(h, pbVal(str(args, 1)));
        return "1";
      case "SS_GetSoundFreq":
        return !valid ? "-1" : String(Math.round(this.music.getFrequency(h)));
      case "SS_GetSoundBytesPerSecond":
        return valid ? String(44100 * 4) : "0";
      case "SS_GetSoundLength":
        return !valid ? "-1" : String(Math.round(this.music.getDuration(h) * 44100 * 4));
      case "SS_GetSoundPosition": {
        if (!valid) return "-1";
        const paused = this.ssPaused.get(h);
        return paused ? String(paused.posBytes) : String(Math.round(this.music.getPosition(h) * 44100 * 4));
      }
      case "SS_SetSoundPosition":
        // Native DLL returns "0" on invalid handle (0x10001b76) and "1" on success (0x10001bcb).
        if (!valid) return "0";
        this.music.setPosition(h, pbVal(str(args, 1)) / (44100 * 4));
        return "1";
      default:
        throw new NotImplemented(`external_call(supersound.dll, ${fn})`);
    }
  }

  // ---- SXMS-3.dll (FMOD Ex) --------------------------------------------------------------------

  private sxmsClose(): void {
    for (const s of this.sxmsSounds.values()) this.music.unload(s.handle);
    this.sxmsSounds.clear();
    this.sxmsChannels.clear();
    this.sxmsFmodSlots.clear();
    this.sxmsNextChannel = 0;
    this.sxmsSpectrum = [];
  }

  private sxmsChannelHandle(ch: number): number {
    const soundIndex = this.sxmsChannels.get(ch);
    if (soundIndex === undefined) return 0;
    return this.sxmsSounds.get(soundIndex)?.handle ?? 0;
  }

  /**
   * Prunes sounds and channels whose asynchronous browser load failed after
   * `sxfmod_system_createSound` already returned `1`. Files absent from the pack fail
   * synchronously (`0` from `createSound`, `-1` from `playSound`); late network/decode failures
   * leave the track silent (accepted difference) and invalidate the sound/channel for later calls.
   */
  private sxmsPruneFailed(): void {
    for (const [soundIndex, s] of this.sxmsSounds) {
      if (!this.music.isLoaded(s.handle)) {
        this.sxmsSounds.delete(soundIndex);
        for (const [ch, idx] of this.sxmsChannels) {
          if (idx === soundIndex) this.sxmsChannels.delete(ch);
        }
      }
    }
  }

  private callSxms(fn: string, args: Value[]): Value {
    this.sxmsPruneFailed();
    switch (fn) {
      case "sxms_init":
      case "sxfmod_system_create":
      case "sxfmod_system_init":
      case "sxfmod_system_update":
      case "sxfmod_system_setStreamBufferSize":
        return 1;
      case "sxfmod_system_setOutput": {
        // Rejects output < 0 or > 8 with 0 (SXMS-3.dll:0x66843610).
        const out = num(args, 0);
        return out >= 0 && out <= 8 ? 1 : 0;
      }
      case "sxfmod_system_close":
      case "sxfmod_system_release":
        this.sxmsClose();
        return 1;
      case "sxfmod_system_createSound": {
        const fname = str(args, 0);
        const flags = int(args, 1);
        const soundIndex = int(args, 3);
        const handle = this.music.load(fname);
        if (handle <= 0) return 0;
        const prev = this.sxmsSounds.get(soundIndex);
        if (prev) {
          this.music.unload(prev.handle);
          for (const [ch, idx] of this.sxmsChannels) {
            if (idx === soundIndex) this.sxmsChannels.delete(ch);
          }
          this.sxmsSpectrum = [];
        }
        // FMOD_LOOP_OFF = 1
        const loopCount = (flags & 1) !== 0 ? 0 : -1;
        this.sxmsSounds.set(soundIndex, { handle, loopCount, fname });
        return 1;
      }
      case "sxfmod_sound_release": {
        const idx = int(args, 0);
        const s = this.sxmsSounds.get(idx);
        if (!s) return 0;
        this.music.unload(s.handle);
        this.sxmsSounds.delete(idx);
        for (const [ch, sIdx] of this.sxmsChannels) {
          if (sIdx === idx) this.sxmsChannels.delete(ch);
        }
        this.sxmsSpectrum = [];
        return 1;
      }
      case "sxfmod_sound_setLoopCount": {
        const s = this.sxmsSounds.get(int(args, 0));
        if (!s) return 0;
        s.loopCount = int(args, 1);
        this.music.setLooping(s.handle, s.loopCount !== 0);
        return 1;
      }
      case "sxfmod_sound_getLength": {
        // Returns -1 on invalid sound (SXMS-3.dll:0x66845d8b).
        const s = this.sxmsSounds.get(int(args, 0));
        return s ? Math.round(this.music.getDuration(s.handle) * 1000) : -1;
      }
      case "sxfmod_sound_getFormat": {
        // Verified at SXMS-3.dll:0x66845db0..0x66845eb1.
        const retType = num(args, 1);
        if (retType < 0 || retType > 3) return -1;
        const s = this.sxmsSounds.get(int(args, 0));
        if (!s) return -1;
        switch (Math.trunc(retType)) {
          case 0:
            return sxmsSoundTypeFromName(s.fname);
          case 1:
            return 2; // FMOD_SOUND_FORMAT_PCM16
          case 2:
            return 2; // stereo channels
          case 3:
            return 16; // bits per sample
          default:
            return -1;
        }
      }
      case "sxfmod_system_playSound": {
        const soundIndex = int(args, 0);
        const reqCh = int(args, 1);
        const paused = num(args, 2) >= 0.5;
        // nextChannel() increments chanIdx (1..4096, wrapping to 0) before FMOD_System_PlaySound
        // (SXMS-3.dll:0x6684331e, 0x66844fd0); returns chanIdx on success or -1 on failure.
        this.sxmsNextChannel = this.sxmsNextChannel >= 4096 ? 0 : this.sxmsNextChannel + 1;
        const s = this.sxmsSounds.get(soundIndex);
        if (!s) return -1;
        if (reqCh >= 0) {
          const prevSoundIdx = this.sxmsFmodSlots.get(reqCh);
          if (prevSoundIdx !== undefined && prevSoundIdx !== soundIndex) {
            const prevH = this.sxmsSounds.get(prevSoundIdx)?.handle;
            if (prevH) this.music.stop(prevH);
          }
          this.sxmsFmodSlots.set(reqCh, soundIndex);
        }
        const ch = this.sxmsNextChannel;
        this.sxmsSpectrum = [];
        this.sxmsChannels.set(ch, soundIndex);
        this.music.play(s.handle, s.loopCount !== 0);
        if (paused) this.music.pause(s.handle);
        return ch;
      }
      case "sxfmod_channel_stop": {
        const h = this.sxmsChannelHandle(int(args, 0));
        if (!h) return 0;
        this.music.stop(h);
        this.sxmsSpectrum = [];
        return 1;
      }
      case "sxfmod_channel_setPaused": {
        const h = this.sxmsChannelHandle(int(args, 0));
        if (!h) return 0;
        if (num(args, 1) >= 0.5) this.music.pause(h);
        else this.music.resume(h);
        return 1;
      }
      case "sxfmod_channel_getPaused": {
        const h = this.sxmsChannelHandle(int(args, 0));
        return !h ? -1 : this.music.isPaused(h) ? 1 : 0;
      }
      case "sxfmod_channel_isPlaying": {
        const h = this.sxmsChannelHandle(int(args, 0));
        return !h ? -1 : this.music.isPlaying(h) ? 1 : 0;
      }
      case "sxfmod_channel_setVolume": {
        const h = this.sxmsChannelHandle(int(args, 0));
        if (!h) return 0;
        this.music.setVolume(h, num(args, 1));
        return 1;
      }
      case "sxfmod_channel_getVolume": {
        const h = this.sxmsChannelHandle(int(args, 0));
        return h ? this.music.getVolume(h) : -1;
      }
      case "sxfmod_channel_setPan": {
        const h = this.sxmsChannelHandle(int(args, 0));
        if (!h) return 0;
        this.music.setPan(h, num(args, 1));
        return 1;
      }
      case "sxfmod_channel_getPan": {
        // Returns -2 on invalid channel (SXMS-3.dll:0x668468b4).
        const h = this.sxmsChannelHandle(int(args, 0));
        return h ? this.music.getPan(h) : -2;
      }
      case "sxfmod_channel_setPosition": {
        const h = this.sxmsChannelHandle(int(args, 0));
        if (!h) return 0;
        this.music.setPosition(h, num(args, 1) / 1000);
        return 1;
      }
      case "sxfmod_channel_getPosition": {
        const h = this.sxmsChannelHandle(int(args, 0));
        return h ? Math.round(this.music.getPosition(h) * 1000) : -1;
      }
      case "sxfmod_channel_getSpectrum":
      case "sxfmod_channelGroup_getSpectrum": {
        const count = Math.max(0, Math.min(512, int(args, 1)));
        const channelOffset = int(args, 2);
        const windowType = int(args, 3);
        this.sxmsSpectrum = Array.from({ length: count }, (_, i) =>
          this.music.getSpectrum(i, channelOffset, windowType),
        );
        // All SXMS *getSpectrum* exports return 0 (fldz at SXMS-3.dll:0x66847c8c / 0x66848818).
        return 0;
      }
      case "sxfmod_system_getSpectrum": {
        const count = Math.max(0, Math.min(512, int(args, 0)));
        const channelOffset = int(args, 1);
        const windowType = int(args, 2);
        this.sxmsSpectrum = Array.from({ length: count }, (_, i) =>
          this.music.getSpectrum(i, channelOffset, windowType),
        );
        return 0;
      }
      case "sxfmod_system_getSpectrumStereo": {
        const count = Math.max(0, Math.min(512, int(args, 0)));
        const windowType = int(args, 1);
        // Native takes per-bin max(L, R) (SXMS-3.dll:0x66844d40..0x66844d56) and returns 0.
        this.sxmsSpectrum = Array.from({ length: count }, (_, i) =>
          Math.max(this.music.getSpectrum(i, 0, windowType), this.music.getSpectrum(i, 1, windowType)),
        );
        return 0;
      }
      case "sxfmod_getSpectrum": {
        const idx = int(args, 0);
        return idx >= 0 && idx < this.sxmsSpectrum.length ? (this.sxmsSpectrum[idx] ?? 0) : 0;
      }
      default:
        throw new NotImplemented(`external_call(SXMS-3.dll, ${fn})`);
    }
  }

  // ---- Online score / download DLLs (servers are gone; behave as a failed connection) ----------

  private callDownloadDll(fn: string): Value {
    if (fn === "DownloadFile") return 0;
    throw new NotImplemented(`external_call(downloaddll.dll, ${fn})`);
  }

  private callNetRead(fn: string): Value {
    if (fn === "NetRead") return "";
    throw new NotImplemented(`external_call(NetRead.dll, ${fn})`);
  }

  private callGmsql(fn: string): Value {
    switch (fn) {
      case "GMSQLInit":
      case "GMSQLClose":
        return 1;
      case "GMSQLConnect":
      case "GMSQLQuery":
      case "GMSQLSelectDB":
      case "GMSQLPing":
      case "GMSQLChangeUser":
      case "GMSQLStoreResult":
      case "GMSQLUseResult":
      case "GMSQLFetchRow":
      case "GMSQLDataSeek":
      case "GMSQLKill":
      case "GMSQLShutDown":
      case "GMSQLReload":
      case "GMSQLSaveData":
      case "GMSQLSaveDataXY":
      case "GMSQLNumRows":
      case "GMSQLNumFields":
      case "GMSQLAffectedRows":
      case "GMSQLThreadID":
      case "GMSQLInsertID":
        return 0;
      case "GMSQLErrorCode":
        return 2003;
      case "GMSQLErrorMessage":
        return "Can't connect to MySQL server";
      case "GMSQLGetValue":
      case "GMSQLGetValueXY":
      case "GMSQLGetFieldName":
      case "GMSQLGetServerInfo":
      case "GMSQLGetClientInfo":
      case "GMSQLGetHostInfo":
      case "GMSQLInfo":
      case "GMSQLStat":
      case "GMSQLGetVersion":
        return "";
      default:
        throw new NotImplemented(`external_call(GMSQL.dll, ${fn})`);
    }
  }

  // ---- SurfaceFix.dll (GM7 Direct3D surface bug workaround; no-op on WebGL2) -------------------

  private callSurfaceFix(fn: string): Value {
    if (fn === "FixSurfaces") {
      // SurfaceFix.dll patched a Windows Direct3D surface bug in GM7; no observable effect on WebGL2.
      return 1;
    }
    throw new NotImplemented(`external_call(SurfaceFix.dll, ${fn})`);
  }
}
