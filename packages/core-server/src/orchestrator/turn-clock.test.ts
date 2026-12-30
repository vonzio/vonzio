import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeTurnStop, type TurnStop } from "@vonzio/shared";
import { TurnClock } from "./turn-clock.js";

describe("TurnClock", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const start = (limit: number, idle: number) => {
    const stops: TurnStop[] = [];
    return { stops, clock: new TurnClock(limit, idle, (why) => { stops.push(why); return true; }) };
  };

  it("stops a silent turn, not one where things happen", () => {
    const { stops, clock } = start(14_400, 1800);
    for (let i = 0; i < 6; i++) { vi.advanceTimersByTime(1_700_000); clock.active(); }
    expect(stops).toEqual([]);
    vi.advanceTimersByTime(1_799_000);
    expect(clock.stopped).toBeUndefined();
    vi.advanceTimersByTime(1000);
    expect(stops).toEqual([{ reason: "inactive", seconds: 1800 }]);
    expect(clock.stopped).toEqual(stops[0]);
  });

  it("stops a busy turn at its limit", () => {
    const { stops, clock } = start(3600, 1800);
    for (let i = 0; i < 60; i++) { vi.advanceTimersByTime(60_000); clock.active(); }
    expect(stops).toEqual([{ reason: "time_limit", seconds: 3600 }]);
    vi.advanceTimersByTime(10_000_000);
    expect(stops).toHaveLength(1);
  });

  it("goes on for as long as it takes without limits, or once cleared", () => {
    const free = start(0, 0);
    const cleared = start(60, 60);
    cleared.clock.clear();
    const month = start(40 * 86_400, 0);
    vi.advanceTimersByTime(30 * 86_400_000);
    expect([free.stops, cleared.stops, month.stops]).toEqual([[], [], []]);
    vi.advanceTimersByTime(10 * 86_400_000);
    expect(month.stops).toHaveLength(1);
  });

  it("says it in words", () => {
    expect(describeTurnStop({ reason: "inactive", seconds: 1800 })).toBe("Stopped after 30 minutes without activity.");
    expect(describeTurnStop({ reason: "time_limit", seconds: 14_400 })).toBe("Stopped after 4 hours, the time limit for one message.");
    expect(describeTurnStop({ reason: "time_limit", seconds: 5400 })).toContain("90 minutes");
    expect(describeTurnStop({ reason: "time_limit", seconds: 1 })).toContain("1 second,");
  });
});
