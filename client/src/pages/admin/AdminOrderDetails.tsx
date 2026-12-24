import { orderPricing, rupees } from "../../orderPricing";
import { deliveryCityFor } from "../../utils/deliveryCity";
import React, { useEffect, useRef, useState, useMemo } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { canDownloadInvoice, orderApi } from "../../services/api/orderApi";
import { DeliveryTracking } from "../../components/admin/DeliveryTracking";
import { OrderProgress } from "../../components/admin/OrderProgress";
import { mergeRefreshedOrder } from "../../utils/shipment";
import { canManuallySetStatus, isShadowfaxManaged, SHADOWFAX_MANAGED_MESSAGE } from "../../utils/orderProgress";
import { OrderCancellationNotice } from "../../components/admin/OrderCancellationNotice";
import { OrderRefundNotice } from "../../components/admin/OrderRefundNotice";
import {
  computeOfflineOrderPaymentSummary,
  offlinePaymentBadgeClasses,
  RecordOfflinePaymentModal,
} from "../../components/admin/RecordOfflinePaymentModal";
import type { OfflineOrderPaymentTarget } from "../../components/admin/RecordOfflinePaymentModal";
import { productApi } from "../../services/api/productApi";
import type { Order, OrderStatus, OrderItem } from "../../types/order";
import { toast } from "react-toastify";
import { auth } from "../../services/firebase/firebase";
import PageHeader from "../../components/common/PageHeader";
import Loader from "../../components/common/Loader";
import {
  Package,
  Truck,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Clock,
  Copy,
  Check,
  Download,
  ExternalLink,
  MapPin,
  Phone,
  Mail,
  User,
  CreditCard,
  Tag,
  ZoomIn,
  Edit3,
  X,
  AlertCircle,
  Layers,
} from "lucide-react";
import { AssistedLifecycleBanner, AssistedPaymentSection } from "../../components/admin/assisted/AssistedPaymentSection";
import { isAssistedFulfillableOrder, isAssistedOrder } from "../../utils/assistedOrder";

const ORDER_STATUSES: { status: OrderStatus; label: string; desc: string }[] = [
  { status: "placed", label: "Placed", desc: "Order has been received" },
  { status: "processing", label: "Processing", desc: "Book Shadowfax pickup for this order" },
  { status: "shipped", label: "Shipped", desc: "Handed over to delivery courier" },
  { status: "out for delivery", label: "Out for Delivery", desc: "En route to the customer" },
  { status: "delivered", label: "Delivered", desc: "Successfully delivered to customer" },
  { status: "cancelled", label: "Cancelled", desc: "Order cancelled & items restocked" },
  { status: "returned", label: "Returned", desc: "Returned by customer" },
];

// Helper to safely parse dates from Firestore, ISO, or epoch
const parseDate = (val: any): Date | null => {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  if (typeof val?.toDate === "function") return val.toDate();
  if (typeof val?.seconds === "number") return new Date(val.seconds * 1000);
  if (typeof val?._seconds === "number") return new Date(val._seconds * 1000);
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d;
};

// Formatter for full dates: "2 November 2026 at 12:15 pm"
const formatFullDate = (val: any): string => {
  const d = parseDate(val);
  if (!d) return "N/A";
  const dateStr = d.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const timeStr = d.toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).toLowerCase();
  return `${dateStr} at ${timeStr}`;
};

const AdminOrderDetailsPage: React.FC = () => {
  const params = useParams();
  const navigate = useNavigate();
  const [order, setOrder] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentOrderId, setCurrentOrderId] = useState<string | null>(null);

  // Status modal state
  const [isStatusModalOpen, setIsStatusModalOpen] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [newStatus, setNewStatus] = useState<OrderStatus | null>(null);
  const [deliveryCity, setDeliveryCity] = useState("");

  // Product images cache: maps productId -> main image URL
  const [productImages, setProductImages] = useState<Record<string, string>>({});
  const [imageZoomUrl, setImageZoomUrl] = useState<string | null>(null);
  const [imageZoomTitle, setImageZoomTitle] = useState<string>("");

  const invoiceAvailable = canDownloadInvoice(order?.status, order);
  const [downloadingInvoice, setDownloadingInvoice] = useState(false);
  const [retryingAssistedLink, setRetryingAssistedLink] = useState(false);
  const [sendingAssistedSms, setSendingAssistedSms] = useState(false);
  const [checkingAssistedStatus, setCheckingAssistedStatus] = useState(false);
  const [cancellingUnpaidAssisted, setCancellingUnpaidAssisted] = useState(false);

  const handleDownloadInvoice = async () => {
    if (!order) return;
    try {
      setDownloadingInvoice(true);
      await orderApi.downloadInvoiceFile(order.id, order.orderNumber);
      toast.success("Invoice downloaded successfully");
    } catch (err: any) {
      console.error("Failed to download invoice:", err);
      toast.error("Failed to download invoice PDF");
    } finally {
      setDownloadingInvoice(false);
    }
  };

  // Copy tooltip state
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const orderFetchSeqRef = useRef(0);
  const [paymentModalOrder, setPaymentModalOrder] = useState<OfflineOrderPaymentTarget | null>(null);

  const copyToClipboard = (text: string, key: string) => {
    if (!text || text === "N/A") return;
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    toast.success(`Copied: ${text}`);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  useEffect(() => {
    const orderId = params.orderId || params.id;
    if (!orderId) {
      setLoading(false);
      setError("Order ID is missing from URL parameters");
      return;
    }

    setCurrentOrderId(orderId);
    fetchOrderDetails(orderId);
  }, [params.orderId, params.id]);

  const fetchOrderDetails = async (id: string, options?: { silent?: boolean }) => {
    if (!auth.currentUser) {
      if (!options?.silent) {
        setError("Authentication required");
        setLoading(false);
      }
      return;
    }

    const reqId = ++orderFetchSeqRef.current;

    try {
      if (!options?.silent) {
        setLoading(true);
        setError(null);
      }
      const orderData = await orderApi.getOrderById(id);
      if (reqId !== orderFetchSeqRef.current) return;

      if (!orderData) {
        throw new Error("Order not found");
      }

      const normalizedOrder: Order = {
        ...orderData,
        status: (orderData.status?.toLowerCase() || "placed") as OrderStatus,
      };

      setOrder((prev) => mergeRefreshedOrder(prev, normalizedOrder));
      setNewStatus(canManuallySetStatus(normalizedOrder, normalizedOrder.status) ? normalizedOrder.status : null);
      setDeliveryCity(deliveryCityFor(normalizedOrder));

      // Resolve product images asynchronously if missing from items
      resolveMissingProductImages(normalizedOrder.items || []);
    } catch (err: any) {
      if (reqId !== orderFetchSeqRef.current) return;
      console.error("Failed to fetch order details:", err);
      if (!options?.silent) {
        setError(err.message || "Failed to fetch order details");
      }
      toast.error(err.message || "Failed to fetch order details");
    } finally {
      if (!options?.silent && reqId === orderFetchSeqRef.current) {
        setLoading(false);
      }
    }
  };

  // Fetch product images for items that do not have an image
  const resolveMissingProductImages = async (items: OrderItem[]) => {
    const imagesToFetch: Record<string, string> = {};
    const missingProductIds = new Set<string>();

    for (const item of items) {
      const pId = item.product_id || item.productId;
      if (!pId) continue;

      if (item.image) {
        imagesToFetch[pId] = item.image;
        continue;
      }

      if (!productImages[pId]) {
        missingProductIds.add(pId);
      }
    }

    if (missingProductIds.size > 0) {
      await Promise.all(
        Array.from(missingProductIds).map(async (pId) => {
          try {
            const product = await productApi.getProductById(pId);
            const resolvedImg =
              product.images?.main ||
              (Array.isArray(product.images?.gallery) ? product.images.gallery[0] : null) ||
              product.images?.banner ||
              (product as any)?.image;

            if (resolvedImg) {
              imagesToFetch[pId] = resolvedImg;
            }
          } catch (err) {
            console.warn(`Could not resolve image for product ${pId}`, err);
          }
        })
      );
    }

    if (Object.keys(imagesToFetch).length > 0) {
      setProductImages((prev) => ({ ...prev, ...imagesToFetch }));
    }
  };

  const handleStatusSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentOrderId || !auth.currentUser) {
      toast.error("Cannot update status: Missing order ID or not authenticated");
      return;
    }
    if (!order || !newStatus || !canManuallySetStatus(order, newStatus)) {
      toast.error(order && isShadowfaxManaged(order) ? SHADOWFAX_MANAGED_MESSAGE : "Select a status.");
      return;
    }

    try {
      setUpdatingStatus(true);
      const booking = await orderApi.updateOrderStatus(currentOrderId, {
        status: newStatus,
        deliveryCity: newStatus === "processing" ? deliveryCity.trim() : undefined,
      });

      if (booking?.awb) {
        if (booking.invoiceStatus === "pending") toast.warning("Invoice pending - use Download Invoice to retry.");
        if (booking.invoiceStatus === "issued") toast.success("Invoice ready in Sales Reports.");
        setOrder((prev) =>
          prev && prev.id === currentOrderId
            ? {
                ...prev,
                status: "processing",
                tracking_number: prev.tracking_number || booking.awb,
                carrier: prev.carrier || "Shadowfax",
                shipmentBooking: { state: "booked" },
                ...(booking.estimated_delivery_date
                  ? {
                      estimated_delivery_date: booking.estimated_delivery_date,
                      estimated_delivery_source: booking.estimated_delivery_source || "shadowfax_booking",
                    }
                  : {}),
                logistics: {
                  ...prev.logistics,
                  awb_number: prev.logistics?.awb_number || booking.awb,
                  carrier: prev.logistics?.carrier || "Shadowfax",
                  ...(booking.estimated_delivery_date
                    ? { estimated_delivery_date: booking.estimated_delivery_date }
                    : {}),
                },
              }
            : prev
        );
        toast.success(`${booking.existing ? "Already booked" : "Shadowfax booked"} · AWB ${booking.awb}`);
      } else if (newStatus === "cancelled") {
        toast.success(
          isAssistedOrder(order) && order.stockDeductionStatus !== "deducted"
            ? "Order cancelled cleanly. Payment link cancelled with zero stock restoration."
            : "Order cancelled. Inventory has been restocked."
        );
        // Stock is restored atomically by the status endpoint; stock pages read fresh data when opened.
      } else {
        if (booking?.invoiceStatus === "pending") {
          toast.warning("Order status updated. Invoice pending — use Download Invoice to retry.");
        } else {
          toast.success(`Order status updated to ${newStatus}${booking?.invoiceStatus === "issued" ? ". Invoice ready." : ""}`);
        }
      }

      setIsStatusModalOpen(false);
      await fetchOrderDetails(currentOrderId, { silent: true });
    } catch (err: any) {
      console.error("Failed to update status:", err);
      toast.error(err.response?.data?.message || err.message || "Failed to update order status");
    } finally {
      setUpdatingStatus(false);
    }
  };

  // Calculation helpers
  const financialSummary = useMemo(() => orderPricing(order), [order]);
  const isOfflineOrder = Boolean(order && (order.orderChannel === "offline" || order.distributorId));
  const assistedOrder = isAssistedOrder(order);
  const assistedFulfillable = isAssistedFulfillableOrder(order);
  const offlinePayment = useMemo(() => computeOfflineOrderPaymentSummary(order), [order]);

  const handleRetryOrRegenerateAssistedLink = async (regenerateIfTerminal: boolean) => {
    if (!currentOrderId) return;
    setRetryingAssistedLink(true);
    try {
      await orderApi.retryAssistedPaymentLink(currentOrderId, { regenerateIfTerminal });
      toast.success(regenerateIfTerminal ? "Generated fresh Razorpay Payment Link." : "Recovered Razorpay Payment Link.");
      await fetchOrderDetails(currentOrderId, { silent: true });
    } catch (err: any) {
      toast.error(err.response?.data?.message || err.message || "Failed to generate payment link.");
    } finally {
      setRetryingAssistedLink(false);
    }
  };

  const handleSendAssistedSms = async () => {
    if (!currentOrderId) return;
    setSendingAssistedSms(true);
    try {
      await orderApi.sendAssistedPaymentLinkSms(currentOrderId);
      toast.success(`Payment link sent via SMS to ${order?.customerPhone || "customer"}.`);
      await fetchOrderDetails(currentOrderId, { silent: true });
    } catch (err: any) {
      toast.error(err.response?.data?.message || err.message || "Failed to send SMS.");
    } finally {
      setSendingAssistedSms(false);
    }
  };

  const handleCheckAssistedPaymentStatus = async () => {
    if (!currentOrderId) return;
    setCheckingAssistedStatus(true);
    try {
      const res = await orderApi.checkAssistedPaymentStatus(currentOrderId);
      const syncStatus = res?.syncResult?.status;
      if (syncStatus === "fulfilled") {
        toast.success("Payment verified & packed stock deducted! Order moved to Placed.");
      } else if (syncStatus === "stock_review") {
        toast.warning("Payment received, but insufficient packed stock moved order to Payment Review.");
      } else if (syncStatus === "terminal") {
        toast.info(`Payment link is ${res.syncResult.linkState || "expired"}.`);
      } else if (syncStatus === "reconciliation_required" || syncStatus === "incident") {
        toast.error("Payment event requires manual reconciliation. Details updated below.");
      } else {
        toast.info("Checked Razorpay: payment still pending.");
      }
      await fetchOrderDetails(currentOrderId, { silent: true });
    } catch (err: any) {
      toast.error(err.response?.data?.message || err.message || "Failed to check Razorpay payment status.");
    } finally {
      setCheckingAssistedStatus(false);
    }
  };

  const handleCancelUnpaidAssistedOrder = async () => {
    if (!currentOrderId) return;
    setCancellingUnpaidAssisted(true);
    try {
      await orderApi.updateOrderStatus(currentOrderId, { status: "cancelled" });
      toast.success("Unpaid order cancelled & active Payment Link closed cleanly.");
      await fetchOrderDetails(currentOrderId, { silent: true });
    } catch (err: any) {
      toast.error(err.response?.data?.message || err.message || "Failed to cancel unpaid order.");
    } finally {
      setCancellingUnpaidAssisted(false);
    }
  };

  const getStatusBadge = (status: OrderStatus) => {
    switch (status) {
      case "awaiting payment":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
            <Clock className="w-3.5 h-3.5" /> Awaiting Payment
          </span>
        );
      case "payment review":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-800 border border-rose-300">
            <AlertCircle className="w-3.5 h-3.5" /> Payment Review
          </span>
        );
      case "placed":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
            <Package className="w-3.5 h-3.5" /> Placed
          </span>
        );
      case "processing":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
            <Clock className="w-3.5 h-3.5" /> Processing
          </span>
        );
      case "shipped":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
            <Truck className="w-3.5 h-3.5" /> Shipped
          </span>
        );
      case "out for delivery":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200">
            <Truck className="w-3.5 h-3.5" /> Out for Delivery
          </span>
        );
      case "returning":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-orange-50 text-orange-700 border border-orange-200">
            <RotateCcw className="w-3.5 h-3.5" /> Returning
          </span>
        );
      case "return requested":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
            <RotateCcw className="w-3.5 h-3.5" /> Return Requested
          </span>
        );
      case "delivered":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <CheckCircle2 className="w-3.5 h-3.5" /> Delivered
          </span>
        );
      case "cancelled":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-red-50 text-red-700 border border-red-200">
            <XCircle className="w-3.5 h-3.5" /> Cancelled
          </span>
        );
      case "returned":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-purple-50 text-purple-700 border border-purple-200">
            <RotateCcw className="w-3.5 h-3.5" /> Returned
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-gray-100 text-gray-700">
            {status}
          </span>
        );
    }
  };

  if (loading && !error) {
    return <Loader fullscreen text="Loading order details..." />;
  }

  if (error || !order) {
    return (
      <div className="container mx-auto p-4 sm:p-6 max-w-5xl">
        <div className="bg-red-50 border border-red-200 rounded-xl p-6 shadow-sm">
          <div className="flex items-start gap-4">
            <div className="p-2 bg-red-100 rounded-lg text-red-600">
              <AlertCircle className="w-6 h-6" />
            </div>
            <div className="flex-1">
              <h3 className="text-lg font-semibold text-red-800">Order Not Found</h3>
              <p className="text-sm text-red-600 mt-1">{error || "Could not retrieve order details."}</p>
              <p className="text-xs text-red-500 font-mono mt-1">ID: {currentOrderId || "Not specified"}</p>
              <div className="mt-4 flex gap-3">
                {currentOrderId && (
                  <button
                    onClick={() => fetchOrderDetails(currentOrderId)}
                    className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 text-sm font-medium transition cursor-pointer"
                  >
                    Try Again
                  </button>
                )}
                <button
                  onClick={() => navigate("/admin/orders")}
                  className="px-4 py-2 bg-white border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 text-sm font-medium transition cursor-pointer"
                >
                  Back to Orders
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6 max-w-7xl">
      {/* Top Header */}
      <PageHeader
        title={`Order #${order.orderNumber || order.id}`}
        description={`Placed on ${formatFullDate(order.created_at || (order as any).createdAt)}${
          order.orderChannel === "offline" || order.distributorId
            ? " · Distributor Order"
            : assistedOrder
            ? " · Admin Assisted Order"
            : ""
        }`}
        onBack={() => navigate(assistedOrder ? "/admin/orders?tab=assisted" : "/admin/orders")}
        backText="Back to Orders"
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              onClick={() => copyToClipboard(order.orderNumber || order.id, "order-number")}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-medium rounded-lg bg-gray-100 text-gray-700 hover:bg-gray-200 transition cursor-pointer"
              title="Copy Order Number"
            >
              {copiedKey === "order-number" ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
              <span>{copiedKey === "order-number" ? "Copied Number" : "Copy Order Number"}</span>
            </button>

            <button
              disabled={(isOfflineOrder && ["cancelled", "returned", "lost"].includes(order.status)) || (assistedOrder && !assistedFulfillable && !["awaiting payment", "payment review"].includes(order.status))}
              onClick={() => {
                setNewStatus(canManuallySetStatus(order, order.status) ? order.status : null);
                setDeliveryCity(deliveryCityFor(order));
                setIsStatusModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Edit3 className="w-4 h-4" />
              <span>{isOfflineOrder ? "Manage Sale" : "Update Status"}</span>
            </button>
          </div>
        }
      />

      {assistedOrder && (
        <AssistedLifecycleBanner
          order={order}
          retryingLink={retryingAssistedLink}
          cancellingUnpaid={cancellingUnpaidAssisted}
          onRetryOrRegenerateLink={handleRetryOrRegenerateAssistedLink}
          onCancelUnpaidOrder={handleCancelUnpaidAssistedOrder}
        />
      )}

      {/* Cancelled / Returned Notice */}
      {order.status === "cancelled" && (
        <OrderCancellationNotice
          order={order}
          cancelledDateText={order.cancelledDate ? formatFullDate(order.cancelledDate) : undefined}
        />
      )}
      <OrderRefundNotice order={order} />

      {order.status === "returned" && (
        <div className="bg-purple-50 border border-purple-200 rounded-xl p-4 flex items-center gap-3 shadow-sm">
          <div className="p-2 bg-purple-100 text-purple-600 rounded-lg">
            <RotateCcw className="w-5 h-5" />
          </div>
          <div>
            <p className="text-sm font-semibold text-purple-800">This order was returned</p>
            <p className="text-xs text-purple-600">
              {order.returnedDate && `Return recorded on ${formatFullDate(order.returnedDate)}.`}
            </p>
          </div>
        </div>
      )}

      {!isOfflineOrder && <OrderProgress order={order} />}

      {/* Main Content Layout: Two Columns matching the design */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column (Items & Delivery Address) - 7 cols on large screens */}
        <div className="lg:col-span-7 space-y-6">
          {/* Items Card */}
          <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
              <h3 className="text-base sm:text-lg font-bold text-gray-900 flex items-center gap-2">
                <span>Items ({order.items?.length || 0})</span>
              </h3>
              <span className="text-xs font-medium text-gray-500 bg-gray-100 px-2.5 py-1 rounded-full">
                {financialSummary.totalUnits} {financialSummary.totalUnits === 1 ? "unit" : "units"} total
              </span>
            </div>

            <div className="divide-y divide-gray-100">
              {order.items && order.items.length > 0 ? (
                order.items.map((item, idx) => {
                  const pId = item.product_id || item.productId || "";
                  const resolvedImage =
                    item.image ||
                    item.imageUrl ||
                    productImages[pId] ||
                    null;

                  const { unitSelling, unitMrp, qty, itemSavings, itemTotal } = financialSummary.lines[idx];
                  const gstPct = item.gstPercentage ?? 5;

                  return (
                    <div key={item.id || idx} className="p-6 transition hover:bg-gray-50/70">
                      <div className="flex flex-col sm:flex-row items-start gap-4 sm:gap-5">
                        {/* Original Product Image Preview with Zoom */}
                        <div
                          onClick={() => {
                            if (resolvedImage) {
                              setImageZoomUrl(resolvedImage);
                              setImageZoomTitle(item.name || item.productName || "Product Image");
                            }
                          }}
                          className={`relative w-24 h-24 sm:w-28 sm:h-28 rounded-xl bg-gray-50 border border-gray-200 overflow-hidden flex-shrink-0 flex items-center justify-center group ${
                            resolvedImage ? "cursor-zoom-in" : ""
                          }`}
                        >
                          {resolvedImage ? (
                            <>
                              <img
                                src={resolvedImage}
                                alt={item.name || "Product"}
                                className="w-full h-full object-contain p-1.5 transition-transform duration-200 group-hover:scale-105"
                                onError={(e) => {
                                  // Fallback to placeholder if url fails
                                  (e.target as HTMLElement).style.display = "none";
                                  const parent = (e.target as HTMLElement).parentElement;
                                  if (parent) {
                                    const fallback = parent.querySelector(".img-fallback");
                                    if (fallback) fallback.classList.remove("hidden");
                                  }
                                }}
                              />
                              <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                                <ZoomIn className="w-5 h-5 drop-shadow" />
                              </div>
                            </>
                          ) : null}

                          {/* Fallback display if no image */}
                          <div className={`img-fallback w-full h-full flex flex-col items-center justify-center text-gray-400 bg-gray-50 p-2 text-center ${resolvedImage ? "hidden" : ""}`}>
                            <Package className="w-8 h-8 text-gray-300 mb-1" />
                            <span className="text-[10px] text-gray-400 font-medium">No Image</span>
                          </div>

                          <div className="absolute top-1.5 right-1.5 bg-black/70 backdrop-blur-xs text-white text-[10px] font-semibold px-1.5 py-0.5 rounded-md shadow-xs">
                            x{qty}
                          </div>
                        </div>

                        {/* Item Details */}
                        <div className="flex-1 min-w-0 space-y-2">
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                            <div>
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {item.itemType === "combo" || item.comboId ? (
                                  <>
                                    <h4 className="font-bold text-gray-900 text-base sm:text-lg">
                                      {item.name || item.comboName || "Combo Bundle"}
                                    </h4>
                                    <span className="inline-flex items-center gap-1 rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                                      <Layers className="w-3 h-3" /> Combo
                                    </span>
                                  </>
                                ) : pId ? (
                                  <Link
                                    to={`/admin/products/${pId}`}
                                    className="font-bold text-gray-900 hover:text-blue-600 transition-colors text-base sm:text-lg flex items-center gap-1 group"
                                  >
                                    <span>{item.name || item.productName || "Product Item"}</span>
                                    <ExternalLink className="w-3.5 h-3.5 text-gray-400 group-hover:text-blue-600 transition-colors opacity-0 group-hover:opacity-100" />
                                  </Link>
                                ) : (
                                  <h4 className="font-bold text-gray-900 text-base sm:text-lg">
                                    {item.name || item.productName || "Product Item"}
                                  </h4>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-xs sm:text-sm text-gray-600">
                                <span>
                                  {item.itemType === "combo" || item.comboId ? "Bundle:" : "Variant:"}{" "}
                                  <span className="font-medium text-gray-900">
                                    {item.itemType === "combo" || item.comboId
                                      ? (item.componentsSnapshot || [])
                                          .map((c) => `${c.quantity}× ${c.productName || c.productId} ${c.variantName || c.variantId}`)
                                          .join(" + ") || "Combo Package"
                                      : item.variant_name || item.weight || "Standard"}
                                  </span>
                                </span>
                                <span className="text-gray-300">•</span>
                                <span>
                                  Qty: <span className="font-medium text-gray-900">{qty}</span>
                                </span>
                                {item.hsn && (
                                  <>
                                    <span className="text-gray-300">•</span>
                                    <span>HSN: <span className="font-medium">{item.hsn}</span></span>
                                  </>
                                )}
                              </div>

                              <div className="mt-1 text-xs text-gray-500 font-medium">
                                Includes {gstPct}% GST
                              </div>
                            </div>

                            {/* Item Subtotal for row */}
                            <div className="sm:text-right">
                              <div className="text-base sm:text-lg font-bold text-gray-900">
                                {rupees(itemTotal)}
                              </div>
                              <div className="text-xs text-gray-400">
                                ({rupees(unitSelling)} × {qty})
                              </div>
                            </div>
                          </div>

                          {/* Pricing Badges: MRP, UniVillage Member, Savings */}
                          <div className="pt-1 flex flex-wrap items-center gap-3">
                            {unitMrp > unitSelling && (
                              <span className="text-sm text-gray-400 line-through">
                                {rupees(unitMrp)}
                              </span>
                            )}

                            <span className="text-sm font-semibold text-emerald-700">
                              {financialSummary.isMemberOrder ? "UniVillage Member" : "Sale price"}: {rupees(unitSelling)}
                            </span>

                            {itemSavings > 0 && (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200">
                                <Tag className="w-3 h-3" /> Customer Saves: {rupees(itemSavings)}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="p-8 text-center text-gray-400">
                  <Package className="w-10 h-10 mx-auto text-gray-300 mb-2" />
                  <p className="text-sm font-medium">No items found in this order.</p>
                </div>
              )}
            </div>
          </div>

          {/* Delivery Address Card */}
          <div className="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm">
            <div className="flex items-center justify-between pb-4 border-b border-gray-100">
              <h3 className="text-base sm:text-lg font-bold text-gray-900 flex items-center gap-2">
                <MapPin className="w-5 h-5 text-gray-500" />
                <span>Delivery Recipient and Address</span>
              </h3>
              {order.userId && (
                <Link
                  to={`/admin/customers/${order.userId}`}
                  className="text-xs font-medium text-blue-600 hover:text-blue-800 flex items-center gap-1"
                >
                  <User className="w-3.5 h-3.5" /> View Customer
                </Link>
              )}
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <p className="text-base font-bold text-gray-900">
                  {order.address?.first_name || order.address?.last_name
                    ? `${order.address.first_name || ""} ${order.address.last_name || ""}`.trim()
                    : order.address?.name || "Recipient unavailable"}
                </p>

                {order.address?.phone && (
                  <div className="flex items-center gap-2 text-sm text-gray-700 mt-1">
                    <Phone className="w-3.5 h-3.5 text-gray-400" />
                    <a
                      href={`tel:${order.address?.phone}`}
                      className="hover:text-blue-600 transition-colors font-medium"
                    >
                      {order.address?.phone}
                    </a>
                  </div>
                )}

                {order.address?.email && (
                  <div className="flex items-center gap-2 text-sm text-gray-700 mt-1">
                    <Mail className="w-3.5 h-3.5 text-gray-400" />
                    <a
                      href={`mailto:${order.address?.email}`}
                      className="hover:text-blue-600 transition-colors"
                    >
                      {order.address?.email}
                    </a>
                  </div>
                )}
              </div>

              {/* Address details */}
              <div className="bg-gray-50 rounded-xl p-4 border border-gray-100 text-sm text-gray-700 space-y-1">
                {order.address?.apartment && <p>{order.address.apartment}</p>}
                {(order.address?.street || order.address?.address) && (
                  <p>{order.address.street || order.address.address}</p>
                )}
                <p>
                  {[
                    order.address?.city,
                    order.address?.state ? `${order.address.state}${order.address.postal_code || order.address.pincode ? " - " + (order.address.postal_code || order.address.pincode) : ""}` : "",
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </p>
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mt-1">
                  {order.address?.country || "India"}
                </p>
              </div>
            </div>
          </div>

          {!isOfflineOrder && (assistedOrder && !assistedFulfillable ? (
            <div className="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-base sm:text-lg font-bold text-gray-900 flex items-center gap-2">
                  <Truck className="w-5 h-5 text-gray-400" />
                  <span>Delivery Tracking &amp; Shadowfax</span>
                </h3>
                <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-semibold text-gray-600">Locked</span>
              </div>
              <p className="text-xs text-gray-500">
                Shadowfax booking, shipping label printing, and tracking unlock automatically once Razorpay verifies payment and packed stock is deducted.
              </p>
            </div>
          ) : (
            <DeliveryTracking key={order.id} order={order} showShippingLabel={order.id === (params.orderId || params.id)}
              onEstimateSaved={order.id === (params.orderId || params.id) ? patch => {
                setOrder(prev => prev?.id === order.id ? { ...prev, ...patch } : prev);
              } : undefined} />
          ))}
        </div>

        {/* Right Column (Order Summary, Payment & Actions) - 5 cols on large screens */}
        <div className="lg:col-span-5 space-y-6">
          {/* Order Summary Card */}
          <div className="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm space-y-5">
            <h3 className="text-base sm:text-lg font-bold text-gray-900">Order Summary</h3>

            {/* Metadata Rows */}
            <div className="space-y-3 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-gray-500">Order Number</span>
                <span className="font-mono font-semibold text-gray-900">
                  {order.orderNumber || order.id}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-gray-500">Order Status</span>
                <div className="flex items-center gap-2">
                  {isOfflineOrder && !["cancelled", "returned", "lost"].includes(order.status) ? <span className="rounded-full bg-green-100 px-2 py-1 text-xs font-semibold text-green-800">Recorded</span> : getStatusBadge(order.status)}
                </div>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-gray-500">Order Date</span>
                <span className="font-medium text-gray-900 text-right">
                  {formatFullDate(order.created_at || (order as any).createdAt)}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-gray-500">Items</span>
                <span className="font-medium text-gray-900">
                  {order.items?.length || 0} items
                </span>
              </div>

              <div className="pt-2 border-t border-gray-100" />

              {/* Financial calculations */}
              <div className="flex items-center justify-between">
                <span className="text-gray-500">Original Price (MRP)</span>
                <span className="font-medium text-gray-900">
                  {rupees(financialSummary.mrpTotal)}
                </span>
              </div>

              {financialSummary.savings > 0 && (
                <div className="flex items-center justify-between text-emerald-700">
                  <span className="font-medium">{financialSummary.isMemberOrder ? "UniVillage Member Discount" : "Product Discount"}</span>
                  <span className="font-semibold">
                    - {rupees(financialSummary.savings)}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between">
                <span className="text-gray-500">Shipping</span>
                <span className="font-semibold text-emerald-700">
                  {financialSummary.shippingFee > 0
                    ? rupees(financialSummary.shippingFee)
                    : "FREE"}
                </span>
              </div>

              {financialSummary.adjustment !== 0 && (
                <div className="flex justify-between">
                  <span>{financialSummary.adjustmentLabel}</span>
                  <span>{financialSummary.adjustment > 0 ? "+" : "−"} {rupees(Math.abs(financialSummary.adjustment))}</span>
                </div>
              )}
              <div className="pt-2 border-t border-gray-100" />

              <div className="flex items-baseline justify-between pt-1">
                <span className="text-base font-bold text-gray-900">
                  Total <span className="text-xs font-normal text-gray-500">(including GST)</span>
                </span>
                <span className="text-2xl font-black text-gray-900">
                  {rupees(financialSummary.finalTotal)}
                </span>
              </div>
            </div>

            {/* Customer Savings Banner */}
            {financialSummary.savings > 0 && (
              <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl p-3 flex items-center justify-between text-sm font-semibold">
                <span>Customer savings on this order</span>
                <span className="text-emerald-700 font-bold">
                  {rupees(financialSummary.savings)}
                </span>
              </div>
            )}

            {/* Payment Information Section */}
            {assistedOrder ? (
              <AssistedPaymentSection
                order={order}
                sendingSms={sendingAssistedSms}
                checkingStatus={checkingAssistedStatus}
                retryingLink={retryingAssistedLink}
                onSendSms={handleSendAssistedSms}
                onCheckStatus={handleCheckAssistedPaymentStatus}
                onRetryOrRegenerateLink={handleRetryOrRegenerateAssistedLink}
              />
            ) : (
            <div className="pt-4 border-t border-gray-100 space-y-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-bold text-gray-900 text-sm flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-gray-500" />
                  <span>Payment Information</span>
                </h4>
                {isOfflineOrder &&
                  offlinePayment.balanceDue > 0 &&
                  !["cancelled", "returned"].includes(order.status) && (
                    <button
                      type="button"
                      onClick={() =>
                        setPaymentModalOrder({
                          id: order.id,
                          orderNumber: order.orderNumber,
                          distributorName: order.distributorSnapshot?.name || order.username,
                          total_amount: order.total_amount,
                          payment_status: order.payment_status,
                          paidAmount: order.paidAmount,
                          balanceDue: order.balanceDue,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white shadow-xs transition hover:bg-blue-700 cursor-pointer"
                    >
                      <CreditCard className="w-3.5 h-3.5" />
                      Record Payment
                    </button>
                  )}
              </div>

              <div className="bg-gray-50 rounded-xl p-3.5 space-y-2 border border-gray-100">
                <div className="flex items-center justify-between">
                  <span className="text-gray-500 text-xs">Method</span>
                  <span className="font-semibold text-gray-900 text-xs uppercase tracking-wider">
                    {order.payment_method || (isOfflineOrder ? "—" : "Online")}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-gray-500 text-xs">Status</span>
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ring-1 ${
                      isOfflineOrder
                        ? offlinePaymentBadgeClasses(offlinePayment.status)
                        : "bg-emerald-100 text-emerald-800 ring-emerald-200"
                    }`}
                  >
                    {isOfflineOrder ? offlinePayment.status : order.payment_status || (order.payment_id ? "Paid" : "Pending")}
                  </span>
                </div>

                {isOfflineOrder && (
                  <>
                    <div className="flex items-center justify-between pt-1 border-t border-gray-200/60">
                      <span className="text-gray-500 text-xs">Amount Received</span>
                      <span className="font-semibold text-emerald-700 text-xs tabular-nums">
                        {rupees(offlinePayment.paidAmount)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-gray-500 text-xs">Balance Due</span>
                      <span
                        className={`font-semibold text-xs tabular-nums ${
                          offlinePayment.balanceDue > 0 ? "text-amber-700" : "text-gray-900"
                        }`}
                      >
                        {rupees(offlinePayment.balanceDue)}
                      </span>
                    </div>
                  </>
                )}

                {(order.payment_id || order.transaction_id) && (
                  <div className="flex items-center justify-between pt-1 border-t border-gray-200/60">
                    <span className="text-gray-500 text-xs">Transaction ID</span>
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-xs font-medium text-gray-800">
                        {order.payment_id || order.transaction_id}
                      </span>
                      <button
                        onClick={() => copyToClipboard(order.payment_id || order.transaction_id || "", "tx-id")}
                        className="text-gray-400 hover:text-gray-600 cursor-pointer p-0.5"
                        title="Copy Transaction ID"
                      >
                        {copiedKey === "tx-id" ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {isOfflineOrder && (
                <div className="space-y-2">
                  <h5 className="text-xs font-semibold text-gray-700">
                    Payment History{order.payments?.length ? ` (${order.payments.length})` : ""}
                  </h5>
                  {order.payments && order.payments.length > 0 ? (
                    <div className="space-y-1.5">
                      {order.payments.map((payment, idx) => (
                        <div
                          key={payment.id}
                          className="rounded-lg border border-gray-200/80 bg-white px-3 py-2 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-gray-900">
                                {payment.isInitial ? "Initial" : `#${idx + 1}`}
                              </span>
                              {payment.paidDate && <span className="text-gray-500">{payment.paidDate}</span>}
                              {payment.paymentMode && (
                                <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">
                                  {payment.paymentMode}
                                </span>
                              )}
                            </div>
                            <span className="font-bold tabular-nums text-emerald-700">
                              {rupees(payment.amount)}
                            </span>
                          </div>
                          {payment.transactionId && (
                            <p className="font-mono text-[11px] text-gray-600 break-all">
                              Ref/UTR: {payment.transactionId}
                            </p>
                          )}
                          {payment.notes && <p className="text-[11px] text-gray-500">{payment.notes}</p>}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-gray-500">
                      {offlinePayment.balanceDue > 0
                        ? "No payments recorded yet. Click Record Payment when the distributor pays."
                        : "No payment history available."}
                    </p>
                  )}
                </div>
              )}
            </div>
            )}

            {/* Main Action: Download Invoice Button */}
            <div className="pt-2">
              <button
                onClick={handleDownloadInvoice}
                disabled={!invoiceAvailable || downloadingInvoice}
                className="w-full py-3.5 px-4 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white rounded-xl font-semibold text-sm flex items-center justify-center gap-2 shadow-sm hover:shadow transition-all cursor-pointer disabled:opacity-60"
              >
                <Download className="w-4 h-4" />
                <span>{downloadingInvoice ? "Downloading Invoice PDF..." : "Download Invoice"}</span>
              </button>
              {!invoiceAvailable && <p className="mt-2 text-xs text-gray-500">{isOfflineOrder ? "No issued invoice is available for this sale." : "Available for processing, shipped or delivered orders."}</p>}
            </div>
          </div>

          {/* Quick Customer / Distributor Card */}
          <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-sm space-y-3">
            <h4 className="text-sm font-bold text-gray-900 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <User className="w-4 h-4 text-gray-500" />
                <span>{order.orderChannel === "offline" || order.distributorId ? "Distributor Account" : "Customer Account"}</span>
              </span>
              {(order.orderChannel === "offline" || order.distributorId) && (
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                  Distributor Order
                </span>
              )}
            </h4>

            <div className="text-xs text-gray-600 space-y-1.5">
              <div className="flex justify-between gap-2">
                <span className="text-gray-400">Name:</span>
                <span className="font-medium text-gray-900 text-right">{order.username || "Profile unavailable"}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-gray-400">{order.distributorId ? "Phone:" : "Verified phone:"}</span>
                <span>{order.customerPhone || "Unavailable"}</span>
              </div>
              {order.distributorSnapshot?.gstin && (
                <div className="flex justify-between gap-2">
                  <span className="text-gray-400">GSTIN:</span>
                  <span className="font-mono text-gray-700">{order.distributorSnapshot.gstin}</span>
                </div>
              )}
              {order.notes && (
                <div className="pt-1 border-t border-gray-100">
                  <span className="text-gray-400 block">Notes:</span>
                  <p className="text-gray-700 mt-0.5">{order.notes}</p>
                </div>
              )}
              {!order.distributorId && (
                <div className="flex justify-between">
                  <span className="text-gray-400">User ID:</span>
                  <span className="font-mono text-gray-700">{order.userId ? `${order.userId.slice(0, 12)}...` : "N/A"}</span>
                </div>
              )}
            </div>

            {order.distributorId ? (
              <Link
                to={`/admin/distributors/${order.distributorId}`}
                className="w-full mt-2 py-2 px-3 bg-gray-50 hover:bg-gray-100 text-gray-700 border border-gray-200 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition"
              >
                <span>View Distributor Profile</span>
                <ExternalLink className="w-3 h-3 text-gray-400" />
              </Link>
            ) : (
              order.userId && (
                <Link
                  to={`/admin/customers/${order.userId}`}
                  className="w-full mt-2 py-2 px-3 bg-gray-50 hover:bg-gray-100 text-gray-700 border border-gray-200 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition"
                >
                  <span>View Customer Profile</span>
                  <ExternalLink className="w-3 h-3 text-gray-400" />
                </Link>
              )
            )}
          </div>
        </div>
      </div>

      {/* Image Zoom Modal */}
      {imageZoomUrl && (
        <div
          onClick={() => setImageZoomUrl(null)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 cursor-zoom-out"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl p-4 max-w-2xl w-full shadow-2xl relative animate-in fade-in zoom-in-95 duration-200"
          >
            <div className="flex items-center justify-between pb-3 border-b border-gray-100">
              <h4 className="font-bold text-gray-900 text-sm sm:text-base line-clamp-1">
                {imageZoomTitle || "Product Image"}
              </h4>
              <button
                onClick={() => setImageZoomUrl(null)}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="py-4 flex items-center justify-center bg-gray-50 rounded-xl my-2 max-h-[70vh] overflow-hidden">
              <img
                src={imageZoomUrl}
                alt={imageZoomTitle}
                className="max-h-[65vh] max-w-full object-contain rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <a
                href={imageZoomUrl}
                target="_blank"
                rel="noreferrer"
                className="px-3 py-1.5 text-xs font-semibold text-blue-600 hover:text-blue-800 flex items-center gap-1.5"
              >
                <span>Open Original in New Tab</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
              <button
                onClick={() => setImageZoomUrl(null)}
                className="px-4 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg text-xs font-semibold transition cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Status Update Modal */}
      {isStatusModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6 animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between pb-4 border-b border-gray-100">
              <div>
                <h3 className="text-lg font-bold text-gray-900">Update Order Status</h3>
                <p className="text-xs text-gray-500 mt-0.5">Order #{order.orderNumber || order.id}</p>
              </div>
              <button
                onClick={() => setIsStatusModalOpen(false)}
                className="p-1 text-gray-400 hover:text-gray-600 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleStatusSubmit} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wider mb-2">
                  Select Status
                </label>
                <div className="grid grid-cols-1 gap-2 max-h-60 overflow-y-auto pr-1">
                  {ORDER_STATUSES.filter(item => canManuallySetStatus(order, item.status)).map((item) => (
                    <label
                      key={item.status}
                      className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition ${
                        newStatus === item.status
                          ? "border-blue-600 bg-blue-50/60 ring-2 ring-blue-500/20"
                          : "border-gray-200 hover:border-gray-300 bg-white"
                      }`}
                    >
                      <input
                        type="radio"
                        name="order_status"
                        value={item.status}
                        checked={newStatus === item.status}
                        onChange={() => setNewStatus(item.status)}
                        className="mt-0.5 text-blue-600 focus:ring-blue-500"
                      />
                      <div className="flex-1">
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-bold text-gray-900">{item.label}</span>
                          {order.status === item.status && (
                            <span className="text-[10px] bg-gray-100 text-gray-600 font-semibold px-2 py-0.5 rounded">
                              Current
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-gray-500 mt-0.5">{item.desc}</p>
                      </div>
                    </label>
                  ))}
                </div>
                {isShadowfaxManaged(order) && <p className="mt-2 text-xs text-gray-600">{SHADOWFAX_MANAGED_MESSAGE}</p>}
              </div>

              {order.orderChannel !== "offline" && !order.distributorId && newStatus === "processing" && !order.tracking_number && !order.logistics?.awb_number && (
                <div className="rounded-xl bg-blue-50 p-3 text-sm text-blue-900">
                  Saving Processing books a Shadowfax pickup. The order stays Processing until pickup.
                  {order.address?.city?.trim() ? (
                    <p className="mt-2 font-medium">Delivery city · {order.address.city}</p>
                  ) : (
                    <label className="mt-2 block">Delivery city {deliveryCityFor(order) && "(suggested from PIN code)"}
                      <input required maxLength={50} pattern=".*\S.*" value={deliveryCity}
                        onChange={e => setDeliveryCity(e.target.value)}
                        className="mt-1 block w-full rounded-lg border bg-white px-3 py-2" />
                    </label>
                  )}
                </div>
              )}

              {newStatus === "cancelled" && order.status !== "cancelled" && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>
                    {assistedOrder && order.stockDeductionStatus !== "deducted"
                      ? "Cancelling this unpaid order cancels the Razorpay Payment Link cleanly and does not restore packed stock."
                      : `Cancelling this order will automatically restore stock for all ${financialSummary.totalUnits} items back to inventory.`}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setIsStatusModalOpen(false)}
                  disabled={updatingStatus}
                  className="px-4 py-2 border border-gray-300 text-gray-700 rounded-xl text-sm font-semibold hover:bg-gray-50 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updatingStatus || !newStatus || !canManuallySetStatus(order, newStatus)}
                  className="px-5 py-2 bg-blue-600 text-white rounded-xl text-sm font-semibold hover:bg-blue-700 transition shadow-sm cursor-pointer disabled:opacity-50"
                >
                  {updatingStatus ? "Updating..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <RecordOfflinePaymentModal
        order={paymentModalOrder}
        onClose={() => setPaymentModalOrder(null)}
        onSaved={() => {
          if (currentOrderId) void fetchOrderDetails(currentOrderId);
        }}
      />
    </div>
  );
};

export default AdminOrderDetailsPage;
