// Feature 3, climb: heights from the Singapore SRTM grid (scripts/build-elevation.mjs) and the climb along a line.
// SRTM measures the top surface (roofs and tree tops count), about 90 m per cell, so the climb is a rough figure.
import { type LonLat, cumulativeM, pointAlong } from "./geo.ts";

export interface ElevationFile { west: number; north: number; perDeg: number; cols: number; rows: number; data: string }
export interface Grid { west: number; north: number; perDeg: number; cols: number; rows: number; h: Int16Array }

export const STEP_M = 30; // sample spacing along the line
export const SMOOTH_M = 150; // moving-average window (GraphHopper's suggested value for SRTM)
export const MIN_RISE_M = 5; // a rise counts only once it is at least this high (hides grid noise; 3 m left 10 m on flat Coney Island)

export const VOID = -32768; // SRTM "no data"
const MAX_SIDE = 5000; // the Singapore grid is 613 x 397 cells

export function parseGrid(f: ElevationFile): Grid {
  const side = (n: unknown) => Number.isInteger(n) && (n as number) >= 2 && (n as number) <= MAX_SIDE;
  if (!side(f.cols) || !side(f.rows)) throw new Error("elevation.json: cols and rows must be whole numbers from 2 to 5000");
  if (!Number.isFinite(f.west) || !Number.isFinite(f.north) || !(Number.isFinite(f.perDeg) && f.perDeg > 0)) {
    throw new Error("elevation.json: west, north and perDeg must be finite numbers, perDeg above 0");
  }
  if (typeof f.data !== "string") throw new Error("elevation.json: data must be a base64 string");
  const bin = atob(f.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  if (bytes.length !== f.cols * f.rows * 2) throw new Error("elevation.json: data size does not match cols x rows");
  const dv = new DataView(bytes.buffer);
  const h = new Int16Array(f.cols * f.rows);
  for (let i = 0; i < h.length; i++) h[i] = dv.getInt16(i * 2, true);
  return { west: f.west, north: f.north, perDeg: f.perDeg, cols: f.cols, rows: f.rows, h };
}

// Bilinear height at a point; null outside the grid or next to a void cell.
export function heightAt(g: Grid, p: LonLat): number | null {
  const x = (p[0] - g.west) * g.perDeg, y = (g.north - p[1]) * g.perDeg;
  if (!(x >= 0 && y >= 0 && x <= g.cols - 1 && y <= g.rows - 1)) return null;
  const c = Math.min(Math.floor(x), g.cols - 2), r = Math.min(Math.floor(y), g.rows - 2);
  const fx = x - c, fy = y - r;
  const at = (rr: number, cc: number) => g.h[rr * g.cols + cc];
  if (at(r, c) === VOID || at(r, c + 1) === VOID || at(r + 1, c) === VOID || at(r + 1, c + 1) === VOID) return null;
  const top = at(r, c) * (1 - fx) + at(r, c + 1) * fx;
  const bottom = at(r + 1, c) * (1 - fx) + at(r + 1, c + 1) * fx;
  return top * (1 - fy) + bottom * fy;
}

// Heights every STEP_M along the line, smoothed; null when any part is outside the grid.
export function profile(g: Grid, line: LonLat[]): number[] | null {
  if (line.length < 2) return null;
  const cum = cumulativeM(line);
  const len = cum[cum.length - 1];
  const n = Math.max(1, Math.ceil(len / STEP_M));
  const raw: number[] = [];
  for (let i = 0; i <= n; i++) {
    const v = heightAt(g, pointAlong(line, (len * i) / n, cum));
    if (v === null) return null;
    raw.push(v);
  }
  const half = Math.max(0, Math.round(SMOOTH_M / STEP_M / 2));
  return raw.map((_, i) => {
    let sum = 0, k = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(raw.length - 1, i + half); j++) { sum += raw[j]; k++; }
    return sum / k;
  });
}

// Total climb in metres: rises of at least MIN_RISE_M, measured from the last low point.
export function climbOf(heights: number[]): number {
  if (!heights.length) return 0;
  let gain = 0, ref = heights[0];
  for (const v of heights) {
    if (v - ref >= MIN_RISE_M) { gain += v - ref; ref = v; }
    else if (ref - v >= MIN_RISE_M) ref = v;
  }
  return gain;
}

export function climbM(g: Grid, line: LonLat[]): number | null {
  const p = profile(g, line);
  return p ? climbOf(p) : null;
}

// Climb per leg and for the day, rounded to 5 m (the data is not finer than that). Legs outside the grid get null.
export function addClimb<P extends { legs: { line: LonLat[]; climbM?: number | null }[]; climbM?: number | null }>(plan: P, g: Grid): P {
  let total = 0, known = true;
  for (const leg of plan.legs) {
    const m = climbM(g, leg.line);
    const c = m !== null && Number.isFinite(m) ? m : null;
    leg.climbM = c === null ? null : Math.round(c / 5) * 5;
    if (c === null) known = false; else total += c;
  }
  plan.climbM = known ? Math.round(total / 5) * 5 : null;
  return plan;
}
