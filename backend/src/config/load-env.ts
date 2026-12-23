import { basename, resolve } from "node:path";
import { config } from "dotenv";

// Source runs under backend/src and compiled JavaScript under backend/dist/src.
const base = resolve(__dirname, "../..");
const backend = basename(base) === "dist" ? resolve(base, "..") : base;
const path = resolve(backend, "../.env");
if (/^worker\.(ts|js)$/.test(basename(process.argv[1] ?? ""))) {
  // Keep provider settings out of local worker processes as well as Compose.
  const settings: Record<string, string> = {};
  config({ path, processEnv: settings });
  for (const [key, value] of Object.entries(settings)) {
    if (!key.includes("LLM")) process.env[key] ??= value;
  }
  for (const key of Object.keys(process.env)) {
    if (key.includes("LLM")) delete process.env[key];
  }
} else {
  config({ path });
}
