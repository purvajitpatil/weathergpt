/** The map itself. It draws what the page gives it and reports moves and clicks. Loaded only when a map is shown. */
import { useEffect, useRef, useState } from "react";
import maplibregl, { type GeoJSONSource, type Map as GlMap } from "maplibre-gl";
import type { AlertOutline, Hazards, PointConditions } from "../lib/types";
import type { Place } from "../lib/store";

export interface Bounds { west: number; south: number; east: number; north: number }
export interface Tiles { url: string; size: number; maxZoom: number; opacity: number }
export interface MapPoint extends Pick<PointConditions, "latitude" | "longitude"> { label: string; fill: string; text: string; direction?: number }
interface Props {
  dark: boolean;
  center: { latitude: number; longitude: number; zoom: number };
  globe?: boolean;
  tiles?: Tiles | null;
  points?: MapPoint[];
  outlines?: AlertOutline[];
  events?: Hazards["events"];
  places?: Place[];
  selected?: { latitude: number; longitude: number } | null;
  line?: [number, number][];
  label: string;
  className?: string;
  onMove?: (b: Bounds) => void;
  onPick?: (p: { latitude: number; longitude: number; eventId?: string }) => void;
  onTileError?: () => void;
  onFailed?: () => void;
}

const SEVERITY = ["match", ["get", "severity"], "red", "#dc3c3d", "orange", "#f18a59", "yellow", "#fbb315", "green", "#0aac23", "#8a8c93"] as unknown as string;
const none = { type: "FeatureCollection" as const, features: [] as GeoJSON.Feature[] };
const point = (longitude: number, latitude: number, properties: Record<string, unknown>): GeoJSON.Feature => ({ type: "Feature", properties, geometry: { type: "Point", coordinates: [longitude, latitude] } });

/** Everything of ours sits on top of the base map and has to be added again when the base map changes. */
function addLayers(map: GlMap, dark: boolean) {
  for (const id of ["outlines", "line", "points", "events", "places"]) map.addSource(id, { type: "geojson", data: none });
  const font = ["Noto Sans Regular"];
  map.addLayer({ id: "outlines-fill", type: "fill", source: "outlines", paint: { "fill-color": SEVERITY, "fill-opacity": 0.3 } });
  map.addLayer({ id: "outlines-line", type: "line", source: "outlines", paint: { "line-color": SEVERITY, "line-width": 1.5 } });
  map.addLayer({ id: "line", type: "line", source: "line", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#257de0", "line-width": 4 } });
  map.addLayer({ id: "points", type: "circle", source: "points", paint: { "circle-radius": 17, "circle-color": ["get", "fill"], "circle-opacity": 0.92, "circle-stroke-color": "#ffffff", "circle-stroke-width": 1 } });
  map.addLayer({ id: "points-arrow", type: "symbol", source: "points", filter: ["has", "direction"], layout: { "icon-image": "wind-arrow", "icon-rotate": ["get", "direction"], "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-size": 0.5 } });
  map.addLayer({ id: "points-text", type: "symbol", source: "points", layout: { "text-field": ["get", "label"], "text-size": 11, "text-font": font, "text-allow-overlap": true }, paint: { "text-color": ["get", "text"] } });
  map.addLayer({ id: "events", type: "circle", source: "events", paint: { "circle-radius": 7, "circle-color": SEVERITY, "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 } });
  map.addLayer({ id: "places", type: "circle", source: "places", paint: { "circle-radius": ["case", ["get", "chosen"], 8, 5], "circle-color": "#1b64be", "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 } });
  map.addLayer({ id: "places-text", type: "symbol", source: "places", layout: { "text-field": ["get", "name"], "text-size": 12, "text-offset": [0, 1.2], "text-anchor": "top", "text-font": font }, paint: { "text-color": dark ? "#cce3fd" : "#1b64be", "text-halo-color": dark ? "#0b0b0b" : "#ffffff", "text-halo-width": 1.5 } });
}

/** A small arrow outside the circle, drawn once. It points where the wind blows to. */
function arrow(): ImageData {
  const c = document.createElement("canvas");
  c.width = c.height = 96;
  const g = c.getContext("2d")!;
  g.fillStyle = "#1b64be";
  g.strokeStyle = "#ffffff";
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(48, 94); g.lineTo(37, 78); g.lineTo(59, 78); g.closePath();
  g.fill(); g.stroke();
  return g.getImageData(0, 0, 96, 96);
}

export default function WorldMap(p: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<GlMap | null>(null);
  /** counts loaded base maps, so our layers are filled again after each one */
  const [ready, setReady] = useState(0);
  const now = useRef(p);
  now.current = p;

  useEffect(() => {
    let m: GlMap;
    try {
      m = new maplibregl.Map({ container: box.current!, style: styleUrl(p.dark), center: [p.center.longitude, p.center.latitude], zoom: p.center.zoom, minZoom: 1, maxZoom: 14, attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false });
    } catch (err) {
      console.warn("Map:", (err as Error).message);
      now.current.onFailed?.();
      return;
    }
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    m.touchZoomRotate.disableRotation();
    let shown = false;
    m.on("style.load", () => {
      shown = true;
      if (!m.hasImage("wind-arrow")) m.addImage("wind-arrow", arrow());
      if (!m.getSource("points")) addLayers(m, now.current.dark);
      setReady((n) => n + 1);
    });
    m.on("error", (e) => {
      console.warn("Map:", e.error?.message);
      if ((e as { sourceId?: string }).sourceId === "overlay") now.current.onTileError?.();
      else if (!shown) now.current.onFailed?.();
    });
    const moved = () => { const b = m.getBounds(); now.current.onMove?.({ west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() }); };
    m.on("load", moved);
    m.on("moveend", moved);
    m.on("click", (e) => {
      const at = e.lngLat.wrap();
      const event = m.getLayer("events") && m.queryRenderedFeatures([[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]], { layers: ["events"] })[0];
      now.current.onPick?.({ latitude: at.lat, longitude: at.lng, eventId: event ? String(event.properties.id) : undefined });
    });
    if (now.current.onPick) m.getCanvas().style.cursor = "pointer";
    setMap(m);
    return () => { m.remove(); setMap(null); setReady(0); };
    // The map is made once; changes are applied by the effects below.
  }, []);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    map?.setStyle(styleUrl(p.dark));
  }, [map, p.dark]);
  useEffect(() => { map?.flyTo({ center: [p.center.longitude, p.center.latitude], zoom: p.center.zoom, duration: 800 }); }, [map, p.center]);
  useEffect(() => { if (ready) map?.setProjection({ type: p.globe ? "globe" : "mercator" }); }, [map, ready, p.globe]);

  const { url, size, maxZoom, opacity } = p.tiles ?? {};
  useEffect(() => {
    if (!map || !ready) return;
    if (map.getLayer("overlay")) map.removeLayer("overlay");
    if (map.getSource("overlay")) map.removeSource("overlay");
    if (!url) return;
    map.addSource("overlay", { type: "raster", tiles: [url], tileSize: size, maxzoom: maxZoom });
    map.addLayer({ id: "overlay", type: "raster", source: "overlay", paint: { "raster-opacity": opacity ?? 1, "raster-fade-duration": 0 } }, "outlines-fill");
  }, [map, ready, url, size, maxZoom, opacity]);

  const fill = (id: string, features: GeoJSON.Feature[]) => (map?.getSource(id) as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features });
  useEffect(() => { if (ready) fill("points", (p.points ?? []).map(({ latitude, longitude, direction, ...rest }) => point(longitude, latitude, { ...rest, ...(direction === undefined ? {} : { direction }) }))); }, [ready, p.points]);
  useEffect(() => { if (ready) fill("outlines", (p.outlines ?? []).map((o) => ({ type: "Feature", properties: { severity: o.severity, title: o.title }, geometry: { type: "MultiPolygon", coordinates: o.coordinates } }))); }, [ready, p.outlines]);
  useEffect(() => { if (ready) fill("events", (p.events ?? []).map((e) => point(e.longitude, e.latitude, { severity: e.impactLevel, id: e.id }))); }, [ready, p.events]);
  useEffect(() => { if (ready) fill("line", p.line && p.line.length > 1 ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: p.line } }] : []); }, [ready, p.line]);
  useEffect(() => {
    if (ready) fill("places", [...(p.places ?? []).map((x) => point(x.longitude, x.latitude, { name: x.name, chosen: false })), ...(p.selected ? [point(p.selected.longitude, p.selected.latitude, { name: "", chosen: true })] : [])]);
  }, [ready, p.places, p.selected]);

  return <div ref={box} role="application" aria-label={p.label} data-ready={ready > 0} className={p.className ?? "size-full"} />;
}
const styleUrl = (dark: boolean) => `https://tiles.openfreemap.org/styles/${dark ? "dark" : "positron"}`;
