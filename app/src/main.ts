import "./style.css";
import { type LonLat, distanceM } from "./geo.ts";
import { type Landmarks, type LayerName, type Spot, isMealPlace, nearest } from "./landmarks.ts";
import { LAYER_INFO, PlannerMap } from "./map.ts";
import {
  DEFAULT_SETTINGS, MAX_KMH, MIN_KMH, buildPlan, isNoConnection, minPerKm, parseMinPerKm, type EndChoice, type Place, type Plan, type PlanRequest, type Settings, type StartChoice, type Via,
} from "./plan.ts";
import { findParkDetour, longWaitStop, longWaitStops, refitVias } from "./park.ts";
import { ROUTER_BASE, minutesMatrix, route } from "./router.ts";
import { formatHHMM, type Meal, parseHHMM, type Slot } from "./schedule.ts";
import { PlaceSearch, kindLabel } from "./search.ts";
import { buildGpx, checkLines, gpxFileName, viaVerb } from "./gpx.ts";
import type { BailPoint } from "./contingency.ts";
import { dropIndex, moveItem, shiftFor } from "./reorder.ts";
import { type ElevationFile, type Grid, addClimb, parseGrid } from "./elevation.ts";
import { type State, cleanState, withNoMeal } from "./state.ts";

// "Save to iPhone folder" (iCloud Drive), off unless app/.env.local has VITE_SAVE_TO_ICLOUD=1.
const SAVE_TO_ICLOUD = import.meta.env.VITE_SAVE_TO_ICLOUD === "1";

// ---------- State (saved in this browser only; checked on load in state.ts) ----------
const STORE_KEY = "sghp.plan.v1";

function loadState(): State {
  const base: State = {
    places: [], manualOrder: false, start: { mode: "suggest" }, end: { mode: "suggest" },
    settings: structuredClone(DEFAULT_SETTINGS), noRestStretches: [], vias: [], noMeals: [],
    layers: Object.fromEntries(Object.entries(LAYER_INFO).map(([k, v]) => [k, v.on])) as Record<LayerName, boolean>,
  };
  let raw: unknown = null;
  try {
    raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null");
  } catch {
    console.warn("Saved plan unreadable: starting empty");
  }
  return cleanState(raw, base);
}

const state = loadState();
let plan: Plan | null = null;
let planning = false;
let planStale = false;
type PickMode = "none" | "place" | "start" | "end";
let pickMode: PickMode = "none";

function save() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
}

// ---------- Small DOM helper (text only, never HTML from data) ----------
type Attrs = Record<string, string | number | boolean | ((e: Event) => void)>;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: (Node | string | null | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === "function") el.addEventListener(k.replace(/^on/, ""), v as EventListener);
    else if (typeof v === "boolean") { if (v) el.setAttribute(k, ""); }
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== false) el.append(c);
  return el;
}
const $ = (id: string) => document.getElementById(id)!;

// ---------- Data ----------
const landmarksP: Promise<Landmarks> = fetch("/data/landmarks.json").then((r) => {
  if (!r.ok) throw new Error("landmarks.json missing: run engine/addon/tools/ExtractLandmarks");
  return r.json();
});
let landmarks: Landmarks | null = null;
let search: PlaceSearch | null = null;
landmarksP.then((lm) => {
  landmarks = lm;
  search = new PlaceSearch(lm);
  renderAll();
}).catch((e) => setStatus(String(e.message ?? e), "error"));
// Feature 3: the height grid for the climb (scripts/build-elevation.mjs). Without it the page shows no climb.
let grid: Grid | null = null;
// Vite answers a missing file with index.html, so check the type too.
fetch("/data/elevation.json").then((r) => (r.ok && (r.headers.get("content-type") ?? "").includes("json") ? r.json() : null)).then((f: ElevationFile | null) => {
  if (!f) { console.info("elevation.json missing: no climb shown (app/README.md step 1c)"); return; }
  grid = parseGrid(f);
  if (plan) renderPlan();
}).catch((e) => console.warn("elevation.json unreadable:", e));

// ---------- Map ----------
const pmap = new PlannerMap($("map"), landmarksP, {
  onMapClick(at) {
    if (pickMode === "none") return;
    const spot = spotAt(at);
    if (pickMode === "place") addPlace(spot);
    else if (pickMode === "start") { state.start = { mode: "custom", spot }; changed(); }
    else if (pickMode === "end") { state.end = { mode: "custom", spot }; changed(); }
    setPickMode("none");
  },
  onLandmarkClick(spot, at) {
    if (pickMode === "start") { state.start = { mode: "custom", spot }; setPickMode("none"); changed(); return; }
    if (pickMode === "end") { state.end = { mode: "custom", spot }; setPickMode("none"); changed(); return; }
    if (pickMode === "place") { addPlace(spot); setPickMode("none"); return; }
    const box = h("div", { class: "popup" },
      h("strong", {}, spot.name),
      h("div", { class: "muted" }, LAYER_INFO[spot.kind as LayerName]?.label ?? spot.kind),
      h("div", { class: "popup-actions" },
        h("button", { onclick: () => { addPlace(spot); pop.remove(); } }, "Add as place"),
        h("button", { onclick: () => { state.start = { mode: "custom", spot }; changed(); pop.remove(); } }, "Start here"),
        h("button", { onclick: () => { state.end = { mode: "custom", spot }; changed(); pop.remove(); } }, "End here"),
      ),
    );
    const pop = pmap.popup(at, box);
  },
});

// A clicked map point is named after the nearest landmark or place within 80 m.
function spotAt(at: LonLat): Spot {
  if (landmarks) {
    const rows = [...landmarks.places.map((r) => [r[0], r[1], r[2]] as [number, number, string]), ...landmarks.layers.mrt, ...landmarks.layers.food];
    const n = nearest(rows, at, "place", 80);
    if (n) return n;
  }
  return { name: `Map point ${at[1].toFixed(4)}, ${at[0].toFixed(4)}`, at, kind: "point" };
}

function setPickMode(m: PickMode) {
  pickMode = m;
  document.body.dataset.pick = m;
  const msg: Record<PickMode, string> = {
    none: "", place: "Tap the map to add a place.", start: "Tap the map to set the start.", end: "Tap the map to set the end.",
  };
  $("pick-hint").textContent = msg[m];
  $("pick-hint").hidden = m === "none";
  renderPlaces();
}

// ---------- Actions ----------
let nextId = Date.now();
function addPlace(spot: Spot) {
  // C1: a trail from search is walked end to end (two via stops, no stay time).
  if (spot.kind === "trail") {
    state.places.push({ id: String(nextId++), name: spot.name, at: spot.at, slot: "any", stayMin: 0, trail: true });
    changed();
    pmap.fitTo(state.places.map((p) => p.at));
    return;
  }
  const slot: Slot = isMealPlace(spot) ? "meal" : "any"; // D19 (was D14: hawkers start as Lunch)
  const stayMin = slot === "any" ? state.settings.otherStayMin : state.settings.mealStayMin;
  state.places.push({ id: String(nextId++), name: spot.name, at: spot.at, slot, stayMin });
  changed();
  pmap.fitTo(state.places.map((p) => p.at));
}

// Counts state changes: a search or plan build that started on an older state is not used.
let stateVersion = 0;
function changed() {
  stateVersion++;
  save();
  if (plan) planStale = true;
  renderAll();
  if (plan) schedulePlan();
}

let planTimer = 0;
function schedulePlan() {
  clearTimeout(planTimer);
  planTimer = window.setTimeout(runPlan, 500);
}

function planRequest(): PlanRequest {
  return {
    places: state.places, manualOrder: state.manualOrder, start: state.start, end: state.end,
    settings: state.settings, noRestStretches: state.noRestStretches, vias: state.vias, noMeals: state.noMeals,
  };
}

// D22: one click adds one park detour before the first meal reached more than 30 min early.
let parkBusy = false;
async function fillWaitWithPark() {
  if (!plan || !landmarks || parkBusy || planning || planStale) return;
  parkBusy = true;
  renderAll();
  setStatus("Looking for a park…", "busy");
  try {
    const v0 = stateVersion, p0 = plan;
    const r = await findParkDetour(plan, planRequest(), landmarks, (pts, o) => route(pts, o), String(nextId++));
    if (stateVersion !== v0 || plan !== p0) {
      setStatus("The plan changed during the search. Click again.", "error");
      return;
    }
    if (!r) {
      const names = longWaitStops(p0).map((i) => p0.stops[i].name).join(", ");
      setStatus(`No park fits in the wait before ${names || "the meal"}.`, "error");
      return;
    }
    state.vias.push(r.via);
    state.noRestStretches.push(...r.noRest);
    changed();
  } catch (e) {
    const msg = (e as Error).message;
    setStatus(`Could not look for a park: ${msg}.${e instanceof TypeError || /^Router:/.test(msg) ? " Is the router running on this Mac?" : ""}`, "error");
  } finally {
    parkBusy = false;
    renderAll();
  }
}

async function runPlan() {
  if (!landmarks) return;
  if (!state.places.length) { plan = null; renderAll(); pmap.showPlan(null); return; }
  if (planning) { schedulePlan(); return; }
  planning = true;
  setStatus("Planning…", "busy");
  try {
    const req = planRequest();
    const v0 = stateVersion;
    const t0 = performance.now();
    const lm = landmarks;
    const build = (r: PlanRequest) => buildPlan(r, lm, (pts, o) => route(pts, o), (pts, o) => minutesMatrix(pts, o));
    plan = await build(req);
    // D22 find again: a park detour whose walk now comes from a different stop is searched again.
    let notes: string[] = [];
    if (stateVersion === v0) {
      const fit = await refitVias(plan, req, lm, (pts, o) => route(pts, o), build, () => String(nextId++),
        () => setStatus("New order: finding the park detours again…", "busy"));
      if (fit.changed && stateVersion === v0) {
        state.vias = fit.vias;
        state.noRestStretches.push(...fit.noRest);
        plan = fit.plan;
        notes = fit.notes;
        save(); // the app's own change: the plan is current, no new build
      }
    }
    // A change during the build: this plan is stale; build again (and keep the user's new list).
    planStale = stateVersion !== v0;
    if (planStale) schedulePlan();
    // Show the places in the visiting order the app found.
    if (!state.manualOrder && !planStale) {
      const byId = new Map(state.places.map((p) => [p.id, p]));
      state.places = plan.orderIds.map((id) => byId.get(id)!);
      save();
    }
    setStatus([`Planned in ${Math.round(performance.now() - t0)} ms.`, ...notes].join(" "), "ok");
    pmap.showPlan(plan);
    pmap.fitTo(plan.legs.flatMap((l) => [l.line[0], l.line[l.line.length - 1]]));
  } catch (e) {
    // D20: the router hint only for a failed call or a router error (not "cannot reach").
    const msg = (e as Error).message;
    const hint = e instanceof TypeError || (/^Router:/.test(msg) && !isNoConnection(e)) ? " Is the router running on this Mac?" : "";
    setStatus(`Could not plan: ${msg}.${hint}`, "error");
  } finally {
    planning = false;
    renderAll();
  }
}

function setStatus(text: string, kind: "ok" | "busy" | "error" | "") {
  const el = $("status");
  el.textContent = text;
  el.className = `status ${kind}`;
}

// ---------- GPX hand-off (D9) ----------
function currentGpx(): { name: string; text: string } | null {
  if (!plan) return null;
  const now = new Date();
  const name = gpxFileName(plan, now);
  return { name, text: buildGpx(plan, name.replace(/\.gpx$/, ""), now) };
}

async function saveGpx() {
  const g = currentGpx();
  if (!g) return;
  setStatus("Saving the GPX file…", "busy");
  try {
    const r = await fetch(`/api/save-gpx?name=${encodeURIComponent(g.name)}`, {
      method: "POST", headers: { "Content-Type": "application/gpx+xml" }, body: g.text,
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error ?? `error ${r.status}`);
    setStatus(`Saved: ${body.folder} → ${body.file}`, "ok");
  } catch (e) {
    setStatus(`Could not save: ${(e as Error).message} Use "Download GPX" instead.`, "error");
  }
}

function downloadGpx() {
  const g = currentGpx();
  if (!g) return;
  const url = URL.createObjectURL(new Blob([g.text], { type: "application/gpx+xml" }));
  const a = h("a", { href: url, download: g.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus(`Downloaded ${g.name}.`, "ok");
}

// ---------- Rendering ----------
function renderAll() {
  renderPlaces();
  renderStartEnd();
  renderPlan();
  renderMarkers();
}

const SLOT_LABEL: Record<Slot, string> = { any: "Any time", meal: "Meal", breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner" };
const MEAL_LABEL: Record<Meal, string> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner" };

// ---------- Drag to change the order (D13) ----------
// The list stays still during a drag; rows slide with CSS transforms. The order changes on drop.
let drag: { pid: number; rows: HTMLElement[]; from: number; to: number; startY: number; mids: number[]; h: number } | null = null;

function reorderPlaces(from: number, to: number) {
  if (from === to) return;
  state.places = moveItem(state.places, from, to);
  state.manualOrder = true;
  changed();
}

function startDrag(e: PointerEvent, i: number) {
  if (e.button !== 0) return;
  if (drag) stopDrag(false); // a drag whose release was lost: drop nothing, start fresh
  const list = $("places");
  const rows = [...list.children] as HTMLElement[];
  const rects = rows.map((r) => r.getBoundingClientRect());
  drag = { pid: e.pointerId, rows, from: i, to: i, startY: e.clientY, mids: rects.map((r) => r.top + r.height / 2), h: rects[i].height };
  try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* pointer already gone: the window listeners still work */ }
  // Listen on the whole window so a release anywhere ends the drag.
  window.addEventListener("pointermove", moveDrag);
  window.addEventListener("pointerup", endDrag);
  window.addEventListener("pointercancel", endDrag);
  rows[i].classList.add("dragging");
  list.classList.add("drag-on");
  e.preventDefault();
}

function moveDrag(e: PointerEvent) {
  const d = drag;
  if (!d || e.pointerId !== d.pid) return;
  if (e.pointerType === "mouse" && e.buttons === 0) { stopDrag(true); return; } // button released outside the page
  const dy = e.clientY - d.startY;
  d.to = dropIndex(d.mids, d.from, d.mids[d.from] + dy);
  d.rows.forEach((r, j) => {
    r.style.transform = `translateY(${j === d.from ? dy : shiftFor(j, d.from, d.to, d.h)}px)`;
  });
}

function endDrag(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.pid) return;
  stopDrag(e.type === "pointerup");
}

function stopDrag(drop: boolean) {
  const d = drag;
  if (!d) return;
  drag = null;
  window.removeEventListener("pointermove", moveDrag);
  window.removeEventListener("pointerup", endDrag);
  window.removeEventListener("pointercancel", endDrag);
  $("places").classList.remove("drag-on");
  if (drop && d.to !== d.from) reorderPlaces(d.from, d.to);
  else renderPlaces(); // cancelled or not moved: put the rows back
}

function renderPlaces() {
  if (drag) return; // a re-plan finished mid-drag; the drop renders the list again
  const list = $("places");
  list.replaceChildren();
  state.places.forEach((p, i) => {
    const slot = h("select", {
      "aria-label": `Time slot for ${p.name}`,
      onchange: (e) => {
        p.slot = (e.target as HTMLSelectElement).value as Slot;
        p.stayMin = p.slot === "any" ? state.settings.otherStayMin : state.settings.mealStayMin;
        changed();
      },
    }, ...(["any", "meal", "breakfast", "lunch", "dinner"] as Slot[]).map((s) => h("option", { value: s, selected: p.slot === s }, SLOT_LABEL[s])));
    const stay = h("input", {
      type: "number", min: 0, max: 600, step: 5, value: p.stayMin, "aria-label": `Stay minutes at ${p.name}`,
      onchange: (e) => { p.stayMin = Math.max(0, Number((e.target as HTMLInputElement).value) || 0); changed(); },
    });
    const grip = h("span", {
      class: "grip", role: "button", tabindex: 0, title: "Drag to change the order",
      "aria-label": `Move ${p.name}. Drag, or press the up and down arrow keys.`,
      onpointerdown: (e) => startDrag(e as PointerEvent, i),
      onkeydown: (e) => {
        const k = (e as KeyboardEvent).key;
        const j = k === "ArrowUp" ? i - 1 : k === "ArrowDown" ? i + 1 : -1;
        if (j < 0 || j >= state.places.length) return;
        e.preventDefault();
        reorderPlaces(i, j);
        list.children[j]?.querySelector<HTMLElement>(".grip")?.focus();
      },
    }, "⠿");
    list.append(h("li", { class: `place slot-${p.slot}` },
      grip,
      h("span", { class: "num" }, String(i + 1)),
      h("div", { class: "place-main" },
        h("div", { class: "place-name", title: p.name }, p.name),
        // C1: a trail has no slot, stay or skip: the plan walks it from one end to the other.
        p.trail ? h("div", { class: "place-ctl muted small" }, "Trail: walked end to end")
          : h("div", { class: "place-ctl" }, slot, h("label", { class: "stay" }, stay, " min"),
            // D21: an optional place shows what a skip saves.
            h("label", { class: "stay", title: "Skip it if you are running late. The plan shows what a skip saves." },
              h("input", { type: "checkbox", checked: !!p.optional, "aria-label": `${p.name} is optional`,
                onchange: (e) => { if ((e.target as HTMLInputElement).checked) p.optional = true; else delete p.optional; changed(); } }),
              " Optional")),
      ),
      h("div", { class: "place-btns" },
        h("button", { class: "icon danger", title: "Remove", "aria-label": `Remove ${p.name}`, onclick: () => {
          // D22: the place's park detours go with it.
          state.vias = state.vias.filter((v) => v.beforeId !== p.id);
          state.places.splice(i, 1); changed();
        } }, "✕"),
      ),
    ));
  });
  $("places-empty").hidden = state.places.length > 0;
  ($("order-auto") as HTMLInputElement).checked = !state.manualOrder;
  ($("order-manual") as HTMLInputElement).checked = state.manualOrder;
  $("btn-pick-place").classList.toggle("active", pickMode === "place");
  $("btn-pick-start").classList.toggle("active", pickMode === "start");
  $("btn-pick-end").classList.toggle("active", pickMode === "end");
  ($("btn-plan") as HTMLButtonElement).disabled = planning || !state.places.length || !landmarks;
  $("btn-plan").textContent = plan ? "Plan again" : "Plan route";
}

function renderStartEnd() {
  const firstStop = plan?.stops[0], lastStop = plan?.stops[plan.stops.length - 1];
  $("start-name").textContent =
    state.start.mode === "custom" ? state.start.spot.name : firstStop ? `Suggested: ${firstStop.name}` : "Suggested after planning";
  $("end-name").textContent =
    state.end.mode === "custom" ? state.end.spot.name
      : state.end.mode === "same" ? "Same as start"
        : lastStop ? `Suggested: ${lastStop.name}` : "Suggested after planning";
  ($("start-suggest") as HTMLButtonElement).hidden = state.start.mode === "suggest";
  ($("end-mode") as HTMLSelectElement).value = state.end.mode;
  const s = state.settings;
  ($("start-time") as HTMLInputElement).value = s.startTime;
  ($("rain") as HTMLInputElement).checked = s.rain;
  ($("trails") as HTMLInputElement).checked = s.trails;
  ($("start-mrt") as HTMLInputElement).checked = s.startMrtOnly;
  ($("rest-km") as HTMLInputElement).value = String(s.restEveryKm);
  ($("breakfast-from") as HTMLInputElement).value = formatHHMM(s.windows.breakfast.startMin);
  ($("breakfast-to") as HTMLInputElement).value = formatHHMM(s.windows.breakfast.endMin);
  ($("lunch-from") as HTMLInputElement).value = formatHHMM(s.windows.lunch.startMin);
  ($("lunch-to") as HTMLInputElement).value = formatHHMM(s.windows.lunch.endMin);
  ($("dinner-from") as HTMLInputElement).value = formatHHMM(s.windows.dinner.startMin);
  ($("dinner-to") as HTMLInputElement).value = formatHHMM(s.windows.dinner.endMin);
  ($("meal-stay") as HTMLInputElement).value = String(s.mealStayMin);
  ($("other-stay") as HTMLInputElement).value = String(s.otherStayMin);
  ($("rest-stay") as HTMLInputElement).value = String(s.restStayMin);
  ($("slow-pct") as HTMLInputElement).value = String(s.slowPct);
  showSpeed(s.speedKmh);
}

function showSpeed(kmh: number) {
  ($("speed") as HTMLInputElement).value = String(Math.round(kmh * 10) / 10);
  ($("min-km") as HTMLInputElement).value = minPerKm(kmh);
}

const KIND_LABEL: Record<string, string> = {
  start: "Start", end: "End", place: "Place", rest: "Rest point", via: "Via: park detour", meal: "Suggested meal",
};
const REST_LABEL: Record<string, string> = { food: "hawker / food", supermarket: "supermarket", voiddeck: "HDB void deck", pavilion: "HDB pavilion", toilet: "toilet", shelter: "shelter", water: "water point", mrt: "MRT", bus: "bus stop" };

// "Toilets at 0.8, 2.1 km · Water at 1.5 km" (distance from the leg start), or a "none" line.
function nearText(near: { kind: string; alongM: number }[]): string {
  const at = (kind: string) => near.filter((p) => p.kind === kind).map((p) => (p.alongM / 1000).toFixed(1));
  const toilets = at("toilet"), water = at("water");
  return [
    toilets.length ? `Toilets at ${toilets.join(", ")} km` : "No toilet on the way",
    water.length ? `Water at ${water.join(", ")} km` : "No water point on the way",
  ].join(" · ");
}

// D21: "Bail out: Labrador Park Exit A (MRT) at km 1.2, about 300 m off the path".
function bailText(bail: BailPoint[]): string {
  return "Bail out: " + bail.map((b) =>
    `${b.name} (${b.kind === "mrt" ? "MRT" : "bus"}) at km ${(b.alongM / 1000).toFixed(1)}, about ${Math.round(b.offM / 50) * 50} m off`).join(" · ");
}

function km(m: number) { return `${(m / 1000).toFixed(1)} km`; }
function mins(m: number) {
  const r = Math.round(m);
  return r >= 60 ? `${Math.floor(r / 60)} h ${r % 60} min` : `${r} min`;
}

function renderPlan() {
  const box = $("plan");
  box.replaceChildren();
  $("plan-section").hidden = !plan;
  if (!plan) return;
  const last = plan.stops[plan.stops.length - 1];
  if (grid && plan.climbM === undefined) addClimb(plan, grid);
  box.append(h("div", { class: `summary${planStale ? " stale" : ""}` },
    h("div", {}, h("b", {}, km(plan.totalM)), " walking"),
    h("div", {}, h("b", {}, mins(plan.walkMin)), " on foot"),
    typeof plan.climbM === "number" ? h("div", { title: "From SRTM satellite heights (about 90 m grid; roofs and tree tops count), so a rough figure." }, h("b", {}, `${plan.climbM} m`), " climb") : null,
    h("div", {}, "Finish ", h("b", {}, formatHHMM(last.time.arriveMin)),
      plan.slowPct && plan.slowFinishMin !== undefined ? ` (slow pace ${formatHHMM(plan.slowFinishMin)})` : ""),
  ));
  if (plan.notes.length) box.append(h("ul", { class: "notes" }, ...plan.notes.map((n) => h("li", {}, n))));
  const later = plan.startHintMin;
  if (later !== null) {
    // D15/D19: one click sets the suggested start; the plan then updates by itself (D12).
    box.append(h("button", { id: "btn-later-start", class: "small", onclick: () => {
      state.settings.startTime = formatHHMM(later);
      ($("start-time") as HTMLInputElement).value = state.settings.startTime;
      changed();
    } }, `Start at ${formatHHMM(later)}`));
  }
  if (plan.transitHint) {
    // D19: no timetable here; Google Maps gives the ride time.
    const t = plan.transitHint;
    box.append(h("div", {}, h("a", { id: "transit-hint", class: "gmaps", href: t.url, target: "_blank", rel: "noopener" },
      `Train or bus times, ${t.from} to ${t.to} (Google Maps)`)));
  }
  if (longWaitStop(plan) >= 0) {
    // D22: each click adds one park detour (a via stop, no stay time).
    box.append(h("div", {}, h("button", { id: "btn-park", class: "small", disabled: parkBusy || planning || planStale,
      title: "Add a walk through a park before the meal, to fill the wait (at most the wait minus 10 min)",
      onclick: () => fillWaitWithPark() }, parkBusy ? "Looking for a park…" : "Fill the wait with a park")));
  }
  // "Save to iPhone folder" only when turned on in app/.env.local (see vite.config.ts).
  if (SAVE_TO_ICLOUD) {
    box.append(h("div", { class: "gpx-row" },
      h("button", { id: "btn-save-gpx", class: "primary", title: "Save the GPX file to iCloud Drive → Hiking routes", onclick: () => saveGpx() }, "Save to iPhone folder"),
      h("button", { id: "btn-download-gpx", class: "secondary", onclick: () => downloadGpx() }, "Download GPX"),
    ));
    box.append(h("p", { class: "muted small" }, "On the iPhone: Files → iCloud Drive → Hiking routes → tap the file → OsmAnd. Google Maps links per leg are a backup: Google makes its own route between the stops."));
  } else {
    box.append(h("div", { class: "gpx-row" },
      h("button", { id: "btn-download-gpx", class: "primary", onclick: () => downloadGpx() }, "Download GPX"),
    ));
    box.append(h("p", { class: "muted small" }, "Send the file to your phone (for example in a chat with yourself) and open it in OsmAnd. Google Maps links per leg are a backup: Google makes its own route between the stops."));
  }
  const ol = h("ol", { class: "timeline" });
  let placeNo = 0;
  plan.stops.forEach((s, i) => {
    if (i > 0) {
      const leg = plan!.legs[i - 1];
      ol.append(h("li", { class: "leg", style: `--leg:${pmap.legColor(i - 1)}` },
        h("span", { class: "leg-info" }, `Leg ${i}: ${km(leg.distanceM)}, ${mins(leg.timeMin)}${typeof leg.climbM === "number" ? `, climb ${leg.climbM} m` : ""}${leg.via.length ? `, ${leg.via.length} via` : ""}`),
        h("span", { class: "leg-near" }, nearText(leg.near ?? [])),
        leg.bail?.length ? h("span", { class: "leg-bail" }, bailText(leg.bail)) : null,
        h("a", { class: "gmaps", href: leg.url, target: "_blank", rel: "noopener" }, "Open in Google Maps"),
      ));
    }
    const label = s.kind === "place" ? String(++placeNo) : s.kind === "start" ? "S" : s.kind === "end" ? "E" : s.kind === "via" ? "V" : s.kind === "meal" ? "M" : "R";
    const t = s.time;
    const timeTxt = s.kind === "start" ? `Leave ${formatHHMM(t.departMin)}`
      : s.kind === "end" ? `Arrive ${formatHHMM(t.arriveMin)}`
        : s.kind === "via" ? `${viaVerb(s)} ${formatHHMM(t.arriveMin)}`
        : `${formatHHMM(t.arriveMin)}–${formatHHMM(t.departMin)}`;
    const sub: string[] = [s.kind === "via" && s.trail ? "Via: trail walk" : KIND_LABEL[s.kind]];
    // D19: a "meal" stop shows the meal it counts as, for example "Meal: Lunch".
    if (s.kind === "meal" && t.meal) sub.push(MEAL_LABEL[t.meal]); // D24
    if (s.kind === "place" && s.slot !== "any") sub.push(s.slot === "meal" && t.meal ? `Meal: ${MEAL_LABEL[t.meal]}` : SLOT_LABEL[s.slot]);
    if ((s.kind === "rest" || s.kind === "meal" || s.kind === "start" || s.kind === "end") && s.restKind && REST_LABEL[s.restKind]) sub.push(REST_LABEL[s.restKind]);
    if (t.waitMin > 0.5) sub.push(`wait ${mins(t.waitMin)}`);
    if (t.lateMin > 0.5) sub.push(`late ${mins(t.lateMin)}`);
    ol.append(h("li", { class: `stop stop-${s.kind}${t.lateMin > 0.5 ? " late" : ""}` },
      h("span", { class: `stop-marker stop-${s.kind}` }, label),
      h("div", { class: "stop-main" },
        h("div", { class: "stop-name" }, s.name),
        h("div", { class: "muted" }, `${timeTxt} · ${sub.join(" · ")}`),
        ...checkLines(s, plan!.slowPct ?? 0).map((x) => h("div", { class: "muted small check" }, x)),
      ),
      s.kind === "rest" && s.stretchKey
        ? h("button", {
          class: "icon danger", title: "Remove the extra rest points on this stretch", "aria-label": `Remove rest point ${s.name}`,
          onclick: () => { state.noRestStretches.push(s.stretchKey!); changed(); },
        }, "✕")
        : s.kind === "via" && s.viaId
          ? h("button", {
            class: "icon danger", title: "Remove this park detour", "aria-label": `Remove park detour ${s.name}`,
            onclick: () => { state.vias = state.vias.filter((v) => v.id !== s.viaId); changed(); },
          }, "✕")
          : s.kind === "meal" && t.meal
            ? h("button", {
              class: "icon danger", title: `Remove this suggested meal (no ${t.meal} stop is suggested again until you bring it back)`,
              "aria-label": `Remove suggested meal ${s.name}`,
              onclick: () => { state.noMeals = withNoMeal(state.noMeals, t.meal!); changed(); },
            }, "✕")
            : null,
    ));
  });
  box.append(ol);
  if (state.noRestStretches.length) {
    box.append(h("button", { class: "link", onclick: () => { state.noRestStretches = []; changed(); } }, "Bring back removed rest points"));
  }
  if (state.noMeals.length) {
    // D24: a removed suggested meal stays removed until this reset.
    box.append(h("button", { id: "btn-meals-back", class: "link", onclick: () => { state.noMeals = []; changed(); } },
      `Bring back suggested meals (${state.noMeals.map((m) => MEAL_LABEL[m]).join(", ")})`));
  }
}

function renderMarkers() {
  if (plan && !planStale) {
    let n = 0;
    pmap.showStops(plan.stops.map((s) => ({
      label: s.kind === "place" ? String(++n) : s.kind === "start" ? "S" : s.kind === "end" ? "E" : s.kind === "via" ? "V" : s.kind === "meal" ? "Suggested meal" : "R",
      kind: s.kind, at: s.at,
      title: s.kind === "meal" ? `Suggested meal${s.time.meal ? ` (${MEAL_LABEL[s.time.meal]})` : ""}: ${s.name}`
        : s.trail ? `${viaVerb(s)}: ${s.name}` : s.name, // C1
    })));
  } else {
    pmap.showStops(state.places.map((p, i) => ({ label: String(i + 1), kind: "place", at: p.at, title: p.name })));
  }
}

// ---------- Search ----------
function renderResults(q: string) {
  const box = $("results");
  box.replaceChildren();
  if (!search || q.trim().length < 2) { box.hidden = true; return; }
  const hits = search.find(q);
  box.hidden = false;
  if (!hits.length) { box.append(h("li", { class: "muted" }, "No match in the local place list.")); return; }
  for (const s of hits) {
    box.append(h("li", {},
      h("button", {
        class: "result",
        onclick: () => { addPlace(s); ($("search") as HTMLInputElement).value = ""; box.hidden = true; },
      }, h("span", {}, s.name), h("span", { class: "muted" }, ` ${kindLabel(s.kind)}${s.postcode ? ` · ${s.postcode}` : ""}${s.near ? ` · near ${s.near}` : ""}`)),
    ));
  }
}

// ---------- Wire up the static controls ----------
function bindSettings() {
  const num = (id: string, f: (v: number) => void, min = 0) =>
    $(id).addEventListener("change", (e) => { const v = Number((e.target as HTMLInputElement).value); if (Number.isFinite(v) && v >= min) { f(v); changed(); } });
  const time = (id: string, f: (v: number) => void) =>
    $(id).addEventListener("change", (e) => { try { f(parseHHMM((e.target as HTMLInputElement).value)); changed(); } catch { /* ignore bad input */ } });
  const s = state.settings;
  $("start-time").addEventListener("change", (e) => { const v = (e.target as HTMLInputElement).value; if (v) { s.startTime = v; changed(); } });
  $("rain").addEventListener("change", (e) => { s.rain = (e.target as HTMLInputElement).checked; changed(); });
  $("trails").addEventListener("change", (e) => { s.trails = (e.target as HTMLInputElement).checked; changed(); });
  $("start-mrt").addEventListener("change", (e) => { s.startMrtOnly = (e.target as HTMLInputElement).checked; changed(); });
  num("rest-km", (v) => (s.restEveryKm = v));
  time("breakfast-from", (v) => (s.windows.breakfast.startMin = v));
  time("breakfast-to", (v) => (s.windows.breakfast.endMin = v));
  time("lunch-from", (v) => (s.windows.lunch.startMin = v));
  time("lunch-to", (v) => (s.windows.lunch.endMin = v));
  time("dinner-from", (v) => (s.windows.dinner.startMin = v));
  time("dinner-to", (v) => (s.windows.dinner.endMin = v));
  num("meal-stay", (v) => (s.mealStayMin = v));
  num("other-stay", (v) => (s.otherStayMin = v));
  num("rest-stay", (v) => (s.restStayMin = v));
  num("slow-pct", (v) => { s.slowPct = Math.min(100, v); ($("slow-pct") as HTMLInputElement).value = String(s.slowPct); });
  // Walking speed: km/h and min/km are two views of one setting; a change in one updates the other.
  $("speed").addEventListener("change", (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (Number.isFinite(v) && v >= MIN_KMH && v <= MAX_KMH) { s.speedKmh = v; changed(); }
    showSpeed(s.speedKmh);
  });
  $("min-km").addEventListener("change", (e) => {
    const v = parseMinPerKm((e.target as HTMLInputElement).value);
    if (v !== null) { s.speedKmh = v; changed(); }
    showSpeed(s.speedKmh);
  });
  $("order-auto").addEventListener("change", () => { state.manualOrder = false; changed(); });
  $("order-manual").addEventListener("change", () => { state.manualOrder = true; changed(); });
  $("end-mode").addEventListener("change", (e) => {
    const v = (e.target as HTMLSelectElement).value;
    if (v === "custom") { setPickMode("end"); return; }
    state.end = v === "same" ? { mode: "same" } : { mode: "suggest" };
    changed();
  });
  $("start-suggest").addEventListener("click", () => { state.start = { mode: "suggest" }; changed(); });
  $("btn-pick-place").addEventListener("click", () => setPickMode(pickMode === "place" ? "none" : "place"));
  $("btn-pick-start").addEventListener("click", () => setPickMode(pickMode === "start" ? "none" : "start"));
  $("btn-pick-end").addEventListener("click", () => setPickMode(pickMode === "end" ? "none" : "end"));
  $("btn-plan").addEventListener("click", () => runPlan());
  $("btn-clear").addEventListener("click", () => {
    if (!confirm("Clear all places and the plan?")) return;
    state.places = []; state.noRestStretches = []; state.vias = []; state.noMeals = []; state.start = { mode: "suggest" }; state.end = { mode: "suggest" };
    stateVersion++; plan = null; save(); pmap.showPlan(null); renderAll();
  });
  $("search").addEventListener("input", (e) => renderResults((e.target as HTMLInputElement).value));
  $("search").addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Escape") { ($("search") as HTMLInputElement).value = ""; $("results").hidden = true; }
  });
  $("btn-sheet").addEventListener("click", () => document.body.classList.toggle("sheet-min"));

  const layerBox = $("layers");
  for (const [k, info] of Object.entries(LAYER_INFO) as [LayerName, (typeof LAYER_INFO)[LayerName]][]) {
    const cb = h("input", {
      type: "checkbox", checked: state.layers[k],
      onchange: (e) => { state.layers[k] = (e.target as HTMLInputElement).checked; pmap.setLayerVisible(k, state.layers[k]); save(); },
    });
    pmap.setLayerVisible(k, state.layers[k]);
    layerBox.append(h("label", { class: "layer" }, cb, h("span", { class: "dot", style: `background:${info.color}` }), info.label));
  }
  // Apply the saved layer choices and show the saved places once the layers exist.
  pmap.whenReady().then(() => {
    (Object.keys(LAYER_INFO) as LayerName[]).forEach((k) => pmap.setLayerVisible(k, state.layers[k]));
    if (state.places.length) pmap.fitTo(state.places.map((p) => p.at));
  });
}

async function checkRouter() {
  try {
    const r = await fetch(`${ROUTER_BASE}/info`);
    if (!r.ok) throw new Error();
    setStatus("Router ready.", "ok");
  } catch {
    setStatus("Router not reachable. Start it on this Mac (see app/README.md).", "error");
  }
}

bindSettings();
renderAll();
checkRouter();

// Debug handle for checks in the browser console.
(window as unknown as { sghp: unknown }).sghp = { state, get plan() { return plan; }, distanceM, pmap };
