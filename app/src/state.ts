// The page state saved in this browser (localStorage), and the check that runs when it loads.
// A damaged save must not break the page. Each part of the
// save is checked on its own. A bad part falls back to its default; bad list items are dropped.
// The limits accept everything the page itself can save (inputs only refuse negative numbers).
import type { LonLat } from "./geo.ts";
import type { LayerName, Spot } from "./landmarks.ts";
import { MAX_KMH, MIN_KMH, ROUTER_KMH, type EndChoice, type Place, type Settings, type StartChoice, type Via } from "./plan.ts";
import { type Meal, MEALS, type TimeWindow, type Windows } from "./schedule.ts";

export interface State {
  places: Place[];
  manualOrder: boolean;
  start: StartChoice;
  end: EndChoice;
  settings: Settings;
  noRestStretches: string[];
  vias: Via[]; // D22: park detours
  noMeals: Meal[]; // D24: meals whose suggested meal stop the user removed (a save from before D24 has none)
  layers: Record<LayerName, boolean>;
}

const MAX_ITEMS = 500; // far more places, vias or stretches than one day can hold
const MAX_TEXT = 300;
const BIG = 1e6; // number inputs only refuse negatives
const DAY_MIN = 24 * 60;
const SLOTS = new Set(["breakfast", "lunch", "dinner", "meal", "any"]);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_TEXT;
const isNum = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const isLonLat = (v: unknown): v is LonLat => Array.isArray(v) && v.length === 2 && isNum(v[0], -180, 180) && isNum(v[1], -90, 90);
const list = <T>(v: unknown, ok: (x: unknown) => x is T): T[] => (Array.isArray(v) ? v.slice(0, MAX_ITEMS).filter(ok) : []);
// Keeps the first item of each id (the planner looks places up by id).
const uniqueIds = <T extends { id: string }>(xs: T[]): T[] => { const seen = new Set<string>(); return xs.filter((x) => !seen.has(x.id) && seen.add(x.id)); };

function isSpot(v: unknown): v is Spot {
  return isObj(v) && isText(v.name) && isLonLat(v.at) && isText(v.kind);
}

function isPlace(v: unknown): v is Place {
  return isObj(v) && isText(v.id) && isText(v.name) && isLonLat(v.at) && typeof v.slot === "string" && SLOTS.has(v.slot)
    && isNum(v.stayMin, 0, BIG) && (v.optional === undefined || typeof v.optional === "boolean")
    && (v.trail === undefined || typeof v.trail === "boolean"); // C1
}

const isMeal = (v: unknown): v is Meal => typeof v === "string" && (MEALS as string[]).includes(v);

function isVia(v: unknown): v is Via {
  return isObj(v) && isText(v.id) && isText(v.name) && isLonLat(v.at) && (v.exitAt === undefined || isLonLat(v.exitAt))
    && isText(v.beforeId) && (v.afterKey === undefined || isText(v.afterKey));
}

function choice<T extends StartChoice | EndChoice>(v: unknown, allowSame: boolean): T {
  if (isObj(v)) {
    if (v.mode === "custom" && isSpot(v.spot)) return { mode: "custom", spot: v.spot } as T;
    if (v.mode === "same" && allowSame) return { mode: "same" } as T;
  }
  return { mode: "suggest" } as T;
}

function windows(v: unknown, base: Windows): Windows {
  const w = isObj(v) ? v : {};
  // The page can save a window whose start is after its end; keep it as saved.
  const one = (x: unknown, d: TimeWindow): TimeWindow =>
    isObj(x) && isNum(x.startMin, 0, DAY_MIN) && isNum(x.endMin, 0, DAY_MIN) ? { startMin: x.startMin, endMin: x.endMin } : { ...d };
  return { breakfast: one(w.breakfast, base.breakfast), lunch: one(w.lunch, base.lunch), dinner: one(w.dinner, base.dinner) };
}

function settings(v: unknown, base: Settings): Settings {
  const s = isObj(v) ? v : {};
  // D10 changed: an old save has pacePct (% of the router's speed); turn it into km/h.
  const speed = s.speedKmh === undefined && typeof s.pacePct === "number" ? (ROUTER_KMH * s.pacePct) / 100 : s.speedKmh;
  const num = (x: unknown, d: number, min: number, max: number) => (isNum(x, min, max) ? x : d);
  const bool = (x: unknown, d: boolean) => (typeof x === "boolean" ? x : d);
  return {
    startTime: typeof s.startTime === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s.startTime) ? s.startTime : base.startTime,
    windows: windows(s.windows, base.windows),
    mealStayMin: num(s.mealStayMin, base.mealStayMin, 0, BIG),
    otherStayMin: num(s.otherStayMin, base.otherStayMin, 0, BIG),
    restStayMin: num(s.restStayMin, base.restStayMin, 0, BIG),
    restEveryKm: num(s.restEveryKm, base.restEveryKm, 0, BIG),
    speedKmh: num(speed, base.speedKmh, MIN_KMH, MAX_KMH),
    rain: bool(s.rain, base.rain),
    trails: bool(s.trails, base.trails),
    startMrtOnly: bool(s.startMrtOnly, base.startMrtOnly),
    slowPct: num(s.slowPct, base.slowPct, 0, BIG),
  };
}

// Builds a safe State from whatever JSON.parse gave. Never throws.
// D24: the meal list after the user removes the suggested meal for `meal`. A meal already in the
// list is not added again (a fast double-click on ✕ must not give "Lunch, Lunch").
export function withNoMeal(noMeals: Meal[], meal: Meal): Meal[] {
  return noMeals.includes(meal) ? noMeals : [...noMeals, meal];
}

export function cleanState(raw: unknown, base: State): State {
  if (!isObj(raw)) return structuredClone(base);
  const places = uniqueIds(list(raw.places, isPlace));
  const ids = new Set(places.map((p) => p.id));
  const layers = { ...base.layers };
  if (isObj(raw.layers)) for (const k of Object.keys(layers) as LayerName[]) if (typeof raw.layers[k] === "boolean") layers[k] = raw.layers[k] as boolean;
  return {
    places,
    manualOrder: typeof raw.manualOrder === "boolean" ? raw.manualOrder : base.manualOrder,
    start: choice<StartChoice>(raw.start, false),
    end: choice<EndChoice>(raw.end, true),
    settings: settings(raw.settings, base.settings),
    noRestStretches: list(raw.noRestStretches, isText),
    vias: uniqueIds(list(raw.vias, isVia)).filter((v) => ids.has(v.beforeId)), // a detour for a removed place is dropped
    noMeals: [...new Set(list(raw.noMeals, isMeal))],
    layers,
  };
}
