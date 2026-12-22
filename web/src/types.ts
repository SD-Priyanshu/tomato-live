export type Role = "CUSTOMER" | "RESTAURANT" | "RIDER" | "ADMIN";

export interface Actor {
  id: string;
  role: Role;
}

export interface Session {
  token: string;
  actor: Actor;
}

export interface Point {
  lat: number;
  lng: number;
}

export interface Restaurant {
  id: string;
  name: string;
  location: Point;
  menu_items: Array<{ id: string; name: string; price_minor: number }>;
}

export type OrderStatus = "PLACED" | "ACCEPTED" | "READY" | "PICKED_UP" | "DELIVERED" | "CANCELLED";
export type PaymentStatus = "PENDING" | "PAID" | "FAILED" | "REFUND_PENDING" | "REFUNDED";

export interface Order {
  id: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  total: number;
  version: number;
  created_at: string;
  updated_at: string;
  restaurant: { id: string; name: string; location: Point };
  items: Array<{ menu_item_id: string; name: string; quantity: number; price_minor: number }>;
  delivery_location: Point;
  assigned_rider_id: string | null;
  assignment: { rider_id: string; assigned_at: string } | null;
}

export interface RiderProfile {
  id: string;
  capacity: number;
  active_count: number;
  reserved_count: number;
  availability: boolean;
  online: boolean;
  last_seen: string | null;
  location: Point | null;
  route_plan: { version: number; stops: Array<Point & { order_id: string; type: "PICKUP" | "DROPOFF" }> } | null;
}

export interface Offer {
  offer_id: string;
  order_id: string;
}

export interface OpsMetrics {
  last_dispatch: { demand: number; free_slots: number; penalty_km: number; distance_km: number } | null;
  orders_total: number;
  orders_by_status: Record<string, number>;
  online_riders: number;
  unpublished_outbox: number;
  ready_unassigned_orders: number;
  active_routes: number;
  dispatch_attempts_by_outcome: Record<string, number>;
  features: {
    route_batching: boolean;
    surge_aware_dispatch: boolean;
    rate_limiting: boolean;
  };
  rate_limits_per_minute: {
    login: number;
    order_creation: number;
    support: number;
    rider_location: number;
  };
  generated_at: string;
}

export interface ApiFailure {
  code: string;
  message: string;
  request_id?: string;
  details?: unknown[];
}
