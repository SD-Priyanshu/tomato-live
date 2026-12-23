import "./load-env";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(32),
  JWT_ISSUER: z.string().default("tomato-live"),
  JWT_AUDIENCE: z.string().default("tomato-api"),
  PAYMENT_WEBHOOK_SECRET: z.string().min(1),
  WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().positive().default(300),
  ENABLE_EVAL_HOOKS: z.string().default("false").transform((v) => v === "true"),
  OFFER_TTL_SECONDS: z.coerce.number().int().positive().default(30),
  RIDER_OFFLINE_SECONDS: z.coerce.number().int().positive().default(60),
  DISPATCH_RADIUS_KM: z.coerce.number().positive().default(3),
  DISPATCH_MAX_RADIUS_KM: z.coerce.number().positive().default(10),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(10),
  ENABLE_BATCHING: z.string().default("true").transform((v) => v === "true"),
  ENABLE_SURGE: z.string().default("true").transform((v) => v === "true"),
  ENABLE_RATE_LIMIT: z.string().default("true").transform((v) => v === "true"),
  ENABLE_EXTERNAL_LLM: z.string().default("false").transform((v) => v === "true"),
  LLM_API_KEY: z.string().trim().optional(),
  LLM_MODEL: z.string().trim().optional(),
  LLM_BASE_URL: z.string().url().default("https://api.openai.com/v1"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  CORS_ORIGIN: z.string().default("*")
});

export const env = schema.parse(process.env);
if (env.NODE_ENV === "production" && env.JWT_SECRET.includes("replace-with")) {
  throw new Error("JWT_SECRET must be replaced in production");
}
