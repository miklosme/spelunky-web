import type { PackMusicMeta } from "@cactusquid/runner";

function u16(b: Uint8Array, off: number): number {
  return b[off]! | (b[off + 1]! << 8);
}

function u32(b: Uint8Array, off: number): number {
  return (b[off]! | (b[off + 1]! << 8) | (b[off + 2]! << 16) | (b[off + 3]! << 24)) >>> 0;
}

function ascii(b: Uint8Array, off: number, len: number): string {
  let s = "";
  for (let i = 0; i < len && off + i < b.length; i++) s += String.fromCharCode(b[off + i]!);
  return s;
}

function parseXm(b: Uint8Array): PackMusicMeta | undefined {
  if (b.length < 80 || ascii(b, 0, 17) !== "Extended Module: ") return undefined;
  const headerSize = u32(b, 60);
  const numOrders = u16(b, 64);
  const numChannels = u16(b, 68);
  const numPatterns = u16(b, 70);
  const numInstruments = u16(b, 72);
  const speed = u16(b, 76) || 6;
  const bpm = u16(b, 78) || 125;

  let pos = 60 + headerSize;
  let firstPatternRows = 64;
  for (let p = 0; p < numPatterns && pos + 9 <= b.length; p++) {
    const patHeaderLen = u32(b, pos);
    const rows = u16(b, pos + 5);
    if (p === 0 && rows > 0) firstPatternRows = rows;
    const packedSize = u16(b, pos + 7);
    pos += patHeaderLen + packedSize;
  }

  let numSamples = 0;
  for (let i = 0; i < numInstruments && pos + 4 <= b.length; i++) {
    const instSize = u32(b, pos);
    if (instSize < 4 || pos + instSize > b.length) break;
    const instSamples = instSize >= 29 ? u16(b, pos + 27) : 0;
    const sampleHeaderSize = instSamples > 0 && instSize >= 33 ? u32(b, pos + 29) : 40;
    pos += instSize;
    if (instSamples > 0) {
      numSamples += instSamples;
      let sampleBytes = 0;
      for (let s = 0; s < instSamples && pos + sampleHeaderSize <= b.length; s++) {
        sampleBytes += u32(b, pos);
        pos += sampleHeaderSize;
      }
      pos += sampleBytes;
    }
  }

  return {
    type: 3,
    numOrders,
    numPatterns,
    numChannels,
    numInstruments,
    numSamples,
    firstPatternRows,
    bpm,
    speed,
  };
}

function modChannelCount(tag: string): number | null {
  if (tag === "M.K." || tag === "M!K!" || tag === "FLT4" || tag === "4CHN" || tag === "N.T.") return 4;
  if (tag === "6CHN") return 6;
  if (tag === "8CHN" || tag === "FLT8" || tag === "CD81" || tag === "OKTA" || tag === "OCTA") return 8;
  if (/^[1-9]CHN$/.test(tag)) return Number(tag[0]);
  if (/^[1-3][0-9]CH$/.test(tag)) return Number(tag.slice(0, 2));
  if (/^TDZ[1-3]$/.test(tag)) return Number(tag[3]);
  return null;
}

function parseMod(b: Uint8Array): PackMusicMeta | undefined {
  if (b.length < 600) return undefined;
  const tag = b.length >= 1084 ? ascii(b, 1080, 4) : "";
  const ch31 = modChannelCount(tag);
  const is31 = ch31 !== null;
  const numChannels = ch31 ?? 4;
  const numSamples = is31 ? 31 : 15;
  const orderLenOff = is31 ? 950 : 470;
  const orderTableOff = is31 ? 952 : 472;
  const numOrders = b[orderLenOff] ?? 0;
  let maxPat = 0;
  for (let i = 0; i < 128 && orderTableOff + i < b.length; i++) {
    const p = b[orderTableOff + i]!;
    if (p < 128 && p > maxPat) maxPat = p;
  }
  return {
    type: 1,
    numOrders,
    numPatterns: maxPat + 1,
    numChannels,
    numInstruments: 0,
    numSamples,
    firstPatternRows: 64,
    bpm: 125,
    speed: 6,
  };
}

function parseIt(b: Uint8Array): PackMusicMeta | undefined {
  if (b.length < 192 || ascii(b, 0, 4) !== "IMPM") return undefined;
  const rawOrdNum = u16(b, 32);
  const numInstruments = u16(b, 34);
  const numSamples = u16(b, 36);
  const numPatterns = u16(b, 38);
  const speed = b[50] || 6;
  const bpm = b[51] || 125;

  // Trim trailing 0xFF end-of-song order markers to match libopenmpt.
  let numOrders = rawOrdNum;
  while (numOrders > 0 && 192 + numOrders - 1 < b.length && b[192 + numOrders - 1] === 0xff) {
    numOrders--;
  }

  let numChannels = 0;
  for (let c = 0; c < 64; c++) {
    if ((b[64 + c]! & 0x80) === 0) numChannels = c + 1;
  }

  let firstPatternRows = 64;
  const patTableOff = 192 + rawOrdNum + numInstruments * 4 + numSamples * 4;
  if (numPatterns > 0 && patTableOff + 4 <= b.length) {
    const patOff = u32(b, patTableOff);
    if (patOff > 0 && patOff + 4 <= b.length) {
      const rows = u16(b, patOff + 2);
      if (rows > 0) firstPatternRows = rows;
    }
  }

  return {
    type: 4,
    numOrders,
    numPatterns,
    numChannels,
    numInstruments,
    numSamples,
    firstPatternRows,
    bpm,
    speed,
  };
}

function parseS3m(b: Uint8Array): PackMusicMeta | undefined {
  if (b.length < 96 || ascii(b, 44, 4) !== "SCRM") return undefined;
  const numOrders = u16(b, 32);
  const numSamples = u16(b, 34);
  const numPatterns = u16(b, 36);
  const speed = b[49] || 6;
  const bpm = b[50] || 125;
  let numChannels = 0;
  for (let c = 0; c < 32; c++) {
    const ch = b[64 + c]!;
    if ((ch & 0x80) === 0 && ch < 32) numChannels++;
  }
  return {
    type: 2,
    numOrders,
    numPatterns,
    numChannels,
    numInstruments: 0,
    numSamples,
    firstPatternRows: 64,
    bpm,
    speed,
  };
}

function parseOggDuration(b: Uint8Array): PackMusicMeta | undefined {
  // Vorbis identification header: 0x01 "vorbis"
  let sampleRate = 0;
  const limit = Math.min(b.length - 16, 256);
  for (let i = 0; i <= limit; i++) {
    if (
      b[i] === 1 &&
      b[i + 1] === 0x76 && // v
      b[i + 2] === 0x6f && // o
      b[i + 3] === 0x72 && // r
      b[i + 4] === 0x62 && // b
      b[i + 5] === 0x69 && // i
      b[i + 6] === 0x73    // s
    ) {
      sampleRate = u32(b, i + 12);
      break;
    }
  }
  if (sampleRate <= 0) return undefined;

  // Find the last OggS page with a valid granule position.
  for (let i = b.length - 27; i >= 0; i--) {
    if (b[i] === 0x4f && b[i + 1] === 0x67 && b[i + 2] === 0x67 && b[i + 3] === 0x53) {
      const lo = u32(b, i + 6);
      const hi = u32(b, i + 10);
      if (lo === 0xffffffff && hi === 0xffffffff) continue;
      const granule = hi * 4294967296 + lo;
      if (granule > 0) {
        return { duration: Math.round((granule / sampleRate) * 1000) / 1000 };
      }
    }
  }
  return undefined;
}

const MP3_BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MP3_BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const MP3_RATES_V1 = [44100, 48000, 32000, 0];
const MP3_RATES_V2 = [22050, 24000, 16000, 0];
const MP3_RATES_V25 = [11025, 12000, 8000, 0];

function parseMp3Duration(b: Uint8Array): PackMusicMeta | undefined {
  let pos = 0;
  if (b.length >= 10 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) {
    const tagSize = ((b[6]! & 0x7f) << 21) | ((b[7]! & 0x7f) << 14) | ((b[8]! & 0x7f) << 7) | (b[9]! & 0x7f);
    pos = 10 + tagSize;
  }
  let duration = 0;
  let frames = 0;
  while (pos + 4 <= b.length) {
    if (b[pos] !== 0xff || (b[pos + 1]! & 0xe0) !== 0xe0) {
      pos++;
      continue;
    }
    const ver = (b[pos + 1]! >> 3) & 3;
    const layer = (b[pos + 1]! >> 1) & 3;
    const brIdx = (b[pos + 2]! >> 4) & 0xf;
    const srIdx = (b[pos + 2]! >> 2) & 3;
    const pad = (b[pos + 2]! >> 1) & 1;
    if (ver === 1 || layer !== 1 || brIdx === 0 || brIdx === 15 || srIdx === 3) {
      pos++;
      continue;
    }
    const isV1 = ver === 3;
    const bitrate = (isV1 ? MP3_BITRATES_V1_L3[brIdx]! : MP3_BITRATES_V2_L3[brIdx]!) * 1000;
    const sampleRate = isV1 ? MP3_RATES_V1[srIdx]! : ver === 2 ? MP3_RATES_V2[srIdx]! : MP3_RATES_V25[srIdx]!;
    const samples = isV1 ? 1152 : 576;
    const frameLen = Math.floor(((samples / 8) * bitrate) / sampleRate) + pad;
    if (frameLen < 4 || pos + frameLen > b.length) break;
    duration += samples / sampleRate;
    frames++;
    pos += frameLen;
  }
  if (frames === 0) return undefined;
  return { duration: Math.round(duration * 1000) / 1000 };
}

/** Extracts synchronous music metadata from a module or stream file at pack build time. */
export function parseMusicMeta(file: string, bytes: Uint8Array): PackMusicMeta | undefined {
  const dot = file.lastIndexOf(".");
  const ext = dot >= 0 ? file.slice(dot).toLowerCase() : "";
  switch (ext) {
    case ".xm":
      return parseXm(bytes);
    case ".mod":
      return parseMod(bytes);
    case ".it":
      return parseIt(bytes);
    case ".s3m":
      return parseS3m(bytes);
    case ".ogg":
      return parseOggDuration(bytes);
    case ".mp3":
      return parseMp3Duration(bytes);
    default:
      return undefined;
  }
}
