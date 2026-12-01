// Time plan for a sequence of stops. Times are minutes from midnight.
// D19 (1 December 2026): a Breakfast window and a flexible "meal" tag (any meal window).
export type Meal = "breakfast" | "lunch" | "dinner";
export type Slot = Meal | "meal" | "any";
export const MEALS: Meal[] = ["breakfast", "lunch", "dinner"];

export interface TimeWindow {
  startMin: number;
  endMin: number;
}

export interface Windows {
  breakfast: TimeWindow;
  lunch: TimeWindow;
  dinner: TimeWindow;
}

export interface StopSpec {
  slot: Slot;
  stayMin: number;
}

export interface StopTime {
  arriveMin: number; // when the walker reaches the stop
  waitMin: number; // waiting before the meal window opens
  lateMin: number; // minutes after the meal window closed
  departMin: number;
  meal: Meal | null; // the meal this stop counts as (a "meal" stop gets the nearest window)
}

export interface Fit {
  meal: Meal | null;
  waitMin: number;
  lateMin: number;
}

// How a stop reached at time t fits its slot. A fixed meal uses its own window. A "meal" stop
// uses the window it is reached in; else the nearest one: the next window to open (wait) or
// the last one to close (late), whichever is fewer minutes away (a tie waits).
export function fitSlot(slot: Slot, t: number, w: Windows): Fit {
  if (slot === "any") return { meal: null, waitMin: 0, lateMin: 0 };
  const one = (m: Meal): Fit => {
    const win = w[m];
    return { meal: m, waitMin: Math.max(0, win.startMin - t), lateMin: Math.max(0, t - win.endMin) };
  };
  if (slot !== "meal") return one(slot);
  let best: Fit | null = null;
  for (const m of MEALS) {
    const f = one(m);
    const cost = f.waitMin + f.lateMin;
    if (!best || cost < best.waitMin + best.lateMin || (cost === best.waitMin + best.lateMin && f.waitMin > 0 && best.lateMin > 0)) best = f;
  }
  return best!;
}

// legsMin[i] = walking minutes to stops[i] from the stop before it (or from the start).
export function schedule(startMin: number, legsMin: number[], stops: StopSpec[], w: Windows): StopTime[] {
  if (legsMin.length !== stops.length) throw new Error("legsMin and stops must have the same length");
  const out: StopTime[] = [];
  let t = startMin;
  for (let i = 0; i < stops.length; i++) {
    t += legsMin[i];
    const arriveMin = t;
    const { meal, waitMin, lateMin } = fitSlot(stops[i].slot, t, w);
    t += waitMin + stops[i].stayMin;
    out.push({ arriveMin, waitMin, lateMin, departMin: t, meal });
  }
  return out;
}

export function parseHHMM(s: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) throw new Error(`bad time: ${s}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function formatHHMM(min: number): string {
  const m = Math.round(min);
  const h = Math.floor(m / 60) % 24;
  return `${String(h).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

// D15 (changed 1 December 2026): a later start for a long wait before a meal.
// Returns the latest start (in 5 min steps) that cuts the first wait longer than longMin by at
// least 5 min without adding late minutes anywhere, or null. A step scan, not a binary search:
// with "meal" stops, late minutes do not always grow with the start time (D19).
// Undo: delete this function and its note in buildPlan.
export function laterStart(startMin: number, legsMin: number[], stops: StopSpec[], w: Windows, longMin = 30): number | null {
  const base = schedule(startMin, legsMin, stops, w);
  const k = base.findIndex((t) => t.waitMin > longMin);
  if (k < 0) return null;
  const baseLate = totalLate(base);
  const maxShift = Math.floor(base.slice(0, k + 1).reduce((t, x) => t + x.waitMin, 0) / 5) * 5;
  for (let shift = maxShift; shift >= 5; shift -= 5) {
    const after = schedule(startMin + shift, legsMin, stops, w);
    if (totalLate(after) <= baseLate && after[k].waitMin <= base[k].waitMin - 5) return startMin + shift;
  }
  return null;
}

// D19 (1 December 2026): an earlier start for meal stops reached after their window.
// Returns the latest start (5 min steps, not before earliestMin) at which no meal is late; if no
// such start exists, the latest start with the fewest late minutes, when that is fewer than now.
// Else null.
export function earlierStart(startMin: number, legsMin: number[], stops: StopSpec[], w: Windows, earliestMin = 360): number | null {
  const baseLate = totalLate(schedule(startMin, legsMin, stops, w));
  if (baseLate === 0) return null;
  let best: number | null = null, bestLate = baseLate;
  for (let s = Math.ceil(startMin / 5) * 5 - 5; s >= earliestMin; s -= 5) {
    const late = totalLate(schedule(s, legsMin, stops, w));
    if (late === 0) return s;
    if (late < bestLate) { best = s; bestLate = late; }
  }
  return best;
}

function totalLate(times: StopTime[]): number {
  return times.reduce((t, x) => t + x.lateMin, 0);
}
