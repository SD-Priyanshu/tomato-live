import { expect, it } from "vitest";
import { openapi } from "../../src/openapi";

type Schema = {
  type: string;
  required?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
};
type Content = { content: Record<string, { schema: Schema }> };
type Operation = {
  security?: unknown[];
  parameters?: { name: string; required: boolean }[];
  requestBody?: Content & { required: boolean };
  responses: Record<string, Content>;
};

function checkFields(schema: Schema, fields: string) {
  for (const field of fields.split(" ")) {
    let current = schema;
    for (const key of field.split(".")) {
      if (current.type === "array") current = current.items!;
      expect(current.properties, field).toHaveProperty(key);
      expect(current.required, field).toContain(key);
      current = current.properties![key]!;
      expect(current.type).toBeDefined();
    }
  }
}

it.each([
  ["post", "eval/actors", "riders restaurants customers near.lat near.lng rider_capacity",
    "riders.id riders.token riders.capacity restaurants.id restaurants.token customers.id customers.token"],
  ["post", "orders", "restaurant_id items.menu_item_id items.quantity delivery_location.lat delivery_location.lng", "id status total"],
  ["get", "orders/{id}", "", "id status total version payment_status"],
  ["post", "orders/{id}/status", "status", "id status total"],
  ["post", "riders/{id}/location", "lat lng", "received server_time"],
  ["get", "riders/{id}/offers", "", "offers.offer_id offers.order_id"],
  ["post", "riders/{id}/offers/{offerId}/accept", "", "order_id rider_id status"],
  ["post", "payments/webhook", "id type data.order_id data.amount", "received result"],
  ["post", "support/ask", "question", "order_id answer status eta_seconds delay_reason as_of mode"],
  ["get", "ops/delays", "", "counts sample_size generated_at"]
])("describes %s /api/%s", (method, path, input, output) => {
  const paths: Record<string, Record<string, Operation>> = JSON.parse(JSON.stringify(openapi.paths));
  const op = paths["/api/" + path]![method]!;
  if (input) {
    expect(op.requestBody?.required).toBe(true);
    checkFields(op.requestBody!.content["application/json"]!.schema, input);
  } else expect(op.requestBody).toBeUndefined();
  const code = method === "post" && ["orders", "eval/actors"].includes(path) ? 201 : 200;
  checkFields(op.responses[code]!.content["application/json"]!.schema, output);
  const publicRoute = ["eval/actors", "payments/webhook"].includes(path);
  if (!publicRoute) expect(op.security).toEqual([{ bearerAuth: [] }]);
  else expect(op.security).toBeUndefined();
  const header = path === "orders" ? "Idempotency-Key" : path === "payments/webhook" ? "X-Signature" : null;
  if (header) expect(op.parameters).toContainEqual(expect.objectContaining({ name: header, required: true }));
  const error = op.responses[path === "ops/delays" ? 403 : 400]!;
  expect(error.content["application/json"]!.schema).toEqual({ $ref: "#/components/schemas/Error" });
});

it("documents authenticated SSE replay and snapshot payloads", () => {
  const stream = openapi.paths["/api/orders/{id}/track"].get;
  expect(stream.parameters[0]?.name).toBe("Last-Event-ID");
  expect(stream.security).toEqual([{ bearerAuth: [] }]);
  expect(stream.responses[200].content["text/event-stream"].example).toContain("event: snapshot");
  checkFields(JSON.parse(JSON.stringify(openapi.components.schemas.Snapshot)),
    "order_id status rider_id version location.lat location.lng eta_seconds eta_is_estimate updated_at location_stale");
});
