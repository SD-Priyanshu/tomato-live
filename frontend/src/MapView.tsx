import { useEffect } from "react";
import { CircleMarker, MapContainer, Popup, TileLayer, useMap, useMapEvents } from "react-leaflet";
import type { Point } from "./types";

export interface MapPin {
  id: string;
  label: string;
  point: Point;
  color?: string;
}

interface MapViewProps {
  center: Point;
  pins?: MapPin[];
  onSelect?: (point: Point) => void;
  zoom?: number;
  className?: string;
}

function MapCenter({ center, zoom }: { center: Point; zoom: number }) {
  const map = useMap();
  useEffect(() => {
    map.setView([center.lat, center.lng], zoom, { animate: true });
  }, [center.lat, center.lng, map, zoom]);
  return null;
}

function MapPicker({ onSelect }: { onSelect?: (point: Point) => void }) {
  useMapEvents({
    click(event) {
      onSelect?.({ lat: Number(event.latlng.lat.toFixed(6)), lng: Number(event.latlng.lng.toFixed(6)) });
    }
  });
  return null;
}

export function MapView({ center, pins = [], onSelect, zoom = 13, className = "" }: MapViewProps) {
  return (
    <div className={`map-shell ${onSelect ? "map-pickable" : ""} ${className}`}>
      <MapContainer center={[center.lat, center.lng]} zoom={zoom} scrollWheelZoom className="map-canvas">
        <MapCenter center={center} zoom={zoom} />
        <MapPicker onSelect={onSelect} />
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        {pins.map((pin) => (
          <CircleMarker
            key={pin.id}
            center={[pin.point.lat, pin.point.lng]}
            radius={8}
            pathOptions={{ color: pin.color ?? "#e64a32", fillColor: pin.color ?? "#e64a32", fillOpacity: 0.9, weight: 3 }}
          >
            <Popup>{pin.label}</Popup>
          </CircleMarker>
        ))}
      </MapContainer>
    </div>
  );
}
