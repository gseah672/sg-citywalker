// GPX hand-off (D9, changed 1 December 2026): one file for the whole day, for a hiking app
// such as OsmAnd ("Follow track"). Our exact line goes in as one track (trk/trkpt) for the
// whole walk, so the app follows it and does not make its own route. (Was one track per leg:
// OsmAnd then asked which leg to follow.) Every
// stop goes in as a waypoint (wpt) and marks where a leg starts and ends. No route part
// (rte/rtept): an app re-routes between route points.
import type { LonLat } from "./geo.ts";
import type { Plan, PlanStop } from "./plan.ts";
import { transitUrl } from "./gmaps.ts";
import { formatHHMM } from "./schedule.ts";

const KIND_WORD: Record<PlanStop["kind"], string> = { start: "Start", place: "", rest: "Rest", via: "Via", meal: "Suggested meal", end: "End" };

// Text for XML: escapes the 5 special characters and drops characters XML 1.0 does not allow
// (control characters, U+FFFE, U+FFFF, lone surrogates), so a strict app can read the file.
export function xmlText(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f￾￿]/g, "")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

const pt = (p: LonLat) => `lat="${p[1].toFixed(6)}" lon="${p[0].toFixed(6)}"`;

// Stop labels as on the page: S, 1, 2, ..., R, V, M (D24 suggested meal), E.
export function stopLabels(stops: PlanStop[]): string[] {
  let n = 0;
  return stops.map((s) => (s.kind === "place" ? String(++n) : s.kind === "start" ? "S" : s.kind === "end" ? "E"
    : s.kind === "via" ? "V" : s.kind === "meal" ? "M" : "R"));
}

function stopName(s: PlanStop, label: string): string {
  const word = s.viaPart === "in" ? "Enter" : s.viaPart === "out" ? "Leave" : KIND_WORD[s.kind];
  return word ? `${label} ${word}: ${s.name}` : `${label} ${s.name}`;
}

// D21: the backup plan for this stop, as short lines: slow-pace arrival, leave-by time, skip.
export function checkLines(s: PlanStop, slowPct = 0): string[] {
  const c = s.check;
  if (!c) return [];
  const out: string[] = [];
  if (slowPct > 0 && s.kind !== "start" && Math.round(c.slowArriveMin) !== Math.round(s.time.arriveMin)) {
    out.push(`Slow pace: arrive ${formatHHMM(c.slowArriveMin)}`);
  }
  if (c.leaveBy) {
    const spare = Math.max(0, c.leaveBy.min - Math.round(s.time.departMin));
    out.push(`${s.kind === "via" ? "Pass" : "Leave"} by ${formatHHMM(c.leaveBy.min)} (${dur(spare)} spare) for ${cap(c.leaveBy.meal)} at ${c.leaveBy.name}`);
  }
  if (s.optional) {
    out.push(c.skip && c.skip.saveMin >= 1 ? `Optional: a skip saves ${dur(c.skip.saveMin)}` : "Optional");
  }
  return out;
}

const cap = (x: string) => x[0].toUpperCase() + x.slice(1);
function dur(m: number): string {
  const r = Math.round(m);
  return r >= 60 ? `${Math.floor(r / 60)} h ${r % 60} min` : `${r} min`;
}

// D22: "Enter" and "Leave" for a walk through a park, "Pass" for a one-point park.
// C1: "Enter trail" and "Leave trail" for a trail walked end to end.
export function viaVerb(s: PlanStop): string {
  const what = s.trail ? "trail" : "park";
  return s.viaPart === "in" ? `Enter ${what}` : s.viaPart === "out" ? `Leave ${what}` : "Pass";
}

function stopDesc(s: PlanStop, slowPct = 0): string {
  const t = s.time;
  const main = s.kind === "start" ? `Leave ${formatHHMM(t.departMin)}`
    : s.kind === "end" ? `Arrive ${formatHHMM(t.arriveMin)}`
      : s.kind === "via" ? `${viaVerb(s)} ${formatHHMM(t.arriveMin)} (${s.trail ? "trail walk" : "park detour"}, no stop)`
      : `Arrive ${formatHHMM(t.arriveMin)}, leave ${formatHHMM(t.departMin)}`;
  return [main, ...checkLines(s, slowPct)].join(". ");
}

export function buildGpx(plan: Plan, title: string, when: Date): string {
  const labels = stopLabels(plan.stops);
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="SG Citywalker" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <metadata><name>${xmlText(title)}</name><time>${when.toISOString()}</time></metadata>`,
  ];
  plan.stops.forEach((s, i) => {
    out.push(`  <wpt ${pt(s.at)}><name>${xmlText(stopName(s, labels[i]))}</name><desc>${xmlText(stopDesc(s, plan.slowPct ?? 0))}</desc><type>${s.kind}</type></wpt>`);
  });
  // D21: bail-out points (MRT exits or bus stops near each leg), each one once.
  // Each one has a tappable Google Maps link (the URL last in the note): train or bus from where
  // you are to the walk's end stop.
  const end = plan.stops[plan.stops.length - 1];
  const seen = new Set<string>();
  plan.legs.forEach((leg, i) => {
    for (const b of leg.bail ?? []) {
      const key = `${b.name}|${b.at[0]}|${b.at[1]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const desc = `${b.kind === "mrt" ? "MRT" : "Bus stop"}, about ${Math.round(b.offM / 50) * 50} m off the path at km ${(b.alongM / 1000).toFixed(1)} of leg ${i + 1}. Train or bus from where you are to ${end.name}: ${transitUrl(end.at)}`;
      out.push(`  <wpt ${pt(b.at)}><name>${xmlText(`Bail out: ${b.name}`)}</name><desc>${xmlText(desc)}</desc><type>bailout</type></wpt>`);
    }
  });
  // One track, one segment: the legs one after another (a leg starts where the last one ends).
  if (plan.legs.length) {
    const first = plan.stops[0], last = plan.stops[plan.stops.length - 1];
    out.push(`  <trk><name>${xmlText(`${labels[0]} ${first.name} to ${labels[labels.length - 1]} ${last.name}`)}</name><trkseg>`);
    let prev = "";
    for (const leg of plan.legs) {
      for (const p of leg.line) {
        const line = `    <trkpt ${pt(p)}/>`;
        if (line !== prev) out.push(line); // skip repeated points, also where two legs join
        prev = line;
      }
    }
    out.push("  </trkseg></trk>");
  }
  out.push("</gpx>", "");
  return out.join("\n");
}

// "2026-12-06 Coney Island.gpx": the local date plus the first place (or the start).
export function gpxFileName(plan: Plan, when: Date): string {
  const first = plan.stops.find((s) => s.kind === "place") ?? plan.stops[0];
  const d = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}-${String(when.getDate()).padStart(2, "0")}`;
  const name = (first?.name ?? "Hiking route").replace(/[^\p{L}\p{N} ._()-]/gu, " ").replace(/\s+/g, " ").trim();
  const short = Array.from(name).slice(0, 60).join("").trim(); // by characters, never half of one
  return `${d} ${short || "Hiking route"}.gpx`;
}
