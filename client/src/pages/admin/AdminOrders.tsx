import React, { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { canDownloadInvoice, orderApi } from "../../services/api/orderApi";
import type { Order } from "../../types/order";
import { refundDisplay } from "../../utils/refundStatus";
import { deliveryCityFor } from "../../utils/deliveryCity";
import { ShipmentSummary } from "../../components/admin/DeliveryTracking";
import { awbOf, shipmentView, trackingUrl } from "../../utils/shipment";
import { labelEligibility, labelGenerationError } from "../../utils/shippingLabel";
import { canManuallySetStatus, isShadowfaxManaged, manualStatusOptions, SHADOWFAX_MANAGED_MESSAGE } from "../../utils/orderProgress";
import { computeOfflineOrderPaymentSummary, offlinePaymentBadgeClasses } from "../../components/admin/RecordOfflinePaymentModal";
import { FiTruck } from "react-icons/fi";
import { toast } from "react-toastify";
import { FiEye, FiSearch, FiCalendar, FiPrinter, FiDownload, FiLoader, FiPlus } from "react-icons/fi";
import { auth } from "../../services/firebase/firebase";
import DatePicker from "react-datepicker";
import "react-datepicker/dist/react-datepicker.css";
import PageHeader from "../../components/common/PageHeader";
import Loader from "../../components/common/Loader";
import {
  deriveAssistedPaymentBadge,
  formatInr,
  formatIstDateTime,
  isAssistedFulfillableOrder,
  isAssistedOnlineWorkflowOrder,
  isAssistedOrder,
} from "../../utils/assistedOrder";

function OrderAction({ label, orderId, children, className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  orderId: string;
}) {
  return (
    <span className="group relative inline-flex">
      <button
        type="button"
        aria-label={`${label} for order ${orderId}`}
        className={`inline-flex size-9 items-center justify-center rounded-lg text-lg transition-colors focus-visible:ring-2 disabled:opacity-50 ${className}`}
        {...props}
      >
        {children}
      </button>
      <span aria-hidden="true" className="pointer-events-none absolute bottom-full right-0 z-20 mb-1 hidden rounded-md bg-gray-900 px-2 py-1 text-xs text-white shadow-md group-hover:block group-focus-within:block">
        {label}
      </span>
    </span>
  );
}

const ORDER_STATUSES = [
  "awaiting payment",
  "payment review",
  "placed",
  "processing",
  "shipped",
  "out for delivery",
  "returning",
  "return requested",
  "lost",
  "delivered",
  "cancelled",
  "returned",
] as const;

// Helper functions for date and time formatting
const formatDate = (timestamp: any) => {
  if (!timestamp) return "-";
  try {
    let date;
    // Handle Firestore Timestamp
    if (timestamp?.seconds) {
      date = new Date(timestamp.seconds * 1000);
    } else {
      // Handle ISO string or number
      date = new Date(timestamp);
    }

    if (isNaN(date.getTime())) return "-";

    const day = String(date.getDate()).padStart(2, "0");
    const month = date.toLocaleString("default", { month: "short" });
    const year = date.getFullYear();

    return `${day}-${month}-${year}`;
  } catch (error) {
    console.error("Error formatting date:", error);
    return "-";
  }
};

const formatDateForDatePicker = (timestamp: any) => {
  if (!timestamp) return null;
  try {
    let date;
    if (timestamp?.seconds) {
      date = new Date(timestamp.seconds * 1000);
    } else {
      date = new Date(timestamp);
    }

    if (isNaN(date.getTime())) return null;

    // Set the time to start of day for consistent comparison
    date.setHours(0, 0, 0, 0);
    return date;
  } catch (error) {
    console.error("Error formatting date for picker:", error);
    return null;
  }
};

// const isSameDay = (date1: Date, date2: Date) => {
//   return (
//     date1.getFullYear() === date2.getFullYear() &&
//     date1.getMonth() === date2.getMonth() &&
//     date1.getDate() === date2.getDate()
//   );
// };

const AdminOrdersPage: React.FC = () => {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [paymentFilter, setPaymentFilter] = useState<string>("all");
  const [activeTab, setActiveTab] = useState<"online" | "offline" | "assisted">("online");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [startDate, setStartDate] = useState<Date | null>(null);
  const [endDate, setEndDate] = useState<Date | null>(null);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [revenueFilter, setRevenueFilter] = useState<boolean>(false);
  const [page, setPage] = useState(0);
  const [showAllOrders, setShowAllOrders] = useState(false);
  const ordersPerPage = 50;

  useEffect(() => {
    void fetchOrders();
  }, []);

  // Handle URL parameters for status filtering, revenue filtering, and date range
  useEffect(() => {
    const statusFromUrl = searchParams.get('status');
    const tabFromUrl = searchParams.get('tab');
    const revenueFromUrl = searchParams.get('revenue');
    const startDateFromUrl = searchParams.get('startDate');
    const endDateFromUrl = searchParams.get('endDate');

    if (tabFromUrl === 'offline' || tabFromUrl === 'online' || tabFromUrl === 'assisted') {
      setActiveTab(tabFromUrl);
    }

    if (statusFromUrl && ORDER_STATUSES.includes(statusFromUrl as any)) {
      setStatusFilter(statusFromUrl);
    }

    if (revenueFromUrl === 'true') {
      setRevenueFilter(true);
    }

    if (startDateFromUrl) {
      const startDate = new Date(startDateFromUrl + 'T00:00:00');
      if (!isNaN(startDate.getTime())) {
        setStartDate(startDate);
      }
    }

    if (endDateFromUrl) {
      const endDate = new Date(endDateFromUrl + 'T23:59:59');
      if (!isNaN(endDate.getTime())) {
        setEndDate(endDate);
      }
    }
  }, [searchParams]);

  const fetchOrders = async () => {
    if (!auth.currentUser) {
      setError("Authentication required");
      return;
    }

    try {
      setLoading(true);
      setError(null);
      const data = await orderApi.getAllOrdersForAdmin();
      setOrders(data);
    } catch (err: any) {
      console.error("Error fetching admin orders:", err);
      setError(err.message || "Failed to fetch orders");
      toast.error(err.message || "Failed to fetch orders");
    } finally {
      setLoading(false);
    }
  };

  const [printingId, setPrintingId] = useState<string | null>(null);
  const handlePrint = async (id: string) => {
    setPrintingId(id);
    try {
      await orderApi.printInvoice(id);
    } catch {
      toast.error("Could not print the invoice. Try downloading it from order details.");
    } finally {
      setPrintingId(null);
    }
  };

  const [printingLabelId, setPrintingLabelId] = useState<string | null>(null);
  const handlePrintShippingLabel = async (order: Order) => {
    const awb = awbOf(order);
    if (!awb || labelEligibility(order)) {
      toast.error("Shipping label is not eligible for this order.");
      return;
    }
    const popup = window.open("", "_blank");
    if (popup) popup.opener = null;
    setPrintingLabelId(order.id);
    try {
      const label = await orderApi.generateShippingLabel(order.id, awb);
      if (popup && !popup.closed) {
        popup.location.href = label.labelUrl;
      } else {
        window.open(label.labelUrl, "_blank", "noopener,noreferrer");
      }
    } catch (error: unknown) {
      if (popup && !popup.closed) popup.close();
      toast.error(labelGenerationError(error));
    } finally {
      setPrintingLabelId(null);
    }
  };

  const [deliveryCities, setDeliveryCities] = useState<Record<string, string>>({});
  const [savingStatusId, setSavingStatusId] = useState<string | null>(null);
  const handleStatusUpdate = async (
    orderId: string,
    status: Order["status"],
    cityValue?: string
  ) => {
    const order = orders.find(item => item.id === orderId);
    if (!order || !canManuallySetStatus(order, status)) {
      toast.error(order ? SHADOWFAX_MANAGED_MESSAGE : "Order not found");
      return;
    }
    try {
      setSavingStatusId(orderId);
      const booking = await orderApi.updateOrderStatus(orderId, {
        status, deliveryCity: status === "processing" ? (cityValue ?? "").trim() : undefined,
      });
      await fetchOrders();
      
      // Show specific message for cancellation and refresh inventory
      if (booking?.awb) {
        if (booking.invoiceStatus === "pending") toast.warning("Invoice pending - use Download Invoice in order details to retry.");
        if (booking.invoiceStatus === "issued") toast.success("Invoice ready in Sales Reports.");
        toast.success(`${booking.existing ? "Already booked" : "Shadowfax booked"} · AWB ${booking.awb}`);
      } else if (status.toLowerCase() === 'cancelled') {
        toast.success("Order cancelled successfully. Inventory has been restocked.");
        // Stock is restored atomically by the status endpoint; stock pages read fresh data when opened.
      } else {
        if (booking?.invoiceStatus === "pending") {
          toast.warning("Order status updated. Invoice pending — use Download Invoice in order details to retry.");
        } else {
          toast.success(booking?.invoiceStatus === "issued" ? "Order status updated. Invoice ready." : "Order status updated successfully");
        }
      }
    } catch (err: any) {
      console.error("Failed to update order status:", err);
      toast.error(err.response?.data?.message || err.message || "Failed to update order status");
    } finally {
      setSavingStatusId(null);
    }
  };

  const { onlineCount, offlineCount, assistedCount } = useMemo(() => {
    let online = 0;
    let offline = 0;
    let assisted = 0;
    for (const order of orders) {
      if (order.orderChannel === "offline" || Boolean(order.distributorId)) {
        offline += 1;
      } else if (isAssistedOrder(order)) {
        assisted += 1;
        if (isAssistedOnlineWorkflowOrder(order)) {
          online += 1;
        }
      } else {
        online += 1;
      }
    }
    return { onlineCount: online, offlineCount: offline, assistedCount: assisted };
  }, [orders]);

  const filteredOrders = useMemo(() => {
    const queryLower = searchQuery.trim().toLowerCase();
    const startMs = startDate ? new Date(startDate).setHours(0, 0, 0, 0) : null;
    const endMs = endDate ? new Date(endDate).setHours(23, 59, 59, 999) : null;

    return orders.filter((order) => {
      const revenueMatch = !revenueFilter || (order.status !== 'cancelled' && order.status !== 'returned');
      const statusMatch = statusFilter === "all" || (activeTab === "offline" && statusFilter === "recorded" ? !["cancelled", "returned", "lost"].includes(order.status) : order.status === statusFilter);
      const isOffline = order.orderChannel === "offline" || Boolean(order.distributorId);
      const assisted = isAssistedOrder(order);
      const channelMatch =
        activeTab === "offline"
          ? isOffline
          : activeTab === "assisted"
          ? !isOffline && assisted
          : !isOffline && (!assisted || isAssistedOnlineWorkflowOrder(order));
      const paymentMatch =
        activeTab !== "assisted" ||
        paymentFilter === "all" ||
        deriveAssistedPaymentBadge(order).key === paymentFilter;
      const phoneStr = String(order.customerPhone || order.address?.phone || "").toLowerCase();
      const searchMatch =
        queryLower === "" ||
        order.orderNumber?.toLowerCase().includes(queryLower) ||
        order.id.toLowerCase().includes(queryLower) ||
        (order.username && order.username.toLowerCase().includes(queryLower)) ||
        (order.distributorSnapshot?.name && order.distributorSnapshot.name.toLowerCase().includes(queryLower)) ||
        phoneStr.includes(queryLower) ||
        (queryLower.replace(/\D/g, "").length >= 4 && phoneStr.replace(/\D/g, "").includes(queryLower.replace(/\D/g, ""))) ||
        (order.userId && order.userId.toLowerCase().includes(queryLower));

      let dateMatch = true;
      if (startMs !== null || endMs !== null) {
        const orderDate = formatDateForDatePicker(order.created_at);
        if (!orderDate) {
          dateMatch = false;
        } else {
          const orderAtMidnight = new Date(orderDate).setHours(0, 0, 0, 0);
          if (startMs !== null) dateMatch = orderAtMidnight >= startMs;
          if (endMs !== null && dateMatch) dateMatch = orderAtMidnight <= endMs;
        }
      }

      return revenueMatch && statusMatch && channelMatch && paymentMatch && searchMatch && dateMatch;
    });
  }, [orders, revenueFilter, statusFilter, paymentFilter, activeTab, searchQuery, startDate, endDate]);

  useEffect(() => {
    setPage(0);
  }, [revenueFilter, statusFilter, paymentFilter, activeTab, searchQuery, startDate, endDate]);

  const totalPages = Math.max(1, Math.ceil(filteredOrders.length / ordersPerPage));
  const currentPage = Math.min(page, totalPages - 1);
  const visibleOrders = showAllOrders
    ? filteredOrders
    : filteredOrders.slice(currentPage * ordersPerPage, (currentPage + 1) * ordersPerPage);

  const handleExportExcel = async () => {
    try {
    const maxItemsCount = Math.max(
      ...filteredOrders.map((order) =>
        Array.isArray(order.items) ? order.items.length : 0
      )
    );

    const exportData = filteredOrders.map((order) => {
      const address = order.address;
      const fullAddress = address ? [
        [address.first_name, address.last_name].filter(Boolean).join(" ") || address.name,
        address.street || address.address, address.city, address.state,
        address.postal_code || address.pincode, address.country,
        address.phone && "Phone: " + address.phone,
      ].filter(Boolean).join(", ") : "";

      const isOffline = order.orderChannel === "offline" || Boolean(order.distributorId);
      const isAssisted = isAssistedOrder(order);
      const paymentSummary = isOffline ? computeOfflineOrderPaymentSummary(order) : null;
      const row: Record<string, any> = {
        "Order Number": order.orderNumber || order.id,
        Channel: isOffline ? "Distributor Order" : isAssisted ? "Assisted Order" : "Online",
        "User ID": order.userId || "",
        "Buyer / Distributor": order.username || "",
        "Customer Phone": order.customerPhone || order.address?.phone || "",
        "Distributor GSTIN": order.distributorSnapshot?.gstin || "",
        Address: fullAddress,
        "Total Amount": order.total_amount,
        "Payment Method": order.payment_method,
        "Payment Status": paymentSummary
          ? paymentSummary.status
          : isAssisted
          ? deriveAssistedPaymentBadge(order).label
          : (order.payment_status || ""),
        "Amount Received": paymentSummary ? paymentSummary.paidAmount : "",
        "Balance Due": paymentSummary ? paymentSummary.balanceDue : "",
        "Shipping Method": order.shipping_method,
        Status: order.status,
        "Order Date": formatDate(order.created_at),
      };

      // Dynamically add item columns
      if (Array.isArray(order.items)) {
        order.items.forEach((item: any, index: number) => {
          row[`Item ${index + 1} Name`] = item.name || "Unnamed Product";
          row[`Item ${index + 1} Qty`] = item.quantity || 1;
          row[`Item ${index + 1} Variant`] = item.variant_name || "";
        });
      }

      // Fill empty columns if fewer items than max
      for (let i = order.items?.length || 0; i < maxItemsCount; i++) {
        row[`Item ${i + 1} Name`] = "";
        row[`Item ${i + 1} Qty`] = "";
        row[`Item ${i + 1} Variant`] = "";
      }

      return row;
    });

    const [XLSX, { saveAs }] = await Promise.all([import("xlsx"), import("file-saver")]);
    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Orders");

    const excelBuffer = XLSX.write(workbook, {
      bookType: "xlsx",
      type: "array",
    });

    const data = new Blob([excelBuffer], { type: "application/octet-stream" });
    saveAs(data, `orders_${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch (error) {
      console.error("Excel export failed:", error);
      window.alert("Could not export Excel. Please try again.");
    }
  };

  const clearDateFilters = () => {
    setStartDate(null);
    setEndDate(null);
  };

  if (loading) {
    return <Loader text="Loading orders..." />;
  }

  if (error) {
    return (
      <div className="p-4">
        <div className="bg-red-50 border-l-4 border-red-500 p-4">
          <div className="flex">
            <div className="flex-shrink-0">
              <svg
                className="h-5 w-5 text-red-500"
                viewBox="0 0 20 20"
                fill="currentColor"
              >
                <path
                  fillRule="evenodd"
                  d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z"
                  clipRule="evenodd"
                />
              </svg>
            </div>
            <div className="ml-3">
              <p className="text-sm text-red-700">{error}</p>
            </div>
          </div>
          <button
            onClick={fetchOrders}
            className="mt-4 px-4 py-2 bg-red-100 text-red-700 rounded hover:bg-red-200"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  const viewDetails = (id: string) => {
    navigate(`/admin/orders/${id}`);
  };

  return (
    <div className="container mx-auto space-y-6 px-4 py-8">
      <PageHeader
        title={revenueFilter ? "Revenue Orders" : "All Orders"}
        description={
          revenueFilter
            ? `Showing only revenue-generating orders${
                startDate && endDate
                  ? ` for last 1 month (${startDate.toLocaleDateString()} - ${endDate.toLocaleDateString()})`
                  : ""
              }`
            : undefined
        }
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            {activeTab === "offline" ? (
              <button
                type="button"
                onClick={() => navigate("/admin/orders/new-offline")}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs transition hover:bg-blue-700 cursor-pointer"
              >
                <FiPlus className="h-4 w-4" />
                Create Distributor Order
              </button>
            ) : activeTab === "assisted" ? (
              <button
                type="button"
                onClick={() => navigate("/admin/orders/new-assisted")}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs transition hover:bg-blue-700 cursor-pointer"
              >
                <FiPlus className="h-4 w-4" />
                Create Order
              </button>
            ) : null}
          </div>
        }
      />

      {/* Channel Tabs */}
      <div role="tablist" aria-label="Order channels" className="border-b border-gray-200 flex items-center gap-6 overflow-x-auto whitespace-nowrap">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "online"}
          onClick={() => { setActiveTab("online"); setStatusFilter("all"); }}
          className={`pb-3 text-sm font-semibold border-b-2 transition cursor-pointer flex items-center gap-2 ${
            activeTab === "online"
              ? "border-blue-600 text-blue-600"
              : "border-transparent text-gray-500 hover:text-gray-800 hover:border-gray-300"
          }`}
        >
          <span>Online Order</span>
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
              activeTab === "online" ? "bg-blue-50 text-blue-700" : "bg-gray-100 text-gray-600"
            }`}
          >
            {onlineCount}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "offline"}
          onClick={() => { setActiveTab("offline"); setStatusFilter("all"); }}
          className={`pb-3 text-sm font-semibold border-b-2 transition cursor-pointer flex items-center gap-2 ${
            activeTab === "offline"
              ? "border-blue-600 text-blue-600"
              : "border-transparent text-gray-500 hover:text-gray-800 hover:border-gray-300"
          }`}
        >
          <span>Distributor Order</span>
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
              activeTab === "offline" ? "bg-blue-50 text-blue-700" : "bg-gray-100 text-gray-600"
            }`}
          >
            {offlineCount}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "assisted"}
          onClick={() => { setActiveTab("assisted"); setStatusFilter("all"); }}
          className={`pb-3 text-sm font-semibold border-b-2 transition cursor-pointer flex items-center gap-2 ${
            activeTab === "assisted"
              ? "border-blue-600 text-blue-600"
              : "border-transparent text-gray-500 hover:text-gray-800 hover:border-gray-300"
          }`}
        >
          <span>Assisted Orders</span>
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
              activeTab === "assisted" ? "bg-blue-50 text-blue-700" : "bg-gray-100 text-gray-600"
            }`}
          >
            {assistedCount}
          </span>
        </button>
      </div>

      {/* Filters Section */}
      <div className="mb-6 flex flex-wrap items-center gap-3">
        {/* Payment Status Filter (Assisted Orders tab) */}
        {activeTab === "assisted" && (
          <div className="flex items-center gap-2 shrink-0">
            <label htmlFor="paymentFilter" className="text-sm font-medium text-gray-700 whitespace-nowrap">
              Payment:
            </label>
            <div className="relative">
              <select
                id="paymentFilter"
                value={paymentFilter}
                onChange={(e) => setPaymentFilter(e.target.value)}
                className="button appearance-none border border-gray-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white pr-8 min-w-[130px]"
              >
                <option value="all">All Payments</option>
                <option value="pending">Pending</option>
                <option value="paid">Paid</option>
                <option value="expired">Expired</option>
                <option value="link_failed">Link Failed</option>
                <option value="reconciliation">Reconciliation</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-gray-400">
                ▼
              </span>
            </div>
          </div>
        )}

        {/* Status Filter */}
        <div className="flex items-center gap-2 shrink-0">
          <label
            htmlFor="statusFilter"
            className="text-sm font-medium text-gray-700 whitespace-nowrap"
          >
            {activeTab === "assisted" ? "Order Status:" : "Filter by Status:"}
          </label>
          <div className="relative">
            <select
              id="statusFilter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="button appearance-none border border-gray-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white pr-8 min-w-[110px]"
            >
              <option value="all">All</option>
              {activeTab === "offline" ? (
                <>
                  <option value="recorded">Recorded</option>
                  <option value="cancelled">Cancelled</option>
                  <option value="returned">Returned</option>
                </>
              ) : ORDER_STATUSES.filter(
                (status) => activeTab === "assisted" || (status !== "awaiting payment" && status !== "payment review")
              ).map((status) => (
                <option key={status} value={status}>
                  {status.split(" ").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ")}
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-gray-400">
              ▼
            </span>
          </div>
        </div>

        {/* Search Bar */}
        <div className="relative flex-1 min-w-[200px]">
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
            <FiSearch className="text-gray-400" />
          </div>
          <input
            type="text"
            placeholder={
              activeTab === "offline"
                ? "Search by order number, distributor or ID..."
                : activeTab === "assisted"
                ? "Search by order number, customer name or phone number..."
                : "Search by order number, username or user ID..."
            }
            className="block w-full pl-10 pr-3 py-2 border border-gray-300 rounded-md leading-5 bg-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 sm:text-sm"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        {/* Date Range Filter */}
        <div className="flex items-center gap-2 shrink-0">
          <label className="text-sm font-medium text-gray-700 whitespace-nowrap flex items-center gap-1">
            <FiCalendar className="shrink-0" />
            <span>Date Range:</span>
          </label>
          <div className="flex items-center gap-1.5">
            <DatePicker
              selected={startDate}
              onChange={(date) => setStartDate(date)}
              selectsStart
              startDate={startDate}
              endDate={endDate}
              placeholderText="Start date"
              className="w-28 border border-gray-300 rounded px-2.5 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              maxDate={endDate || new Date()}
            />
            <span className="text-sm text-gray-500">to</span>
            <DatePicker
              selected={endDate}
              onChange={(date) => setEndDate(date)}
              selectsEnd
              startDate={startDate}
              endDate={endDate}
              minDate={startDate ?? undefined}
              placeholderText="End date"
              className="w-28 border border-gray-300 rounded px-2.5 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              maxDate={new Date()}
            />
          </div>
          {(startDate || endDate) && (
            <button
              onClick={clearDateFilters}
              className="button inline-flex items-center px-2 py-1 text-xs font-medium rounded bg-gray-100 text-gray-700 hover:bg-gray-200 border border-gray-200 transition whitespace-nowrap"
            >
              Clear Dates
            </button>
          )}
        </div>

        {/* Clear Filters */}
        {(statusFilter !== "all" || paymentFilter !== "all" || searchQuery || startDate || endDate || revenueFilter) && (
          <button
            onClick={() => {
              setStatusFilter("all");
              setPaymentFilter("all");
              setSearchQuery("");
              setRevenueFilter(false);
              clearDateFilters();
              // Update URL to remove all parameters
              navigate(activeTab === "assisted" ? "/admin/orders?tab=assisted" : activeTab === "offline" ? "/admin/orders?tab=offline" : "/admin/orders", { replace: true });
            }}
            className="button inline-flex items-center px-2.5 py-2 text-xs font-medium rounded bg-gray-100 text-gray-700 hover:bg-gray-200 border border-gray-200 transition whitespace-nowrap shrink-0"
          >
            Clear All Filters
            <span className="ml-1">✕</span>
          </button>
        )}

        {/* Export Button */}
        <button
          onClick={handleExportExcel}
          className="button px-4 py-2 bg-green-600 text-white text-sm font-medium rounded hover:bg-green-700 transition whitespace-nowrap shrink-0"
          disabled={filteredOrders.length === 0}
        >
          Export to Excel
        </button>
      </div>

      {/* Orders Table */}
      {filteredOrders.length === 0 ? (
        <div className="bg-white p-8 rounded-lg shadow-sm text-center">
          <p className="text-gray-500 text-lg">
            No orders found matching your criteria
          </p>
          {(statusFilter !== "all" || paymentFilter !== "all" || searchQuery || startDate || endDate || revenueFilter) && (
            <button
              onClick={() => {
                setStatusFilter("all");
                setPaymentFilter("all");
                setSearchQuery("");
                setRevenueFilter(false);
                clearDateFilters();
                navigate(activeTab === "assisted" ? "/admin/orders?tab=assisted" : activeTab === "offline" ? "/admin/orders?tab=offline" : "/admin/orders", { replace: true });
              }}
              className="mt-4 px-4 py-2 bg-blue-100 text-blue-700 rounded hover:bg-blue-200 transition"
            >
              Clear all filters
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto ring-1 ring-gray-200 rounded-lg bg-white shadow-sm">
          <div className="p-2 bg-gray-50 flex flex-wrap items-center justify-between gap-2 text-sm text-gray-500">
            <span>
              Showing {visibleOrders.length} of {filteredOrders.length} {activeTab === "offline" ? "distributor" : activeTab === "assisted" ? "assisted" : "online"} orders ({activeTab === "offline" ? offlineCount : activeTab === "assisted" ? assistedCount : onlineCount} in tab · {orders.length} total)
            </span>
            {filteredOrders.length > ordersPerPage && (
              <div className="flex items-center gap-2">
                {!showAllOrders && (
                  <>
                    <button
                      type="button"
                      onClick={() => setPage((p) => Math.max(0, p - 1))}
                      disabled={currentPage === 0}
                      className="px-2.5 py-1 border rounded bg-white text-gray-700 disabled:opacity-40 cursor-pointer"
                    >
                      Prev
                    </button>
                    <span>Page {currentPage + 1} / {totalPages}</span>
                    <button
                      type="button"
                      onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                      disabled={currentPage >= totalPages - 1}
                      className="px-2.5 py-1 border rounded bg-white text-gray-700 disabled:opacity-40 cursor-pointer"
                    >
                      Next
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setShowAllOrders((prev) => !prev)}
                  className="px-2.5 py-1 border rounded bg-white text-blue-600 hover:bg-blue-50 cursor-pointer"
                >
                  {showAllOrders ? "Paginate (50/page)" : "Show all"}
                </button>
              </div>
            )}
          </div>
          <table className="min-w-full divide-y divide-gray-200">
            <thead>
              <tr>
                <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                  Order Number
                </th>
                <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                  {activeTab === "offline" ? "Distributor" : activeTab === "assisted" ? "Customer" : "User"}
                </th>
                <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                  Order Date
                </th>
                <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                  Delivery Date
                </th>
                {activeTab === "assisted" ? (
                  <>
                    <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                      Total Payable
                    </th>
                    <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                      Payment Status
                    </th>
                    <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                      Order Status
                    </th>
                  </>
                ) : (
                  <>
                    <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                      Status
                    </th>
                    <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                      Total
                    </th>
                  </>
                )}
                <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-100">
              {visibleOrders.map((order) => {
                const isOfflineOrder = order.orderChannel === "offline" || Boolean(order.distributorId);
                const trackUrl = isOfflineOrder ? null : trackingUrl(order);
                const delivery = shipmentView(order);
                const assisted = isAssistedOrder(order);
                const assistedPay = assisted ? deriveAssistedPaymentBadge(order) : null;
                const fulfillable = isAssistedFulfillableOrder(order);
                const invoiceReady = canDownloadInvoice(order.status, order);

                const statusColorClass =
                  order.status === "cancelled"
                    ? "bg-red-100 text-red-800"
                    : order.status === "payment review"
                    ? "bg-rose-100 text-rose-800"
                    : order.status === "awaiting payment"
                    ? "bg-amber-100 text-amber-800"
                    : order.status === "delivered"
                    ? "bg-green-100 text-green-800"
                    : order.status === "returned"
                    ? "bg-yellow-100 text-yellow-800"
                    : order.status === "processing"
                    ? "bg-purple-100 text-purple-800"
                    : order.status === "shipped"
                    ? "bg-indigo-100 text-indigo-800"
                    : order.status === "out for delivery"
                    ? "bg-sky-100 text-sky-800"
                    : order.status === "returning" || order.status === "return requested"
                    ? "bg-amber-100 text-amber-800"
                    : "bg-gray-100 text-gray-800";

                const canEditStatus =
                  (isOfflineOrder || order.status !== "delivered") &&
                  order.status !== "cancelled" &&
                  order.status !== "returned" &&
                  (!assisted || fulfillable);

                let availableStatuses: Order['status'][] = [];
                if (canEditStatus) {
                  switch (order.status) {
                    case "awaiting payment":
                    case "payment review":
                      availableStatuses = ["cancelled"];
                      break;
                    case "placed":
                      availableStatuses = ["processing", "cancelled"];
                      break;
                    case "processing":
                      availableStatuses = ["shipped", "cancelled"];
                      break;
                    case "shipped":
                      availableStatuses = ["out for delivery", "delivered", "returned", "cancelled"];
                      break;
                    case "out for delivery":
                      availableStatuses = ["delivered", "returned", "cancelled"];
                      break;
                    case "returning":
                    case "return requested":
                      availableStatuses = ["returned"];
                      break;
                  }
                }
                if (isOfflineOrder) availableStatuses = ["cancelled", "returned"];
                const options = [order.status, ...manualStatusOptions(order, availableStatuses).filter((s) => s !== order.status)];
                const displayOrderStatus = (status: Order["status"]) =>
                  isOfflineOrder && !["cancelled", "returned", "lost"].includes(status)
                    ? "Recorded"
                    : status.split(" ").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
                const needsCity = !isOfflineOrder && order.status === "placed" && !order.address?.city?.trim()
                  && !order.tracking_number && !order.logistics?.awb_number;
                const rowCity = deliveryCities[order.id] ?? deliveryCityFor(order);
                const isSavingRow = savingStatusId === order.id;

                const statusBadgeEl = canEditStatus && options.length > 1 ? (
                  <div className="flex flex-col gap-1">
                    {needsCity && (
                      <input
                        aria-label={`Delivery city for order ${order.orderNumber || order.id}`}
                        placeholder="Delivery city"
                        className="border border-gray-300 rounded px-2 py-1 text-xs w-44 bg-white"
                        value={rowCity}
                        maxLength={50}
                        disabled={savingStatusId !== null}
                        onChange={e => setDeliveryCities(prev => ({ ...prev, [order.id]: e.target.value }))}
                      />
                    )}
                    <select
                      aria-label={`Status for order ${order.orderNumber || order.id}`}
                      disabled={savingStatusId !== null}
                      value={order.status}
                      onChange={async (e) => {
                        const newStatus = e.target.value as Order['status'];
                        if (newStatus === order.status) return;
                        await handleStatusUpdate(order.id, newStatus, rowCity);
                      }}
                      className={`rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-semibold cursor-pointer focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60 ${statusColorClass}`}
                    >
                      {options.map((s) => (
                        <option key={s} value={s} disabled={!canManuallySetStatus(order, s) || (s === "processing" && needsCity && !rowCity.trim())}>
                          {isSavingRow && s === order.status
                            ? "Updating..."
                            : s === "processing" && order.status === "placed" && !isOfflineOrder
                              ? "Processing · Book Shadowfax"
                              : displayOrderStatus(s)}
                        </option>
                      ))}
                    </select>
                    {needsCity && !rowCity.trim() && <span className="text-[11px] text-gray-500">Enter city to book pickup</span>}
                  </div>
                ) : (
                  <span className={`px-2 py-1 inline-flex text-xs leading-5 font-semibold rounded-full ${statusColorClass}`}>
                    {displayOrderStatus(order.status)}
                  </span>
                );

                return (
                <tr
                  key={order.id}
                  className="hover:bg-gray-50 transition-colors duration-150"
                >
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => viewDetails(order.id)}
                        className="text-sm font-medium text-blue-600 hover:text-blue-800 hover cursor-pointer transition-colors duration-150"
                      >
                        {order.orderNumber || order.id}
                      </button>
                      {(order.orderChannel === "offline" || order.distributorId) && (
                        <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                          Distributor Order
                        </span>
                      )}
                      {assisted && (
                        <span className="inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 ring-1 ring-indigo-200">
                          Assisted
                        </span>
                      )}
                    </div>
                    {!isOfflineOrder && <ShipmentSummary order={order} />}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm font-medium text-gray-900">
                      {order.username || "Profile unavailable"}
                    </div>
                    {assisted && (order.customerPhone || order.address?.phone) && (
                      <div className="text-xs font-mono text-gray-500 mt-0.5">
                        {order.customerPhone || order.address?.phone}
                      </div>
                    )}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm text-gray-900">
                      {assisted ? formatIstDateTime(order.created_at || order.createdAt) : formatDate(order.created_at)}
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div>
                      {delivery.actualDelivery ? (
                        <>
                          <div className="text-sm text-gray-900">{delivery.actualDelivery}</div>
                          <div className="text-xs text-green-700">Delivered</div>
                        </>
                      ) : delivery.expectedPending ? (
                        <div className="text-xs text-gray-500 whitespace-normal max-w-44">
                          {delivery.expected}
                        </div>
                      ) : delivery.expected ? (
                        <>
                          <div className="text-sm text-gray-900">{delivery.expected}</div>
                          <div className="text-xs text-gray-500">
                            {delivery.isPreliminary ? "Estimated (Preliminary)" : "Expected"}
                          </div>
                        </>
                      ) : (
                        <span className="text-sm text-gray-400">-</span>
                      )}
                    </div>
                  </td>

                  {activeTab === "assisted" ? (
                    <>
                      <td className="px-6 py-4 whitespace-nowrap text-sm font-semibold tabular-nums text-gray-900">
                        {formatInr(order.total_amount)}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        {assistedPay && (
                          <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${assistedPay.badgeClass}`}>
                            {assistedPay.label}
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        {statusBadgeEl}
                        {refundDisplay(order) && <p className="mt-1 text-xs font-medium text-gray-600">{refundDisplay(order)?.label}</p>}
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="px-6 py-4 whitespace-nowrap">
                        {statusBadgeEl}
                        {refundDisplay(order) && <p className="mt-1 text-xs font-medium text-gray-600">{refundDisplay(order)?.label}</p>}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                        <div>₹{order.total_amount.toFixed(2)}</div>
                        {(order.orderChannel === "offline" || Boolean(order.distributorId)) && (() => {
                          const summary = computeOfflineOrderPaymentSummary(order);
                          return (
                            <div className="mt-1 flex items-center gap-1.5 text-[11px]">
                              <span className={`inline-flex rounded-full px-1.5 py-0.5 font-semibold ring-1 ${offlinePaymentBadgeClasses(summary.status)}`}>
                                {summary.status}
                              </span>
                              {summary.balanceDue > 0 && (
                                <span className="font-medium text-amber-700">
                                  Due ₹{summary.balanceDue.toFixed(2)}
                                </span>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                    </>
                  )}

                  <td className="px-6 py-4 whitespace-nowrap text-sm font-medium">
                    <div className="flex items-center gap-1.5">
                      {activeTab === "assisted" && assisted ? (
                        <button
                          type="button"
                          onClick={() => viewDetails(order.id)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 cursor-pointer"
                        >
                          <FiEye className="h-3.5 w-3.5" />
                          View Details
                        </button>
                      ) : (
                        <OrderAction
                          label="View Order"
                          orderId={order.orderNumber || order.id}
                          onClick={() => viewDetails(order.id)}
                          className="text-indigo-600 hover:bg-indigo-50"
                        >
                          <FiEye />
                        </OrderAction>
                      )}
                      {trackUrl && fulfillable && (
                        <OrderAction
                          label="Track Order"
                          orderId={order.orderNumber || order.id}
                          onClick={() => window.open(trackUrl, "_blank", "noopener,noreferrer")}
                          className="text-blue-600 hover:bg-blue-50"
                        >
                          <FiTruck />
                        </OrderAction>
                      )}
                      {invoiceReady && (
                        <OrderAction
                          label={printingId === order.id ? "Preparing…" : "Print Invoice"}
                          orderId={order.orderNumber || order.id}
                          onClick={() => handlePrint(order.id)}
                          disabled={printingId !== null}
                          className="text-emerald-700 hover:bg-emerald-50"
                        >
                          {printingId === order.id ? <FiLoader className="animate-spin" /> : <FiPrinter />}
                        </OrderAction>
                      )}
                      {(() => {
                        const awb = awbOf(order);
                        const hasShadowfaxShipment = Boolean(awb) && (order.shipmentBooking?.state === "booked" || isShadowfaxManaged(order));
                        if (isOfflineOrder || !hasShadowfaxShipment) return null;
                        const labelReason = labelEligibility(order);
                        const isGenerating = printingLabelId === order.id;
                        return (
                          <button
                            type="button"
                            onClick={() => handlePrintShippingLabel(order)}
                            disabled={Boolean(labelReason) || printingLabelId !== null}
                            title={labelReason || "Download Shadowfax shipping label PDF"}
                            aria-label={`Download shipping label for order ${order.orderNumber || order.id}`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-purple-200 bg-purple-50 px-2.5 py-1.5 text-xs font-semibold text-purple-700 transition hover:bg-purple-100 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            {isGenerating ? <FiLoader className="h-3.5 w-3.5 animate-spin" /> : <FiDownload className="h-3.5 w-3.5" />}
                            {isGenerating ? "Generating…" : "Download Label"}
                          </button>
                        );
                      })()}
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default AdminOrdersPage;
