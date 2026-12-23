import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight, Check, Clock3, LocateFixed, MapPin, Navigation, PackageCheck,
  Play, Radio, Route, Square, Truck
} from "lucide-react";
import { api, getErrorMessage } from "../api";
import { MapView } from "../MapView";
import type { Offer, Order, OrderStatus, Point, RiderProfile, Session } from "../types";
import {
  EmptyState, formatMoney, formatTime, LoadingState, Notice, PageHeading,
  RefreshButton, StatCard, StatusPill
} from "../components/ui";

const RIDER_MAP_DEFAULT = { lat: 28.6139, lng: 77.209 };
const SIMULATION_STEP_KM = 0.05;
const SIMULATION_WANDER_RADIUS = 0.0002;

function moveToward(current: Point, target: Point, stepKm: number): Point {
  const radians = Math.PI / 180;
  const lat1 = current.lat * radians;
  const lat2 = target.lat * radians;
  const deltaLat = (target.lat - current.lat) * radians;
  const deltaLng = (target.lng - current.lng) * radians;
  const haversine = Math.sin(deltaLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLng / 2) ** 2;
  const distanceKm = 6371 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
  if (distanceKm <= stepKm) return target;
  const fraction = stepKm / distanceKm;
  return {
    lat: current.lat + (target.lat - current.lat) * fraction,
    lng: current.lng + (target.lng - current.lng) * fraction
  };
}

export function RiderDashboard({ session, section }: { session: Session; section: string }) {
  const [profile, setProfile] = useState<RiderProfile | null>(null);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [mapPoint, setMapPoint] = useState<Point | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const simulationPhase = useRef(0);
  const simulationAnchor = useRef<Point | null>(null);
  const simulationInFlight = useRef(false);
  const simulationStepRef = useRef<() => void>(() => undefined);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      const rider = await api<RiderProfile>("/api/riders/me", session.token);
      const [offerResponse, orderResponse] = await Promise.all([
        api<{ offers: Offer[] }>(`/api/riders/${rider.id}/offers`, session.token),
        api<{ orders: Order[] }>("/api/orders", session.token)
      ]);
      setProfile(rider);
      setOffers(offerResponse.offers);
      setOrders(orderResponse.orders);
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, [session.token]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { void refresh(true); }, 5_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const sendPosition = useCallback(async (point: Point): Promise<boolean> => {
    if (!profile) return false;
    const now = Date.now();
    try {
      const response = await api<{ server_time: string }>(`/api/riders/${profile.id}/location`, session.token, {
        method: "POST",
        body: JSON.stringify({ ...point, timestamp: now })
      });
      setProfile((current) => current ? {
        ...current, location: point, online: true, last_seen: response.server_time
      } : current);
      setMapPoint(point);
      return true;
    } catch (reason) {
      setError(getErrorMessage(reason));
      return false;
    }
  }, [profile, session.token]);

  const simulateNextPosition = useCallback(async () => {
    if (simulationInFlight.current) return;
    if (!profile?.location) {
      setError("Select a map pin and send it to the backend before starting movement.");
      setSimulating(false);
      return;
    }
    simulationInFlight.current = true;
    simulationPhase.current += Math.PI / 4;
    const target = profile.route_plan?.stops[0];
    const anchor = simulationAnchor.current ?? profile.location;
    const nextPoint = target
      ? moveToward(profile.location, { lat: target.lat, lng: target.lng }, SIMULATION_STEP_KM)
      : {
        lat: anchor.lat + Math.sin(simulationPhase.current) * SIMULATION_WANDER_RADIUS,
        lng: anchor.lng + Math.cos(simulationPhase.current) * SIMULATION_WANDER_RADIUS
      };
    const sent = await sendPosition(nextPoint);
    simulationInFlight.current = false;
    if (!sent) setSimulating(false);
  }, [profile, sendPosition]);
  simulationStepRef.current = () => { void simulateNextPosition(); };

  useEffect(() => {
    if (!simulating) return;
    const timer = window.setInterval(() => simulationStepRef.current(), 5_000);
    return () => window.clearInterval(timer);
  }, [simulating]);

  const startSimulation = () => {
    if (!profile?.location) {
      setError("Select a map pin and send it to the backend before starting movement.");
      return;
    }
    setError("");
    simulationAnchor.current = profile.location;
    simulationPhase.current = 0;
    setNotice("Simulated movement started. Each five-second position is sent to the backend.");
    setSimulating(true);
  };

  const stopSimulation = () => {
    setSimulating(false);
    setNotice("Simulated movement stopped. Your last backend location remains available until it expires.");
  };

  const pingSelectedPoint = async () => {
    if (!mapPoint) return;
    setBusy(true);
    const sent = await sendPosition(mapPoint);
    if (sent) setNotice("Location ping accepted. You are eligible for live dispatch offers.");
    setBusy(false);
  };

  const acceptOffer = async (offer: Offer) => {
    if (!profile) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/riders/${profile.id}/offers/${offer.offer_id}/accept`, session.token, { method: "POST" });
      setNotice("Offer accepted. The backend reserved the assignment and updated your route plan.");
      await refresh(true);
    } catch (reason) {
      setError(getErrorMessage(reason));
      await refresh(true);
    } finally {
      setBusy(false);
    }
  };

  const advance = async (order: Order, status: OrderStatus) => {
    setBusyOrderId(order.id);
    setError("");
    try {
      await api(`/api/orders/${order.id}/status`, session.token, {
        method: "POST",
        body: JSON.stringify({ status })
      });
      setNotice(status === "DELIVERED" ? "Delivery completed and rider capacity released." : "Pickup confirmed. The customer tracking stream now follows the delivery leg.");
      await refresh(true);
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setBusyOrderId(null);
    }
  };

  const pins = useMemo(() => [
    ...(profile?.location ? [{ id: "rider", label: "Your latest reported position", point: profile.location, color: "#218060" }] : []),
    ...(profile?.route_plan?.stops.map((stop, index) => ({
      id: `${stop.order_id}-${stop.type}-${index}`,
      label: `${stop.type === "PICKUP" ? "Pickup" : "Drop-off"} · ${stop.order_id.slice(0, 8)}`,
      point: { lat: stop.lat, lng: stop.lng },
      color: stop.type === "PICKUP" ? "#e64a32" : "#315f9e"
    })) ?? [])
  ], [profile]);
  const mapCenter = profile?.location ?? pins[0]?.point ?? RIDER_MAP_DEFAULT;
  const openOrders = orders.filter((order) => !["DELIVERED", "CANCELLED"].includes(order.status));

  if (loading && !profile) return <LoadingState label="Connecting to rider dispatch" />;

  return (
    <div className="dashboard-stack">
      {error && <Notice onDismiss={() => setError("")}>{error}</Notice>}
      {notice && <Notice tone="success" onDismiss={() => setNotice("")}>{notice}</Notice>}
      <PageHeading
        eyebrow="RIDER WORKSPACE"
        title={section === "route" ? "Your route, in order." : "Ready when you are."}
        description="Send a real location ping to become dispatch-eligible, review live offers, and manage assigned stops."
        action={<RefreshButton onClick={() => void refresh()} busy={busy} />}
      />
      <div className="stat-grid">
        <StatCard label="Availability" value={profile?.online ? "Online" : "Offline"} detail={profile?.online ? "Recent location received" : "Send a location ping"} icon={Radio} tone={profile?.online ? "green" : "gold"} />
        <StatCard label="Active deliveries" value={profile?.active_count ?? 0} detail={`Capacity ${profile?.capacity ?? 0}`} icon={Truck} />
        <StatCard label="Reserved offers" value={profile?.reserved_count ?? 0} detail="Awaiting your decision" icon={Clock3} tone="gold" />
        <StatCard label="New offers" value={offers.length} detail="Live dispatch queue" icon={PackageCheck} tone="dark" />
      </div>
      <div className="rider-workspace">
        <section className="panel rider-left-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">{section === "route" ? "ACTIVE ASSIGNMENTS" : "LIVE DISPATCH"}</span><h2>{section === "route" ? "Your deliveries" : "Offers for you"}</h2></div>
            <span className={`connection-tag ${profile?.online ? "connection-on" : ""}`}><span />{profile?.online ? "ON THE RADAR" : "LOCATION NEEDED"}</span>
          </div>
          <div className="location-sharing-card">
            <div className="location-sharing-icon"><LocateFixed size={18} /></div>
            <div className="location-sharing-copy"><strong>{simulating ? "Simulated movement is active" : "Set your rider location"}</strong><span>{simulating
              ? `Backend pings every 5 seconds · Last ping ${profile?.last_seen ? formatTime(profile.last_seen) : "pending"}`
              : profile?.last_seen
                ? `Last backend ping ${formatTime(profile.last_seen)}`
                : "Select a map pin and send it before dispatch can offer an order."}</span></div>
            {simulating
              ? <button className="button button-outline button-small" onClick={stopSimulation}><Square size={13} /> Stop movement</button>
              : <button className="button button-primary button-small" onClick={startSimulation} disabled={!profile?.location}><Play size={14} /> Start movement</button>}
          </div>
          {!profile?.online && <div className="manual-ping-note"><MapPin size={14} /> Click the map to pin your current position, then send that pin to the backend.</div>}

          {section !== "route" && (
            <div className="offer-list">
              {offers.length === 0 ? (
                <EmptyState title={profile?.online ? "No offers just yet" : "Go online to receive offers"} body={profile?.online ? "The worker will route eligible ready orders here when dispatch finds a compatible slot." : "A valid recent rider location is required before dispatch can reserve an offer."} />
              ) : offers.map((offer, index) => (
                <article className="offer-card" key={offer.offer_id}>
                  <div className="offer-card-top"><span className="offer-number">OFFER {String(index + 1).padStart(2, "0")}</span><span className="offer-expiry"><Clock3 size={13} /> Time-sensitive</span></div>
                  <strong className="offer-order-id">Order {offer.order_id.slice(0, 8).toUpperCase()}</strong>
                  <p>Ready for pickup · Offer reservation is capacity-checked by the database.</p>
                  <button className="button button-primary offer-accept" disabled={busy || !profile?.online} onClick={() => void acceptOffer(offer)}>
                    {busy ? <span className="spinner spinner-white" /> : <>Accept delivery <ArrowRight size={15} /></>}
                  </button>
                </article>
              ))}
            </div>
          )}

          {(section === "route" || openOrders.length > 0) && (
            <div className="assigned-orders">
              <div className="subsection-title"><span className="eyebrow">ASSIGNED DELIVERIES</span><span className="count-chip">{openOrders.length} active</span></div>
              {openOrders.length === 0 ? <EmptyState title="No active assignments" body="Accepted offers and active deliveries will appear here with their route stops." /> : openOrders.map((order) => (
                <article className="assigned-order" key={order.id}>
                  <div className="assigned-order-head"><div className="assigned-order-icon"><PackageCheck size={16} /></div><div><strong>{order.restaurant.name}</strong><small>Order {order.id.slice(0, 8).toUpperCase()} · {formatMoney(order.total)}</small></div><StatusPill status={order.status} /></div>
                  <div className="assigned-order-items">{order.items.map((item) => `${item.quantity} × ${item.name}`).join(" · ")}</div>
                  <div className="assigned-order-actions">
                    {order.status === "READY" && <button className="button button-outline button-small" disabled={busyOrderId === order.id} onClick={() => void advance(order, "PICKED_UP")}>{busyOrderId === order.id ? <span className="spinner" /> : <><Navigation size={14} /> Confirm pickup</>}</button>}
                    {order.status === "PICKED_UP" && <button className="button button-primary button-small" disabled={busyOrderId === order.id} onClick={() => void advance(order, "DELIVERED")}>{busyOrderId === order.id ? <span className="spinner spinner-white" /> : <><Check size={14} /> Complete delivery</>}</button>}
                    {order.status === "ACCEPTED" && <span className="muted-copy">Restaurant is preparing the order.</span>}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
        <aside className="panel rider-map-panel">
          <div className="panel-heading"><div><span className="eyebrow">LIVE ROUTE PLAN</span><h2>Stops & location</h2></div><Route size={18} className="panel-heading-icon" /></div>
          <MapView center={mapCenter} pins={pins} onSelect={setMapPoint} className="rider-map" />
          <div className="map-coordinate-row">
            <span>{mapPoint ? `${mapPoint.lat.toFixed(5)}, ${mapPoint.lng.toFixed(5)}` : profile?.location ? "Last backend-reported position" : "Click map to set a location"}</span>
            {mapPoint && <button className="button button-primary button-small" disabled={busy} onClick={() => void pingSelectedPoint()}>{busy ? <span className="spinner spinner-white" /> : <>Send location <ArrowRight size={13} /></>}</button>}
          </div>
          {profile?.route_plan?.stops.length ? (
            <div className="route-stop-list">
              {profile.route_plan.stops.map((stop, index) => (
                <div className="route-stop" key={`${stop.order_id}-${stop.type}-${index}`}>
                  <span className={`route-stop-number ${stop.type === "PICKUP" ? "route-stop-pickup" : "route-stop-dropoff"}`}>{String(index + 1).padStart(2, "0")}</span>
                  <span><strong>{stop.type === "PICKUP" ? "Pickup" : "Drop-off"}</strong><small>Order {stop.order_id.slice(0, 8).toUpperCase()} · {stop.lat.toFixed(4)}, {stop.lng.toFixed(4)}</small></span>
                </div>
              ))}
            </div>
          ) : <div className="route-empty"><Route size={16} /> Your accepted orders will create a route plan here.</div>}
          <div className="batching-note"><span className="batching-note-icon"><PackageCheck size={15} /></span><span><strong>Route batching</strong> Compatible stops are ordered by the backend; capacity and detour rules are enforced server-side.</span></div>
        </aside>
      </div>
    </div>
  );
}
