export interface Point {
  lat: number;
  lng: number;
}

export interface Stop extends Point {
  order_id: string;
  type: "PICKUP" | "DROPOFF";
}

export function distanceKm(a: Point, b: Point): number {
  const radians = (value: number) => value * Math.PI / 180;
  const dLat = radians(b.lat - a.lat);
  const dLng = radians(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2
    + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

export function routeDistance(start: Point, stops: Stop[]): number {
  let distance = 0;
  let current = start;
  for (const stop of stops) {
    distance += distanceKm(current, stop);
    current = stop;
  }
  return distance;
}

export function addCompatibleStops(start: Point, existing: Stop[], pickup: Stop, dropoff: Stop): Stop[] | null {
  if (!existing.length) return [pickup, dropoff];
  if (new Set(existing.map((stop) => stop.order_id)).size >= 2) return null;
  const baseDistance = routeDistance(start, existing);
  const firstDrop = existing.find((stop) => stop.type === "DROPOFF");
  const firstDropIndex = firstDrop ? existing.indexOf(firstDrop) : -1;
  const originalFirstDropDistance = firstDropIndex >= 0
    ? routeDistance(start, existing.slice(0, firstDropIndex + 1))
    : 0;
  let best: Stop[] | null = null;
  let bestExtra = Number.POSITIVE_INFINITY;
  for (let pickupIndex = 0; pickupIndex <= existing.length; pickupIndex++) {
    for (let dropIndex = pickupIndex + 1; dropIndex <= existing.length + 1; dropIndex++) {
      const candidate = [...existing];
      candidate.splice(pickupIndex, 0, pickup);
      candidate.splice(dropIndex, 0, dropoff);
      const extra = routeDistance(start, candidate) - baseDistance;
      const newFirstDropIndex = firstDrop
        ? candidate.findIndex((stop) => stop.order_id === firstDrop.order_id && stop.type === "DROPOFF")
        : -1;
      const firstCustomerDelay = newFirstDropIndex >= 0
        ? routeDistance(start, candidate.slice(0, newFirstDropIndex + 1)) - originalFirstDropDistance
        : 0;
      if (extra <= 1.5 && firstCustomerDelay <= 1.33 && extra < bestExtra) {
        best = candidate;
        bestExtra = extra;
      }
    }
  }
  return best;
}

export function etaSeconds(distance: number): number {
  return Math.max(0, Math.round(distance * 1.25 / 20 * 3600));
}

export function remainingEta(start: Point, orderId: string, raw: unknown, directKm: number): number {
  const stops = Array.isArray(raw) ? raw as Stop[] : [];
  const end = stops.findIndex(stop => stop.type === "DROPOFF" && stop.order_id === orderId);
  if (end < 0) return etaSeconds(directKm);
  const legs = stops.slice(0, end + 1);
  return etaSeconds(routeDistance(start, legs) + 0.083 * legs.filter(stop => stop.type === "PICKUP").length);
}
