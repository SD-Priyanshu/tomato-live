import Redis from "ioredis";
import { env } from "../../config/env";

export const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
  lazyConnect: false
});

// Redis GEOADD and GEOSEARCH use Web Mercator coordinates.
export const maxGeoLatitude = 85.05112878;
export const geoKey = "tomato:{riders}:geo";
export const seenKey = "tomato:{riders}:seen";
export const metadataKey = "tomato:{riders}:metadata";
