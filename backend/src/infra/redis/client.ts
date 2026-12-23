import Redis from "ioredis";
import { env } from "../../config/env";

export const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
  lazyConnect: false
});

export const geoKey = "tomato:{riders}:geo";
export const seenKey = "tomato:{riders}:seen";
export const metadataKey = "tomato:{riders}:metadata";
