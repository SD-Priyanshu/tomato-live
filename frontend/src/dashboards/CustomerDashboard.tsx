import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  ArrowDownRight, ArrowRight, Check, Clock3, CreditCard, MapPin, MessageCircle,
  PackageCheck, Plus, Radio, ShoppingBag, Sparkles, Utensils
} from "lucide-react";
import { api, getErrorMessage } from "../api";
import { MapView } from "../MapView";
import { useOrderTracking } from "../tracking";
import type { Order, Point, Restaurant, Session } from "../types";
import {
  EmptyState, formatMoney, formatTime, LoadingState, Notice, PageHeading,
  RefreshButton, StatCard, StatusPill
} from "../components/ui";

const MOCK_PAYMENT_ENABLED = import.meta.env.DEV || import.meta.env.VITE_ENABLE_MOCK_PAYMENTS === "true";

interface CustomerDashboardProps {
  session: Session;
  section: string;
  onNavigate: (section: string) => void;
}

interface SupportReply {
  answer: string;
  order_id: string | null;
  status: string | null;
  eta_seconds: number | null;
  delay_reason: string;
  as_of: string;
  mode: "llm" | "fallback";
}

export function CustomerDashboard({ session, section, onNavigate }: CustomerDashboardProps) {
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [loadedOrders, setOrders] = useState<Order[]>([]);
  const [selectedRestaurantId, setSelectedRestaurantId] = useState("");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [deliveryPoint, setDeliveryPoint] = useState<Point | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [supportQuestion, setSupportQuestion] = useState("");
  const [supportReply, setSupportReply] = useState<SupportReply | null>(null);
  const [supportBusy, setSupportBusy] = useState(false);
  const [payingId, setPayingId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const { snapshot, error: trackingError, connected } = useOrderTracking(session.token, section === "orders" ? selectedOrderId : null);

  const orders = loadedOrders.map(order => snapshot && snapshot.order_id === order.id && snapshot.version >= order.version
    ? { ...order, status: snapshot.status, version: snapshot.version } : order);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      const [restaurantResponse, orderResponse] = await Promise.all([
        api<{ restaurants: Restaurant[] }>("/api/restaurants", session.token),
        api<{ orders: Order[] }>("/api/orders", session.token)
      ]);
      setRestaurants(restaurantResponse.restaurants);
      setOrders(orderResponse.orders);
      setSelectedRestaurantId((current) => current || restaurantResponse.restaurants[0]?.id || "");
      setSelectedOrderId((current) => current ?? orderResponse.orders[0]?.id ?? null);
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, [session.token]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { void refresh(true); }, 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const selectedRestaurant = restaurants.find((item) => item.id === selectedRestaurantId) ?? null;
  const selectedItems = useMemo(() => selectedRestaurant?.menu_items
    .filter((item) => (quantities[item.id] ?? 0) > 0)
    .map((item) => ({ ...item, quantity: quantities[item.id] ?? 0 })) ?? [], [quantities, selectedRestaurant]);
  const cartTotal = selectedItems.reduce((sum, item) => sum + item.price_minor * item.quantity, 0);
  const selectedOrder = orders.find((order) => order.id === selectedOrderId) ?? null;
  const activeOrders = orders.filter((order) => !["DELIVERED", "CANCELLED"].includes(order.status));

  const placeOrder = async () => {
    if (!selectedRestaurant || selectedItems.length === 0 || !deliveryPoint) return;
    setBusy(true);
    setError("");
    try {
      const created = await api<{ id: string }>("/api/orders", session.token, {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          restaurant_id: selectedRestaurant.id,
          items: selectedItems.map((item) => ({ menu_item_id: item.id, quantity: item.quantity })),
          delivery_location: deliveryPoint
        })
      });
      setNotice(MOCK_PAYMENT_ENABLED ? "Order placed. Complete the mock payment to send it to the kitchen." : "Order placed. Awaiting payment confirmation.");
      setSelectedOrderId(created.id);
      setQuantities({});
      await refresh(true);
      onNavigate("orders");
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const payForOrder = async (order: Order) => {
    setPayingId(order.id);
    setError("");
    try {
      await api("/api/payments/mock", session.token, {
        method: "POST",
        body: JSON.stringify({ order_id: order.id })
      });
      setNotice("Mock payment accepted by the backend. The order can now be accepted by the restaurant.");
      await refresh(true);
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setPayingId(null);
    }
  };

  const cancelOrder = async (order: Order) => {
    setCancellingId(order.id);
    setError("");
    try {
      await api(`/api/orders/${order.id}/status`, session.token, {
        method: "POST",
        body: JSON.stringify({ status: "CANCELLED" })
      });
      setNotice("Order cancelled. If it was paid, the backend marks it for refund processing.");
      await refresh(true);
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setCancellingId(null);
    }
  };

  const askSupport = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSupportBusy(true);
    setError("");
    try {
      const reply = await api<SupportReply>("/api/support/ask", session.token, {
        method: "POST",
        body: JSON.stringify({ order_id: selectedOrderId ?? orders[0]?.id, question: supportQuestion })
      });
      setSupportReply(reply);
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setSupportBusy(false);
    }
  };

  const pickOrder = (orderId: string) => {
    setSelectedOrderId(orderId);
    onNavigate("orders");
  };

  if (loading && restaurants.length === 0 && orders.length === 0) return <LoadingState />;

  return (
    <div className="dashboard-stack">
      {error && <Notice onDismiss={() => setError("")}>{error}</Notice>}
      {notice && <Notice tone="success" onDismiss={() => setNotice("")}>{notice}</Notice>}

      {section === "overview" && (
        <>
          <PageHeading
            eyebrow="YOUR TOMATO"
            title="Good food, closer."
            description="Order from real menus, pay securely through the local mock provider, and follow your delivery live."
            action={<RefreshButton onClick={() => void refresh()} busy={busy} />}
          />
          <div className="stat-grid">
            <StatCard label="Your orders" value={orders.length} detail="From your account" icon={ShoppingBag} />
            <StatCard label="In progress" value={activeOrders.length} detail="Live order updates" icon={Radio} tone="green" />
            <StatCard label="Restaurants" value={restaurants.length} detail="Available right now" icon={Utensils} tone="gold" />
          </div>
          <div className="customer-home-grid">
            <section className="welcome-card">
              <div className="welcome-card-copy">
                <span className="welcome-tag"><Sparkles size={14} /> MADE TO MOVE</span>
                <h2>Something good<br />is on the way.</h2>
                <p>Pick a restaurant, build your order, and watch every handoff happen in real time.</p>
                <button className="button button-white" onClick={() => onNavigate("order")}>Explore menus <ArrowRight size={16} /></button>
              </div>
              <div className="welcome-art" aria-hidden="true">
                <div className="art-plate"><span /><i /><b /></div>
                <div className="art-leaf art-leaf-one" />
                <div className="art-leaf art-leaf-two" />
              </div>
              <span className="welcome-number">01</span>
            </section>
            <section className="panel recent-panel">
              <div className="panel-heading">
                <div><span className="eyebrow">KEEP AN EYE ON IT</span><h2>Recent orders</h2></div>
                <button className="text-button" onClick={() => onNavigate("orders")}>View all <ArrowRight size={15} /></button>
              </div>
              {orders.length === 0 ? (
                <EmptyState title="Your next favourite is waiting" body="Your real orders will appear here after you place one." action={<button className="text-button" onClick={() => onNavigate("order")}>Browse menu <ArrowRight size={15} /></button>} />
              ) : (
                <div className="compact-order-list">
                  {orders.slice(0, 3).map((order) => (
                    <button className="compact-order" key={order.id} onClick={() => pickOrder(order.id)}>
                      <span className="compact-order-icon"><ShoppingBag size={17} /></span>
                      <span className="compact-order-copy"><strong>{order.restaurant.name}</strong><small>{formatTime(order.created_at)}</small></span>
                      <span className="compact-order-meta"><StatusPill status={order.status} /><strong>{formatMoney(order.total)}</strong></span>
                      <ArrowRight className="compact-chevron" size={16} />
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
          <div className="feature-strip">
            <div className="feature-strip-icon"><MapPin size={19} /></div>
            <div><strong>Delivery, without the guesswork</strong><span>Follow rider location and estimated arrival from a live, authenticated tracking stream.</span></div>
            <button className="text-button" onClick={() => onNavigate("support")}>Ask about an order <ArrowRight size={15} /></button>
          </div>
        </>
      )}

      {section === "order" && (
        <>
          <PageHeading
            eyebrow="FRESH FROM THE KITCHEN"
            title="Build your order"
            description="Menus and prices come directly from the Tomato API. Your total is calculated and validated by the backend."
            action={<span className="live-tag light-live">● API CONNECTED</span>}
          />
          {restaurants.length === 0 ? (
            <EmptyState title="No restaurants are available" body="The backend returned no active restaurants. Seed the local database or add a restaurant, then refresh." action={<RefreshButton onClick={() => void refresh()} />} />
          ) : (
            <div className="order-builder-grid">
              <div className="order-builder-main">
                <section className="panel restaurant-picker-panel">
                  <div className="panel-heading">
                    <div><span className="eyebrow">01 / CHOOSE A KITCHEN</span><h2>Restaurants near you</h2></div>
                    <span className="count-chip">{restaurants.length} available</span>
                  </div>
                  <div className="restaurant-choice-list">
                    {restaurants.map((restaurant, index) => (
                      <button key={restaurant.id} className={`restaurant-choice ${selectedRestaurantId === restaurant.id ? "restaurant-choice-selected" : ""}`} onClick={() => { setSelectedRestaurantId(restaurant.id); setQuantities({}); setDeliveryPoint(null); }}>
                        <span className={`restaurant-emblem restaurant-emblem-${index % 4}`}><Utensils size={18} /></span>
                        <span className="restaurant-choice-copy"><strong>{restaurant.name}</strong><small><MapPin size={12} /> {restaurant.menu_items.length} active menu items</small></span>
                        {selectedRestaurantId === restaurant.id && <span className="choice-check"><Check size={14} /></span>}
                      </button>
                    ))}
                  </div>
                  {selectedRestaurant && (
                    <div className="menu-list">
                      <div className="menu-list-heading"><span className="eyebrow">02 / ADD TO YOUR BAG</span><span>{selectedRestaurant.name}</span></div>
                      {selectedRestaurant.menu_items.length === 0 ? <p className="muted-copy">This restaurant has no active menu items yet.</p> : selectedRestaurant.menu_items.map((item) => {
                        const quantity = quantities[item.id] ?? 0;
                        return (
                          <div className="menu-item-row" key={item.id}>
                            <span className="menu-dish-icon"><Utensils size={16} /></span>
                            <span className="menu-item-copy"><strong>{item.name}</strong><small>Active menu item</small></span>
                            <strong className="menu-price">{formatMoney(item.price_minor)}</strong>
                            <div className="quantity-control">
                              <button disabled={quantity === 0} onClick={() => setQuantities((current) => ({ ...current, [item.id]: Math.max(0, (current[item.id] ?? 0) - 1) }))} aria-label={`Remove one ${item.name}`}>−</button>
                              <span>{quantity}</span>
                              <button onClick={() => setQuantities((current) => ({ ...current, [item.id]: (current[item.id] ?? 0) + 1 }))} aria-label={`Add one ${item.name}`}><Plus size={14} /></button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
                <section className="panel delivery-panel">
                  <div className="panel-heading">
                    <div><span className="eyebrow">03 / CHOOSE A DROP-OFF</span><h2>Pin your delivery location</h2></div>
                    {deliveryPoint && <span className="count-chip"><Check size={13} /> Location set</span>}
                  </div>
                  <p className="panel-helper">Click the map to set the actual coordinates for this order. The API validates the location before placing it.</p>
                  <MapView
                    center={selectedRestaurant?.location ?? { lat: 20, lng: 78 }}
                    zoom={selectedRestaurant ? 13 : 5}
                    onSelect={setDeliveryPoint}
                    pins={[
                      ...(selectedRestaurant ? [{ id: "restaurant", label: selectedRestaurant.name, point: selectedRestaurant.location, color: "#e64a32" }] : []),
                      ...(deliveryPoint ? [{ id: "delivery", label: "Delivery location", point: deliveryPoint, color: "#227a61" }] : [])
                    ]}
                    className="order-map"
                  />
                  <div className="map-coordinate-row">
                    <span><MapPin size={14} /> {deliveryPoint ? `${deliveryPoint.lat.toFixed(5)}, ${deliveryPoint.lng.toFixed(5)}` : "Choose a point on the map"}</span>
                    {deliveryPoint && <button className="text-button" onClick={() => setDeliveryPoint(null)}>Clear pin</button>}
                  </div>
                </section>
              </div>
              <aside className="panel bag-panel">
                <div className="bag-top"><span className="bag-icon"><ShoppingBag size={18} /></span><span className="eyebrow">YOUR BAG</span></div>
                <h2>Order summary</h2>
                <p className="muted-copy">{selectedRestaurant?.name ?? "Choose a restaurant to begin"}</p>
                <div className="bag-items">
                  {selectedItems.length === 0 ? <div className="bag-empty">Your bag is ready for something delicious.</div> : selectedItems.map((item) => (
                    <div className="bag-line" key={item.id}><span>{item.quantity} × {item.name}</span><strong>{formatMoney(item.price_minor * item.quantity)}</strong></div>
                  ))}
                </div>
                <div className="bag-total"><span>Total <small>incl. menu prices</small></span><strong>{formatMoney(cartTotal)}</strong></div>
                <button className="button button-primary bag-submit" disabled={busy || selectedItems.length === 0 || !deliveryPoint} onClick={() => void placeOrder()}>
                  {busy ? <span className="spinner spinner-white" /> : <>Place order <ArrowRight size={16} /></>}
                </button>
                <div className="bag-note"><CreditCard size={14} /> Payment is confirmed by the backend mock provider.</div>
              </aside>
            </div>
          )}
        </>
      )}

      {section === "orders" && (
        <>
          <PageHeading
            eyebrow="ORDER HISTORY"
            title="Your orders, live."
            description="Status and estimated arrival are streamed from the authenticated tracking endpoint."
            action={<RefreshButton onClick={() => void refresh()} />}
          />
          {orders.length === 0 ? <EmptyState title="No orders yet" body="Place your first order to see its kitchen and delivery journey here." action={<button className="button button-primary" onClick={() => onNavigate("order")}>Start an order <ArrowRight size={16} /></button>} /> : (
            <div className="orders-layout">
              <section className="panel order-history-panel">
                <div className="panel-heading"><div><span className="eyebrow">ALL YOUR ORDERS</span><h2>{orders.length} order{orders.length === 1 ? "" : "s"}</h2></div><span className="count-chip">{activeOrders.length} in progress</span></div>
                <div className="history-list">
                  {orders.map((order) => (
                    <article key={order.id} className={`history-order ${selectedOrderId === order.id ? "history-order-selected" : ""}`}>
                      <button className="history-order-main" onClick={() => setSelectedOrderId(order.id)}>
                        <span className="history-order-emblem"><ShoppingBag size={17} /></span>
                        <span className="history-order-info"><strong>{order.restaurant.name}</strong><small>{formatTime(order.created_at)} · {order.items.length} item{order.items.length === 1 ? "" : "s"}</small></span>
                        <span className="history-order-total">{formatMoney(order.total)}</span>
                        <StatusPill status={order.status} />
                      </button>
                      {order.payment_status === "PENDING" && order.status === "PLACED" && MOCK_PAYMENT_ENABLED && (
                        <div className="order-action-row">
                          <span className="payment-pending"><Clock3 size={13} /> Payment pending</span>
                          <button className="button button-primary button-small" disabled={payingId === order.id} onClick={() => void payForOrder(order)}>
                            {payingId === order.id ? <span className="spinner spinner-white" /> : <><CreditCard size={14} /> Complete mock payment</>}
                          </button>
                        </div>
                      )}
                      {order.payment_status === "PENDING" && order.status === "PLACED" && !MOCK_PAYMENT_ENABLED && (
                        <div className="payment-pending"><Clock3 size={13} /> Waiting for a valid signed payment webhook.</div>
                      )}
                      <div className="history-order-foot">
                        <span><PackageCheck size={13} /> Payment {order.payment_status.toLowerCase().replaceAll("_", " ")}</span>
                        <div className="history-actions">
                          {activeOrders.includes(order) && <button className="text-button" onClick={() => setSelectedOrderId(order.id)}>Track order <ArrowRight size={14} /></button>}
                          {order.status === "PLACED" && <button className="text-button cancel-order-button" disabled={cancellingId === order.id} onClick={() => void cancelOrder(order)}>{cancellingId === order.id ? "Cancelling…" : "Cancel"}</button>}
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
              <section className="panel tracking-panel">
                <div className="panel-heading"><div><span className="eyebrow">LIVE DELIVERY</span><h2>Track your order</h2></div><span className={`connection-tag ${connected ? "connection-on" : ""}`}><span />{connected ? "LIVE" : "CONNECTING"}</span></div>
                {selectedOrder ? (
                  <>
                    <div className="tracking-order-summary">
                      <div><span className="tracking-order-id">ORDER · {selectedOrder.id.slice(0, 8).toUpperCase()}</span><strong>{selectedOrder.restaurant.name}</strong></div>
                      <StatusPill status={snapshot?.status ?? selectedOrder.status} />
                    </div>
                    {trackingError && <Notice tone="info">{trackingError}</Notice>}
                    <div className="eta-banner">
                      <div className="eta-icon"><Clock3 size={18} /></div>
                      <div><span>ESTIMATED ARRIVAL</span><strong>{snapshot?.eta_seconds === null || snapshot?.eta_seconds === undefined ? "Calculating" : snapshot.eta_seconds === 0 ? "Delivered" : `${Math.max(1, Math.ceil(snapshot.eta_seconds / 60))} min`}</strong></div>
                      <span className="estimate-label">Estimate</span>
                    </div>
                    <MapView
                      center={snapshot?.location ?? selectedOrder.restaurant.location}
                      pins={[
                        { id: "restaurant", label: selectedOrder.restaurant.name, point: selectedOrder.restaurant.location, color: "#e64a32" },
                        { id: "dropoff", label: "Your delivery point", point: selectedOrder.delivery_location, color: "#315f9e" },
                        ...(snapshot?.location && !snapshot.location_stale ? [{ id: "rider", label: "Live rider location", point: snapshot.location, color: "#218060" }] : [])
                      ]}
                      className="tracking-map"
                    />
                    {snapshot?.location_stale && <div className="stale-location"><Radio size={14} /> Rider location is stale. ETA may update when a new ping arrives.</div>}
                    <div className="tracking-foot"><span>Updated {snapshot?.updated_at ? formatTime(snapshot.updated_at) : "when the stream connects"}</span><span>Secure live stream · bearer authenticated</span></div>
                  </>
                ) : (
                  <EmptyState title="Choose an order to track" body="Select an order from your history to open its real-time route and ETA." />
                )}
              </section>
            </div>
          )}
        </>
      )}

      {section === "support" && (
        <>
          <PageHeading
            eyebrow="GROUNDED ORDER SUPPORT"
            title="Ask about your delivery"
            description="Answers use verified order, rider and ETA facts. If an LLM is configured, the backend labels the response mode."
          />
          <div className="support-layout">
            <section className="panel support-form-panel">
              <div className="support-intro"><span className="support-icon"><MessageCircle size={20} /></span><div><h2>How can we help?</h2><p>Choose one of your orders and ask a delivery question.</p></div></div>
              {orders.length === 0 ? <EmptyState title="No order to discuss yet" body="Place an order and support can answer using its live backend facts." action={<button className="text-button" onClick={() => onNavigate("order")}>Browse restaurants <ArrowRight size={15} /></button>} /> : (
                <form className="support-form" onSubmit={(event) => void askSupport(event)}>
                  <label htmlFor="support-order">Your order</label>
                  <select id="support-order" value={selectedOrderId ?? orders[0]?.id ?? ""} onChange={(event) => { setSelectedOrderId(event.target.value); setSupportReply(null); }}>
                    {orders.map((order) => <option value={order.id} key={order.id}>{order.restaurant.name} · {order.id.slice(0, 8)} · {order.status.replaceAll("_", " ")}</option>)}
                  </select>
                  <label htmlFor="support-question">What would you like to know?</label>
                  <textarea id="support-question" value={supportQuestion} onChange={(event) => setSupportQuestion(event.target.value)} placeholder="For example: What's the latest delivery estimate?" maxLength={1000} required />
                  <div className="form-foot"><span>{supportQuestion.length}/1000</span><button className="button button-primary" type="submit" disabled={supportBusy || !selectedOrderId}>{supportBusy ? <span className="spinner spinner-white" /> : <>Ask support <ArrowRight size={15} /></>}</button></div>
                </form>
              )}
            </section>
            <aside className="support-aside">
              <div className="support-assurance"><Sparkles size={17} /><strong>Evidence before answers</strong><p>Order status, payment state, ETA and delay reason come from server-side tools scoped to your account.</p></div>
              <div className="support-answer panel">
                {supportReply ? (
                  <>
                    <div className="answer-top"><span className="answer-icon"><MessageCircle size={17} /></span><span className={`mode-badge mode-${supportReply.mode}`}>{supportReply.mode === "llm" ? "GROUNDED AI" : "VERIFIED FALLBACK"}</span></div>
                    <p className="answer-copy">{supportReply.answer}</p>
                    <div className="answer-facts">
                      {supportReply.status && <span><b>Order status</b><strong>{supportReply.status.replaceAll("_", " ")}</strong></span>}
                      {supportReply.eta_seconds !== null && <span><b>Estimated arrival</b><strong>{supportReply.eta_seconds === 0 ? "Delivered" : `${Math.ceil(supportReply.eta_seconds / 60)} min`}</strong></span>}
                      <span><b>Dispatch assessment</b><strong>{supportReply.delay_reason.replaceAll("_", " ").toLowerCase()}</strong></span>
                    </div>
                    <small className="answer-timestamp">Facts as of {formatTime(supportReply.as_of)}</small>
                  </>
                ) : (
                  <div className="answer-empty"><div className="answer-orbit"><MessageCircle size={22} /></div><strong>Your order, understood.</strong><p>Support will use verified order and rider signals—not guesses—to respond.</p></div>
                )}
              </div>
              <div className="support-disclaimer"><ArrowDownRight size={15} /> Traffic and weather are not inferred unless observed by the backend.</div>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
