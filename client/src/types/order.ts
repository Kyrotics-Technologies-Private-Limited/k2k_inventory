// src/types/order.ts

export interface OrderItem {
  id?: string;
  order_id?: string;
  product_id?: string;
  productId?: string;
  variant_id?: string;
  variantId?: string;
  quantity: number;
  unit_price: number;
  price?: number;
  effective_unit_price?: number;
  catalog_price?: number;
  original_price?: number;
  originalPrice?: number;
  discount?: number;
  gstPercentage?: number;
  cessRate?: number;
  created_at?: string;
  name?: string;
  productName?: string;
  image?: string;
  imageUrl?: string;
  variant_name?: string;
  weight?: string;
  hsn?: string;
}

export interface OrderAddress {
  id?: string;
  user_id?: string;
  first_name?: string;
  last_name?: string;
  name?: string;
  street?: string;
  city?: string;
  state?: string;
  address?: string;
  apartment?: string;
  appartment?: string;
  postal_code?: string;
  pincode?: string;
  country?: string;
  phone?: string;
  email?: string;
  gstin?: string;
}

export interface OrderPayment {
  id: string;
  method: "card" | "upi" | "netbanking" | "wallet" | "cod" | string;
  status: "pending" | "completed" | "failed" | "refunded" | "paid" | string;
  amount: number;
  transaction_id?: string;
  created_at?: string;
}

export type OrderStatus =
  | "placed"
  | "processing"
  | "shipped"
  | "out for delivery"
  | "returning"
  | "return requested"
  | "lost"
  | "delivered"
  | "cancelled"
  | "returned";

export type CarrierMilestone = "shippedDate" | "outForDeliveryDate" | "deliveredDate";
export type MilestoneTimestamp = string | Date | { seconds: number; nanoseconds?: number } | { _seconds: number; _nanoseconds?: number } | null;

export interface OfflineOrderPayment {
  id: string;
  paidDate: string;
  amount: number;
  paymentMode: "Online" | "Offline" | "";
  transactionId?: string;
  notes?: string;
  recordedBy?: string;
  recordedAt?: string;
  isInitial?: boolean;
}

export interface Order extends Shipment {
  orderNumber?: string;
  id: string;
  userId: string;
  username?: string;
  profileStatus?: 'missing' | 'incomplete' | 'complete';
  customerName?: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  email?: string;
  phone?: string;
  address_id?: string;
  address?: OrderAddress;
  deliveryCitySuggestion?: { city: string; pincode: string };
  billingAddress?: string;
  shippingAddress?: string;
  total_amount: number;
  subtotal?: number;
  tax?: number;
  discount?: number;
  shipping_fee?: number;
  status: OrderStatus;
  payment_id?: string;
  payment_url?: string;
  payment_method?: string;
  paymentMode?: string;
  payment_status?: string;
  paidAmount?: number;
  balanceDue?: number;
  payments?: OfflineOrderPayment[];
  transaction_id?: string;
  items?: OrderItem[];
  created_at?: string;
  createdAt?: MilestoneTimestamp;
  updated_at?: string;
  updatedAt?: any;
  placedDate?: string;
  processingDate?: MilestoneTimestamp;
  warehouseRestockReviewRequired?: boolean;
  restocked?: boolean;
  shippedDate?: MilestoneTimestamp;
  outForDeliveryDate?: MilestoneTimestamp;
  deliveredDate?: MilestoneTimestamp;
  // Transient normalized scan from the existing tracking response, not written
  // back to Firestore by Inventory.
  last_tracking_event?: TrackingEvent | null;
  cancelledDate?: string;
  returnedDate?: string;
  processing_at?: string;
  shipped_at?: string;
  delivered_at?: string;
  cancelled_at?: string;
  returned_at?: string;
  shipping_method?: string;
  orderChannel?: "online" | "offline";
  pricingMode?: string;
  distributorId?: string;
  distributorSnapshot?: {
    id?: string;
    name?: string;
    category?: string;
    phone?: string;
    email?: string;
    gstin?: string;
    state?: string;
    address?: string;
  };
  notes?: string;
  invoiceUrl?: string;
  invoiceNumber?: string;
  invoiceDate?: any;
}

export interface Shipment {
  tracking_number?: string | null;
  carrier?: string | null;
  customer_track_url?: string | null;
  shipmentBooking?: { state: "pending" | "review" | "rejected" | "booked" };
  estimated_delivery_date?: string | null;
  estimated_delivery_source?: string | null;
  logistics?: {
    awb_number?: string;
    carrier?: string;
    customer_track_url?: string;
    status_display?: string;
    status?: string;
    picked_at?: unknown;
    milestone_sources?: Partial<Record<CarrierMilestone, string>>;
    last_updated?: unknown;
    last_location?: string;
    last_comment?: string;
    estimated_delivery_date?: string | null;
  } | null;
}

export interface TrackingEvent {
  status: string;
  status_code: string;
  timestamp: string;
  location?: string | null;
  description?: string | null;
}

export interface TrackingInfo {
  order_id: string;
  order_status: string;
  tracking_number: string | null;
  carrier: string | null;
  status: string;
  status_code: string | null;
  customer_track_url: string | null;
  estimated_delivery_date: string | null;
  last_tracking_event: TrackingEvent | null;
  pickup_confirmed: boolean;
  picked_at: string | null;
  createdAt?: MilestoneTimestamp;
  created_at?: string | null;
  processingDate?: MilestoneTimestamp;
  shippedDate?: MilestoneTimestamp;
  outForDeliveryDate?: MilestoneTimestamp;
  deliveredDate?: MilestoneTimestamp;
  logistics: Shipment["logistics"];
  history: TrackingEvent[];
  refresh: "ok" | "failed" | "cooldown" | "stale" | "superseded" | "skipped";
}

export interface CreateOrderPayload {
  address_id: string;
  items: Array<{
    product_id: string;
    variant_id?: string;
    quantity: number;
  }>;
}

export interface UpdateOrderStatusPayload {
  status: OrderStatus;
  deliveryCity?: string;
}

export interface CreateOfflineOrderPayload {
  requestId: string;
  distributorId: string;
  items: Array<{
    productId: string;
    variantId: string;
    quantity: number;
    unit_price: number;
  }>;
  shipping_fee?: number;
  payment_method: string;
  payment_status: "Pending" | "Partial" | "Paid";
  paid_amount?: number;
  payment_date?: string;
  transaction_id?: string;
  notes?: string;
  initialStatus?: "Placed" | "Delivered";
}

export interface RecordOfflinePaymentPayload {
  requestId: string;
  paidDate: string;
  amount: number;
  paymentMode: "Online" | "Offline";
  transactionId?: string;
  notes?: string;
}

export interface RecordOfflinePaymentResponse {
  id: string;
  replayed: boolean;
  payment_status: "Pending" | "Partial" | "Paid";
  paidAmount: number;
  balanceDue: number;
  payment_method: string;
  transaction_id?: string;
  payments: OfflineOrderPayment[];
}

export interface CreateOfflineOrderResponse {
  message: string;
  orderId: string;
  orderNumber: string;
}

export interface OrderListResponse {
  orders: Order[];
  total: number;
}
