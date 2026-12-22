import { Queue } from "bullmq";
import Redis from "ioredis";
import { env } from "../../config/env";

export const queueConnection = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
  enableReadyCheck: false
});
export const dispatchQueue = new Queue("tomato-dispatch", { connection: queueConnection });
export const expiryQueue = new Queue("tomato-offer-expiry", { connection: queueConnection });
