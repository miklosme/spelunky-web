import { GmlError, type Value } from "./values.ts";

/** Game Maker `ds_type_*` constants. */
export const DS_TYPE = {
  MAP: 1,
  LIST: 2,
  STACK: 3,
  QUEUE: 4,
  GRID: 5,
  PRIORITY: 6,
} as const;

/** Compares two GML values the way Game Maker's data structures do: reals < strings, with tolerance. */
export function dsCmp(a: Value, b: Value, precision: number): number {
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) <= precision) return 0;
    return a < b ? -1 : 1;
  }
  if (typeof a === "string" && typeof b === "string") {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  return typeof a === "number" ? -1 : 1;
}

export function dsEq(a: Value, b: Value, precision: number): boolean {
  return dsCmp(a, b, precision) === 0;
}

/** Holds live Game Maker data structures (`ds_list_*`, etc.) for one `Game`. */
export class DsStore {
  precision = 1e-7;
  private nextListId = 0;
  private readonly lists = new Map<number, Value[]>();

  createList(): number {
    const id = this.nextListId++;
    this.lists.set(id, []);
    return id;
  }

  hasList(id: number): boolean {
    return this.lists.has(id);
  }

  getList(id: number, fn: string): Value[] {
    const list = this.lists.get(id);
    if (!list) throw new GmlError(`${fn}: data structure with index ${id} does not exist`);
    return list;
  }

  destroyList(id: number): void {
    if (!this.lists.delete(id)) throw new GmlError(`ds_list_destroy: data structure with index ${id} does not exist`);
  }

  exists(id: number, type: number): boolean {
    if (type === DS_TYPE.LIST) return this.lists.has(id);
    return false;
  }
}
