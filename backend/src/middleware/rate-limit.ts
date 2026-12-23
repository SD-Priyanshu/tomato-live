import type { NextFunction, Request, Response } from "express";
import { AppError } from "../errors/app-error";
import { redis } from "../infra/redis/client";
import { env } from "../config/env";

export const RATE_LIMITS_PER_MINUTE = {
  login: 10,
  orderCreation: 120,
  support: 20,
  riderLocation: 60
} as const;

const bucketScript = `
local now = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local refill = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local state = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens = tonumber(state[1]) or capacity
local at = tonumber(state[2]) or now
tokens = math.min(capacity, tokens + math.max(0, now-at) * refill)
local allowed = 0
if tokens >= cost then tokens = tokens-cost; allowed = 1 end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'at', now)
redis.call('EXPIRE', KEYS[1], math.ceil(capacity/refill)+60)
return {allowed, math.ceil((cost-tokens)/refill)}
`;

export function rateLimit(limit: number, windowSeconds: number, category: string) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!env.ENABLE_RATE_LIMIT) {
      next();
      return;
    }
    try {
      const identity = req.actor?.id ?? req.ip;
      const result = await redis.eval(
        bucketScript, 1, `tomato:ratelimit:${category}:${identity}`,
        Date.now() / 1000, limit, limit / windowSeconds, 1
      ) as [number, number];
      if (Number(result[0]) === 0) {
        res.setHeader("Retry-After", String(Math.max(1, result[1])));
        next(new AppError(429, "RATE_LIMITED", "Too many requests"));
      } else next();
    } catch (error) {
      req.log?.error({ err: error }, "Rate-limit service unavailable");
      next(new AppError(503, "DEPENDENCY_UNAVAILABLE", "Rate-limit service is unavailable"));
    }
  };
}
