// Landmark data (built by engine/addon/tools/ExtractLandmarks.java from the OSM file).
import { type LonLat, distanceM } from "./geo.ts";

// P1: an HDB void deck or pavilion row can carry the block's 6-digit postal code as a 4th item.
export type Row = [number, number, string, string?];
// D22: a park, garden or nature reserve can carry its outline: [lon1, lat1, lon2, lat2, ...].
// P1: a place with an OSM addr:postcode carries it as a 6th item (the 5th is then the outline or null).
export type PlaceRow = [number, number, string, string, (number[] | null)?, string?];
// C1 (data part): a named trail: [lon, lat, name, length in m, lines]. lon, lat: the point at half the
// length. lines: [lon1, lat1, lon2, lat2, ...] lists in walking order; the first point of the first
// line and the last point of the last line are the trail's two ends.
export type TrailRow = [number, number, string, number, number[][]];

export interface Landmarks {
  source: string;
  layers: { mrt: Row[]; exit: Row[]; bus: Row[]; toilet: Row[]; water: Row[]; food: Row[]; shelter: Row[]; supermarket: Row[]; voiddeck: Row[]; pavilion: Row[] };
  places: PlaceRow[];
  trails?: TrailRow[]; // older files have none
}

export type LayerName = keyof Landmarks["layers"];

export interface Spot {
  name: string;
  at: LonLat;
  kind: string; // "mrt", "bus", "toilet", ... or a place kind such as "park"
}

export const MRT_PREFER_M = 1000;

// skip (D20): points to leave out, for example ones the router cannot reach.
export type Skip = (s: Spot) => boolean;

export function nearest(rows: Row[], p: LonLat, kind: string, maxM = Infinity, skip?: Skip): Spot | null {
  let best: Row | null = null, bestD = maxM;
  for (const r of rows) {
    const d = distanceM(p, [r[0], r[1]]);
    if (d < bestD && !(skip && skip({ name: r[2], at: [r[0], r[1]], kind }))) { bestD = d; best = r; }
  }
  return best ? { name: best[2], at: [best[0], best[1]], kind } : null;
}

// Start suggestion (D6): always the nearest
// MRT/LRT exit, at any distance. A station with no exit in the LTA list (Sentosa Express)
// counts as one point. A bus stop only when the data has no MRT at all.
export function suggestStart(lm: Landmarks, p: LonLat, skip?: Skip): Spot | null {
  const exits = lm.layers.exit ?? [];
  const withExits = new Set(exits.map((r) => r[2].replace(/ Exit \S+$/, "")));
  const points = [...exits, ...lm.layers.mrt.filter((r) => !withExits.has(r[2]))];
  return nearest(points, p, "mrt", Infinity, skip) ?? nearest(lm.layers.bus, p, "bus", Infinity, skip);
}

// End suggestion (straight-line distance): the nearest MRT/LRT exit within 1 km
// (LTA exit list, named such as "Outram Park Exit 2"), else the nearest station within 1 km
// (a station with no exit in the list, such as Sentosa Express), else the nearest bus stop.
export function suggestTransit(lm: Landmarks, p: LonLat, skip?: Skip): Spot | null {
  return (
    nearest(lm.layers.exit ?? [], p, "mrt", MRT_PREFER_M, skip) ??
    nearest(lm.layers.mrt, p, "mrt", MRT_PREFER_M, skip) ??
    nearest(lm.layers.bus, p, "bus", Infinity, skip)
  );
}

// All rest places (hawker / food centre, toilet, shelter, water point) as spots.
// Toilets and water points, listed along each leg (not rest places).
export function servicePoints(lm: Landmarks): Spot[] {
  const out: Spot[] = [];
  lm.layers.toilet.forEach((r) => out.push({ name: r[2], at: [r[0], r[1]], kind: "toilet" }));
  lm.layers.water.forEach((r) => out.push({ name: r[2], at: [r[0], r[1]], kind: "water" }));
  return out;
}

export function restSpots(lm: Landmarks): Spot[] {
  const out: Spot[] = [];
  const add = (rows: Row[], kind: string) => rows.forEach((r) => out.push({ name: r[2], at: [r[0], r[1]], kind }));
  // Rest places have a seat and shade. Toilets and water points are not rest places (D7):
  // the plan lists them along each leg instead (nearAlong in rest.ts).
  add(lm.layers.food, "food");
  add(lm.layers.supermarket ?? [], "supermarket");
  add(lm.layers.shelter, "shelter");
  add(lm.layers.pavilion ?? [], "pavilion");
  add(lm.layers.voiddeck ?? [], "voiddeck");
  add(lm.layers.bus, "bus");
  return out;
}

// A hawker centre or food court: the "food" layer (NEA centres + OSM food courts), an OSM
// food_court place, or a name that ExtractLandmarks.java also counts as a hawker centre.
const HAWKER_NAME = /hawker|food cent(re|er)|market (&|and) food/i;
export function isHawker(spot: Pick<Spot, "name" | "kind">): boolean {
  return spot.kind === "food" || spot.kind === "food_court" || HAWKER_NAME.test(spot.name);
}

// D19 (1 December 2026): a place to eat: a hawker centre or food court, a restaurant, a cafe or
// fast food. A new place of this kind gets the "meal" tag (breakfast, lunch or dinner).
const EAT_KINDS = new Set(["restaurant", "cafe", "fast_food"]);
export function isMealPlace(spot: Pick<Spot, "name" | "kind">): boolean {
  return isHawker(spot) || EAT_KINDS.has(spot.kind);
}
