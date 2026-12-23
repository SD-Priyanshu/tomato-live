import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, ChefHat, CircleCheck, Clock3, MapPin, PackageCheck, RefreshCw, Utensils } from "lucide-react";
import { api, getErrorMessage } from "../api";
import { MapView } from "../MapView";
import type { Order, OrderStatus, Session } from "../types";
import {
  EmptyState, formatMoney, formatTime, LoadingState, Notice, PageHeading,
  RefreshButton, StatCard, StatusPill
} from "../components/ui";

export function RestaurantDashboard({ session, section }: { session: Session; section: string }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      const response = await api<{ orders: Order[] }>("/api/orders", session.token);
      setOrders(response.orders);
      setSelectedId((current) => current ?? response.orders[0]?.id ?? null);
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, [session.token]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { void refresh(true); }, 12_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const queue = orders.filter((order) => !["DELIVERED", "CANCELLED"].includes(order.status));
  const waitingForPayment = orders.filter((order) => order.status === "PLACED" && order.payment_status !== "PAID");
  const readyToPrepare = orders.filter((order) => order.status === "PLACED" && order.payment_status === "PAID");
  const readyForRider = orders.filter((order) => order.status === "READY" && !order.assigned_rider_id);
  const shownOrders = section === "orders" ? orders : queue;
  const selectedOrder = orders.find((order) => order.id === selectedId) ?? null;

  const advance = async (order: Order, status: OrderStatus) => {
    setBusyId(order.id);
    setError("");
    try {
      await api(`/api/orders/${order.id}/status`, session.token, {
        method: "POST",
        body: JSON.stringify({ status })
      });
      setNotice(status === "READY" ? "Order marked ready. Dispatch is now queued by the backend." : "Order accepted by the kitchen.");
      await refresh(true);
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setBusyId(null);
    }
  };

  const mapCenter = selectedOrder?.restaurant.location ?? { lat: 20, lng: 78 };
  const pins = useMemo(() => selectedOrder ? [
    { id: "kitchen", label: selectedOrder.restaurant.name, point: selectedOrder.restaurant.location, color: "#e64a32" },
    { id: "delivery", label: "Customer delivery point", point: selectedOrder.delivery_location, color: "#315f9e" }
  ] : [], [selectedOrder]);

  if (loading && orders.length === 0) return <LoadingState label="Loading your kitchen queue" />;

  return (
    <div className="dashboard-stack">
      {error && <Notice onDismiss={() => setError("")}>{error}</Notice>}
      {notice && <Notice tone="success" onDismiss={() => setNotice("")}>{notice}</Notice>}
      <PageHeading
        eyebrow="RESTAURANT OPERATIONS"
        title={section === "orders" ? "Every order, accounted for." : "Your kitchen, in rhythm."}
        description="Review only orders for this restaurant, confirm paid orders, and hand ready meals to live dispatch."
        action={<RefreshButton onClick={() => void refresh()} busy={busyId !== null} />}
      />
      <div className="stat-grid">
        <StatCard label="Open orders" value={queue.length} detail="Kitchen and delivery queue" icon={ChefHat} />
        <StatCard label="Ready to accept" value={readyToPrepare.length} detail="Payment confirmed" icon={CircleCheck} tone="green" />
        <StatCard label="Awaiting payment" value={waitingForPayment.length} detail="Acceptance stays disabled" icon={Clock3} tone="gold" />
        <StatCard label="Awaiting rider" value={readyForRider.length} detail="Dispatch is working" icon={PackageCheck} tone="dark" />
      </div>
      <div className="restaurant-workspace">
        <section className="panel kitchen-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">{section === "orders" ? "ORDER LEDGER" : "LIVE KITCHEN QUEUE"}</span><h2>{shownOrders.length} order{shownOrders.length === 1 ? "" : "s"}</h2></div>
            <span className="live-tag light-live">● AUTO-REFRESH</span>
          </div>
          {shownOrders.length === 0 ? (
            <EmptyState title="The kitchen is clear" body="New customer orders will appear here as soon as they're placed." />
          ) : (
            <div className="kitchen-order-list">
              {shownOrders.map((order, index) => {
                const canAccept = order.status === "PLACED" && order.payment_status === "PAID";
                const canReady = order.status === "ACCEPTED";
                return (
                  <article key={order.id} className={`kitchen-order ${selectedId === order.id ? "kitchen-order-selected" : ""}`}>
                    <button className="kitchen-order-select" onClick={() => setSelectedId(order.id)}>
                      <span className={`queue-index ${index === 0 ? "queue-index-hot" : ""}`}>{String(index + 1).padStart(2, "0")}</span>
                      <span className="kitchen-order-copy">
                        <strong>{order.items.map((item) => `${item.quantity}× ${item.name}`).join(", ")}</strong>
                        <small>Order {order.id.slice(0, 8).toUpperCase()} · {formatTime(order.created_at)}</small>
                      </span>
                      <span className="kitchen-order-value">{formatMoney(order.total)}</span>
                      <StatusPill status={order.status} />
                    </button>
                    <div className="kitchen-order-footer">
                      <span className={`payment-indicator ${order.payment_status === "PAID" ? "payment-ok" : ""}`}><CircleCheck size={13} /> Payment {order.payment_status.toLowerCase().replaceAll("_", " ")}</span>
                      <div className="kitchen-actions">
                        {canAccept && <button className="button button-outline button-small" disabled={busyId === order.id} onClick={() => void advance(order, "ACCEPTED")}>{busyId === order.id ? <span className="spinner" /> : <><ChefHat size={14} /> Accept</>}</button>}
                        {canReady && <button className="button button-primary button-small" disabled={busyId === order.id} onClick={() => void advance(order, "READY")}>{busyId === order.id ? <span className="spinner spinner-white" /> : <>Mark ready <ArrowRight size={14} /></>}</button>}
                        {order.status === "PLACED" && order.payment_status !== "PAID" && <span className="disabled-action-note">Waiting for payment confirmation</span>}
                        {order.status === "READY" && <span className="dispatch-queued"><RefreshCw size={13} /> Dispatch queued</span>}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
        <aside className="panel kitchen-map-panel">
          <div className="panel-heading"><div><span className="eyebrow">ORDER CONTEXT</span><h2>Delivery map</h2></div><MapPin size={17} className="panel-heading-icon" /></div>
          {selectedOrder ? (
            <>
              <div className="kitchen-selected-order"><strong>{selectedOrder.restaurant.name}</strong><span>Order {selectedOrder.id.slice(0, 8).toUpperCase()}</span></div>
              <MapView center={mapCenter} pins={pins} className="kitchen-map" />
              <div className="map-legend"><span><i className="legend-dot legend-red" /> Restaurant</span><span><i className="legend-dot legend-blue" /> Delivery location</span></div>
              <div className="delivery-coordinates"><MapPin size={14} /> {selectedOrder.delivery_location.lat.toFixed(5)}, {selectedOrder.delivery_location.lng.toFixed(5)}</div>
              <div className="kitchen-map-foot"><Utensils size={14} /> Coordinates are from the customer's order record.</div>
            </>
          ) : (
            <EmptyState title="Select an order" body="Its restaurant and customer pin will appear here." />
          )}
        </aside>
      </div>
    </div>
  );
}
