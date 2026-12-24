import { randomBytes } from "node:crypto";

// Never configured in the browser or shared between processes.
export const fixtureKey = randomBytes(32).toString("hex");
