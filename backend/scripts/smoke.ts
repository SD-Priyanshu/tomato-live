import "../src/config/load-env";
async function main(): Promise<void> {
  const baseUrl = process.env.BASE_URL ?? "http://localhost:3000";
  for (const path of ["/health/live", "/openapi.json", "/docs", "/docs/", "/health/ready"]) {
    const response = await fetch(new URL(path, baseUrl));
    if (!response.ok) throw new Error(`Smoke check ${path} failed with ${response.status}`);
    console.info(`${path}: ${response.status}`);
  }
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
