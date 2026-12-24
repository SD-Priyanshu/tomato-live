import { app } from "./app";
import { env } from "./config/env";
import { prisma } from "./infra/db/prisma";
import { redis } from "./infra/redis/client";
import { queueConnection, dispatchQueue, expiryQueue } from "./infra/queue/queues";
import { closeTrackingStreams } from "./modules/tracking/router";

const server = app.listen(env.PORT, "0.0.0.0", () => {
  console.info(`Tomato Live API listening on ${env.PORT}`);
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info(`Received ${signal}; shutting down API`);
  const timeout = setTimeout(() => process.exit(1), 15_000);
  timeout.unref();
  closeTrackingStreams();
  server.close(async () => {
    await Promise.allSettled([
      prisma.$disconnect(), redis.quit(), queueConnection.quit(),
      dispatchQueue.close(), expiryQueue.close()
    ]);
    clearTimeout(timeout);
    process.exit(0);
  });
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
