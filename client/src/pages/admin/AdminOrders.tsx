import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { canDownloadInvoice, orderApi } from "../../services/api/orderApi";
import type { Order } from "../../types/order";
import { OrderListStatus, canStartProcessing, statusLabel } from "../../components/admin/OrderListStatus";
import { OrderShippingLabelAction } from "../../components/admin/OrderShippingLabelAction";
import { shipmentView } from "../../utils/shipment";
import { milestoneDate, isShadowfaxManaged } from "../../utils/orderProgress";
import { toast } from "react-toastify";
import { FiEye, FiSearch, FiCalendar, FiPrinter, FiLoader } from "react-icons/fi";
import { auth } from "../../services/firebase/firebase";
import DatePicker from "react-datepicker";
import "react-datepicker/dist/react-datepicker.css";
import PageHeader from "../../components/common/PageHeader";
import Loader from "../../components/common/Loader";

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
const placedDateFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric",
});
const formatDate = (timestamp: unknown) => {
  const date = milestoneDate(timestamp);
  return date ? placedDateFormat.format(date).replace(/ /g, "-") : "-";
};

const placedDate = (order: Order) => order.createdAt ?? order.created_at ?? order.placedDate;
const expectedDelivery = (order: Order) => {
  const view = shipmentView(order);
  return {
    value: view.expectedPending ? "Awaiting update" : view.expected?.replace(/^[^,]+, /, "") || "—",
    preliminary: view.isPreliminary,
  };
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
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [startDate, setStartDate] = useState<Date | null>(null);
  const [endDate, setEndDate] = useState<Date | null>(null);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [savingId, setSavingId] = useState<string | null>(null);
  const savingRef = useRef(false);
  const fetchSequence = useRef(0);
  const inFlight = useRef(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [revenueFilter, setRevenueFilter] = useState<boolean>(false);
  const [page, setPage] = useState(0);
  const [showAllOrders, setShowAllOrders] = useState(false);
  const ordersPerPage = 50;

  // Handle URL parameters for status filtering, revenue filtering, and date range
  useEffect(() => {
    const statusFromUrl = searchParams.get('status');
    const revenueFromUrl = searchParams.get('revenue');
    const startDateFromUrl = searchParams.get('startDate');
    const endDateFromUrl = searchParams.get('endDate');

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

  const fetchOrders = useCallback(async (silent = false, force = false) => {
    if (inFlight.current && !force) return;
    if (!auth.currentUser) {
      if (!silent) {
        setError("Authentication required");
        setLoading(false);
      }
      return;
    }
    const seq = ++fetchSequence.current;
    inFlight.current = true;
    try {
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      const data = await orderApi.getAllOrdersForAdmin();
      if (seq !== fetchSequence.current) return;
      setOrders(data);
      setRefreshFailed(false);
    } catch (err: any) {
      if (seq !== fetchSequence.current) return;
      if (silent) setRefreshFailed(true);
      else {
        setError(err.message || "Failed to fetch orders");
        toast.error(err.message || "Failed to fetch orders");
      }
    } finally {
      if (seq === fetchSequence.current) {
        inFlight.current = false;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchOrders(false, true);
    return () => { fetchSequence.current++; inFlight.current = false; };
  }, [fetchOrders]);

  // Read persisted webhook updates, not the carrier API, and only poll when
  // an active shipment is displayed in a visible tab.
  const hasActiveShipments = orders.some(order => isShadowfaxManaged(order) &&
    ["placed", "processing", "shipped", "out for delivery", "returning"].includes(order.status));
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible" && !savingRef.current) void fetchOrders(true);
    };
    document.addEventListener("visibilitychange", refresh);
    const timer = hasActiveShipments ? window.setInterval(refresh, 60000) : undefined;
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [fetchOrders, hasActiveShipments]);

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

  const handleStatusUpdate = async (orderId: string, city: string) => {
    const order = orders.find(item => item.id === orderId);
    if (savingRef.current || refreshFailed || !order || !canStartProcessing(order) || !city.trim()) return;
    savingRef.current = true;
    setSavingId(orderId);
    // Discard any background read started before the booking.
    fetchSequence.current++;
    inFlight.current = false;
    try {
      const booking = await orderApi.updateOrderStatus(orderId, {
        status: "processing", deliveryCity: city.trim(),
      });
      toast.success(booking?.awb ? "Shadowfax pickup booked" : "Order status updated");
    } catch (err: any) {
      toast.error(err.response?.data?.message || err.message || "Failed to update order status");
    } finally {
      // Re-read even on failure: an uncertain carrier response may be saved as
      // pending/review, and must never enable an unsafe repeat booking.
      await fetchOrders(true, true);
      savingRef.current = false;
      setSavingId(null);
    }
  };

  const filteredOrders = useMemo(() => {
    const queryLower = searchQuery.trim().toLowerCase();
    const startMs = startDate ? new Date(startDate).setHours(0, 0, 0, 0) : null;
    const endMs = endDate ? new Date(endDate).setHours(23, 59, 59, 999) : null;

    return orders.filter((order) => {
      const revenueMatch = !revenueFilter || (order.status !== 'cancelled' && order.status !== 'returned');
      const statusMatch = statusFilter === "all" || order.status === statusFilter;
      const searchMatch =
        queryLower === "" ||
        order.orderNumber?.toLowerCase().includes(queryLower) ||
        order.id.toLowerCase().includes(queryLower) ||
        (order.username && order.username.toLowerCase().includes(queryLower)) ||
        (order.userId && order.userId.toLowerCase().includes(queryLower));

      let dateMatch = true;
      if (startMs !== null || endMs !== null) {
        const orderDate = formatDateForDatePicker(placedDate(order));
        if (!orderDate) {
          dateMatch = false;
        } else {
          const orderAtMidnight = new Date(orderDate).setHours(0, 0, 0, 0);
          if (startMs !== null) dateMatch = orderAtMidnight >= startMs;
          if (endMs !== null && dateMatch) dateMatch = orderAtMidnight <= endMs;
        }
      }

      return revenueMatch && statusMatch && searchMatch && dateMatch;
    });
  }, [orders, revenueFilter, statusFilter, searchQuery, startDate, endDate]);

  useEffect(() => {
    setPage(0);
  }, [revenueFilter, statusFilter, searchQuery, startDate, endDate]);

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

      const row: Record<string, any> = {
        "Order Number": order.orderNumber || order.id,
        "User ID": order.userId,
        Username: order.username || "",
        Address: fullAddress,
        "Total Amount": order.total_amount,
        "Payment Method": order.payment_method,
        "Shipping Method": order.shipping_method,
        Status: order.status,
        "Order Date": formatDate(placedDate(order)),
        EDD: expectedDelivery(order).value,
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
            onClick={() => void fetchOrders()}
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
      />

      {/* Filters Section */}
      <div className="mb-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
          {/* Status Filter */}
          <div className="flex items-center gap-2">
            <label
              htmlFor="statusFilter"
              className="text-sm font-medium text-gray-700"
            >
              Filter by Status:
            </label>
            <div className="relative">
              <select
                id="statusFilter"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="button appearance-none border border-gray-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white pr-8 min-w-[120px]"
              >
                <option value="all">All</option>
                {ORDER_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {statusLabel(status)}
                  </option>
                ))}
              </select>
              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-gray-400">
                ▼
              </span>
            </div>
          </div>

          {/* Search Bar */}
          <div className="relative flex-grow max-w-md">
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
              <FiSearch className="text-gray-400" />
            </div>
            <input
              type="text"
              placeholder="Search by order number, username or user ID..."
              className="block w-full pl-10 pr-3 py-2 border border-gray-300 rounded-md leading-5 bg-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 sm:text-sm"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          {/* Clear Filters */}
          {(statusFilter !== "all" || searchQuery || startDate || endDate || revenueFilter) && (
            <button
              onClick={() => {
                setStatusFilter("all");
                setSearchQuery("");
                setRevenueFilter(false);
                clearDateFilters();
                // Update URL to remove all parameters
                navigate("/admin/orders", { replace: true });
              }}
              className="button inline-flex items-center px-2 py-1 text-xs font-medium rounded bg-gray-100 text-gray-700 hover:bg-gray-200 border border-gray-200 transition"
            >
              Clear All Filters
              <span className="ml-1">✕</span>
            </button>
          )}
        </div>

        {/* Date Range Filter */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
          <div className="flex items-center gap-2">
            <label className="text-sm font-medium text-gray-700">
              <FiCalendar className="inline-block mr-1" />
              Date Range:
            </label>
            <div className="flex items-center gap-2">
              <DatePicker
                selected={startDate}
                onChange={(date) => setStartDate(date)}
                selectsStart
                startDate={startDate}
                endDate={endDate}
                placeholderText="Start date"
                className="border border-gray-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                maxDate={endDate || new Date()}
              />
              <span>to</span>
              <DatePicker
                selected={endDate}
                onChange={(date) => setEndDate(date)}
                selectsEnd
                startDate={startDate}
                endDate={endDate}
                minDate={startDate ?? undefined}
                placeholderText="End date"
                className="border border-gray-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                maxDate={new Date()}
              />
            </div>
            {(startDate || endDate) && (
              <button
                onClick={clearDateFilters}
                className="button inline-flex items-center px-2 py-1 text-xs font-medium rounded bg-gray-100 text-gray-700 hover:bg-gray-200 border border-gray-200 transition"
              >
                Clear Dates
              </button>
            )}
          </div>

          {/* Export Button */}
          <button
            onClick={handleExportExcel}
            className="button px-4 py-2 bg-green-600 text-white rounded hover:bg-green-700 transition"
            disabled={filteredOrders.length === 0}
          >
            Export to Excel
          </button>
        </div>
      </div>

      {refreshFailed && (
        <div role="status" className="flex items-center gap-3 rounded bg-amber-50 p-3 text-sm text-amber-800">
          Could not refresh orders. Showing saved information.
          <button type="button" onClick={() => void fetchOrders(true, true)} disabled={savingId !== null}
            className="font-semibold underline">Retry</button>
        </div>
      )}

      {/* Orders Table */}
      {filteredOrders.length === 0 ? (
        <div className="bg-white p-8 rounded-lg shadow-sm text-center">
          <p className="text-gray-500 text-lg">
            No orders found matching your criteria
          </p>
          {(statusFilter !== "all" || searchQuery || startDate || endDate || revenueFilter) && (
            <button
              onClick={() => {
                setStatusFilter("all");
                setSearchQuery("");
                setRevenueFilter(false);
                clearDateFilters();
                navigate("/admin/orders", { replace: true });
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
              Showing {visibleOrders.length} of {filteredOrders.length} filtered orders ({orders.length} total)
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
                <th className="px-4 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                  Order Number
                </th>
                <th className="px-4 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                  User
                </th>
                <th className="px-4 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                  Date
                </th>
                <th title="Estimated Delivery Date" className="px-4 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                  EDD
                </th>
                <th className="px-4 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                  Status
                </th>
                <th className="px-4 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                  Total
                </th>
                <th className="px-4 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider bg-gray-50 border-b">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-100">
              {visibleOrders.map((order) => {
                const delivery = expectedDelivery(order);
                return (
                <tr
                  key={order.id}
                  className="hover:bg-gray-50 transition-colors duration-150"
                >
                  <td className="px-4 py-4 whitespace-nowrap">
                    <button
                      onClick={() => viewDetails(order.id)}
                      className="text-sm font-medium text-blue-600 hover:text-blue-800 hover cursor-pointer transition-colors duration-150"
                    >
                      {order.orderNumber || order.id}
                    </button>
                  </td>
                  <td className="px-4 py-4 whitespace-nowrap">
                    <div className="text-sm text-gray-900">
                      {order.username || "Profile unavailable"}
                    </div>
                  </td>
                  <td className="px-4 py-4 whitespace-nowrap">
                    <div className="text-sm text-gray-900">
                      {formatDate(placedDate(order))}
                    </div>
                  </td>
                  <td className="px-4 py-4 whitespace-nowrap text-sm">
                    <span className={delivery.value === "Awaiting update" || delivery.value === "—" ? "text-gray-500" : "text-gray-900"}>
                      {delivery.value}
                    </span>
                    {delivery.preliminary && <span className="block text-xs text-gray-500">Preliminary</span>}
                  </td>
                  <td className="px-4 py-4 whitespace-nowrap">
                    <OrderListStatus order={order} saving={savingId === order.id}
                      disabled={savingId !== null || refreshFailed} onProcess={handleStatusUpdate} />
                  </td>

                  <td className="px-4 py-4 whitespace-nowrap text-sm text-gray-500">
                    ₹{order.total_amount.toFixed(2)}
                  </td>
                  <td className="px-4 py-4 whitespace-nowrap text-sm font-medium">
                    <div className="flex items-center gap-1">
                      <OrderAction
                        label="View Order"
                        orderId={order.orderNumber || order.id}
                        onClick={() => viewDetails(order.id)}
                        className="text-indigo-600 hover:bg-indigo-50"
                      >
                        <FiEye />
                      </OrderAction>
                      {canDownloadInvoice(order.status) && (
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
                      <OrderShippingLabelAction order={order} disabled={refreshFailed || savingId !== null} />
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
