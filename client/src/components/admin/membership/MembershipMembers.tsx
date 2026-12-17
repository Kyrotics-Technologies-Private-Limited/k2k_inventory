import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  FiAlertCircle,
  FiCheckCircle,
  FiChevronLeft,
  FiChevronRight,
  FiClock,
  FiEye,
  FiRefreshCw,
  FiSearch,
  FiUsers,
  FiX,
} from "react-icons/fi";
import api from "../../../services/api/api";

type Timestamp = string | { _seconds?: number; _nanoseconds?: number; seconds?: number; nanoseconds?: number };

interface Member {
  id: string;
  uid?: string;
  name?: string;
  displayName?: string;
  email?: string;
  phone?: string;
  phoneNumber?: string;
  uvm?: string;
  isMember?: boolean;
  isKpMember?: boolean;
  membershipType?: string;
  membershipEnd?: Timestamp;
  membershipSource?: string;
  membershipPaymentId?: string;
  membershipRazorpayOrderId?: string;
}

function expiryTime(value?: Timestamp) {
  if (typeof value === "string") return Date.parse(value);
  const seconds = value?._seconds ?? value?.seconds;
  const nanos = value?._nanoseconds ?? value?.nanoseconds ?? 0;
  return seconds === undefined ? NaN : seconds * 1000 + nanos / 1e6;
}

const statusColors = {
  Active: "bg-emerald-50 text-emerald-700 border-emerald-200",
  Expired: "bg-red-50 text-red-700 border-red-200",
  Inactive: "bg-gray-100 text-gray-600 border-gray-200",
};

const sourceColors: Record<string, string> = {
  Online: "bg-sky-50 text-sky-700 border-sky-200",
  Offline: "bg-violet-50 text-violet-700 border-violet-200",
  Unknown: "bg-gray-100 text-gray-600 border-gray-200",
};

const pageSize = 20;
const dateFormat = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" });

export default function MembershipMembers() {
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);

  const loadMembers = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(false);
    try {
      const { data } = await api.get<Member[]>("/admin/users", {
        params: { view: "members" },
        signal,
      });
      if (signal?.aborted) return;
      if (!Array.isArray(data)) throw new Error("Invalid customer response");
      setMembers(data);
    } catch (err: any) {
      if (signal?.aborted || err?.name === "CanceledError" || err?.name === "AbortError") return;
      setError(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadMembers(controller.signal);
    return () => controller.abort();
  }, [loadMembers]);

  const { rows, activeCount, expiredCount, onlineCount, offlineCount } = useMemo(() => {
    const now = Date.now();
    let activeTotal = 0;
    let expiredTotal = 0;
    let onlineTotal = 0;
    let offlineTotal = 0;

    const mapped = members
      .filter((member) => (member.isMember ?? member.isKpMember) || member.membershipType || member.membershipEnd || member.uvm)
      .map((member) => {
        const end = expiryTime(member.membershipEnd);
        const active = (member.isMember ?? member.isKpMember) === true && end > now;
        const payment = member.membershipPaymentId || member.membershipRazorpayOrderId;
        const memberSource = member.membershipSource ?? (payment ? "razorpay" : null);
        const sourceLabel = memberSource === "razorpay" ? "Online" : memberSource === "coupon" ? "Offline" : "Unknown";
        const statusLabel = active ? ("Active" as const) : end <= now ? ("Expired" as const) : ("Inactive" as const);
        if (statusLabel === "Active") activeTotal += 1;
        else if (statusLabel === "Expired") expiredTotal += 1;
        if (sourceLabel === "Online") onlineTotal += 1;
        else if (sourceLabel === "Offline") offlineTotal += 1;
        return {
          ...member,
          end,
          customer: member.name || member.displayName || member.email || "Unnamed customer",
          phoneNumber: member.phone || member.phoneNumber || "",
          source: sourceLabel,
          status: statusLabel,
        };
      });

    return {
      rows: mapped,
      activeCount: activeTotal,
      expiredCount: expiredTotal,
      onlineCount: onlineTotal,
      offlineCount: offlineTotal,
    };
  }, [members]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return rows.filter(
      (row) =>
        (!source || row.source === source) &&
        (!status || row.status === status) &&
        [row.uvm, row.customer, row.phoneNumber, row.email].some((value) =>
          String(value ?? "").toLowerCase().includes(term)
        )
    );
  }, [rows, query, source, status]);

  const lastPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const visibleRows = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize);

  const hasActiveFilters = Boolean(query.trim() || source || status);

  const clearFilters = () => {
    setQuery("");
    setSource("");
    setStatus("");
    setPage(0);
  };

  const counts = [
    {
      title: "Total Members",
      value: rows.length,
      subtitle: !loading && !error ? `${onlineCount} Online · ${offlineCount} Offline` : "All enrolled customers",
      icon: FiUsers,
      color: "bg-blue-50 text-blue-600 border-blue-100",
      filterStatus: "",
      activeCard: false,
    },
    {
      title: "Active",
      value: activeCount,
      subtitle: "Currently enjoying member pricing",
      icon: FiCheckCircle,
      color: "bg-emerald-50 text-emerald-700 border-emerald-100",
      filterStatus: "Active",
      activeCard: status === "Active",
    },
    {
      title: "Expired",
      value: expiredCount,
      subtitle: "Past subscription end date",
      icon: FiClock,
      color: "bg-red-50 text-red-700 border-red-100",
      filterStatus: "Expired",
      activeCard: status === "Expired",
    },
  ];

  const startIndex = filtered.length === 0 ? 0 : currentPage * pageSize + 1;
  const endIndex = Math.min((currentPage + 1) * pageSize, filtered.length);

  return (
    <div className="space-y-5">
      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {counts.map(({ title, value, subtitle, icon: Icon, color, filterStatus, activeCard }) => (
          <button
            key={title}
            type="button"
            onClick={() => {
              if (filterStatus === "") {
                clearFilters();
              } else {
                setStatus((prev) => (prev === filterStatus ? "" : filterStatus));
                setPage(0);
              }
            }}
            className={`flex items-center justify-between gap-4 rounded-xl border bg-white p-5 text-left shadow-sm transition-all cursor-pointer ${
              activeCard
                ? "border-blue-400 ring-2 ring-blue-500/20"
                : "border-gray-200 hover:border-gray-300 hover:shadow"
            }`}
          >
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wider text-gray-500">{title}</p>
              <p className="mt-1.5 text-2xl font-bold tabular-nums text-gray-900">
                {loading || error ? "—" : value.toLocaleString("en-IN")}
              </p>
              <p className="mt-1 truncate text-xs text-gray-500">{subtitle}</p>
            </div>
            <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border ${color}`}>
              <Icon aria-hidden="true" className="h-5 w-5" />
            </div>
          </button>
        ))}
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col gap-3 rounded-xl border border-gray-200 bg-white p-4 shadow-sm lg:flex-row lg:items-center">
        <label className="relative flex-1">
          <span className="sr-only">Search members</span>
          <FiSearch aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            className="w-full rounded-lg border border-gray-300 bg-white py-2 pl-10 pr-9 text-sm text-gray-900 placeholder-gray-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 transition-colors"
            placeholder="Search by UVM, customer name, email, or phone..."
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setPage(0);
              }}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 cursor-pointer"
            >
              <FiX className="h-4 w-4" />
            </button>
          )}
        </label>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Membership source"
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 cursor-pointer"
            value={source}
            onChange={(event) => {
              setSource(event.target.value);
              setPage(0);
            }}
          >
            <option value="">All sources</option>
            {["Online", "Offline", "Unknown"].map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>

          <select
            aria-label="Membership status"
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 cursor-pointer"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setPage(0);
            }}
          >
            <option value="">All statuses</option>
            {Object.keys(statusColors).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-gray-100 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-200 transition-colors cursor-pointer"
            >
              <FiX className="h-3.5 w-3.5" aria-hidden="true" />
              Clear filters
            </button>
          )}

          <button
            type="button"
            onClick={() => void loadMembers()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors cursor-pointer disabled:opacity-50"
            title="Refresh members"
          >
            <FiRefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Members Directory Table (Normal Table Layout) */}
      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-gray-50/50 px-6 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-gray-800">
              <span>Members Directory</span>
              {!loading && !error && (
                <span className="rounded-full bg-gray-200 px-2.5 py-0.5 text-xs font-semibold text-gray-700">
                  {filtered.length}
                </span>
              )}
            </h2>
            <p className="mt-0.5 text-xs text-gray-500">
              Registered Kishan Parivar members and offline coupon redemptions.
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
            <thead className="bg-gray-50">
              <tr>
                {[
                  "UVM (Membership No.)",
                  "Customer",
                  "Plan",
                  "Source",
                  "Valid Until",
                  "Status",
                  "Action",
                ].map((column, idx) => (
                  <th
                    scope="col"
                    key={column}
                    className={`whitespace-nowrap px-6 py-3 text-xs font-semibold uppercase tracking-wider text-gray-500 ${
                      idx === 6 ? "text-right" : "text-left"
                    }`}
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 bg-white">
              {visibleRows.map((row) => (
                <tr key={row.id} className="hover:bg-gray-50 transition-colors">
                  <td className="whitespace-nowrap px-6 py-4">
                    {row.uvm ? (
                      <span className="rounded bg-gray-100 px-2 py-0.5 font-mono text-xs font-medium text-gray-700 border border-gray-200">
                        {row.uvm}
                      </span>
                    ) : (
                      <span className="text-gray-400">—</span>
                    )}
                  </td>
                  <td className="px-6 py-4">
                    <p className="font-medium text-gray-900">{row.customer}</p>
                    {row.phoneNumber && <p className="mt-0.5 text-xs text-gray-500">{row.phoneNumber}</p>}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-gray-700">
                    {row.membershipType || <span className="text-gray-400">—</span>}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4">
                    <span
                      className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                        sourceColors[row.source] || sourceColors.Unknown
                      }`}
                    >
                      {row.source}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-gray-700">
                    {Number.isFinite(row.end) ? dateFormat.format(row.end) : <span className="text-gray-400">—</span>}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4">
                    <span
                      className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                        statusColors[row.status]
                      }`}
                    >
                      {row.status}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-right">
                    <Link
                      className="inline-flex rounded-full bg-blue-50 p-2 text-blue-600 hover:bg-blue-100 hover:text-blue-700 transition-colors"
                      aria-label={"View " + row.customer}
                      title="View Customer Details"
                      to={"/admin/customers/" + encodeURIComponent(row.uid || row.id)}
                    >
                      <FiEye aria-hidden="true" className="h-4 w-4" />
                    </Link>
                  </td>
                </tr>
              ))}
              {!visibleRows.length && (
                <tr>
                  <td colSpan={7} className="px-6 py-12 text-center text-gray-500">
                    {loading ? (
                      <div className="inline-flex items-center gap-2 text-sm text-gray-500">
                        <FiRefreshCw className="h-4 w-4 animate-spin text-blue-600" aria-hidden="true" />
                        <span>Loading members…</span>
                      </div>
                    ) : error ? (
                      <div className="flex flex-col items-center gap-2">
                        <FiAlertCircle className="h-6 w-6 text-red-500" aria-hidden="true" />
                        <p className="text-sm font-medium text-gray-700">Could not load members.</p>
                        <button
                          type="button"
                          onClick={() => void loadMembers()}
                          className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 transition-colors cursor-pointer"
                        >
                          <FiRefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          Retry
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-1.5">
                        <p className="text-sm font-medium text-gray-700">No matching members found.</p>
                        {hasActiveFilters && (
                          <button
                            type="button"
                            onClick={clearFilters}
                            className="mt-1 text-xs font-semibold text-blue-600 hover:text-blue-700 underline cursor-pointer"
                          >
                            Clear all filters
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Footer / Pagination */}
        {!loading && !error && filtered.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-gray-200 bg-gray-50/50 px-6 py-3 text-sm text-gray-600">
            <span>
              Showing <strong className="font-semibold text-gray-900">{startIndex}</strong>–
              <strong className="font-semibold text-gray-900">{endIndex}</strong> of{" "}
              <strong className="font-semibold text-gray-900">{filtered.length}</strong>{" "}
              {filtered.length === 1 ? "member" : "members"}
            </span>
            {lastPage > 0 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
                  disabled={currentPage === 0}
                  onClick={() => setPage(currentPage - 1)}
                >
                  <FiChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Previous
                </button>
                <span className="px-2 text-xs font-medium text-gray-600">
                  Page {currentPage + 1} of {lastPage + 1}
                </span>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
                  disabled={currentPage === lastPage}
                  onClick={() => setPage(currentPage + 1)}
                >
                  Next
                  <FiChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
