import "../src/config/load-env";
import { runSimulation } from "./simulation";

const controller = new AbortController();
process.on("SIGINT", () => controller.abort());
process.on("SIGTERM", () => controller.abort());
const targetOrders = process.argv.includes("--evaluation") ? 300 : Number(process.env.ORDERS ?? 200);
const allMoving = process.argv.includes("--all-moving");
void runSimulation({
  baseUrl: (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, ""),
  allMoving,
  seed: Number(process.env.SEED ?? 20261221),
  riders: Number(process.env.RIDERS ?? 100),
  orders: targetOrders,
  restaurants: 5,
  customers: 20,
  capacity: 2,
  duration: Number(process.env.DURATION_SECONDS ?? 120),
  speed: Number(process.env.SPEED ?? 1),
  center: { lat: Number(process.env.SIM_LAT ?? 28.6139), lng: 77.209 },
  signal: controller.signal,
})
  .then((report) => {
    const { invariants } = report;
    console.info(JSON.stringify(report, null, 2));
    console.info(
      "Summary: created=" +
        report.created +
        ", delivered=" +
        report.delivered +
        ", pending=" +
        report.pending +
        ", errors=" +
        report.errors,
    );
    if (
      report.errors ||
      report.ready !== targetOrders ||
      (allMoving && report.delivered !== targetOrders) ||
      ("duplicate_assignments" in invariants &&
        (invariants.duplicate_assignments || invariants.capacity_violations || invariants.counter_mismatches))
    )
      process.exitCode = 1;
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
