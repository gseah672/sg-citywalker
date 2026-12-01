// Extra rest points: only where the walk between two stops is longer than N km.
// The stretch is cut into equal parts no longer than N km. At each cut, the nearest
// real rest place (hawker/food centre, supermarket, shelter, HDB pavilion or void deck, bus stop) is picked,
// within SNAP_MAX_M of the cut point on the route. Each rest point then ends a leg.
import { type LonLat, cumulativeM, distanceM, pointAlong } from "./geo.ts";
import type { Spot } from "./landmarks.ts";

export const SNAP_MAX_M = 500;

// Preference when two rest places are about equally near (D7): food and supermarkets first
// (seats, shade, often a toilet), then shelters, HDB pavilions and void decks, then bus stops.
const KIND_BONUS_M: Record<string, number> = { food: 0, supermarket: 0, shelter: 50, pavilion: 50, voiddeck: 50, bus: 100 };

export interface RestPick {
  cutM: number; // distance along the stretch of the cut
  spot: Spot | null; // null when no rest place is within SNAP_MAX_M
  cutAt: LonLat;
}

export function cutsFor(lengthM: number, everyM: number): number[] {
  if (everyM <= 0 || lengthM <= everyM) return [];
  const parts = Math.ceil(lengthM / everyM);
  return Array.from({ length: parts - 1 }, (_, i) => (lengthM * (i + 1)) / parts);
}

export function pickRests(line: LonLat[], everyM: number, spots: Spot[], exclude: Set<string> = new Set()): RestPick[] {
  const cum = cumulativeM(line);
  const len = cum[cum.length - 1] ?? 0;
  const used = new Set(exclude);
  return cutsFor(len, everyM).map((cutM) => {
    const cutAt = pointAlong(line, cutM, cum);
    let best: Spot | null = null, bestScore = Infinity;
    for (const s of spots) {
      const key = spotKey(s);
      if (used.has(key)) continue;
      // Quick box test (about 500 m) before the exact distance.
      if (Math.abs(s.at[1] - cutAt[1]) > 0.0046 || Math.abs(s.at[0] - cutAt[0]) > 0.0046) continue;
      const d = distanceM(cutAt, s.at);
      if (d > SNAP_MAX_M) continue;
      const score = d + (KIND_BONUS_M[s.kind] ?? 100);
      if (score < bestScore) { bestScore = score; best = s; }
    }
    if (best) used.add(spotKey(best));
    return { cutM, spot: best, cutAt };
  });
}

export function spotKey(s: Spot): string {
  return `${s.name}|${s.at[0].toFixed(5)}|${s.at[1].toFixed(5)}`;
}

// Toilets and water points along a leg (D7): not rest places, but useful to know.
// A point counts when it is within NEAR_ROUTE_M of the route line. Points of the same kind
// less than NEAR_MERGE_M apart (along the leg) are shown once.
export const NEAR_ROUTE_M = 100;
export const NEAR_MERGE_M = 300;

export interface NearPoint {
  kind: string;
  name: string;
  alongM: number; // distance along the leg of the closest route point
  offM: number; // distance from the route line
  at: LonLat; // the point itself (D21: bail-out waypoints in the GPX)
}

export function nearAlong(line: LonLat[], spots: Spot[], maxOffM = NEAR_ROUTE_M): NearPoint[] {
  if (line.length < 2) return [];
  const cum = cumulativeM(line);
  const pad = maxOffM / 100000; // degrees, a little more than maxOffM
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of line) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
  const found: NearPoint[] = [];
  for (const s of spots) {
    const [x, y] = s.at;
    if (x < minX - pad || x > maxX + pad || y < minY - pad || y > maxY + pad) continue;
    let bestOff = Infinity, bestAlong = 0;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      if (x < Math.min(a[0], b[0]) - pad || x > Math.max(a[0], b[0]) + pad || y < Math.min(a[1], b[1]) - pad || y > Math.max(a[1], b[1]) + pad) continue;
      const { off, t } = project(s.at, a, b);
      if (off < bestOff) { bestOff = off; bestAlong = cum[i - 1] + t * (cum[i] - cum[i - 1]); }
    }
    if (bestOff <= maxOffM) found.push({ kind: s.kind, name: s.name, alongM: bestAlong, offM: bestOff, at: s.at });
  }
  found.sort((p, q) => p.alongM - q.alongM);
  const out: NearPoint[] = [];
  const lastAt: Record<string, number> = {};
  for (const p of found) {
    if (lastAt[p.kind] !== undefined && p.alongM - lastAt[p.kind] < NEAR_MERGE_M) continue;
    lastAt[p.kind] = p.alongM;
    out.push(p);
  }
  return out;
}

// Distance from p to segment a-b (metres, local flat projection) and the position t (0..1) on it.
function project(p: LonLat, a: LonLat, b: LonLat): { off: number; t: number } {
  const kx = 111320 * Math.cos((p[1] * Math.PI) / 180);
  const ky = 110574;
  const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky;
  const dx = (b[0] - a[0]) * kx, dy = (b[1] - a[1]) * ky;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return { off: Math.hypot(ax + t * dx, ay + t * dy), t };
}
