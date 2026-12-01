// Local place search over the landmark file (no outside geocoder).
import type { Landmarks, Spot } from "./landmarks.ts";

interface Entry extends Spot { lower: string }

// Kinds people are most likely to plan a hike around come first when names tie.
const KIND_RANK: Record<string, number> = {
  park: 0, nature_reserve: 0, peak: 0, viewpoint: 0, attraction: 1, garden: 1, island: 1,
  food: 1, hawker: 1, food_court: 1, marketplace: 2, mrt: 2, station: 2, museum: 2, zoo: 2, theme_park: 2,
  historic: 3, mall: 3, gallery: 3, library: 3, community_centre: 3, picnic_site: 3,
  neighbourhood: 4, suburb: 4, quarter: 4, restaurant: 5, cafe: 5, fast_food: 5, place_of_worship: 5, bus: 6,
};

export class PlaceSearch {
  private entries: Entry[] = [];

  constructor(lm: Landmarks) {
    const seen = new Set<string>();
    const add = (lon: number, lat: number, name: string, kind: string) => {
      const key = `${name.toLowerCase()}|${lon.toFixed(3)}|${lat.toFixed(3)}`;
      if (seen.has(key)) return;
      seen.add(key);
      this.entries.push({ name, at: [lon, lat], kind, lower: name.toLowerCase() });
    };
    lm.layers.mrt.forEach((r) => add(r[0], r[1], r[2], "mrt"));
    lm.layers.food.forEach((r) => add(r[0], r[1], r[2], "food"));
    lm.places.forEach((r) => add(r[0], r[1], r[2], r[3] === "station" ? "mrt" : r[3]));
    lm.layers.bus.forEach((r) => add(r[0], r[1], r[2], "bus"));
  }

  find(query: string, limit = 12): Spot[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const q = words.join(" ");
    const scored: [number, Entry][] = [];
    for (const e of this.entries) {
      if (!words.every((w) => e.lower.includes(w))) continue;
      const match = e.lower === q ? 0 : e.lower.startsWith(q) ? 1 : e.lower.includes(" " + words[0]) ? 2 : 3;
      scored.push([match * 100 + (KIND_RANK[e.kind] ?? 5) * 10 + Math.min(9, e.name.length / 10), e]);
    }
    scored.sort((a, b) => a[0] - b[0]);
    return scored.slice(0, limit).map(([, e]) => ({ name: e.name, at: e.at, kind: e.kind }));
  }
}
