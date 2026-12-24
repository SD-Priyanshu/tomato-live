import { Fragment, useEffect, useState } from "react";
import { CircleMarker, MapContainer, Polyline, Tooltip, useMap } from "react-leaflet";
import { StreetTiles } from "./StreetTiles";
import type { Point } from "./types";
import { api, ApiError, apiUrl } from "./api";
import "./control.css";

const defaults = {
  riders: 6,
  restaurants: 2,
  customers: 4,
  orders: 12,
  capacity: 2,
  duration: 24,
  rate: 0.5,
  lat: 28.6139,
  lng: 77.209,
  offline: 0,
  ignore: 0,
};
type Config = typeof defaults;
type Latency = { p50: number | null; p95: number | null; p99: number | null };
type Metrics = Record<string, number> & { dispatch: Latency; api: Latency };
type Summary = {
  id: string;
  started: number;
  ended: number;
  state: string;
  scenario: string;
  config: Config;
  metrics?: Metrics;
};
type Stop = Point & { order_id: string; type: string };
type Rider = {
  id: string;
  point: Point | null;
  online: boolean;
  state: string;
  capacity: number;
  limit: number;
  active: number;
  reserved: number;
  route: Stop[];
  heartbeat: number | null;
  activeOrders: string[];
};
type Order = {
  id: string;
  restaurantId: string;
  customerId: string;
  deliveryLat: number;
  deliveryLng: number;
  status: string;
  paymentStatus: string;
  assignedRiderId: string | null;
  route: Stop[];
  total: number;
  eta: number | null;
  events: { eventType: string; createdAt: string; version: number }[];
  assignment: { id: string; assignedAt: string; releasedAt: string | null } | null;
  offers: { id: string; state: string; riderId: string; createdAt: string; expiresAt: string }[];
  dispatchAttempts: { outcome: string; attemptedAt: string; riderId: string | null }[];
};
type Run = Summary & {
  fleet?: Rider[];
  orders?: Order[];
  shops?: (Point & { name: string; id: string })[];
  feed: { at: number; kind: string; message: string }[];
  streams: number;
  evidence: string;
  decision?: Record<string, number | string>;
};
type Reply = {
  tools?: string[];
  answer: string;
  mode: string;
  status: string;
  eta_seconds: number | null;
  delay_reason: string;
  as_of: string;
};
const colors: Record<string, string> = {
  available: "#06966b",
  reserved: "#ee990c",
  assigned: "#2563eb",
  full: "#8b5cf6",
  offline: "#8795a7",
};
function Zoom({ center }: { center: Config }) {
  const map = useMap();
  useEffect(() => {
    map.setView([center.lat, center.lng], 13);
  }, [map, center.lat, center.lng]);
  return null;
}
function FleetMap({
  run,
  config,
  choose,
}: {
  run?: Run;
  config: Config;
  choose: (kind: string, id: string) => void;
}) {
  const c = run?.config ?? config;
  return (
    <div className="cc-map">
      <MapContainer center={[c.lat, c.lng]} zoom={13} maxZoom={19} scrollWheelZoom={false} className="cc-city">
        <StreetTiles />
        <Zoom center={c} />
        {run?.shops?.map((s, i) => (
          <CircleMarker
            key={s.id}
            center={s}
            radius={9}
            pathOptions={{ color: "white", weight: 2, fillColor: "#e34233", fillOpacity: 1 }}
          >
            <Tooltip>Restaurant #{i + 1}</Tooltip>
          </CircleMarker>
        ))}
        {run?.orders?.map((o, i) => (
          <CircleMarker
            key={o.id}
            center={[o.deliveryLat, o.deliveryLng]}
            radius={4}
            pathOptions={{
              color: "#153452",
              weight: 1.5,
              fillColor: "white",
              fillOpacity: 0.9,
              opacity: o.status === "DELIVERED" ? 0.45 : 1,
            }}
            eventHandlers={{ click: () => choose("Orders", o.id) }}
          >
            <Tooltip>
              Order #{i + 1} / {human(o.status)}
            </Tooltip>
          </CircleMarker>
        ))}
        {run?.fleet
          ?.filter((r) => r.point)
          .map((r) => (
            <Fragment key={r.id}>
              {r.route.length > 0 && (
                <Polyline
                  positions={[r.point!, ...r.route]}
                  pathOptions={{ color: colors[r.state], weight: 3, dashArray: "7 5" }}
                />
              )}
              {r.route.map((stop, i) => (
                <CircleMarker
                  key={i}
                  radius={7}
                  center={stop}
                  pathOptions={{ color: "#233552", weight: 1, fillColor: "#fff", fillOpacity: 1 }}
                >
                  <Tooltip permanent direction="top">
                    {i + 1} {human(stop.type)}
                  </Tooltip>
                </CircleMarker>
              ))}
              <CircleMarker
                center={r.point!}
                radius={7}
                pathOptions={{ color: "white", weight: 2, fillColor: colors[r.state], fillOpacity: 1 }}
              >
                <Tooltip>
                  Rider #{run.fleet!.indexOf(r) + 1} / {r.state}
                </Tooltip>
              </CircleMarker>
            </Fragment>
          ))}
      </MapContainer>
      <div className="cc-key">
        {Object.entries({ ...colors, restaurant: "#e34233", destination: "#153452" }).map(
          ([label, color]) => (
            <span key={label}>
              <i style={{ background: color }} />
              {label}
            </span>
          ),
        )}
      </div>
    </div>
  );
}
const pages = ["Simulation", "Test Scenarios", "AI Support"];
const base = "/api/control/demo";
const remote = !!import.meta.env.VITE_API_BASE_URL;
const orderRate = 2;
const fields = [
  ["riders", "Riders", 10],
  ["orders", "Orders", 20],
  ["restaurants", "Restaurants", 4],
  ["customers", "Customers", 10],
  ["capacity", "Rider capacity", 2],
  ["duration", "Duration (seconds)", 90],
] as const;
let session = sessionStorage.getItem("tomato-demo") || "";
function request<T>(path: string, body?: unknown) {
  return api<T>(base + path, undefined, {
    headers: { "X-Tomato-Demo": "1", ...(remote && session ? { "X-Demo-Session": session } : {}) },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
}
const human = (s: string) => s.replaceAll("_", " ").toLowerCase();
const stateLabels: Record<string, string> = {
  RUNNING: "Running",
  STOPPING: "Stopping",
  STOPPED: "Stopped",
  PASS: "Passed",
  FAIL: "Failed",
  INCOMPLETE: "Incomplete",
  COMPLETE: "Complete",
};
const titles: Record<string, string> = {
  race: "Concurrent assignment",
  idempotency: "Duplicate order creation",
  full: "Rider capacity",
  replay: "Duplicate payments",
  tracking: "Live tracking (SSE)",
  batch: "Route batching",
  surge: "Surge assignment",
  limit: "Rate limiting",
  empty: "No available riders",
  offline: "Offline riders",
  invalid: "Out-of-order updates",
};
function plain(s: string) {
  return s
    .split("{")[0]
    .replace("Nearest rider received first persisted offer", "The nearest rider received the first offer.")
    .replace("Eight requests produced one stored ID", "Eight requests created just one order.")
    .replace("Expired offer returned 409", "The backend rejected the late acceptance.")
    .replace(
      "Skipped transition returned 409 and PLACED persisted",
      "The backend rejected the jump and left the order as placed.",
    )
    .replace(
      "Invalid signature returned 401 without payment",
      "The invalid signature was rejected. The order remains unpaid.",
    )
    .replace("One payment and one transition persisted", "The payment was recorded once.")
    .replace(
      "throttled, replica recovered",
      "location updates were limited. The second server accepted a new update after waiting.",
    )
    .replace("Initial position acknowledged", "The rider sent a location update.")
    .replace("Redispatch found the reconnected rider", "The rider received an offer after reconnecting.")
    .replace(/Selected free alternative:.*/, "The other rider received the offer.")
    .replace(/Persisted ordered batch:.*/, "Both pickups came before their corresponding deliveries.")
    .replace(
      "READY retained without assignment or offer",
      "The order stayed ready with no assignment or offer",
    )
    .replace(/\b[0-9a-f-]{36}\b/gi, "this order");
}
function Activity({ run, selected }: { run: Run; selected: string }) {
  const events: { at: number; text: string }[] = [];
  const rider = (id: string) => "Rider #" + ((run.fleet?.findIndex((r) => r.id === id) ?? -1) + 1);
  run.orders?.forEach((o, i) => {
    if (selected && o.id !== selected) return;
    const name = "Order #" + (i + 1);
    const messages: Record<string, string> = {
      ORDER_PLACED: name + " placed successfully.",
      PAYMENT_PAID: "Payment confirmed for " + name + ".",
      STATUS_ACCEPTED: "Restaurant accepted " + name + ".",
      STATUS_PREPARING: "Restaurant started preparing " + name + ".",
      STATUS_READY: "Restaurant marked " + name + " ready.",
      STATUS_PICKED_UP: (o.assignedRiderId ? rider(o.assignedRiderId) : "Rider") + " picked up " + name + ".",
      STATUS_DELIVERED: name + " delivered successfully.",
      STATUS_CANCELLED: name + " cancelled.",
    };
    for (const e of o.events)
      if (messages[e.eventType]) events.push({ at: Date.parse(e.createdAt), text: messages[e.eventType] });
    for (const [j, f] of o.offers.entries()) {
      events.push({
        at: Date.parse(f.createdAt),
        text: name + (j ? " offered again to " : " offered to ") + rider(f.riderId) + ".",
      });
      if (f.state === "EXPIRED")
        events.push({
          at: Date.parse(f.expiresAt),
          text:
            name +
            " offer expired after " +
            Math.round((Date.parse(f.expiresAt) - Date.parse(f.createdAt)) / 1000) +
            " seconds.",
        });
    }
    if (o.assignment && o.assignedRiderId)
      events.push({
        at: Date.parse(o.assignment.assignedAt),
        text: rider(o.assignedRiderId) + " accepted " + name + ".",
      });
  });
  return (
    <ol>
      {events
        .sort((a, b) => b.at - a.at)
        .slice(0, 80)
        .map((e, i) => (
          <li key={i}>
            <time>{new Date(e.at).toLocaleTimeString("en-GB")}</time>
            {e.text}
          </li>
        ))}
    </ol>
  );
}
function Technical({ run }: { run: Run }) {
  return (
    <details>
      <summary>Technical Details</summary>
      <pre>
        {run.feed.map((e) => new Date(e.at).toLocaleTimeString() + " " + e.kind + " " + e.message).join("\n")}
      </pre>
    </details>
  );
}
type Overview = {
  scenarios: [string, string, string, string][];
  history: (Summary & { evidence: Run["feed"] })[];
  active: string | null;
  busy: boolean;
};
export function Control() {
  const [page, show] = useState(pages[0]),
    [config, set] = useState(defaults),
    [overview, update] = useState<Overview>(),
    [run, report] = useState<Run>(),
    [test, inspect] = useState<Run>(),
    [selected, select] = useState(""),
    [question, ask] = useState("Where is my order and when will it arrive?"),
    [reply, answer] = useState<Reply>(),
    [connection, setConnection] = useState(remote ? "Connecting to Tomato Live. A sleeping server can take a minute to start." : ""),
    [error, warn] = useState(""),
    [pending, wait] = useState(false),
    [revision, refresh] = useState(0);
  useEffect(() => {
    let done = false,
      timer: number,
      connected = false;
    let cachedSim: Run | undefined, cachedTest: Run | undefined;
    let idleSince = Date.now();
    function wake() {
      idleSince = Date.now();
    }
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    async function poll() {
      if (remote && (document.hidden || Date.now() - idleSince > 180000)) {
        timer = window.setTimeout(poll, 3000);
        return;
      }
      try {
        if (!connected) {
          const result = await request<{ session: string } | undefined>("/session", {});
          if (done) return;
          if (result?.session) {
            session = result.session;
            sessionStorage.setItem("tomato-demo", session);
          }
          connected = true;
        }
        if (done) return;
        const data = await request<Overview>("/overview");
        const sim = data.history.find((r) => !r.scenario),
          scenario = data.history.find((r) => r.scenario);
        const read = (item?: Summary, cached?: Run) => {
          if (!item) return undefined;
          if (
            cached &&
            item.id === cached.id &&
            item.state === cached.state &&
            !["RUNNING", "STOPPING"].includes(item.state)
          )
            return cached;
          return request<Run>("/runs/" + item.id);
        };
        const [a, b] = await Promise.all([read(sim, cachedSim), read(scenario, cachedTest)]);
        if (done) return;
        cachedSim = a;
        cachedTest = b;
        setConnection("");
        update(data);
        report(a);
        inspect(b);
      } catch (e) {
        if (!done) {
          if (e instanceof ApiError && e.code === "DEMO_DISABLED") {
            setConnection(e.message);
            return;
          }
          setConnection(remote ? "Server waking up or temporarily unavailable. Retrying shortly." : (e as Error).message);
          connected = false;
        }
      }
      if (!done) timer = window.setTimeout(poll, connected ? 1500 : 10000);
    }
    void poll();
    return () => {
      done = true;
      clearTimeout(timer);
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
    };
  }, [revision]);
  useEffect(() => {
    select("");
    answer(undefined);
  }, [run?.id]);
  const busy = !!connection || pending || !overview || overview.busy;
  const m = run?.metrics,
    orders = run?.orders ?? [],
    current = orders.find((o) => o.id === selected) ?? orders[0];
  async function send(path: string, body: unknown) {
    wait(true);
    warn("");
    try {
      if (path.endsWith("/ask")) answer(await request<Reply>(path, body));
      else {
        await request(path, body);
        refresh((n) => n + 1);
        if (path === "/runs" && page === pages[0]) {
          select("");
          answer(undefined);
        }
      }
    } catch (e) {
      warn((e as Error).message);
    } finally {
      wait(false);
    }
  }
  const stop = (
    <button
      disabled={pending || !overview?.active}
      onClick={() => send("/runs/" + overview?.active + "/stop", {})}
    >
      Stop Simulation
    </button>
  );
  const choose = (id: string) => {
    select(id);
    answer(undefined);
  };
  const picker = (
    <select
      aria-label="Select order"
      disabled={pending}
      value={page === pages[0] ? selected : (current?.id ?? "")}
      onChange={(e) => choose(e.target.value)}
    >
      {page === pages[0] && <option value="">All orders</option>}
      {orders.map((o, i) => (
        <option key={o.id} value={o.id}>
          Order #{i + 1} · {human(o.status)}
          {o.eta != null ? " · ETA " + o.eta + "s" : ""}
        </option>
      ))}
    </select>
  );
  return (
    <div className="demo">
      <header>
        <div>
          <strong className="brand-name">
            <i className="brand-mark">
              <span />
            </i>
            Tomato<span>Live</span>
          </strong>
          <nav>
            {pages.map((p) => (
              <button key={p} aria-current={page === p ? "page" : undefined} onClick={() => show(p)}>
                {p}
              </button>
            ))}
          </nav>
          <a href={apiUrl("/docs")} target="_blank" rel="noreferrer">
            API Documentation ↗
          </a>
        </div>
      </header>
      <main>
        {(connection || error) && <p role="alert">{connection || error}</p>}
        {overview?.busy && !overview.active && (
          <p>Another session is running. Controls will unlock when it finishes.</p>
        )}
        {page === pages[0] ? (
          <>
            <section>
              <h1>Delivery simulation</h1>
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  for (const [key, label, max] of fields) {
                    const value = config[key];
                    if (!Number.isInteger(value) || value < 1 || value > max)
                      return warn(label + " must be a whole number from 1 to " + max + ".");
                  }
                  if (config.orders > orderRate * config.duration)
                    return warn(
                      "Allow at least " + Math.ceil(config.orders / orderRate) + " seconds for these orders.",
                    );
                  void send("/runs", {
                    config: { ...config, rate: Math.max(0.01, config.orders / config.duration) },
                  });
                }}
              >
                <div className="inputs">
                  {fields.map(([key, label, max]) => (
                    <label key={key}>
                      {label} <small id={key + "-range"}>(1–{max})</small>
                      <input
                        aria-label={label}
                        aria-describedby={key + "-range"}
                        required
                        disabled={busy}
                        type="number"
                        step={1}
                        min={1}
                        max={max}
                        value={config[key] || ""}
                        onChange={(e) => set({ ...config, [key]: Number(e.target.value) })}
                      />
                    </label>
                  ))}
                </div>
                <div className="row">
                  <button className="primary" disabled={busy}>
                    Start Simulation
                  </button>
                  <button
                    type="button"
                    disabled={pending || !overview?.active || (!!test && overview.active === test.id)}
                    onClick={() => send("/runs/" + overview?.active + "/stop", {})}
                  >
                    Stop Simulation
                  </button>
                  <small>
                    {overview?.active === test?.id && test
                      ? "A test is running in Test Scenarios."
                      : "Orders arrive over the selected duration. Deliveries may finish later."}
                  </small>
                </div>
              </form>
            </section>
            <section>
              <h2>
                {run?.ended ? "Final results" : "Live results"}{" "}
                <span>{run ? stateLabels[run.state] : "Ready to start"}</span>
              </h2>
              {run && (
                <p>
                  {m?.delivered ?? 0} of {run.config.orders} delivered · {run.config.riders} riders{" "}
                  {run.ended ? "· " + ((run.ended - run.started) / 1000).toFixed(1) + " seconds elapsed" : ""}
                </p>
              )}
              <div className="numbers">
                {[
                  ["Orders created", m?.created],
                  ["Assigned so far", m?.assigned],
                  [
                    "Waiting for rider",
                    run?.orders?.filter(
                      (o) => !o.assignment && !["CANCELLED", "DELIVERED"].includes(o.status),
                    ).length,
                  ],
                  ["Delivered", m?.delivered],
                  [
                    "Dispatch latency (95th percentile)",
                    m?.dispatch.p95 == null ? null : m.dispatch.p95 + " ms",
                  ],
                  ["Online riders", m?.online],
                  ["Offline riders", m?.offline],
                  ["Available slots", m?.available],
                  ["Duplicate assignments", m?.duplicates],
                  ["Capacity violations", m?.violations],
                ].map(([label, v]) => (
                  <div key={label}>
                    {label}
                    <b>{v ?? "—"}</b>
                  </div>
                ))}
              </div>
            </section>
            <div className="split">
              <section>
                <h2>{run?.ended ? "Final locations" : "Live map"}</h2>
                <FleetMap run={run} config={config} choose={(_, id) => choose(id)} />
              </section>
              <section>
                <h2>Order activity</h2>
                {orders.length ? (
                  <>
                    {picker}
                    <div className="etas">
                      {orders.map((o, i) =>
                        !["DELIVERED", "CANCELLED"].includes(o.status) && (!selected || o.id === selected) ? (
                          <p key={o.id}>
                            Order #{i + 1} · {human(o.status)} · ETA {o.eta == null ? "pending" : o.eta + "s"}
                          </p>
                        ) : null,
                      )}
                    </div>
                    {run && <Activity run={run} selected={selected} />}
                  </>
                ) : (
                  <p>Order updates and delivery estimates will appear here.</p>
                )}
              </section>
            </div>
            {run && <Technical run={run} />}
          </>
        ) : page === pages[1] ? (
          <>
            <h1>Test Scenarios</h1>
            {overview?.active === test?.id && test && stop}
            <div className="tests">
              {overview?.scenarios.map(([key, title, problem, expected]) => {
                const result = overview.history.find((r) => r.scenario === key);
                return (
                  <section key={key} data-test={key}>
                    <h2>{titles[key] ?? title}</h2>
                    <p>{problem}</p>
                    <p>
                      <b>Backend check</b> · {expected}
                    </p>
                    <div className="row">
                      <button disabled={busy} onClick={() => send("/runs", { scenario: key })}>
                        Run Test
                      </button>
                      {result && <strong data-state={result.state}>{stateLabels[result.state]}</strong>}
                    </div>
                    {result?.state === "RUNNING" && (
                      <p>
                        {["offline", "return"].includes(key)
                          ? "Waiting for location updates to expire."
                          : ["ignore", "retry", "late"].includes(key)
                            ? "Waiting for the offer deadline."
                            : "Checking the backend response."}
                      </p>
                    )}
                    {result?.evidence.map((e, i) => (
                      <p key={i}>
                        {e.kind === "FAIL" ? "Failed check · " : ""}
                        {e.kind === "ERROR"
                          ? "Could not complete the check. See Technical Details for the latest run."
                          : plain(e.message)}
                      </p>
                    ))}
                    {test?.scenario === key && <Technical run={test} />}
                  </section>
                );
              })}
            </div>
          </>
        ) : (
          <section className="support">
            <h1>AI Support</h1>
            {current ? (
              <>
                <p>Ask about an order from your latest simulation.</p>
                {picker}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void send("/runs/" + run?.id + "/ask", { question, order_id: current.id });
                  }}
                >
                  <label>
                    Your question
                    <input required maxLength={500} value={question} onChange={(e) => ask(e.target.value)} />
                  </label>
                  <button className="primary" disabled={pending || !question.trim()}>
                    Ask about order
                  </button>
                </form>
                {reply && (
                  <aside>
                    <b>
                      {reply.mode === "llm"
                        ? "Live LLM response"
                        : "Deterministic fallback · order records only"}
                    </b>
                    <p>{reply.answer}</p>
                  </aside>
                )}
              </>
            ) : (
              <p>Start a simulation to ask about delivery time, status or delays.</p>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
