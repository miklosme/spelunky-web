import type { StoragePort } from "@cactusquid/runner";

const FS_PREFIX = "cactusquid:fs:";
const CHILD_PREFIX = "cactusquid:child:";

/**
 * Detects keys written under the legacy `${parent}:${childPack}` layout when scanning a
 * `cactusquid:fs:` prefix. Real Game Maker file keys are either plain names (no `:`) or normalized
 * Windows drive paths (`C:\...`, a single `:` at index 1 followed by `\`); legacy child keys carry
 * an embedded `<pack>:` prefix before the path (e.g. `programs/adnauseam2/:C:\game\profile` or
 * `../the-design/:C:\game\_save417121.sav`).
 */
function isLegacyChildSuffix(suffix: string): boolean {
  const colon = suffix.indexOf(":");
  if (colon < 0) return false;
  if (colon === 1 && /^[A-Za-z]:\\/.test(suffix) && suffix.indexOf(":", 2) < 0) {
    return false;
  }
  return true;
}

function parseLegacySuffix(suffix: string): { packChain: string; fileKey: string } | null {
  if (!isLegacyChildSuffix(suffix)) return null;
  let packChain: string;
  let fileKey: string;
  const driveMatch = /:([A-Za-z]:\\[^:]*)$/.exec(suffix);
  if (driveMatch) {
    packChain = suffix.slice(0, driveMatch.index);
    fileKey = driveMatch[1]!;
  } else {
    const lastColon = suffix.lastIndexOf(":");
    if (lastColon <= 0) return null;
    packChain = suffix.slice(0, lastColon);
    fileKey = suffix.slice(lastColon + 1);
  }
  if (!packChain || !fileKey || isLegacyChildSuffix(fileKey)) return null;
  return { packChain, fileKey };
}

function parseRound7ChildId(id: string): { parentKey: string; childPack: string } | null {
  if (!id.startsWith(CHILD_PREFIX)) return null;
  const rest = id.slice(CHILD_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep < 0 || rest.indexOf(":", sep + 1) >= 0) return null;
  try {
    return {
      parentKey: decodeURIComponent(rest.slice(0, sep)),
      childPack: decodeURIComponent(rest.slice(sep + 1)),
    };
  } catch {
    return null;
  }
}

function parseRound7StorageKey(full: string): { rootKey: string; packChain: string; fileKey: string } | null {
  if (!full.startsWith(CHILD_PREFIX)) return null;
  const rest = full.slice(CHILD_PREFIX.length);
  const sep1 = rest.indexOf(":");
  if (sep1 < 0) return null;
  const sep2 = rest.indexOf(":", sep1 + 1);
  if (sep2 < 0) return null;
  const fileKey = rest.slice(sep2 + 1);
  if (!fileKey || isLegacyChildSuffix(fileKey)) return null;
  let parentKey: string;
  let childPack: string;
  try {
    parentKey = decodeURIComponent(rest.slice(0, sep1));
    childPack = decodeURIComponent(rest.slice(sep1 + 1, sep2));
  } catch {
    return null;
  }
  const packs = [childPack];
  let cur = parentKey;
  let depth = 0;
  while (cur.startsWith(CHILD_PREFIX)) {
    if (++depth > 16) return null;
    const inner = parseRound7ChildId(cur);
    if (!inner) return null;
    packs.unshift(inner.childPack);
    cur = inner.parentKey;
  }
  return { rootKey: cur, packChain: packs.join(":"), fileKey };
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface LegacyCandidate {
  oldKey: string;
  fileKey: string;
  value: string;
  /** 1 for round 7 (`cactusquid:child:`), 0 for pre-round-7 (`cactusquid:fs:<parent>:<pack>:`). */
  generation: 0 | 1;
  packChain: string;
}

/**
 * Per-game (or per-bundle) persistent storage backed by `localStorage`.
 *
 * In Game Maker 6/7, bundle launchers start children via `execute_program` in the launcher's own
 * working directory, so a bundle and all of its children share one `BrowserStorage` namespace
 * (`cactusquid:fs:<gameId>:`). Standalone games and separate bundles keep distinct namespaces.
 *
 * On startup, any saves from earlier per-child layouts belonging to this `gameId` — both the
 * round 7 `cactusquid:child:` namespace and the older `cactusquid:fs:<gameId>:<pack>:` suffix
 * layout — are migrated into `cactusquid:fs:<gameId>:`. Neither legacy layout stored timestamps;
 * conflicts on the same filename (case-insensitive) resolve deterministically:
 *   1. An existing file in the bundle's canonical namespace always wins.
 *   2. A round 7 (`cactusquid:child:`) entry beats a pre-round-7 suffix entry.
 *   3. Within the same layout generation, the lexicographically first child pack path wins.
 *
 * Falls back to an in-memory map if `localStorage` is unavailable or rejects a write (for instance
 * in private browsing or when full).
 */
export class BrowserStorage implements StoragePort {
  private readonly gameId: string;
  private readonly prefix: string;
  private readonly fallback = new Map<string, string>();
  private readonly unmigrated = new Map<string, string>();
  private readonly unmigratedLegacyKeys = new Map<string, string[]>();
  private readonly deleted = new Set<string>();
  private readonly store: Storage | null;

  constructor(gameId: string, store?: Storage | null) {
    this.gameId = gameId;
    this.prefix = `${FS_PREFIX}${gameId}:`;
    if (store !== undefined) {
      this.store = store;
    } else {
      let s: Storage | null = null;
      try {
        s = globalThis.localStorage ?? null;
      } catch {
        s = null;
      }
      this.store = s;
    }
    this.migrateLegacy();
  }

  /** Migrates saves from earlier per-child layouts into this bundle's unified namespace. */
  private migrateLegacy(): void {
    if (!this.store) return;
    const canonicalByLower = new Set<string>();
    const byLower = new Map<string, LegacyCandidate[]>();

    try {
      for (let i = 0; i < this.store.length; i++) {
        const full = this.store.key(i);
        if (!full) continue;
        if (full.startsWith(this.prefix)) {
          const suffix = full.slice(this.prefix.length);
          if (!isLegacyChildSuffix(suffix)) {
            canonicalByLower.add(suffix.toLowerCase());
            continue;
          }
          const parsed = parseLegacySuffix(suffix);
          if (!parsed) continue;
          const val = this.store.getItem(full);
          if (val === null) continue;
          const lower = parsed.fileKey.toLowerCase();
          let list = byLower.get(lower);
          if (!list) {
            list = [];
            byLower.set(lower, list);
          }
          list.push({
            oldKey: full,
            fileKey: parsed.fileKey,
            value: val,
            generation: 0,
            packChain: parsed.packChain,
          });
        } else if (full.startsWith(CHILD_PREFIX)) {
          const parsed = parseRound7StorageKey(full);
          if (!parsed || parsed.rootKey !== this.gameId) continue;
          const val = this.store.getItem(full);
          if (val === null) continue;
          const lower = parsed.fileKey.toLowerCase();
          let list = byLower.get(lower);
          if (!list) {
            list = [];
            byLower.set(lower, list);
          }
          list.push({
            oldKey: full,
            fileKey: parsed.fileKey,
            value: val,
            generation: 1,
            packChain: parsed.packChain,
          });
        }
      }
    } catch {
      return;
    }

    for (const [lower, candidates] of byLower) {
      if (canonicalByLower.has(lower)) {
        for (const c of candidates) {
          try {
            this.store.removeItem(c.oldKey);
          } catch {
            // Leave superseded legacy entry if removal fails; canonical entry takes precedence.
          }
        }
        continue;
      }

      candidates.sort(
        (a, b) =>
          b.generation - a.generation ||
          compareStrings(a.packChain, b.packChain) ||
          compareStrings(a.fileKey, b.fileKey) ||
          compareStrings(a.oldKey, b.oldKey),
      );
      const winner = candidates[0]!;
      try {
        this.store.setItem(this.prefix + winner.fileKey, winner.value);
      } catch {
        // Leave all legacy entries intact if writing fails (e.g. quota exceeded or read-only);
        // serve the resolved winner from memory for this session.
        this.unmigrated.set(winner.fileKey, winner.value);
        this.unmigratedLegacyKeys.set(
          winner.fileKey,
          candidates.map((c) => c.oldKey),
        );
        continue;
      }
      for (const c of candidates) {
        try {
          this.store.removeItem(c.oldKey);
        } catch {
          // Canonical entry is already written and takes precedence on future loads.
        }
      }
    }
  }

  get(key: string): string | null {
    if (isLegacyChildSuffix(key)) return null;
    if (this.deleted.has(key)) return null;
    if (this.fallback.has(key)) return this.fallback.get(key)!;
    if (this.store) {
      try {
        const val = this.store.getItem(this.prefix + key);
        if (val !== null) return val;
      } catch {
        // Fall through to unmigrated/memory fallback.
      }
    }
    if (this.unmigrated.has(key)) return this.unmigrated.get(key)!;
    return null;
  }

  set(key: string, value: string): void {
    this.deleted.delete(key);
    if (this.store) {
      try {
        this.store.setItem(this.prefix + key, value);
        this.fallback.delete(key);
        this.unmigrated.delete(key);
        const oldKeys = this.unmigratedLegacyKeys.get(key);
        if (oldKeys) {
          this.unmigratedLegacyKeys.delete(key);
          for (const oldKey of oldKeys) {
            try {
              this.store.removeItem(oldKey);
            } catch {
              // Ignore cleanup failure for superseded legacy entry.
            }
          }
        }
        return;
      } catch {
        // Keep the value in memory for the rest of the session.
      }
    }
    this.fallback.set(key, value);
  }

  delete(key: string): void {
    if (isLegacyChildSuffix(key)) return;
    this.fallback.delete(key);
    this.unmigrated.delete(key);
    if (this.store) {
      let failed = false;
      try {
        this.store.removeItem(this.prefix + key);
      } catch {
        failed = true;
      }
      const oldKeys = this.unmigratedLegacyKeys.get(key);
      if (oldKeys) {
        for (const oldKey of oldKeys) {
          try {
            this.store.removeItem(oldKey);
          } catch {
            failed = true;
          }
        }
        if (!failed) this.unmigratedLegacyKeys.delete(key);
      }
      if (failed) this.deleted.add(key);
      else this.deleted.delete(key);
    }
  }

  keys(): string[] {
    const seen = new Set<string>(this.fallback.keys());
    for (const key of this.unmigrated.keys()) {
      if (!this.deleted.has(key)) seen.add(key);
    }
    if (this.store) {
      try {
        for (let i = 0; i < this.store.length; i++) {
          const full = this.store.key(i);
          if (!full || !full.startsWith(this.prefix)) continue;
          const suffix = full.slice(this.prefix.length);
          if (isLegacyChildSuffix(suffix)) continue;
          if (!this.deleted.has(suffix)) seen.add(suffix);
        }
      } catch {
        // Return whatever is in the fallback/unmigrated maps.
      }
    }
    return [...seen];
  }
}

/** Derives a stable per-game storage key from the pack URL. */
export function storageKeyFor(packUrl: string): string {
  try {
    if (typeof location !== "undefined") {
      return new URL(packUrl, location.href).pathname;
    }
  } catch {
    // Fall through to raw URL.
  }
  return packUrl;
}
