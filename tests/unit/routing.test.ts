import { describe, expect, it } from "vitest";
import { addCompatibleStops, remainingEta, distanceKm, etaSeconds, routeDistance, type Stop } from "../../src/modules/dispatch/routing";

describe("dispatch route estimates", () => {
  it("includes preceding stops only up to the selected drop", () => {
    const start = {lat:0,lng:0};
    const stops: Stop[] = [
      {lat:0.01,lng:0,type:"DROPOFF",order_id:"a"},
      {lat:0,lng:0,type:"DROPOFF",order_id:"b"}
    ];
    expect(remainingEta(start,"b",stops,0)).toBe(etaSeconds(routeDistance(start,stops)));
    expect(remainingEta(start,"a",stops,0)).toBeLessThan(remainingEta(start,"b",stops,0));
  });

  it("returns zero distance for the same coordinates and zero ETA", () => {
    const point = { lat: 28.6, lng: 77.2 };
    expect(distanceKm(point, point)).toBe(0);
    expect(etaSeconds(0)).toBe(0);
  });

  it("produces finite distance and positive ETA for a nonzero route", () => {
    const from = { lat: 28.6, lng: 77.2 };
    const to = { lat: 28.61, lng: 77.21 };
    expect(distanceKm(from, to)).toBeGreaterThan(0);
    expect(etaSeconds(routeDistance(from, [{ ...to, order_id: "a", type: "DROPOFF" }]))).toBeGreaterThan(0);
  });

  it("adds a nearby second delivery without reversing existing stop order", () => {
    const start = { lat: 28.6, lng: 77.2 };
    const existing: Stop[] = [
      { order_id: "first", type: "PICKUP", lat: 28.601, lng: 77.201 },
      { order_id: "first", type: "DROPOFF", lat: 28.602, lng: 77.202 }
    ];
    const batch = addCompatibleStops(
      start,
      existing,
      { order_id: "second", type: "PICKUP", lat: 28.6012, lng: 77.2012 },
      { order_id: "second", type: "DROPOFF", lat: 28.6022, lng: 77.2022 }
    );
    expect(batch).not.toBeNull();
    expect(batch!.findIndex((stop) => stop.order_id === "first" && stop.type === "PICKUP"))
      .toBeLessThan(batch!.findIndex((stop) => stop.order_id === "first" && stop.type === "DROPOFF"));
    expect(batch!.findIndex((stop) => stop.order_id === "second" && stop.type === "PICKUP"))
      .toBeLessThan(batch!.findIndex((stop) => stop.order_id === "second" && stop.type === "DROPOFF"));
  });

  it("rejects a batch that causes excessive detour or a third active order", () => {
    const start = { lat: 28.6, lng: 77.2 };
    const existing: Stop[] = [
      { order_id: "first", type: "PICKUP", lat: 28.601, lng: 77.201 },
      { order_id: "first", type: "DROPOFF", lat: 28.602, lng: 77.202 },
      { order_id: "second", type: "PICKUP", lat: 28.603, lng: 77.203 },
      { order_id: "second", type: "DROPOFF", lat: 28.604, lng: 77.204 }
    ];
    expect(addCompatibleStops(
      start,
      existing,
      { order_id: "third", type: "PICKUP", lat: 28.605, lng: 77.205 },
      { order_id: "third", type: "DROPOFF", lat: 28.606, lng: 77.206 }
    )).toBeNull();
  });
});
