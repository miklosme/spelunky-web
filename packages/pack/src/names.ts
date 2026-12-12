const SAFE = /[^A-Za-z0-9_.\-]+/g;

export interface ResourceEntry {
  index: number;
  name: string;
}

export interface ResolvedResource extends ResourceEntry {
  stem: string;
}

/**
 * Replays `Names` from `scripts/gm67dump.py` over a resource list from `game.json` so every entry
 * resolves to the exact file stem the dumper wrote (including `__2`, `__3`, ... on case or exact
 * name collisions).
 */
export function resolveResourceStems(entries: ResourceEntry[]): ResolvedResource[] {
  const used = new Set<string>();
  return entries.map((entry) => {
    const base = entry.name.replace(SAFE, "_").replace(/^[._]+|[._]+$/g, "") || `unnamed_${entry.index}`;
    let stem = base;
    let n = 2;
    while (used.has(stem.toLowerCase())) {
      stem = `${base}__${n}`;
      n++;
    }
    used.add(stem.toLowerCase());
    return { index: entry.index, name: entry.name, stem };
  });
}
