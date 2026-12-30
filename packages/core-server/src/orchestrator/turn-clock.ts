import type { TurnStop } from "@vonzio/shared";

/** setTimeout fires at once above this. */
const MAX_DELAY_MS = 2 ** 31 - 1;

/** Ends a turn that has been silent for too long, or that takes too long. */
export class TurnClock {
  /** Why the turn was ended, once it was. */
  stopped?: TurnStop;
  private startedAt = Date.now();
  private activeAt = this.startedAt;
  private timer?: ReturnType<typeof setTimeout>;

  /** 0 or less for a limit: none. `stop` returns false if there was nothing to stop. */
  constructor(private limitSeconds: number, private idleSeconds: number, private stop: (why: TurnStop) => boolean) {
    this.wait();
  }

  /** Something happened in the turn. */
  active(): void {
    this.activeAt = Date.now();
  }

  clear(): void {
    clearTimeout(this.timer);
  }

  private wait(): void {
    const limitAt = this.limitSeconds > 0 ? this.startedAt + this.limitSeconds * 1000 : Infinity;
    const idleAt = this.idleSeconds > 0 ? this.activeAt + this.idleSeconds * 1000 : Infinity;
    const left = Math.min(limitAt, idleAt) - Date.now();
    if (left === Infinity) return;
    if (left > 0) {
      this.timer = setTimeout(() => this.wait(), Math.min(left, MAX_DELAY_MS));
      return;
    }
    const why: TurnStop = idleAt < limitAt
      ? { reason: "inactive", seconds: this.idleSeconds }
      : { reason: "time_limit", seconds: this.limitSeconds };
    if (this.stop(why)) this.stopped = why;
  }
}
