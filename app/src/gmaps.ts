// Google Maps hand-off (backup since D9 changed): one plain link per leg, walking mode.
// viaPoints() is kept for an undo; plan.ts no longer uses it.
// Format: Google Maps URLs, https://www.google.com/maps/dir/?api=1 (origin, destination, travelmode, waypoints).
import { type LonLat, pointSegmentM } from "./geo.ts";

export const MAX_VIA = 3;
export const MIN_DEVIATION_M = 40; // a bend smaller than this needs no via point

// Picks up to `max` vertices that bend the route most away from a straight walk
// (greedy Douglas-Peucker). Returned in route order.
export function viaPoints(line: LonLat[], max = MAX_VIA, minDevM = MIN_DEVIATION_M): LonLat[] {
  if (line.length < 3) return [];
  const chosen: number[] = [0, line.length - 1];
  for (let k = 0; k < max; k++) {
    let bestI = -1, bestD = minDevM;
    const sorted = [...chosen].sort((a, b) => a - b);
    for (let s = 0; s < sorted.length - 1; s++) {
      const a = sorted[s], b = sorted[s + 1];
      for (let i = a + 1; i < b; i++) {
        const d = pointSegmentM(line[i], line[a], line[b]);
        if (d > bestD) { bestD = d; bestI = i; }
      }
    }
    if (bestI < 0) break;
    chosen.push(bestI);
  }
  return chosen
    .filter((i) => i !== 0 && i !== line.length - 1)
    .sort((a, b) => a - b)
    .map((i) => line[i]);
}

const ll = (p: LonLat) => `${p[1].toFixed(6)},${p[0].toFixed(6)}`;

// D21: train or bus from where the phone is to `destination` (no origin: Google Maps uses the
// current position). Commas kept as typed: this form was tested in OsmAnd on the iPhone
// (1 December 2026, a tappable URL in a point's note).
// D19 choice 3 (1 December 2026): with `origin`, from that stop (the late-meal hint on the page).
export function transitUrl(destination: LonLat, origin?: LonLat): string {
  const from = origin ? `&origin=${ll(origin)}` : "";
  return `https://www.google.com/maps/dir/?api=1${from}&destination=${ll(destination)}&travelmode=transit`;
}

export function legUrl(origin: LonLat, destination: LonLat, via: LonLat[]): string {
  const q = new URLSearchParams({ api: "1", origin: ll(origin), destination: ll(destination), travelmode: "walking" });
  if (via.length) q.set("waypoints", via.map(ll).join("|"));
  return `https://www.google.com/maps/dir/?${q.toString()}`;
}
