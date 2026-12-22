import { useEffect, useState } from "react";
import { apiUrl } from "./api";
import type { Point, OrderStatus } from "./types";

export interface TrackingSnapshot {
  order_id: string;
  status: OrderStatus;
  rider_id: string | null;
  version: number;
  location: Point | null;
  eta_seconds: number | null;
  eta_is_estimate: boolean;
  updated_at: string;
  location_stale: boolean;
}

function decodeSse(block: string): { event: string; data: string } | null {
  let event = "message";
  const data: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  return data.length ? { event, data: data.join("\n") } : null;
}

export function useOrderTracking(token: string, orderId: string | null) {
  const [snapshot, setSnapshot] = useState<TrackingSnapshot | null>(null);
  const [error, setError] = useState("");
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!orderId) {
      setSnapshot(null);
      setError("");
      setConnected(false);
      return;
    }
    const controller = new AbortController();
    setSnapshot(null);
    setError("");
    setConnected(false);
    void (async () => {
      try {
        const response = await fetch(apiUrl(`/api/orders/${orderId}/track`), {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal
        });
        if (!response.ok) {
          let message = `Tracking request failed (${response.status})`;
          try {
            const body = await response.json() as { error?: { message?: string } };
            if (body.error?.message) message = body.error.message;
          } catch {
            message = response.statusText || message;
          }
          throw new Error(message);
        }
        if (!response.body) throw new Error("The browser could not open the live tracking stream.");
        setConnected(true);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? "";
          for (const block of blocks) {
            const message = decodeSse(block);
            if (!message) continue;
            const data = JSON.parse(message.data) as Partial<TrackingSnapshot> & {
              lat?: number; lng?: number; eta_seconds?: number | null; status?: string;
            };
            if (message.event === "snapshot") {
              setSnapshot(data as TrackingSnapshot);
            } else if (message.event === "rider_location") {
              setSnapshot((previous) => previous ? {
                ...previous,
                location: typeof data.lat === "number" && typeof data.lng === "number"
                  ? { lat: data.lat, lng: data.lng } : previous.location,
                eta_seconds: data.eta_seconds ?? previous.eta_seconds,
                updated_at: data.updated_at ?? previous.updated_at,
                location_stale: false
              } : previous);
            } else if (message.event === "eta") {
              setSnapshot((previous) => previous ? { ...previous, eta_seconds: data.eta_seconds ?? previous.eta_seconds } : previous);
            } else if (message.event === "tracking_stale") {
              setSnapshot((previous) => previous ? { ...previous, location_stale: true, eta_seconds: null, location: null } : previous);
            } else if (message.event === "status" || message.event === "delivered") {
              setSnapshot((previous) => previous ? {
                ...previous,
                version: data.version ?? previous.version,
                eta_seconds: message.event === "delivered" ? 0 : previous.eta_seconds,
                status: data.status ?? (message.event === "delivered" ? "DELIVERED" : previous.status)
              } : previous);
            }
          }
        }
        if (!controller.signal.aborted) setConnected(false);
      } catch (reason) {
        if (!controller.signal.aborted) {
          setConnected(false);
          setError(reason instanceof Error ? reason.message : "Live tracking is unavailable.");
        }
      }
    })();
    return () => controller.abort();
  }, [orderId, token]);

  return { snapshot, error, connected };
}
