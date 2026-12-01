// Local place search over the landmark file (no outside geocoder).
// D23: every layer of the landmark file is searchable (HDB blocks, pavilions, MRT exits,
// supermarkets, toilets, water points, shelters), not only the named places.
import type { Landmarks, Row, Spot } from "./landmarks.ts";

export interface Hit extends Spot {
  /** The nearest MRT or LRT station, so that chains and generic names ("FairPrice", "Toilet") can be told apart. */
  near?: string;
}

interface Entry extends Hit {
  lower: string; // the name and the area, lower case
  norm: string; // the same words in their short form, with a space before each word
}

// Kinds people are most likely to plan a hike around come first when names tie.
const KIND_RANK: Record<string, number> = {
  park: 0, nature_reserve: 0, peak: 0, viewpoint: 0, attraction: 1, garden: 1, island: 1,
  food: 1, hawker: 1, food_court: 1, marketplace: 2, mrt: 2, station: 2, museum: 2, zoo: 2, theme_park: 2,
  historic: 3, mall: 3, gallery: 3, library: 3, community_centre: 3, picnic_site: 3, mrt_exit: 3,
  neighbourhood: 4, suburb: 4, quarter: 4, hdb_block: 4, supermarket: 4,
  restaurant: 5, cafe: 5, fast_food: 5, place_of_worship: 5, pavilion: 5,
  bus: 6, toilet: 6, water: 6, shelter: 6,
};

// Long and short forms of street words (HDB names use the short form, OSM often the long one).
const SHORT: Record<string, string> = {
  avenue: "ave", street: "st", road: "rd", drive: "dr", bukit: "bt", crescent: "cres", north: "nth",
  south: "sth", central: "ctrl", lorong: "lor", jalan: "jln", close: "cl", upper: "upp", park: "pk",
  place: "pl", gardens: "gdns", garden: "gdn", commonwealth: "c'wealth", terrace: "ter", heights: "hts",
  kampong: "kg", tanjong: "tg", block: "blk", market: "mkt", centre: "ctr", center: "ctr", square: "sq",
};
const short = (w: string) => { const x = w.replace(/\.$/, ""); return SHORT[x] ?? x; };
const normWords = (s: string) => " " + s.split(/\s+/).filter(Boolean).map(short).join(" ");

/** Display label of a kind, for example "hdb_block" -> "HDB block". */
export function kindLabel(kind: string): string {
  const fixed: Record<string, string> = { hdb_block: "HDB block", mrt: "MRT", mrt_exit: "MRT exit", bus: "bus stop", water: "water point" };
  return fixed[kind] ?? kind.replace(/_/g, " ");
}

export class PlaceSearch {
  private entries: Entry[] = [];

  constructor(lm: Landmarks) {
    const stations = lm.layers.mrt;
    // Nearest station by a flat-earth distance: good enough to name an area in Singapore.
    const nearStation = (lon: number, lat: number): string | undefined => {
      let best: string | undefined, bestD = Infinity;
      for (const s of stations) {
        const dx = (s[0] - lon) * Math.cos((lat * Math.PI) / 180), dy = s[1] - lat;
        const d = dx * dx + dy * dy;
        if (d < bestD) { bestD = d; best = s[2]; }
      }
      return best;
    };
    const seen = new Set<string>();
    const add = (lon: number, lat: number, name: string, kind: string) => {
      const key = `${name.toLowerCase()}|${lon.toFixed(3)}|${lat.toFixed(3)}`;
      if (seen.has(key)) return;
      seen.add(key);
      const near = kind === "mrt" || kind === "mrt_exit" ? undefined : nearStation(lon, lat);
      const lower = (near ? `${name} ${near}` : name).toLowerCase();
      this.entries.push({ name, at: [lon, lat], kind, near, lower, norm: normWords(lower) });
    };
    const layer = (rows: Row[] | undefined, kind: string, name = (n: string) => n) =>
      (rows ?? []).forEach((r) => add(r[0], r[1], name(r[2]), kind));
    layer(lm.layers.mrt, "mrt");
    layer(lm.layers.food, "food");
    lm.places.forEach((r) => add(r[0], r[1], r[2], r[3] === "station" ? "mrt" : r[3]));
    layer(lm.layers.exit, "mrt_exit");
    layer(lm.layers.voiddeck, "hdb_block", (n) => n.replace(/ void deck$/, ""));
    layer(lm.layers.pavilion, "pavilion");
    layer(lm.layers.supermarket, "supermarket");
    layer(lm.layers.bus, "bus");
    layer(lm.layers.toilet, "toilet");
    layer(lm.layers.water, "water");
    layer(lm.layers.shelter, "shelter");
  }

  find(query: string, limit = 12): Hit[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const q = words.join(" ");
    const scored: [number, Entry][] = [];
    for (const e of this.entries) {
      // A word matches as typed (anywhere), or in its short form at the start of a word.
      if (!words.every((w) => e.lower.includes(w) || e.norm.includes(" " + short(w)))) continue;
      const n = e.name.toLowerCase();
      const match = n === q ? 0 : n.startsWith(q) ? 1 : n.includes(" " + words[0]) ? 2 : 3;
      scored.push([match * 100 + (KIND_RANK[e.kind] ?? 5) * 10 + Math.min(9, e.name.length / 10), e]);
    }
    scored.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name));
    return scored.slice(0, limit).map(([, e]) => ({ name: e.name, at: e.at, kind: e.kind, near: e.near }));
  }
}
