"use client";

/**
 * Base comune di tutte le mappe dell'app: MapLibre + OpenFreeMap.
 *
 * OpenFreeMap: gratuito, senza chiave API né limiti di visualizzazioni.
 * Stile "liberty" (stradale, il più simile a Google Maps tra i gratuiti).
 * Per cambiare fornitore basta NEXT_PUBLIC_MAP_STYLE_URL (stile MapLibre/Mapbox v8).
 *
 * Regola di sicurezza: i fumetti si costruiscono SOLO con textPopup (testo,
 * mai HTML), così nomi e indirizzi non possono eseguire codice nel browser.
 */
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap, StyleSpecification } from "maplibre-gl";

// Il worker di MapLibre è servito da public/ (copiato da scripts/copy-maplibre-worker.mjs):
// senza questo il browser lo cerca accanto al bundle e la mappa non si carica.
if (typeof window !== "undefined") {
  maplibregl.setWorkerUrl(`/maplibre/maplibre-gl-worker.mjs?v=${maplibregl.getVersion()}`);
}

export const MAP_STYLE_URL = process.env.NEXT_PUBLIC_MAP_STYLE_URL?.trim() || "https://tiles.openfreemap.org/styles/liberty";

/** Centro di Ischia [lng, lat]. */
export const ISCHIA_CENTER: [number, number] = [13.92, 40.74];

type CreateMapOptions = {
  container: HTMLElement;
  center?: [number, number];
  zoom?: number;
  navigation?: "top-left" | "top-right" | "bottom-right" | false;
};

/** Nomi dei luoghi in italiano quando disponibili (OpenMapTiles: name:it), altrimenti il nome locale. */
function preferItalianLabels(map: MapLibreMap) {
  const style = map.getStyle() as StyleSpecification | undefined;
  for (const layer of style?.layers ?? []) {
    if (layer.type !== "symbol") continue;
    const textField = map.getLayoutProperty(layer.id, "text-field");
    if (!textField || !JSON.stringify(textField).includes("name")) continue;
    map.setLayoutProperty(layer.id, "text-field", ["coalesce", ["get", "name:it"], ["get", "name"]]);
  }
}

export function createMap({ container, center = ISCHIA_CENTER, zoom = 12, navigation = "top-right" }: CreateMapOptions): MapLibreMap {
  const map = new maplibregl.Map({
    container,
    style: MAP_STYLE_URL,
    center,
    zoom,
    attributionControl: { compact: true },
  });
  if (navigation) map.addControl(new maplibregl.NavigationControl({ showCompass: false }), navigation);
  map.on("style.load", () => preferItalianLabels(map));
  return map;
}

export type PopupLine = { text: string; tone?: "title" | "muted" | "danger" };

/** Fumetto composto solo da testo (nessun HTML interpretato). */
export function textPopup(lines: PopupLine[], options: { offset?: number; maxWidth?: string } = {}) {
  const root = document.createElement("div");
  root.style.font = "13px ui-sans-serif,system-ui,sans-serif";
  root.style.color = "#0f172a";
  lines.forEach((line, index) => {
    const row = document.createElement("div");
    row.textContent = line.text;
    if (index > 0) row.style.marginTop = "3px";
    if (line.tone === "title") { row.style.fontWeight = "700"; row.style.fontSize = "14px"; }
    if (line.tone === "muted") { row.style.color = "#64748b"; row.style.fontSize = "12px"; }
    if (line.tone === "danger") { row.style.color = "#dc2626"; row.style.fontSize = "12px"; row.style.fontWeight = "600"; }
    root.appendChild(row);
  });
  return new maplibregl.Popup({ offset: options.offset ?? 14, closeButton: false, maxWidth: options.maxWidth ?? "280px" }).setDOMContent(root);
}

/** Pallino colorato come segnaposto (sostituisce i circleMarker di Leaflet). */
export function dotElement(fill: string, stroke: string, size: number) {
  const el = document.createElement("div");
  el.style.width = `${size}px`;
  el.style.height = `${size}px`;
  el.style.borderRadius = "50%";
  el.style.background = fill;
  el.style.border = `2px solid ${stroke}`;
  el.style.boxShadow = "0 1px 4px rgba(15,23,42,.35)";
  el.style.cursor = "pointer";
  return el;
}

/** Inquadra i punti [lng, lat]; se non ce ne sono resta sul centro. */
export function fitToPoints(map: MapLibreMap, points: Array<[number, number]>, options: { maxZoom?: number; padding?: number; animate?: boolean } = {}) {
  if (points.length === 0) return;
  if (points.length === 1) {
    map.jumpTo({ center: points[0], zoom: Math.min(options.maxZoom ?? 14, 15) });
    return;
  }
  const bounds = new maplibregl.LngLatBounds(points[0], points[0]);
  for (const point of points) bounds.extend(point);
  map.fitBounds(bounds, { padding: options.padding ?? 48, maxZoom: options.maxZoom ?? 14, animate: options.animate ?? false });
}

export { maplibregl };
export type { MapLibreMap };
