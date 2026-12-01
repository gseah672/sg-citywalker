// The map: OpenFreeMap base map, landmark layers, route and stop markers.
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MlMap } from "maplibre-gl";
import type { FeatureCollection } from "geojson";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre 6 ships its worker as a separate file. Vite bundles it and gives its URL.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { LonLat } from "./geo.ts";
import type { Landmarks, LayerName, Spot } from "./landmarks.ts";
import type { Plan } from "./plan.ts";

maplibregl.setWorkerUrl(workerUrl);

export const BASE_STYLE = "https://tiles.openfreemap.org/styles/liberty";

export const LAYER_INFO: Record<LayerName, { label: string; color: string; minzoom: number; on: boolean }> = {
  mrt: { label: "MRT / LRT", color: "#d62828", minzoom: 10, on: true },
  exit: { label: "MRT exits", color: "#9d0208", minzoom: 15, on: false },
  food: { label: "Hawker / food centres", color: "#f77f00", minzoom: 12, on: true },
  supermarket: { label: "Supermarkets", color: "#bc6c25", minzoom: 14, on: false },
  toilet: { label: "Toilets", color: "#1d70b8", minzoom: 14, on: false },
  water: { label: "Water points", color: "#00a6c4", minzoom: 14, on: false },
  shelter: { label: "Shelters", color: "#6a4c93", minzoom: 15, on: false },
  pavilion: { label: "HDB pavilions", color: "#8338ec", minzoom: 15, on: false },
  voiddeck: { label: "HDB void decks", color: "#7f5539", minzoom: 16, on: false },
  bus: { label: "Bus stops", color: "#2b9348", minzoom: 15, on: false },
};

const LEG_COLORS = ["#e63946", "#1d3557", "#2a9d8f", "#e76f51", "#6a4c93", "#f4a261"];

export interface MapHandlers {
  onMapClick(at: LonLat): void;
  onLandmarkClick(spot: Spot, at: LonLat): void;
}

// Map credits. The data.gov.sg part follows the notice that the Singapore Open Data Licence asks for.
// accessed: a plain date (YYYY-MM-DD) or null; it is checked before it gets here, as it goes into HTML.
export function creditHtml(accessed: string | null): string {
  const link = (href: string, text: string) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
  return (
    `Routes and landmarks: ${link("https://www.openstreetmap.org/copyright", "© OpenStreetMap contributors (ODbL)")}; ` +
    "covered linkways: LTA DataMall; " +
    "contains information from NEA Hawker Centres, LTA MRT Station Exit, HDB Existing Building and HDB Property Information" +
    (accessed ? ` accessed on ${accessed}` : "") +
    ` from ${link("https://data.gov.sg", "data.gov.sg")}, which is made available under the terms of the ` +
    link("https://data.gov.sg/open-data-licence", "Singapore Open Data Licence version 1.0")
  );
}

export class PlannerMap {
  readonly map: MlMap;
  private markers: maplibregl.Marker[] = [];
  private ready: Promise<void>;

  constructor(container: HTMLElement, lm: Promise<Landmarks>, h: MapHandlers) {
    this.map = new maplibregl.Map({
      container,
      style: BASE_STYLE,
      center: [103.82, 1.352],
      zoom: 10.6,
      attributionControl: false,
    });
    // The credit waits for the access date of the data.gov.sg files (tools/update_data.sh writes it).
    void fetch("/data/sources.json")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((j: unknown) => {
        const d = (j as { officialAccessed?: unknown } | null)?.officialAccessed;
        const accessed = typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
        this.map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: creditHtml(accessed) }));
      });
    this.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    this.map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: false }), "top-right");
    this.map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

    this.ready = new Promise((resolve) => {
      this.map.on("load", async () => {
        const data = await lm;
        this.addLandmarkLayers(data, h);
        this.map.addSource("route", { type: "geojson", data: empty() });
        this.map.addLayer({
          id: "route-casing", type: "line", source: "route",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: { "line-color": "#ffffff", "line-width": 8, "line-opacity": 0.9 },
        });
        this.map.addLayer({
          id: "route", type: "line", source: "route",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: { "line-color": ["get", "color"], "line-width": 4.5 },
        });
        this.map.addSource("via", { type: "geojson", data: empty() });
        this.map.addLayer({
          id: "via", type: "circle", source: "via",
          paint: { "circle-radius": 4, "circle-color": "#ffffff", "circle-stroke-color": "#333", "circle-stroke-width": 2 },
        });
        resolve();
      });
    });

    this.map.on("click", (e) => {
      const hits = this.map.queryRenderedFeatures(e.point, { layers: Object.keys(LAYER_INFO).map((k) => `lm-${k}`).filter((id) => this.map.getLayer(id)) });
      if (hits.length) return; // landmark click handled by its layer
      h.onMapClick([e.lngLat.lng, e.lngLat.lat]);
    });
  }

  private addLandmarkLayers(lm: Landmarks, h: MapHandlers) {
    for (const [name, info] of Object.entries(LAYER_INFO) as [LayerName, (typeof LAYER_INFO)[LayerName]][]) {
      const rows = lm.layers[name] ?? [];
      this.map.addSource(`lm-${name}`, {
        type: "geojson",
        data: {
          type: "FeatureCollection",
          features: rows.map((r) => ({
            type: "Feature", properties: { name: r[2], kind: name }, geometry: { type: "Point", coordinates: [r[0], r[1]] },
          })),
        },
      });
      this.map.addLayer({
        id: `lm-${name}`, type: "circle", source: `lm-${name}`, minzoom: info.minzoom,
        layout: { visibility: info.on ? "visible" : "none" },
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 3, 16, 6],
          "circle-color": info.color, "circle-stroke-color": "#fff", "circle-stroke-width": 1.2,
        },
      });
      this.map.on("click", `lm-${name}`, (e) => {
        const f = e.features?.[0];
        if (!f || f.geometry.type !== "Point") return;
        const at = f.geometry.coordinates as LonLat;
        h.onLandmarkClick({ name: String(f.properties?.name), at, kind: name }, at);
      });
      this.map.on("mouseenter", `lm-${name}`, () => (this.map.getCanvas().style.cursor = "pointer"));
      this.map.on("mouseleave", `lm-${name}`, () => (this.map.getCanvas().style.cursor = ""));
    }
  }

  // Resolves once the base map and the landmark layers exist.
  whenReady() {
    return this.ready;
  }

  setLayerVisible(name: LayerName, on: boolean) {
    if (this.map.getLayer(`lm-${name}`)) this.map.setLayoutProperty(`lm-${name}`, "visibility", on ? "visible" : "none");
  }

  popup(at: LonLat, content: HTMLElement) {
    return new maplibregl.Popup({ closeButton: true, maxWidth: "260px" }).setLngLat(at).setDOMContent(content).addTo(this.map);
  }

  // Markers for the places (numbered) before a plan exists, or for the plan stops after.
  async showStops(stops: { label: string; kind: string; at: LonLat; title: string }[]) {
    await this.ready;
    this.markers.forEach((m) => m.remove());
    this.markers = stops.map((s) => {
      const el = document.createElement("div");
      el.className = `stop-marker stop-${s.kind}`;
      el.textContent = s.label;
      el.title = s.title;
      // D24: the wide "Suggested meal" pill sits above its point on a short stem, so it does not
      // cover a stop marker beside it.
      const opt: maplibregl.MarkerOptions = s.kind === "meal" ? { element: el, anchor: "bottom", offset: [0, -7] } : { element: el };
      return new maplibregl.Marker(opt).setLngLat(s.at).addTo(this.map);
    });
  }

  async showPlan(plan: Plan | null) {
    await this.ready;
    const route = this.map.getSource("route") as GeoJSONSource;
    const via = this.map.getSource("via") as GeoJSONSource;
    if (!plan) { route.setData(empty()); via.setData(empty()); return; }
    route.setData({
      type: "FeatureCollection",
      features: plan.legs.map((l, i) => ({
        type: "Feature", properties: { leg: i, color: LEG_COLORS[i % LEG_COLORS.length] },
        geometry: { type: "LineString", coordinates: l.line },
      })),
    });
    via.setData({
      type: "FeatureCollection",
      features: plan.legs.flatMap((l) => l.via.map((p) => ({ type: "Feature" as const, properties: {}, geometry: { type: "Point" as const, coordinates: p } }))),
    });
  }

  fitTo(points: LonLat[]) {
    if (!points.length) return;
    const b = new maplibregl.LngLatBounds(points[0], points[0]);
    points.forEach((p) => b.extend(p));
    this.map.fitBounds(b, { padding: 60, maxZoom: 15, duration: 600 });
  }

  legColor(i: number) {
    return LEG_COLORS[i % LEG_COLORS.length];
  }
}

function empty(): FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}
