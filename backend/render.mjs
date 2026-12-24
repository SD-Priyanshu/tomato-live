/* global process, setTimeout, console, URL */
import { spawn } from "node:child_process";

const children = new Set();
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => {
    for (const child of children) child.kill("SIGKILL");
  }, 20000).unref();
}
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => stop(0));

function run(name, args, env) {
  const child = spawn(process.execPath, args, { stdio: "inherit", env });
  children.add(child);
  return new Promise(resolve => {
    child.on("error", () => stop(1));
    child.once("close", code => {
      children.delete(child);
      if (!stopping && (name !== "migration" || code !== 0)) {
        console.error(name + " exited unexpectedly");
        stop(1);
      }
      resolve();
    });
  });
}

const { DIRECT_URL, ...runtime } = process.env;
if (!["competition", "portfolio"].includes(runtime.HOSTED_MODE)) throw Error("Set HOSTED_MODE");
// Validate the deployment mode and credentials before touching the database.
await import("./dist/src/config/env.js");
function databaseUrl(value) {
  if (!URL.canParse(value) || !/^postgres(ql)?:\/\//.test(value)) {
    throw Error("Provide a valid Postgres URL for application and migration connections");
  }
  return new URL(value);
}
const db = databaseUrl(runtime.DATABASE_URL);
if (DIRECT_URL) databaseUrl(DIRECT_URL);
await run("migration", ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
  ...runtime, DATABASE_URL: DIRECT_URL || runtime.DATABASE_URL
});
if (!stopping) {
  db.searchParams.set("connection_limit", "4");
  db.searchParams.set("pool_timeout", "10");
  runtime.DATABASE_URL = db.href;
  void run("worker", ["--max-old-space-size=96", "dist/src/worker.js"], runtime);
  void run("api", ["--max-old-space-size=144", "dist/src/server.js"], runtime);
}
