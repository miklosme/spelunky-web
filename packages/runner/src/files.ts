import type { PackIncludedFile } from "./pack.ts";
import type { StoragePort } from "./ports.ts";
import { GmlError, NotImplemented } from "./values.ts";

interface TextHandle {
  path: string;
  mode: "read" | "write";
  content: string;
  pos: number;
}

interface BinaryHandle {
  path: string;
  canRead: boolean;
  canWrite: boolean;
  bytes: number[];
  /** Present when opened on an included file whose bytes were omitted from the pack (size-only metadata). */
  omittedSize?: number;
  pos: number;
}

interface IncludedEntry {
  meta: PackIncludedFile;
  content: string | null;
  size: number;
  discarded: boolean;
}

const FA_DIRECTORY = 16;

function globToRegex(pattern: string): RegExp {
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "*") out += ".*";
    else if (ch === "?") out += ".";
    else if (/[.+^${}()|[\]\\]/.test(ch)) out += `\\${ch}`;
    else out += ch;
  }
  return new RegExp(`${out}$`, "i");
}

function bytesToLatin1(bytes: number[]): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]! & 0xff);
  return out;
}

function latin1ToBytes(str: string): number[] {
  const out = new Array<number>(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function parseIni(content: string): Map<string, Map<string, string>> {
  const sections = new Map<string, Map<string, string>>();
  let current: Map<string, string> | null = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      const name = line.slice(1, -1).trim();
      let sec = sections.get(name);
      if (!sec) {
        sec = new Map();
        sections.set(name, sec);
      }
      current = sec;
      continue;
    }
    const eq = line.indexOf("=");
    if (eq >= 0 && current) {
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
        val = val.slice(1, -1);
      }
      current.set(key, val);
    }
  }
  return sections;
}

function serializeIni(sections: Map<string, Map<string, string>>): string {
  const lines: string[] = [];
  for (const [name, entries] of sections) {
    lines.push(`[${name}]`);
    for (const [k, v] of entries) {
      lines.push(`${k}="${v}"`);
    }
  }
  return lines.length ? `${lines.join("\r\n")}\r\n` : "";
}

/**
 * Virtual Windows-style file system for a running Game Maker 6/7 game.
 * User-written files persist through `StoragePort`; included files from the pack are exported
 * into an in-memory overlay according to their export flags so they never bloat browser storage.
 */
export class FileSystem {
  readonly workingDirectory = "C:\\game";
  readonly programDirectory = "C:\\game";
  readonly tempDirectory = "C:\\temp";

  /** Lowercase normalized path -> original-cased key stored in `storage`. */
  private readonly storageIndex = new Map<string, string>();
  /** Lowercase normalized path -> included file overlay (not persisted in `storage`). */
  private readonly includedOverlay = new Map<string, { path: string; content: string | null; size: number }>();
  /** Lowercase normalized directory path -> original-cased directory path. */
  private readonly dirs = new Map<string, string>();
  /** Pack included files, retained for `export_include_file*` / `discard_include_file`. */
  private readonly includedMeta: IncludedEntry[] = [];

  private readonly textHandles: (TextHandle | null)[] = [];
  private legacyTextHandle: TextHandle | null = null;
  private readonly binHandles: (BinaryHandle | null)[] = [];
  private findResults: string[] = [];
  private findIndex = 0;

  private iniPath: string | null = null;
  private iniData = new Map<string, Map<string, string>>();
  private iniDirty = false;

  constructor(
    private readonly storage: StoragePort,
    includedFiles: PackIncludedFile[] = [],
  ) {
    this.addDir("C:\\");
    this.addDir(this.workingDirectory);
    this.addDir(this.tempDirectory);

    for (const key of storage.keys()) {
      const norm = this.resolvePath(key);
      if (!norm) continue;
      this.storageIndex.set(norm.toLowerCase(), key);
      this.addParentDirs(norm);
    }

    for (const meta of includedFiles) {
      let content: string | null;
      let size: number;
      if (meta.content !== undefined) {
        content = meta.content;
        size = content.length;
      } else if (meta.contentBase64 !== undefined) {
        content = atob(meta.contentBase64);
        size = content.length;
      } else if (meta.size !== undefined) {
        content = null;
        size = meta.size;
      } else {
        content = "";
        size = 0;
      }
      const entry: IncludedEntry = { meta, content, size, discarded: false };
      this.includedMeta.push(entry);
      this.exportIncludedEntry(entry);
    }
  }

  // ---- path normalization --------------------------------------------------------------------

  resolvePath(raw: string): string {
    if (!raw) return "";
    const p = raw.replace(/\//g, "\\");
    let drive = "C:";
    let rest = p;
    if (/^[A-Za-z]:/.test(p)) {
      drive = `${p[0]!.toUpperCase()}:`;
      rest = p.slice(2);
      if (!rest.startsWith("\\")) {
        rest = drive === "C:" ? `${this.workingDirectory.slice(2)}\\${rest}` : `\\${rest}`;
      }
    } else if (!p.startsWith("\\")) {
      rest = `${this.workingDirectory.slice(2)}\\${p}`;
    }

    const parts: string[] = [];
    for (const seg of rest.split("\\")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") parts.pop();
      else parts.push(seg);
    }
    return parts.length ? `${drive}\\${parts.join("\\")}` : `${drive}\\`;
  }

  private addDir(normDir: string): void {
    const clean = normDir.length > 3 && normDir.endsWith("\\") ? normDir.slice(0, -1) : normDir;
    const lower = clean.toLowerCase();
    if (!this.dirs.has(lower)) this.dirs.set(lower, clean);
  }

  private addParentDirs(normPath: string): void {
    let idx = normPath.lastIndexOf("\\");
    while (idx >= 2) {
      const dir = idx === 2 ? normPath.slice(0, 3) : normPath.slice(0, idx);
      this.addDir(dir);
      if (idx === 2) break;
      idx = normPath.lastIndexOf("\\", idx - 1);
    }
  }

  // ---- raw file access -----------------------------------------------------------------------

  private lookupRaw(norm: string): { kind: "missing" } | { kind: "content"; content: string } | { kind: "omitted"; size: number } {
    const lower = norm.toLowerCase();
    const storedKey = this.storageIndex.get(lower);
    if (storedKey !== undefined) {
      const val = this.storage.get(storedKey);
      if (val !== null) return { kind: "content", content: val };
    }
    const inc = this.includedOverlay.get(lower);
    if (!inc) return { kind: "missing" };
    return inc.content !== null ? { kind: "content", content: inc.content } : { kind: "omitted", size: inc.size };
  }

  private readRaw(norm: string): string | null {
    const found = this.lookupRaw(norm);
    if (found.kind === "missing") return null;
    if (found.kind === "omitted") {
      throw new NotImplemented(`File bytes were omitted from the pack: ${norm}`);
    }
    return found.content;
  }

  private writeRaw(norm: string, content: string): void {
    const lower = norm.toLowerCase();
    this.includedOverlay.delete(lower);
    const key = this.storageIndex.get(lower) ?? norm;
    this.storageIndex.set(lower, key);
    this.storage.set(key, content);
    this.addParentDirs(norm);
  }

  /** Reads raw file bytes by game path, or null if the file does not exist. */
  readBytes(raw: string): Uint8Array | null {
    const norm = this.resolvePath(raw);
    if (!norm) return null;
    const content = this.readRaw(norm);
    if (content === null) return null;
    const out = new Uint8Array(content.length);
    for (let i = 0; i < content.length; i++) out[i] = content.charCodeAt(i) & 0xff;
    return out;
  }

  /** Writes raw file bytes by game path into the virtual file system. */
  writeBytes(raw: string, bytes: Uint8Array): void {
    const norm = this.resolvePath(raw);
    if (!norm) return;
    let out = "";
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      out += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + CHUNK)));
    }
    this.writeRaw(norm, out);
  }

  // ---- included files ------------------------------------------------------------------------

  private exportIncludedEntry(entry: IncludedEntry): void {
    if (entry.discarded) return;
    const { meta } = entry;
    let dir: string;
    if (meta.exportKind === 0) return;
    else if (meta.exportKind === 1) dir = this.tempDirectory;
    else if (meta.exportKind === 2) dir = this.programDirectory;
    else dir = meta.exportFolder ? this.resolvePath(meta.exportFolder) : this.programDirectory;
    const target = this.resolvePath(`${dir}\\${meta.name}`);
    this.exportIncludedTo(entry, target);
  }

  private exportIncludedTo(entry: IncludedEntry, target: string): void {
    if (entry.discarded || !target) return;
    const lower = target.toLowerCase();
    const existsInStorage = this.storageIndex.has(lower);
    if (entry.meta.overwrite || !existsInStorage) {
      if (existsInStorage && entry.meta.overwrite) {
        const key = this.storageIndex.get(lower)!;
        this.storage.delete(key);
        this.storageIndex.delete(lower);
      }
      this.includedOverlay.set(lower, { path: target, content: entry.content, size: entry.size });
      this.addParentDirs(target);
    }
  }

  exportIncludeFile(name: string): void {
    const lower = name.toLowerCase();
    const entry = this.includedMeta.find((e) => e.meta.name.toLowerCase() === lower);
    if (!entry) throw new GmlError(`Included file does not exist: ${name}`);
    this.exportIncludedEntry(entry);
  }

  exportIncludeFileLocation(name: string, location: string): void {
    const lower = name.toLowerCase();
    const entry = this.includedMeta.find((e) => e.meta.name.toLowerCase() === lower);
    if (!entry) throw new GmlError(`Included file does not exist: ${name}`);
    this.exportIncludedTo(entry, this.resolvePath(location));
  }

  discardIncludeFile(name: string): void {
    const lower = name.toLowerCase();
    const entry = this.includedMeta.find((e) => e.meta.name.toLowerCase() === lower);
    if (!entry) throw new GmlError(`Included file does not exist: ${name}`);
    entry.discarded = true;
  }

  // ---- file & directory operations -----------------------------------------------------------

  /** Lists the normalized paths of all files currently stored in persistent `StoragePort`. */
  listStoredFiles(): string[] {
    return [...this.storageIndex.values()].sort();
  }

  /** Checks whether a file exists in storage or the included overlay. */
  fileExists(raw: string): boolean {
    const norm = this.resolvePath(raw);
    if (!norm) return false;
    const lower = norm.toLowerCase();
    return this.storageIndex.has(lower) || this.includedOverlay.has(lower);
  }

  fileDelete(raw: string): void {
    const norm = this.resolvePath(raw);
    if (!norm) return;
    const lower = norm.toLowerCase();
    const key = this.storageIndex.get(lower);
    if (key !== undefined) {
      this.storage.delete(key);
      this.storageIndex.delete(lower);
    }
    this.includedOverlay.delete(lower);
  }

  fileRename(fromRaw: string, toRaw: string): void {
    const from = this.resolvePath(fromRaw);
    const to = this.resolvePath(toRaw);
    if (!from || !to || this.fileExists(to)) return;
    const found = this.lookupRaw(from);
    if (found.kind === "missing") return;
    if (found.kind === "omitted") {
      this.includedOverlay.set(to.toLowerCase(), { path: to, content: null, size: found.size });
      this.addParentDirs(to);
    } else {
      this.writeRaw(to, found.content);
    }
    this.fileDelete(from);
  }

  fileCopy(fromRaw: string, toRaw: string): void {
    const from = this.resolvePath(fromRaw);
    const to = this.resolvePath(toRaw);
    if (!from || !to) return;
    const found = this.lookupRaw(from);
    if (found.kind === "missing") return;
    if (found.kind === "omitted") {
      const lower = to.toLowerCase();
      const key = this.storageIndex.get(lower);
      if (key !== undefined) {
        this.storage.delete(key);
        this.storageIndex.delete(lower);
      }
      this.includedOverlay.set(lower, { path: to, content: null, size: found.size });
      this.addParentDirs(to);
    } else {
      this.writeRaw(to, found.content);
    }
  }

  dirExists(raw: string): boolean {
    const norm = this.resolvePath(raw);
    if (!norm) return false;
    const clean = norm.length > 3 && norm.endsWith("\\") ? norm.slice(0, -1) : norm;
    return this.dirs.has(clean.toLowerCase());
  }

  dirCreate(raw: string): void {
    const norm = this.resolvePath(raw);
    if (!norm) return;
    this.addDir(norm);
    this.addParentDirs(norm);
  }

  // ---- text files ----------------------------------------------------------------------------

  private allocText(handle: TextHandle): number {
    for (let i = 0; i < this.textHandles.length; i++) {
      if (this.textHandles[i] === null) {
        this.textHandles[i] = handle;
        return i + 1;
      }
    }
    this.textHandles.push(handle);
    return this.textHandles.length;
  }

  private getText(id: number, mode?: "read" | "write"): TextHandle {
    const h = id >= 1 && id <= this.textHandles.length ? this.textHandles[id - 1] : null;
    if (!h) throw new GmlError(`Invalid file handle ${id}`);
    if (mode && h.mode !== mode) {
      throw new GmlError(mode === "read" ? "File is not open for reading" : "File is not open for writing");
    }
    return h;
  }

  textOpenRead(raw: string): number {
    const norm = this.resolvePath(raw);
    if (!norm) return -1;
    const content = this.readRaw(norm);
    if (content === null) return -1;
    return this.allocText({ path: norm, mode: "read", content, pos: 0 });
  }

  textOpenWrite(raw: string): number {
    const norm = this.resolvePath(raw);
    if (!norm) throw new GmlError("Cannot open empty filename for writing");
    this.writeRaw(norm, "");
    return this.allocText({ path: norm, mode: "write", content: "", pos: 0 });
  }

  textOpenAppend(raw: string): number {
    const norm = this.resolvePath(raw);
    if (!norm) throw new GmlError("Cannot open empty filename for appending");
    const existing = this.readRaw(norm) ?? "";
    this.writeRaw(norm, existing);
    return this.allocText({ path: norm, mode: "write", content: existing, pos: existing.length });
  }

  textClose(id: number): void {
    if (id < 1 || id > this.textHandles.length) throw new GmlError(`Invalid file handle ${id}`);
    const h = this.textHandles[id - 1];
    if (h) {
      if (h.mode === "write") this.writeRaw(h.path, h.content);
      this.textHandles[id - 1] = null;
    }
  }

  private readStringFrom(h: TextHandle): string {
    const s = h.content;
    const start = h.pos;
    const nl = s.indexOf("\n", start);
    if (nl < 0) {
      h.pos = s.length;
      return s.slice(start);
    }
    const end = nl > start && s.charCodeAt(nl - 1) === 0x0d ? nl - 1 : nl;
    h.pos = end;
    return s.slice(start, end);
  }

  /** Matches OpenGMK `file::read_real` (GM6/7/8 real parsing in text files). */
  private readRealFrom(h: TextHandle): number {
    const s = h.content;
    const len = s.length;
    let periodSeen = false;
    let nonspaceSeen = false;
    let raw = "";
    let trailing = -1;

    while (h.pos < len) {
      const b = s.charCodeAt(h.pos++);
      if (b === 0x20 || b === 0x2d) {
        if (nonspaceSeen) {
          trailing = b;
          break;
        }
        raw += String.fromCharCode(b);
        continue;
      }
      nonspaceSeen = true;
      if (b === 0x2e || b === 0x2c) {
        if (periodSeen) {
          trailing = b;
          break;
        }
        periodSeen = true;
        raw += ".";
      } else if (b >= 0x30 && b <= 0x39) {
        raw += String.fromCharCode(b);
      } else {
        trailing = b;
        break;
      }
    }

    // Preserve CR/LF for a following file_text_readln.
    if (trailing === 0x0d || trailing === 0x0a) {
      h.pos--;
    }

    if (raw.endsWith(".")) raw = raw.slice(0, -1);

    let cleaned = "";
    let minusSeen = false;
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i]!;
      if (c === " ") continue;
      if (c === "-") {
        if (minusSeen) continue;
        minusSeen = true;
      }
      cleaned += c;
    }
    const parsed = Number.parseFloat(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  private readlnFrom(h: TextHandle): void {
    const nl = h.content.indexOf("\n", h.pos);
    h.pos = nl < 0 ? h.content.length : nl + 1;
  }

  private eofOf(h: TextHandle): boolean {
    return h.pos >= h.content.length;
  }

  private eolnOf(h: TextHandle): boolean {
    if (h.pos >= h.content.length) return true;
    const c = h.content.charCodeAt(h.pos);
    return c === 0x0a || (c === 0x0d && h.content.charCodeAt(h.pos + 1) === 0x0a);
  }

  private writeStringTo(h: TextHandle, text: string): void {
    h.content += text;
    this.writeRaw(h.path, h.content);
  }

  private writeRealTo(h: TextHandle, val: number): void {
    const text = Number.isInteger(val) ? ` ${val.toFixed(0)}` : ` ${val.toFixed(6)}`;
    this.writeStringTo(h, text);
  }

  private writelnTo(h: TextHandle): void {
    this.writeStringTo(h, "\r\n");
  }

  textReadString(id: number): string {
    return this.readStringFrom(this.getText(id, "read"));
  }
  textReadReal(id: number): number {
    return this.readRealFrom(this.getText(id, "read"));
  }
  textReadln(id: number): void {
    this.readlnFrom(this.getText(id, "read"));
  }
  textEof(id: number): boolean {
    return this.eofOf(this.getText(id, "read"));
  }
  textEoln(id: number): boolean {
    return this.eolnOf(this.getText(id, "read"));
  }
  textWriteString(id: number, text: string): void {
    this.writeStringTo(this.getText(id, "write"), text);
  }
  textWriteReal(id: number, val: number): void {
    this.writeRealTo(this.getText(id, "write"), val);
  }
  textWriteln(id: number): void {
    this.writelnTo(this.getText(id, "write"));
  }

  // ---- legacy single-file text API -----------------------------------------------------------

  private getLegacy(mode: "read" | "write"): TextHandle {
    if (!this.legacyTextHandle) throw new GmlError("File is not opened");
    if (this.legacyTextHandle.mode !== mode) {
      throw new GmlError(mode === "read" ? "File is not open for reading" : "File is not open for writing");
    }
    return this.legacyTextHandle;
  }

  legacyOpenRead(raw: string): void {
    const norm = this.resolvePath(raw);
    const content = norm ? this.readRaw(norm) : null;
    this.legacyTextHandle = content === null ? null : { path: norm, mode: "read", content, pos: 0 };
  }
  legacyOpenWrite(raw: string): void {
    const norm = this.resolvePath(raw);
    if (!norm) throw new GmlError("Cannot open empty filename for writing");
    this.writeRaw(norm, "");
    this.legacyTextHandle = { path: norm, mode: "write", content: "", pos: 0 };
  }
  legacyOpenAppend(raw: string): void {
    const norm = this.resolvePath(raw);
    if (!norm) throw new GmlError("Cannot open empty filename for appending");
    const existing = this.readRaw(norm) ?? "";
    this.writeRaw(norm, existing);
    this.legacyTextHandle = { path: norm, mode: "write", content: existing, pos: existing.length };
  }
  legacyClose(): void {
    if (this.legacyTextHandle?.mode === "write") {
      this.writeRaw(this.legacyTextHandle.path, this.legacyTextHandle.content);
    }
    this.legacyTextHandle = null;
  }
  legacyReadString(): string { return this.readStringFrom(this.getLegacy("read")); }
  legacyReadReal(): number { return this.readRealFrom(this.getLegacy("read")); }
  legacyReadln(): void { this.readlnFrom(this.getLegacy("read")); }
  legacyEof(): boolean { return this.eofOf(this.getLegacy("read")); }
  legacyEoln(): boolean { return this.eolnOf(this.getLegacy("read")); }
  legacyWriteString(text: string): void { this.writeStringTo(this.getLegacy("write"), text); }
  legacyWriteReal(val: number): void { this.writeRealTo(this.getLegacy("write"), val); }
  legacyWriteln(): void { this.writelnTo(this.getLegacy("write")); }

  // ---- binary files --------------------------------------------------------------------------

  private getBin(id: number): BinaryHandle {
    const h = id >= 1 && id <= this.binHandles.length ? this.binHandles[id - 1] : null;
    if (!h) throw new GmlError(`Invalid binary file handle ${id}`);
    return h;
  }

  binOpen(raw: string, mode: number): number {
    const norm = this.resolvePath(raw);
    if (!norm) throw new GmlError("Cannot open empty filename");
    const found = this.lookupRaw(norm);
    const created = found.kind === "missing";
    if (created) this.writeRaw(norm, "");
    // GM creates missing binary files and opens them read-write regardless of requested mode.
    const canRead = created || mode === 0 || mode === 2;
    const canWrite = created || mode === 1 || mode === 2;
    const handle: BinaryHandle = {
      path: norm,
      canRead,
      canWrite,
      bytes: found.kind === "content" ? latin1ToBytes(found.content) : [],
      ...(found.kind === "omitted" ? { omittedSize: found.size } : {}),
      pos: 0,
    };
    for (let i = 0; i < this.binHandles.length; i++) {
      if (this.binHandles[i] === null) {
        this.binHandles[i] = handle;
        return i + 1;
      }
    }
    this.binHandles.push(handle);
    return this.binHandles.length;
  }

  binRewrite(id: number): void {
    const h = this.getBin(id);
    if (!h.canWrite) throw new GmlError("File is not open for writing");
    h.omittedSize = undefined;
    h.bytes.length = 0;
    h.pos = 0;
    this.writeRaw(h.path, "");
  }

  binClose(id: number): void {
    if (id < 1 || id > this.binHandles.length) throw new GmlError(`Invalid binary file handle ${id}`);
    const h = this.binHandles[id - 1];
    if (h) {
      if (h.canWrite && h.omittedSize === undefined) this.writeRaw(h.path, bytesToLatin1(h.bytes));
      this.binHandles[id - 1] = null;
    }
  }

  binSize(id: number): number {
    const h = this.getBin(id);
    return h.omittedSize ?? h.bytes.length;
  }

  binPosition(id: number): number {
    return this.getBin(id).pos;
  }

  binSeek(id: number, pos: number): void {
    const h = this.getBin(id);
    h.pos = Math.max(0, pos);
  }

  binReadByte(id: number): number {
    const h = this.getBin(id);
    if (!h.canRead) throw new GmlError("File is not open for reading");
    if (h.omittedSize !== undefined) {
      throw new NotImplemented(`File bytes were omitted from the pack: ${h.path}`);
    }
    if (h.pos >= h.bytes.length) return 0;
    return h.bytes[h.pos++]!;
  }

  binWriteByte(id: number, byte: number): void {
    const h = this.getBin(id);
    if (!h.canWrite) throw new GmlError("File is not open for writing");
    if (h.omittedSize !== undefined) {
      throw new NotImplemented(`File bytes were omitted from the pack: ${h.path}`);
    }
    while (h.bytes.length < h.pos) h.bytes.push(0);
    h.bytes[h.pos++] = byte & 0xff;
    this.writeRaw(h.path, bytesToLatin1(h.bytes));
  }

  // ---- file_find_* ---------------------------------------------------------------------------

  findFirst(mask: string, attr: number): string {
    this.findResults = [];
    this.findIndex = 0;
    if (!mask || mask.endsWith("\\") || mask.endsWith("/")) return "";

    const norm = this.resolvePath(mask);
    const sep = norm.lastIndexOf("\\");
    if (sep < 0) return "";
    const dirLower = (sep === 2 ? norm.slice(0, 3) : norm.slice(0, sep)).toLowerCase();
    const pattern = norm.slice(sep + 1);
    const re = globToRegex(pattern);

    const matches = new Map<string, string>();
    const considerFile = (fullPath: string) => {
      const s = fullPath.lastIndexOf("\\");
      if (s < 0) return;
      const parent = (s === 2 ? fullPath.slice(0, 3) : fullPath.slice(0, s)).toLowerCase();
      if (parent !== dirLower) return;
      const base = fullPath.slice(s + 1);
      if (re.test(base)) matches.set(base.toLowerCase(), base);
    };

    for (const stored of this.storageIndex.values()) considerFile(stored);
    for (const inc of this.includedOverlay.values()) considerFile(inc.path);

    if ((attr & FA_DIRECTORY) !== 0) {
      for (const dir of this.dirs.values()) {
        if (dir.length <= 3) continue;
        const s = dir.lastIndexOf("\\");
        const parent = (s === 2 ? dir.slice(0, 3) : dir.slice(0, s)).toLowerCase();
        if (parent !== dirLower) continue;
        const base = dir.slice(s + 1);
        if (re.test(base)) matches.set(base.toLowerCase(), base);
      }
    }

    this.findResults = [...matches.values()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    return this.findNext();
  }

  findNext(): string {
    if (this.findIndex >= this.findResults.length) {
      this.findResults = [];
      this.findIndex = 0;
      return "";
    }
    return this.findResults[this.findIndex++]!;
  }

  findClose(): void {
    this.findResults = [];
    this.findIndex = 0;
  }

  // ---- ini_* ---------------------------------------------------------------------------------

  iniOpen(raw: string): void {
    if (this.iniPath !== null) this.iniClose();
    const norm = this.resolvePath(raw);
    if (!norm) return;
    this.iniPath = norm;
    const content = this.readRaw(norm);
    this.iniData = content !== null ? parseIni(content) : new Map();
    this.iniDirty = false;
  }

  iniClose(): void {
    if (this.iniPath !== null && this.iniDirty) {
      this.writeRaw(this.iniPath, serializeIni(this.iniData));
    }
    this.iniPath = null;
    this.iniData = new Map();
    this.iniDirty = false;
  }

  iniReadString(section: string, key: string, def: string): string {
    return this.iniData.get(section)?.get(key) ?? def;
  }

  iniReadReal(section: string, key: string, def: number): number {
    const val = this.iniData.get(section)?.get(key);
    if (val === undefined) return def;
    const n = Number.parseFloat(val);
    return Number.isFinite(n) ? n : def;
  }

  iniWriteString(section: string, key: string, value: string): void {
    if (this.iniPath === null) return;
    let sec = this.iniData.get(section);
    if (!sec) {
      sec = new Map();
      this.iniData.set(section, sec);
    }
    sec.set(key, value);
    this.iniDirty = true;
  }

  iniWriteReal(section: string, key: string, value: number): void {
    this.iniWriteString(section, key, String(value));
  }

  iniKeyExists(section: string, key: string): boolean {
    return this.iniData.get(section)?.has(key) ?? false;
  }

  iniSectionExists(section: string): boolean {
    return this.iniData.has(section);
  }

  iniKeyDelete(section: string, key: string): void {
    const sec = this.iniData.get(section);
    if (sec && sec.delete(key)) this.iniDirty = true;
  }

  iniSectionDelete(section: string): void {
    if (this.iniData.delete(section)) this.iniDirty = true;
  }
}
