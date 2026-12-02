// C1 (route part, 2 December 2026; user: "C1: whole trail"): a named trail picked as a stop is
// walked end to end. In the plan the trail becomes two via stops (as a walk through a park, D22):
// "Enter trail" at the trail end nearest the stop before it, "Leave trail" at the other end.
// The leg from Enter to Leave is routed through points along the trail, so the router follows
// the trail and does not take a shorter path next to it.
// First stop with a suggested start (no stop before): the walk leaves the trail at the end nearest
// the next stop (or the end picked by hand), and the start is the MRT exit nearest the other end.
// Last stop with a suggested end: the end is the MRT exit or bus stop nearest the Leave point.
// A trail in separate pieces (the map data has gaps): the pieces are put in the order with the
// shortest total gap, each walked end to end; the router links each gap by its own walking path.
import { type LonLat, distanceM } from "./geo.ts";
import type { Landmarks, TrailRow } from "./landmarks.ts";

export const GAP_M = 30; // pieces whose ends are closer than this count as joined
export const THROUGH_MIN_M = 300; // through points: at least this far apart along the trail
export const THROUGH_MAX = 40; // through points per piece set: about this many at most (piece ends come on top)
const MATCH_M = 50; // a saved trail stop matches the trail row whose middle point is this close
export const SEARCH_MAX_LINES = 50; // more lines than this: one greedy pass, no search over all starts

export interface TrailWalk {
  enter: LonLat;
  leave: LonLat;
  through: LonLat[]; // points between enter and leave, in walking order
  pieces: number; // pieces that do not join (1: one line)
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

// The trail row for a place picked from search (same name, middle point within MATCH_M).
// null: the landmark file has no such trail (an older file): the stop is then a plain place.
export function findTrail(lm: Landmarks, p: { name: string; at: LonLat }): TrailRow | null {
  let best: TrailRow | null = null, bestD = MATCH_M;
  for (const t of lm.trails ?? []) {
    // A bad row (not a list, no number position) is skipped.
    if (!Array.isArray(t) || t[2] !== p.name || !isNum(t[0]) || !isNum(t[1])) continue;
    const d = distanceM(p.at, [t[0], t[1]]);
    if (d <= bestD) { best = t; bestD = d; }
  }
  return best;
}

// One line as points. A bad line (not a list, or a coordinate that is not a finite number) gives [].
const pointsOf = (flat: unknown): LonLat[] => {
  if (!Array.isArray(flat)) return [];
  const out: LonLat[] = [];
  for (let k = 0; k + 1 < flat.length; k += 2) {
    const [x, y] = [flat[k], flat[k + 1]];
    if (!isNum(x) || !isNum(y)) return [];
    out.push([x, y]);
  }
  return out;
};

// The trail as lines in walking order, each line in its walking direction. Lines whose ends
// join (within GAP_M) are merged, so the result has one line per piece. The piece order is
// the one with the shortest total gap (greedy from each piece end; the builder's order is
// not stable for trails in pieces, see docs/log_landmark-data.md). More than SEARCH_MAX_LINES
// lines: one greedy pass from the first line in the file (the full search is about 2n^3 steps).
// Bad lines are skipped; a row with no good line gives [] (the stop is then a plain place).
export function trailPieces(row: TrailRow): LonLat[][] {
  const lines = (Array.isArray(row[4]) ? row[4] : []).map(pointsOf).filter((l) => l.length >= 2);
  if (lines.length <= 1) return lines;
  const few = lines.length <= SEARCH_MAX_LINES;
  let best: LonLat[][] = [], bestGap = Infinity;
  for (let s = 0; s < (few ? lines.length : 1); s++) {
    for (const rev of few ? [false, true] : [false]) {
      const left = new Set(lines.keys());
      left.delete(s);
      const chain = [rev ? [...lines[s]].reverse() : lines[s]];
      let gap = 0;
      while (left.size) {
        const tail = chain[chain.length - 1].at(-1)!;
        let pick = -1, pickRev = false, pickD = Infinity;
        for (const k of left) {
          const l = lines[k];
          const d0 = distanceM(tail, l[0]), d1 = distanceM(tail, l[l.length - 1]);
          if (d0 < pickD) { pick = k; pickRev = false; pickD = d0; }
          if (d1 < pickD) { pick = k; pickRev = true; pickD = d1; }
        }
        left.delete(pick);
        chain.push(pickRev ? [...lines[pick]].reverse() : lines[pick]);
        gap += pickD;
      }
      if (gap < bestGap - 1e-6) { bestGap = gap; best = chain; }
    }
  }
  // Merge pieces that join.
  const out: LonLat[][] = [best[0]];
  for (const l of best.slice(1)) {
    const last = out[out.length - 1];
    if (distanceM(last[last.length - 1], l[0]) <= GAP_M) out[out.length - 1] = [...last, ...l.slice(1)];
    else out.push(l);
  }
  return out;
}

// Points along one line every `stepM`, not counting the line's two ends.
function along(line: LonLat[], stepM: number): LonLat[] {
  const out: LonLat[] = [];
  let next = stepM, done = 0;
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1], b = line[k];
    const d = distanceM(a, b);
    while (d > 0 && done + d >= next) {
      const f = (next - done) / d;
      out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
      next += stepM;
    }
    done += d;
  }
  // A point closer than half a step to the line's end adds nothing.
  if (out.length && distanceM(out[out.length - 1], line[line.length - 1]) < stepM / 2) out.pop();
  return out;
}

const lengthM = (l: LonLat[]) => l.reduce((t, p, k) => (k ? t + distanceM(l[k - 1], p) : 0), 0);

// The walk along the trail: enter at the end nearest `before` (the stop before). With no stop
// before (the trail is first and the start is suggested): leave at the end nearest `after`
// (the next stop), else walk the trail in its file direction.
export function trailWalk(pieces: LonLat[][], before: LonLat | null, after: LonLat | null): TrailWalk {
  const a = pieces[0][0], z = pieces[pieces.length - 1].at(-1)!;
  const flip = before ? distanceM(before, z) < distanceM(before, a)
    : after ? distanceM(after, a) < distanceM(after, z) : false;
  const ps = flip ? [...pieces].reverse().map((l) => [...l].reverse()) : pieces;
  const total = ps.reduce((t, l) => t + lengthM(l), 0);
  const step = Math.max(THROUGH_MIN_M, total / THROUGH_MAX);
  const through: LonLat[] = [];
  ps.forEach((l, k) => {
    if (k > 0) through.push(l[0]); // a piece's first point (after a gap)
    through.push(...along(l, step));
    if (k < ps.length - 1) through.push(l[l.length - 1]); // a piece's last point (before a gap)
  });
  return { enter: ps[0][0], leave: ps[ps.length - 1].at(-1)!, through, pieces: ps.length };
}
