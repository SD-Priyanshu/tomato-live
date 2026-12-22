import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity, AlertTriangle, ArrowRight, Boxes, CircleCheck, Gauge, MapPin,
  Radio, Route, ShieldCheck, TrendingUp, Users
} from "lucide-react";
import { api, getErrorMessage } from "../api";
import { MapView } from "../MapView";
import { useOrderTracking } from "../tracking";
import type { OpsMetrics, Order, Session } from "../types";
import {
  EmptyState, formatTime, LoadingState, Notice, PageHeading,
  RefreshButton, StatCard, StatusPill
} from "../components/ui";

interface DelayReport {
  counts: Record<string, number>;
  sample_size: number;
  generated_at: string;
}

export function AdminDashboard({ session, section }: { session: Session; section: string }) {
  const [metrics, setMetrics] = useState<OpsMetrics | null>(null);
  const [delays, setDelays] = useState<DelayReport | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const { snapshot, connected } = useOrderTracking(session.token, selectedId);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      const [metricResponse, delayResponse, orderResponse] = await Promise.all([
        api<OpsMetrics>("/api/ops/metrics", session.token),
        api<DelayReport>("/api/ops/delays", session.token),
        api<{ orders: Order[] }>("/api/orders", session.token)
      ]);
      setMetrics(metricResponse);
      setDelays(delayResponse);
      setOrders(orderResponse.orders);
      setSelectedId((current) => current ?? orderResponse.orders.find((order) => !["DELIVERED", "CANCELLED"].includes(order.status))?.id ?? orderResponse.orders[0]?.id ?? null);
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, [session.token]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { void refresh(true); }, 10_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const selectedOrder = orders.find((order) => order.id === selectedId) ?? null;
  const activeOrders = orders.filter((order) => !["DELIVERED", "CANCELLED"].includes(order.status));
  const delayRows = useMemo(() => Object.entries(delays?.counts ?? {}).sort((a, b) => b[1] - a[1]), [delays]);
  const maxDelay = Math.max(1, ...delayRows.map(([, count]) => count));
  const attemptRows = Object.entries(metrics?.dispatch_attempts_by_outcome ?? {}).sort((a, b) => b[1] - a[1]);
  const mapPins = useMemo(() => selectedOrder ? [
    { id: "restaurant", label: selectedOrder.restaurant.name, point: selectedOrder.restaurant.location, color: "#e64a32" },
    { id: "delivery", label: "Customer delivery location", point: selectedOrder.delivery_location, color: "#315f9e" },
    ...(snapshot?.location && !snapshot.location_stale ? [{ id: "rider", label: "Live rider location", point: snapshot.location, color: "#218060" }] : [])
  ] : [], [selectedOrder, snapshot]);
  const mapCenter = snapshot?.location ?? selectedOrder?.restaurant.location ?? { lat: 20, lng: 78 };

  if (loading && !metrics) return <LoadingState label="Connecting to operations telemetry" />;

  return (
    <div className="dashboard-stack">
      {error && <Notice onDismiss={() => setError("")}>{error}</Notice>}
      <PageHeading
        eyebrow={section === "dispatch" ? "DISPATCH INTELLIGENCE" : "OPERATIONS OVERVIEW"}
        title={section === "dispatch" ? "Dispatch, made visible." : "The whole network, at a glance."}
        description="Live aggregates from PostgreSQL, Redis and the worker. Refreshes automatically every 10 seconds."
        action={<RefreshButton onClick={() => void refresh()} busy={loading} />}
      />
      <div className="stat-grid">
        <StatCard label="Total orders" value={metrics?.orders_total ?? 0} detail="Persisted order records" icon={Boxes} />
        <StatCard label="Online riders" value={metrics?.online_riders ?? 0} detail="Fresh Redis location pings" icon={Users} tone="green" />
        <StatCard label="Ready, unassigned" value={metrics?.ready_unassigned_orders ?? 0} detail="Awaiting an eligible rider" icon={Radio} tone="gold" />
        <StatCard label="Active routes" value={metrics?.active_routes ?? 0} detail="Persisted rider route plans" icon={Route} tone="dark" />
      </div>

      <div className="ops-feature-strip">
        <div className="ops-feature-lead"><div className="ops-feature-icon"><Gauge size={19} /></div><div><span className="eyebrow">BACKEND FEATURE FLAGS</span><strong>Current configuration</strong></div></div>
        <FeatureFlag label="Route batching" enabled={metrics?.features.route_batching ?? false} icon={Route} />
        <FeatureFlag label="Surge-aware dispatch" enabled={metrics?.features.surge_aware_dispatch ?? false} icon={TrendingUp} />
        <FeatureFlag label="Redis rate limits" enabled={metrics?.features.rate_limiting ?? false} icon={ShieldCheck} />
        <div className="network-pressure">
          <span>LAST OFFER / LOCAL DEMAND AND FREE SLOTS</span>
          <strong>{metrics?.last_dispatch ? metrics.last_dispatch.demand + " / " + metrics.last_dispatch.free_slots : "Waiting"}</strong>
          <small>{metrics?.last_dispatch && "Distance " + metrics.last_dispatch.distance_km.toFixed(2) + " km, scarcity penalty " + metrics.last_dispatch.penalty_km.toFixed(2) + " km"}</small>
        </div>
      </div>
      <div className="ops-detail-grid">
        <section className="panel ops-panel">
          <div className="panel-heading"><div><span className="eyebrow">ORDER FLOW</span><h2>Orders by status</h2></div><Activity size={18} className="panel-heading-icon" /></div>
          <div className="status-flow">
            {["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"].map((status) => {
              const count = metrics?.orders_by_status[status] ?? 0;
              const total = Math.max(1, metrics?.orders_total ?? 0);
              return (
                <div className="status-flow-row" key={status}>
                  <span>{status.replaceAll("_", " ")}</span><div className="status-flow-track"><i style={{ width: `${Math.min(100, (count / total) * 100)}%` }} /></div><strong>{count}</strong>
                </div>
              );
            })}
          </div>
          <div className="ops-panel-foot"><span><CircleCheck size={14} /> Database-backed order counts</span><span>{metrics ? formatTime(metrics.generated_at) : "—"}</span></div>
        </section>
        <section className="panel ops-panel">
          <div className="panel-heading"><div><span className="eyebrow">GROUNDED DELAY SIGNALS</span><h2>Delay reasons</h2></div><AlertTriangle size={18} className="panel-heading-icon" /></div>
          {delayRows.length === 0 ? <EmptyState title="No active delay signals" body="The backend returned no active orders to classify." /> : (
            <div className="delay-bars">
              {delayRows.map(([reason, count]) => (
                <div className="delay-row" key={reason}><div className="delay-label"><span>{reason.replaceAll("_", " ").toLowerCase()}</span><strong>{count}</strong></div><div className="delay-track"><i style={{ width: `${(count / maxDelay) * 100}%` }} /></div></div>
              ))}
            </div>
          )}
          <div className="ops-panel-foot"><span>Sample size · {delays?.sample_size ?? 0}</span><span>Real status/payment/rider facts</span></div>
        </section>
        <section className="panel ops-panel dispatch-outcomes">
          <div className="panel-heading"><div><span className="eyebrow">WORKER + DISPATCH</span><h2>Dispatch outcomes</h2></div><Radio size={18} className="panel-heading-icon" /></div>
          {attemptRows.length === 0 ? <EmptyState title="No dispatch attempts yet" body="When a paid order reaches READY, outbox work will create dispatch attempts here." /> : (
            <div className="outcome-list">
              {attemptRows.map(([outcome, count]) => (
                <div className="outcome-row" key={outcome}><span className="outcome-indicator" /><span>{outcome.replaceAll("_", " ").toLowerCase()}</span><strong>{count}</strong></div>
              ))}
            </div>
          )}
          <div className="outbox-chip"><span className="status-dot" /> {metrics?.unpublished_outbox ?? 0} unpublished outbox events</div>
        </section>
        <section className="panel ops-panel rate-limits-panel">
          <div className="panel-heading"><div><span className="eyebrow">ABUSE CONTROLS</span><h2>Rate limits in effect</h2></div><ShieldCheck size={18} className="panel-heading-icon" /></div>
          <div className="limit-list">
            <div><span>Login · IP scoped</span><strong>{metrics?.rate_limits_per_minute.login ?? "—"} / min</strong></div>
            <div><span>Order creation · actor scoped</span><strong>{metrics?.rate_limits_per_minute.order_creation ?? "—"} / min</strong></div>
            <div><span>Support · actor scoped</span><strong>{metrics?.rate_limits_per_minute.support ?? "—"} / min</strong></div>
            <div><span>Rider location · actor scoped</span><strong>{metrics?.rate_limits_per_minute.rider_location ?? "—"} / min</strong></div>
          </div>
          <div className="rate-limit-note"><ShieldCheck size={14} /> {metrics?.features.rate_limiting ? "Enforced by Redis token buckets" : "Rate limiting is disabled by environment configuration"}</div>
        </section>
      </div>

      <section className="panel dispatch-board">
        <div className="panel-heading">
          <div><span className="eyebrow">LIVE ORDER BOARD</span><h2>Current network activity <span className="count-chip">{activeOrders.length} active</span></h2></div>
          <span className={`connection-tag ${connected ? "connection-on" : ""}`}><span />{connected ? "LIVE TRACKING" : "TRACKING READY"}</span>
        </div>
        {orders.length === 0 ? <EmptyState title="No orders in the system" body="Place a real customer order to populate the operations board and map." /> : (
          <div className="dispatch-board-grid">
            <div className="dispatch-table-wrap">
              <div className="dispatch-table">
                <div className="dispatch-table-head"><span>ORDER</span><span>RESTAURANT</span><span>STATUS</span><span>PAYMENT</span><span>CREATED</span></div>
                {orders.slice(0, 12).map((order) => (
                  <button className={`dispatch-table-row ${selectedId === order.id ? "dispatch-row-selected" : ""}`} key={order.id} onClick={() => setSelectedId(order.id)}>
                    <span className="dispatch-order-id">{order.id.slice(0, 8).toUpperCase()}</span>
                    <span>{order.restaurant.name}</span>
                    <span><StatusPill status={order.status} /></span>
                    <span className={`payment-mini payment-${order.payment_status.toLowerCase()}`}>{order.payment_status.replaceAll("_", " ").toLowerCase()}</span>
                    <span className="dispatch-created">{formatTime(order.created_at)}</span>
                  </button>
                ))}
              </div>
            </div>
            <aside className="dispatch-map-card">
              {selectedOrder ? (
                <>
                  <div className="dispatch-map-title"><span><MapPin size={15} /> {selectedOrder.restaurant.name}</span><StatusPill status={snapshot?.status ?? selectedOrder.status} /></div>
                  <MapView center={mapCenter} pins={mapPins} className="admin-map" />
                  <div className="dispatch-map-meta"><span>Delivery {selectedOrder.delivery_location.lat.toFixed(4)}, {selectedOrder.delivery_location.lng.toFixed(4)}</span><span>{snapshot?.location_stale ? "Rider location stale" : snapshot?.location ? "Rider location live" : "No live rider position"}</span></div>
                </>
              ) : <EmptyState title="Select an order" body="A real order route appears here." />}
            </aside>
          </div>
        )}
      </section>
      <div className="ops-footnote"><ArrowRight size={14} /> Surge-aware dispatch adjusts rider selection based on local demand; it never changes the customer price.</div>
    </div>
  );
}

function FeatureFlag({ label, enabled, icon: Icon }: { label: string; enabled: boolean; icon: typeof Route }) {
  return (
    <div className={`feature-flag ${enabled ? "feature-enabled" : ""}`}>
      <Icon size={16} /><span>{label}</span><strong>{enabled ? "ON" : "OFF"}</strong>
    </div>
  );
}
