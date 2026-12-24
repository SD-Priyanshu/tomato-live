import { useEffect, useState } from "react";
import { TileLayer, type Coords, type DoneCallback } from "leaflet";
import { useMap } from "react-leaflet";

// Keep the basemap off across dashboard tab changes after a failed tile.
// A page reload starts a fresh attempt using the browser's normal HTTP cache.
let tilesUnavailable = false;

// An <img> can load a valid PNG even when the HTTP status is 403. Check the
// response first, using the normal browser cache and no automatic retries.
class StreetLayer extends TileLayer {
  private requests = new WeakMap<HTMLElement, AbortController>();

  protected override createTile(coords: Coords, done: DoneCallback) {
    const image = document.createElement("img");
    image.alt = "";
    const request = new AbortController();
    this.requests.set(image, request);
    const { signal } = request;
    void fetch(this.getTileUrl(coords), { signal, referrerPolicy: "strict-origin-when-cross-origin" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Street tile unavailable");
        const blob = await response.blob();
        if (signal.aborted) return;
        const url = URL.createObjectURL(blob);
        try {
          image.src = url;
          await image.decode();
          if (!signal.aborted) done(undefined, image);
        } finally {
          URL.revokeObjectURL(url);
        }
      })
      .catch((error) => {
        if (!signal.aborted) done(error, image);
      });
    return image;
  }

  cancel(image: HTMLElement) {
    this.requests.get(image)?.abort();
  }
}

export function StreetTiles() {
  const map = useMap();
  const [failed, setFailed] = useState(tilesUnavailable);
  useEffect(() => {
    if (failed) return;
    const layer = new StreetLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
      updateWhenIdle: true,
    });
    layer.on("tileunload", ({ tile }) => layer.cancel(tile));
    layer.on("tileabort", ({ tile }) => layer.cancel(tile));
    layer.once("tileerror", () => {
      tilesUnavailable = true;
      setFailed(true);
    });
    layer.addTo(map);
    return () => { layer.remove(); };
  }, [map, failed]);
  if (failed) {
    return (
      <div className="map-tile-notice" role="status">
        Street map unavailable. Locations remain visible.
      </div>
    );
  }
  return null;
}
