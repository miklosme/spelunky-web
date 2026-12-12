import type { CompiledAction, Game } from "./game.ts";
import type { PackAction, PackTimeline } from "./pack.ts";
import { GmlError } from "./values.ts";

interface RuntimeMoment {
  actions: PackAction[];
  compiled: CompiledAction[] | null;
}

export class RuntimeTimeline {
  name: string;
  moments: Map<number, RuntimeMoment>;

  constructor(name: string, moments: Map<number, RuntimeMoment>) {
    this.name = name;
    this.moments = moments;
  }

  static fromPack(t: PackTimeline): RuntimeTimeline {
    const moments = new Map<number, RuntimeMoment>();
    for (const m of t.moments) {
      moments.set(m.step, { actions: m.actions, compiled: null });
    }
    return new RuntimeTimeline(t.name, moments);
  }
}

const codeAction = (code: string): PackAction => ({
  libId: 1,
  id: 603,
  kind: 7,
  execType: 2,
  question: false,
  not: false,
  relative: false,
  appliesTo: -1,
  function: "",
  code: "",
  args: [code],
  argKinds: [1],
});

/**
 * Holds every timeline in a running game and runs timeline moments during each step.
 *
 * GM 6/7 has no `timeline_running` or `timeline_loop` variables (those were introduced in GM 8):
 * any active instance with a valid `timeline_index` advances every step by `timeline_speed`,
 * firing all moments in `[oldPos, newPos)` when `timeline_speed > 0` or `(newPos, oldPos]`
 * (in reverse order) when `timeline_speed < 0`.
 */
export class TimelineStore {
  readonly list: (RuntimeTimeline | null)[];

  constructor(
    private readonly game: Game,
    packTimelines: (PackTimeline | null)[],
  ) {
    this.list = packTimelines.map((t) => (t ? RuntimeTimeline.fromPack(t) : null));
  }

  get(id: number): RuntimeTimeline | null {
    return id >= 0 && id < this.list.length ? (this.list[id] ?? null) : null;
  }

  add(): number {
    const id = this.list.length;
    this.list.push(new RuntimeTimeline(`__newtimeline${id}`, new Map()));
    return id;
  }

  delete(id: number): void {
    if (!this.get(id)) throw new GmlError(`Trying to delete non-existing timeline ${id}`);
    this.list[id] = null;
  }

  clear(id: number): void {
    const tl = this.get(id);
    if (!tl) throw new GmlError(`Non-existing timeline ${id}`);
    tl.moments = new Map();
  }

  momentClear(id: number, step: number): void {
    const tl = this.get(id);
    if (!tl) return;
    tl.moments.delete(step);
  }

  momentAdd(id: number, step: number, code: string): void {
    const tl = this.get(id);
    if (!tl) return;
    const action = codeAction(code);
    const compiled = this.game.compileActionList([action], `${tl.name}, moment ${step}`);
    const existing = tl.moments.get(step);
    if (existing) {
      existing.actions = [...existing.actions, action];
      if (existing.compiled) existing.compiled = [...existing.compiled, ...compiled];
    } else {
      tl.moments.set(step, { actions: [action], compiled });
    }
  }

  /** Advances timelines for every active instance, right after Begin Step and before Alarms. */
  step(): void {
    for (const inst of [...this.game.room.all]) {
      if (!inst.isActive()) continue;
      const tl = this.get(inst.timeline_index);
      if (!tl) continue;

      const oldPos = inst.timeline_position;
      const speed = inst.timeline_speed;
      const newPos = oldPos + speed;
      inst.timeline_position = newPos;

      if (speed === 0 || tl.moments.size === 0) continue;

      const due: [step: number, moment: RuntimeMoment][] = [];
      if (speed > 0) {
        for (const [step, moment] of tl.moments) {
          if (step >= oldPos && step < newPos) due.push([step, moment]);
        }
        due.sort((a, b) => a[0] - b[0]);
      } else {
        for (const [step, moment] of tl.moments) {
          if (step <= oldPos && step > newPos) due.push([step, moment]);
        }
        due.sort((a, b) => b[0] - a[0]);
      }

      for (const [step, moment] of due) {
        if (!inst.isActive()) break;
        if (!moment.compiled) {
          moment.compiled = this.game.compileActionList(moment.actions, `${tl.name}, moment ${step}`);
        }
        this.game.runActionList(moment.compiled, inst, `time line ${tl.name}\nat step ${step}`);
        if (this.game.hasSceneChange) return;
      }
    }
  }
}
