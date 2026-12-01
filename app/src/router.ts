// Client for the local GraphHopper router (profile "hike", flex mode).
// The page calls "/gh/..."; the Vite dev server forwards it to http://localhost:8989
// (see vite.config.ts), so the router address lives in one place.
import type { LonLat } from "./geo.ts";

export const ROUTER_BASE = "/gh";

// Mapped walking routes (Southern Ridges and similar) preferred x3: tested default (context file, test 1 and 2).
// D17 (changed 1 December 2026): a setting, on by default.
const TRAIL_RULE = { if: "foot_network != MISSING", multiply_by: "3" };
// Rain: paths that are not covered count 10 times worse.
const RAIN_RULE = { if: "!covered", multiply_by: "0.1" };

export interface RouteOptions {
  rain: boolean;
  trails: boolean;
}

export interface Route {
  distanceM: number;
  timeMin: number; // router walking time, before the user's pace factor
  line: LonLat[];
}

export function routeBody(points: LonLat[], opt: RouteOptions) {
  return {
    points,
    profile: "hike",
    points_encoded: false,
    instructions: false,
    calc_points: true,
    custom_model: { priority: [...(opt.trails ? [TRAIL_RULE] : []), ...(opt.rain ? [RAIN_RULE] : [])] },
  };
}

export async function route(points: LonLat[], opt: RouteOptions, signal?: AbortSignal): Promise<Route> {
  const res = await fetch(`${ROUTER_BASE}/route`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(routeBody(points, opt)),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.paths?.length) {
    throw new Error(`Router: ${data.message ?? res.statusText ?? "no route"}`);
  }
  const p = data.paths[0];
  return { distanceM: p.distance, timeMin: p.time / 60000, line: p.points.coordinates as LonLat[] };
}

// Walking minutes between every pair of points (the open-source router has no matrix call,
// so this makes n*(n-1) route calls, a few at a time).
// Walking minutes and metres between every pair of points.
export interface Matrix {
  minutes: number[][];
  meters: number[][];
}

export async function minutesMatrix(points: LonLat[], opt: RouteOptions, parallel = 6, signal?: AbortSignal): Promise<Matrix> {
  const n = points.length;
  const m = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const d = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const jobs: [number, number][] = [];
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) if (a !== b) jobs.push([a, b]);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const [a, b] = jobs[next++];
      const r = await route([points[a], points[b]], opt, signal);
      m[a][b] = r.timeMin;
      d[a][b] = r.distanceM;
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, jobs.length) }, worker));
  return { minutes: m, meters: d };
}
