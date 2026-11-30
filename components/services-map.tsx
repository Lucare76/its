"use client";

import { useEffect, useRef } from "react";
import type { Hotel, Service, ServiceStatus } from "@/lib/types";
import { createMap, dotElement, fitToPoints, maplibregl, textPopup, type MapLibreMap } from "@/lib/map/maplibre";

interface ServicesMapProps {
  hotels: Hotel[];
  services: Service[];
  selectedServiceId?: string | null;
  onSelectService?: (serviceId: string) => void;
}

function serviceStatusColor(status: ServiceStatus) {
  if (status === "new") return { stroke: "#b45309", fill: "#f59e0b" };
  if (status === "assigned") return { stroke: "#1d4ed8", fill: "#3b82f6" };
  if (status === "partito") return { stroke: "#0f766e", fill: "#14b8a6" };
  if (status === "arrivato") return { stroke: "#4f46e5", fill: "#6366f1" };
  if (status === "completato") return { stroke: "#166534", fill: "#22c55e" };
  return { stroke: "#b91c1c", fill: "#ef4444" };
}

export function ServicesMap({ hotels, services, selectedServiceId, onSelectService }: ServicesMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = createMap({ container: containerRef.current });
    mapRef.current = map;
    return () => {
      markersRef.current.forEach((marker) => marker.remove());
      markersRef.current = [];
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    markersRef.current.forEach((marker) => marker.remove());
    markersRef.current = [];
    const points: Array<[number, number]> = [];

    for (const hotel of hotels) {
      if (hotel.lat == null || hotel.lng == null) continue;
      const marker = new maplibregl.Marker({ element: dotElement("#ffffff", "#0f172a", 14) })
        .setLngLat([hotel.lng, hotel.lat])
        .setPopup(textPopup([{ text: hotel.name, tone: "title" }, { text: hotel.zone, tone: "muted" }]))
        .addTo(map);
      markersRef.current.push(marker);
      points.push([hotel.lng, hotel.lat]);
    }

    for (const service of services) {
      const hotel = hotels.find((item) => item.id === service.hotel_id);
      if (!hotel || hotel.lat == null || hotel.lng == null) continue;
      const colors = serviceStatusColor(service.status);
      const selected = selectedServiceId === service.id;
      const element = dotElement(colors.fill, colors.stroke, selected ? 20 : 16);
      element.style.opacity = selected ? "0.95" : "0.75";
      element.addEventListener("click", () => onSelectService?.(service.id));
      const marker = new maplibregl.Marker({ element })
        .setLngLat([hotel.lng, hotel.lat])
        .setPopup(textPopup([{ text: service.customer_name, tone: "title" }, { text: service.vessel }, { text: service.status, tone: "muted" }]))
        .addTo(map);
      markersRef.current.push(marker);
      points.push([hotel.lng, hotel.lat]);
    }

    fitToPoints(map, points, { maxZoom: 14 });
  }, [hotels, onSelectService, selectedServiceId, services]);

  return (
    <div className="card h-[560px] overflow-hidden">
      <div ref={containerRef} style={{ height: "100%", width: "100%" }} />
    </div>
  );
}
