import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "react-toastify";
import {
  AlertCircle,
  ArrowLeft,
  Ban,
  Building2,
  Calendar,
  ClipboardList,
  CreditCard,
  Download,
  Eye,
  FileSpreadsheet,
  Mail,
  MapPin,
  Package,
  Pencil,
  Phone,
  Plus,
  Search,
  ShieldCheck,
  ShoppingBag,
  Store,
  User,
  Users,
} from "lucide-react";
import api from "../../services/api/api";
import {
  distributorApiPath,
  distributorError,
  distributorExcelColumns,
  distributorPath,
  downloadDistributorAttachment,
  exportExcelRows,
} from "../../services/api/distributorApi";
import type {
  Distributor,
  DistributorExportRow,
  DistributorOrderSummary,
  DistributorRole,
  DistributorSummary,
} from "../../services/api/distributorApi";
import {
  computeOfflineOrderPaymentSummary,
  offlinePaymentBadgeClasses,
  RecordOfflinePaymentModal,
} from "../../components/admin/RecordOfflinePaymentModal";
import type { OfflineOrderPaymentTarget } from "../../components/admin/RecordOfflinePaymentModal";

const primary =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50";
const secondary =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 shadow-2xs transition hover:border-slate-400 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400 disabled:cursor-not-allowed disabled:opacity-50";
const input =
  "w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-2xs transition placeholder:text-slate-400 hover:border-slate-400 focus:border-blue-600 focus:outline-none focus:ring-4 focus:ring-blue-600/10 read-only:bg-slate-50 read-only:text-slate-600";

const sectionAccents = {
  blue: "bg-blue-50 text-blue-600 ring-1 ring-blue-600/15",
  emerald: "bg-emerald-50 text-emerald-600 ring-1 ring-emerald-600/15",
  violet: "bg-violet-50 text-violet-600 ring-1 ring-violet-600/15",
  amber: "bg-amber-50 text-amber-600 ring-1 ring-amber-600/15",
} as const;

type Accent = keyof typeof sectionAccents;

function useDistributorData<T>(path: string | undefined, refreshKey = 0) {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api
      .get<T>(path, { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setResult({ path, data });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setResult({ path, error: distributorError(error, "Could not load distributor information.") });
        }
      });
    return () => controller.abort();
  }, [path, refreshKey]);
  return result?.path === path ? result : undefined;
}

function Page({
  title,
  titleBadge,
  subtitle,
  back,
  backLabel = "Back",
  icon,
  children,
  actions,
  compact,
}: {
  title: ReactNode;
  titleBadge?: ReactNode;
  subtitle?: string;
  back?: string;
  backLabel?: string;
  icon?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={`mx-auto max-w-6xl ${compact ? "space-y-3.5 pb-6" : "space-y-6 pb-8"}`}>
      {back && (
        <Link
          to={back}
          className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-600 shadow-2xs transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {backLabel}
        </Link>
      )}
      <header
        className={`flex flex-col justify-between gap-3 rounded-2xl border border-slate-200/90 bg-gradient-to-r from-white via-white to-blue-50/60 shadow-xs sm:flex-row sm:items-center ${compact ? "px-4 py-3" : "p-5 sm:px-6"}`}
      >
        <div className="flex items-start gap-3 sm:items-center">
          {icon && (
            <div
              className={`flex shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm shadow-blue-600/20 ${compact ? "h-9 w-9" : "h-11 w-11"}`}
            >
              {icon}
            </div>
          )}
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className={`font-bold tracking-tight text-slate-900 ${compact ? "text-lg sm:text-xl" : "text-xl sm:text-2xl"}`}>
                {title}
              </h1>
              {titleBadge}
            </div>
            {subtitle && <p className="mt-0.5 text-xs text-slate-500 sm:text-sm">{subtitle}</p>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

function Message({ error, loading }: { error?: string; loading: string }) {
  if (error) {
    return (
      <div
        role="alert"
        className="flex items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800"
      >
        <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
        <span>{error}</span>
      </div>
    );
  }
  return (
    <div
      role="status"
      className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-4 py-4 text-sm text-slate-600 shadow-2xs"
    >
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
      <span>{loading}</span>
    </div>
  );
}

function Field({ label, hint, span, children }: { label: string; hint?: string; span?: boolean; children: ReactNode }) {
  const required = label.endsWith(" *");
  const text = required ? label.slice(0, -2) : label;
  return (
    <label className={`block space-y-1.5 ${span ? "sm:col-span-2" : ""}`}>
      <span className="flex items-center justify-between gap-2 text-sm font-medium text-slate-700">
        <span>
          {text}
          {required && (
            <span className="ml-0.5 text-rose-500" aria-hidden="true">
              *
            </span>
          )}
        </span>
        {hint && <span className="text-xs font-normal text-slate-400">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

function Section({
  title,
  subtitle,
  icon,
  accent = "blue",
  action,
  children,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  accent?: Accent;
  action?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/70 px-5 py-3.5">
        <div className="flex items-center gap-3">
          {icon && (
            <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${sectionAccents[accent]}`}>
              {icon}
            </div>
          )}
          <div>
            <h2 id={headingId} className="text-sm font-semibold text-slate-900">
              {title}
            </h2>
            {subtitle && <p className="text-xs text-slate-500">{subtitle}</p>}
          </div>
        </div>
        {action}
      </div>
      <div className="grid gap-x-5 gap-y-4 p-5 sm:grid-cols-2">{children}</div>
    </section>
  );
}

function Attachment({ path, name }: { path: string; name: string }) {
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      await downloadDistributorAttachment(path, name);
    } catch {
      toast.error("Could not download the attachment.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      className="inline-flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50/70 px-3 py-2 text-left text-xs font-medium text-blue-700 transition hover:bg-blue-100/80 disabled:opacity-50"
      onClick={download}
      disabled={busy}
    >
      <Download className="h-3.5 w-3.5 shrink-0" />
      <span className="break-all">{busy ? "Downloading…" : name}</span>
    </button>
  );
}

function CompactPanel({
  title,
  icon,
  accent = "blue",
  action,
  children,
}: {
  title: string;
  icon?: ReactNode;
  accent?: Accent;
  action?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          {icon && (
            <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${sectionAccents[accent]}`}>
              {icon}
            </div>
          )}
          <h2 id={headingId} className="text-xs font-semibold uppercase tracking-wide text-slate-700">
            {title}
          </h2>
        </div>
        {action}
      </div>
      <div className="p-3.5">{children}</div>
    </section>
  );
}

function CompactInfoGrid({
  items,
  columns = "grid-cols-2 sm:grid-cols-3",
}: {
  items: { label: string; value?: ReactNode; span?: boolean; mono?: boolean }[];
  columns?: string;
}) {
  const visible = items.filter(
    item => item.value !== undefined && item.value !== "" && item.value !== null && item.value !== false,
  );
  if (visible.length === 0) return null;
  return (
    <dl className={`grid gap-x-4 gap-y-2.5 ${columns}`}>
      {visible.map(item => (
        <div key={item.label} className={`min-w-0 ${item.span ? "col-span-full" : ""}`}>
          <dt className="text-[11px] font-medium text-slate-400">{item.label}</dt>
          <dd
            className={`mt-0.5 break-words whitespace-pre-line text-xs font-medium text-slate-900 sm:text-sm ${item.mono ? "font-mono" : ""}`}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function categoryLabel(category: DistributorSummary["category"]) {
  return category === "Business" ? "Business" : "Individual/Unregistered";
}

function roleLabel(role?: DistributorRole | ""): DistributorRole {
  return role === "Retailer" ? "Retailer" : "Distributor";
}

function RoleBadge({ role }: { role?: DistributorRole | "" }) {
  const resolved = roleLabel(role);
  const isRetailer = resolved === "Retailer";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
        isRetailer
          ? "bg-amber-50 text-amber-700 ring-1 ring-amber-600/20"
          : "bg-blue-50 text-blue-700 ring-1 ring-blue-600/15"
      }`}
    >
      {isRetailer ? <ShoppingBag className="h-3 w-3" /> : <Store className="h-3 w-3" />}
      {resolved}
    </span>
  );
}

function CategoryBadge({ category }: { category: DistributorSummary["category"] }) {
  const business = category === "Business";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
        business
          ? "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-600/15"
          : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/15"
      }`}
    >
      {business ? <Building2 className="h-3 w-3" /> : <User className="h-3 w-3" />}
      {categoryLabel(category)}
    </span>
  );
}

function formatInr(amount: number) {
  return `₹${amount.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

function displayDate(value: string) {
  return new Date(`${value}T00:00:00Z`).toLocaleDateString("en-IN", { dateStyle: "medium", timeZone: "UTC" });
}

function formatIsoDate(value?: string | null) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-IN", { dateStyle: "medium" });
}

export function DistributorDirectory() {
  const result = useDistributorData<DistributorSummary[]>(distributorApiPath);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<"All" | DistributorRole>("All");
  const [filter, setFilter] = useState<"All" | "Individual/Unregistered" | "Business">("All");
  const allDistributors = result?.data ?? [];

  const { distributorCount, retailerCount, matches } = useMemo(() => {
    const query = search.trim().toLowerCase();
    const phoneQuery = /^[+\d() -]+$/.test(query) ? query.replace(/\D/g, "") : "";
    let distributors = 0;
    let retailers = 0;
    for (const d of allDistributors) {
      if (roleLabel(d.role) === "Retailer") retailers += 1;
      else distributors += 1;
    }
    const filtered = result?.data
      ?.filter(distributor => {
        const label = categoryLabel(distributor.category);
        const role = roleLabel(distributor.role);
        if (roleFilter !== "All" && role !== roleFilter) return false;
        if (filter !== "All" && label !== filter) return false;
        return (
          [distributor.name, role, distributor.businessType ?? "", distributor.phone, distributor.gstin ?? ""].some(value =>
            value.toLowerCase().includes(query),
          ) ||
          (phoneQuery && distributor.phone.replace(/\D/g, "").includes(phoneQuery))
        );
      })
      .slice()
      .sort((a, b) => {
        const aDisabled = Boolean(a.disabled);
        const bDisabled = Boolean(b.disabled);
        if (aDisabled !== bDisabled) return aDisabled ? 1 : -1;
        return a.name.localeCompare(b.name);
      });
    return {
      distributorCount: distributors,
      retailerCount: retailers,
      matches: filtered,
    };
  }, [allDistributors, result?.data, search, roleFilter, filter]);

  const [exporting, setExporting] = useState(false);

  async function exportDistributors() {
    if (exporting || !matches?.length) return;
    setExporting(true);
    try {
      const { data } = await api.get<DistributorExportRow[]>(`${distributorApiPath}/export`);
      const visibleIds = new Set(matches.map(d => d.id));
      const rows = data
        .filter(row => visibleIds.has(row.id))
        .sort((a, b) => {
          const aDisabled = Boolean(a.disabled);
          const bDisabled = Boolean(b.disabled);
          if (aDisabled !== bDisabled) return aDisabled ? 1 : -1;
          return a.name.localeCompare(b.name);
        })
        .map(row => ({
          ...distributorExcelColumns(row),
          "Total Orders": row.orderCount,
          "Total Order Value (₹)": row.totalOrderValue,
        }));
      if (rows.length === 0) {
        toast.info("No distributors / retailers to export.");
        return;
      }
      await exportExcelRows(rows, "Distributor_Retailer", "distributors_retailers", {
        primaryHeaderRgb: "1E3A8A",
        secondaryHeaderRgb: "0F766E",
        secondaryHeaderKeys: ["Total Orders", "Total Order Value (₹)"],
      });
      toast.success("Distributors / Retailers exported to Excel.");
    } catch (err) {
      toast.error(distributorError(err, "Could not export distributors / retailers."));
    } finally {
      setExporting(false);
    }
  }

  return (
    <Page
      title="Distributor / Retailer"
      subtitle="Onboard and manage wholesale distributors, retailers, stockists, and bulk sales partners"
      icon={<Store className="h-5 w-5" />}
      actions={
        <>
          <button
            type="button"
            className={secondary}
            onClick={exportDistributors}
            disabled={exporting || !matches || matches.length === 0}
          >
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            {exporting ? "Exporting…" : "Export Excel"}
          </button>
          <Link to={`${distributorApiPath}/new`} className={primary}>
            <Plus className="h-4 w-4" />
            Add Distributor / Retailer
          </Link>
        </>
      }
    >
      {result?.data && (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Total Partners</p>
              <p className="text-xl font-bold text-slate-900">{allDistributors.length}</p>
            </div>
          </div>
          <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
              <Store className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Distributors</p>
              <p className="text-xl font-bold text-slate-900">{distributorCount}</p>
            </div>
          </div>
          <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
              <ShoppingBag className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Retailers</p>
              <p className="text-xl font-bold text-slate-900">{retailerCount}</p>
            </div>
          </div>
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 bg-slate-50/60 p-4 lg:flex-row lg:items-center">
          <div className="relative w-full max-w-md">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              aria-label="Search distributors and retailers"
              className={`${input} pl-10`}
              type="search"
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="Search by name, role, business type, GSTIN, or phone…"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white p-1" role="group" aria-label="Filter by role">
              {(["All", "Distributor", "Retailer"] as const).map(opt => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => setRoleFilter(opt)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    roleFilter === opt ? "bg-blue-600 text-white shadow-2xs" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  {opt === "All" ? "All Roles" : opt}
                </button>
              ))}
            </div>
            <select
              aria-label="Filter by category"
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-2xs focus:border-blue-600 focus:outline-none"
              value={filter}
              onChange={event => setFilter(event.target.value as "All" | "Individual/Unregistered" | "Business")}
            >
              <option value="All">All Categories</option>
              <option value="Individual/Unregistered">Individual/Unregistered</option>
              <option value="Business">Business</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto p-4">
          {!matches && <Message error={result?.error} loading="Loading distributors / retailers…" />}
          {matches?.length === 0 && (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
                <Store className="h-6 w-6" />
              </div>
              <p className="mt-3 text-sm font-medium text-slate-700">
                {search.trim() || roleFilter !== "All" || filter !== "All"
                  ? "No distributors or retailers match your filters."
                  : "No distributors or retailers added yet."}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {search.trim() || roleFilter !== "All" || filter !== "All"
                  ? "Try clearing your search or switching role/category filters."
                  : "Add your first distributor or retailer to start creating offline orders."}
              </p>
            </div>
          )}
          {matches && matches.length > 0 && (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {["Distributor / Retailer", "Role", "Category", "GSTIN", "Phone", "Actions"].map(label => (
                    <th key={label} scope="col" className="px-3 py-3">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {matches.map(distributor => (
                  <tr
                    key={distributor.id}
                    className={`transition ${distributor.disabled ? "bg-slate-50/70 opacity-75 hover:bg-slate-100/70" : "hover:bg-slate-50/80"}`}
                  >
                    <td className="px-3 py-3.5">
                      <div className="flex items-center gap-3">
                        <div
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-bold ${
                            distributor.disabled
                              ? "bg-slate-200 text-slate-500"
                              : roleLabel(distributor.role) === "Retailer"
                                ? "bg-amber-100 text-amber-700"
                                : "bg-blue-100 text-blue-700"
                          }`}
                        >
                          {distributor.name.trim().charAt(0).toUpperCase() || "D"}
                        </div>
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link className="font-semibold text-slate-900 hover:text-blue-600" to={distributorPath(distributor.id)}>
                              {distributor.name}
                            </Link>
                            {distributor.disabled && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 ring-1 ring-rose-600/20">
                                Disabled
                              </span>
                            )}
                          </div>
                          {distributor.businessType && (
                            <div className="text-xs text-slate-500">{distributor.businessType}</div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3.5">
                      <RoleBadge role={distributor.role} />
                    </td>
                    <td className="px-3 py-3.5">
                      <CategoryBadge category={distributor.category} />
                    </td>
                    <td className="px-3 py-3.5">
                      {distributor.gstin ? (
                        <span className="font-mono text-xs text-slate-700">{distributor.gstin}</span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3.5">
                      <span className="inline-flex items-center gap-1.5 text-slate-700">
                        <Phone className="h-3.5 w-3.5 text-slate-400" />
                        {distributor.phone}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Link className={`${secondary} !px-3 !py-1.5 !text-xs`} to={distributorPath(distributor.id)}>
                          <Eye className="h-3.5 w-3.5 text-blue-600" />
                          View
                        </Link>
                        {distributor.disabled ? (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-500">
                            <Ban className="h-3 w-3" />
                            Disabled
                          </span>
                        ) : (
                          <Link
                            className={`${secondary} !px-3 !py-1.5 !text-xs`}
                            to={`/admin/orders/new-offline?distributorId=${encodeURIComponent(distributor.id)}`}
                          >
                            <ShoppingBag className="h-3.5 w-3.5 text-blue-600" />
                            Create Order
                          </Link>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </Page>
  );
}

export function DistributorProfile() {
  const { distributorId = "" } = useParams();
  const path = distributorPath(distributorId);
  const [refreshKey, setRefreshKey] = useState(0);
  const [statusBusy, setStatusBusy] = useState(false);
  const [paymentTarget, setPaymentTarget] = useState<OfflineOrderPaymentTarget | null>(null);
  const result = useDistributorData<Distributor>(path, refreshKey);
  const ordersRes = useDistributorData<DistributorOrderSummary[]>(`${path}/orders`, refreshKey);
  const distributor = result?.data;
  const business = distributor?.category === "Business";
  const orderList = ordersRes?.data ?? [];
  const { totalSales, totalReceived, totalDue } = orderList.reduce(
    (acc, item) => {
      if (["cancelled", "returned", "lost"].includes(item.status)) return acc;
      const summary = computeOfflineOrderPaymentSummary(item);
      acc.totalSales = Math.round((acc.totalSales + summary.totalAmount) * 100) / 100;
      acc.totalReceived = Math.round((acc.totalReceived + summary.paidAmount) * 100) / 100;
      acc.totalDue = Math.round((acc.totalDue + summary.balanceDue) * 100) / 100;
      return acc;
    },
    { totalSales: 0, totalReceived: 0, totalDue: 0 },
  );

  async function toggleDistributorStatus() {
    if (!distributor || statusBusy) return;
    const nextDisabled = !distributor.disabled;
    setStatusBusy(true);
    try {
      await api.patch(`${path}/status`, { disabled: nextDisabled });
      toast.success(nextDisabled ? "Distributor disabled." : "Distributor enabled.");
      setRefreshKey(key => key + 1);
    } catch (err) {
      toast.error(distributorError(err, "Could not update distributor status."));
    } finally {
      setStatusBusy(false);
    }
  }

  return (
    <Page
      compact
      back={distributorApiPath}
      backLabel="All distributors / retailers"
      title={distributor?.name || "Distributor / Retailer"}
      titleBadge={
        distributor && (
          <>
            <RoleBadge role={distributor.role} />
            {distributor.disabled && (
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-700 ring-1 ring-rose-600/20">
                <Ban className="h-3 w-3" />
                Disabled
              </span>
            )}
          </>
        )
      }
      subtitle={
        distributor
          ? `${roleLabel(distributor.role)} · ${categoryLabel(distributor.category)}${
              business && distributor.businessType ? ` · ${distributor.businessType}` : ""
            }`
          : undefined
      }
      icon={business ? <Building2 className="h-4 w-4" /> : <User className="h-4 w-4" />}
      actions={
        distributor && (
          <>
            <button
              type="button"
              onClick={toggleDistributorStatus}
              disabled={statusBusy}
              className={`${secondary} !px-3 !py-1.5 !text-xs ${
                distributor.disabled ? "border-emerald-300 text-emerald-700 hover:bg-emerald-50" : "border-rose-300 text-rose-700 hover:bg-rose-50"
              }`}
            >
              <Ban className="h-3.5 w-3.5" />
              {statusBusy ? "Updating…" : distributor.disabled ? "Enable" : "Disable"}
            </button>
            <Link className={`${secondary} !px-3 !py-1.5 !text-xs`} to={`${path}/edit`}>
              <Pencil className="h-3.5 w-3.5" />
              Edit
            </Link>
            {!distributor.disabled && (
              <Link
                className={`${primary} !px-3 !py-1.5 !text-xs`}
                to={`/admin/orders/new-offline?distributorId=${encodeURIComponent(distributor.id)}`}
              >
                <ShoppingBag className="h-3.5 w-3.5" />
                Create Order
              </Link>
            )}
          </>
        )
      }
    >
      {!distributor && <Message loading="Loading…" error={result?.error} />}
      {distributor && (
        <>
          <div className="grid gap-3 lg:grid-cols-3">
            <CompactPanel title="Partner details" icon={<User className="h-3.5 w-3.5" />} accent="blue">
              <CompactInfoGrid
                columns="grid-cols-2"
                items={[
                  { label: "Role", value: roleLabel(distributor.role) },
                  { label: "Category", value: categoryLabel(distributor.category) },
                  { label: "Business type", value: business ? distributor.businessType || "" : "" },
                  { label: "Reg. No. / CIN", value: business ? distributor.registrationNumber || "" : "" },
                  { label: "Proprietor", value: business ? distributor.proprietorName || "" : "" },
                  { label: "Contact person", value: distributor.contactName },
                  { label: "Phone", value: distributor.phone },
                  { label: "Email", value: distributor.email, span: true },
                ]}
              />
            </CompactPanel>

            <CompactPanel title={business ? "Billing address" : "Address"} icon={<MapPin className="h-3.5 w-3.5" />} accent="emerald">
              <CompactInfoGrid
                columns="grid-cols-2"
                items={
                  distributor.village
                    ? [
                        { label: "Street / Landmark", value: distributor.addressLine || "", span: true },
                        { label: "Village / Town", value: distributor.village },
                        { label: "P.O.", value: distributor.postOffice || "" },
                        { label: "P.S.", value: distributor.policeStation || "" },
                        { label: "District", value: distributor.district || "" },
                        { label: "State", value: distributor.state || "" },
                        { label: "PIN code", value: distributor.pincode || "" },
                      ]
                    : [{ label: business ? "Billing address" : "Address", value: distributor.address || "", span: true }]
                }
              />
            </CompactPanel>

            <CompactPanel title="Tax & compliance" icon={<ShieldCheck className="h-3.5 w-3.5" />} accent="violet">
              <CompactInfoGrid
                columns="grid-cols-2"
                items={[
                  { label: "PAN", value: distributor.pan, mono: true },
                  { label: "Aadhaar", value: distributor.aadharNumber, mono: true },
                  { label: "GST registered", value: distributor.gstRegistered || "" },
                  { label: "GSTIN", value: distributor.gstin, mono: true },
                  { label: "FSSAI number", value: business ? distributor.fssaiNumber : "", mono: true },
                  { label: "FSSAI validity", value: business && distributor.fssaiExpiry ? displayDate(distributor.fssaiExpiry) : "" },
                ]}
              />
              {business && distributor.certificateName && (
                <div className="mt-2.5 border-t border-slate-100 pt-2.5">
                  <p className="mb-1 text-[11px] font-medium text-slate-400">FSSAI certificate</p>
                  <Attachment path={`${path}/certificate`} name={distributor.certificateName} />
                </div>
              )}
            </CompactPanel>
          </div>

          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                  <ClipboardList className="h-4 w-4 text-blue-600" />
                  Distributor order history
                </h2>
                {ordersRes?.data && (
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                    {ordersRes.data.length}
                  </span>
                )}
              </div>
              {orderList.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-slate-600">
                    Total Sales <strong className="tabular-nums text-slate-900">{formatInr(totalSales)}</strong>
                  </span>
                  <span className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 text-emerald-700">
                    Received <strong className="tabular-nums">{formatInr(totalReceived)}</strong>
                  </span>
                  <span
                    className={`rounded-lg border px-2.5 py-1 ${
                      totalDue > 0
                        ? "border-amber-200 bg-amber-50/80 text-amber-800"
                        : "border-slate-200 bg-white text-slate-600"
                    }`}
                  >
                    Due <strong className="tabular-nums">{formatInr(totalDue)}</strong>
                  </span>
                </div>
              )}
            </div>

            {!ordersRes?.data && <Message error={ordersRes?.error} loading="Loading distributor orders…" />}
            {ordersRes?.data?.length === 0 && (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center">
                <Package className="mx-auto h-6 w-6 text-slate-300" />
                <p className="mt-1.5 text-sm font-medium text-slate-700">No distributor orders recorded yet.</p>
                <p className="mt-0.5 text-xs text-slate-500">Use Create Distributor Order to place the first distributor order.</p>
              </div>
            )}
            {ordersRes?.data?.map(order => {
              const summary = computeOfflineOrderPaymentSummary(order);
              const isClosed = ["cancelled", "returned", "lost"].includes(order.status);
              return (
                <article key={order.id} className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-3.5 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link to={`/admin/orders/${order.id}`} className="font-mono text-xs font-semibold text-blue-600 hover:underline">
                        #{order.orderNumber || order.id}
                      </Link>
                      <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                        <Calendar className="h-3.5 w-3.5" />
                        {formatIsoDate(order.created_at)}
                      </span>
                      <span className="inline-flex rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold capitalize text-slate-700">
                        {order.status}
                      </span>
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${offlinePaymentBadgeClasses(summary.status)}`}
                      >
                        {summary.status}
                      </span>
                      {order.payment_method && (
                        <span className="inline-flex rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 ring-1 ring-slate-200">
                          {order.payment_method}
                        </span>
                      )}
                      {order.transaction_id && (
                        <span className="font-mono text-[11px] text-slate-500">Ref: {order.transaction_id}</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {!isClosed && summary.balanceDue > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setPaymentTarget({
                              id: order.id,
                              orderNumber: order.orderNumber,
                              distributorName: distributor.name,
                              total_amount: order.total_amount,
                              payment_status: order.payment_status,
                              paidAmount: order.paidAmount,
                              balanceDue: order.balanceDue,
                            })
                          }
                          className={`${primary} !px-2.5 !py-1 !text-xs`}
                        >
                          <CreditCard className="h-3 w-3" />
                          Record Payment
                        </button>
                      )}
                      <span className="text-sm font-bold tabular-nums text-slate-900">{formatInr(order.total_amount)}</span>
                      <Link to={`/admin/orders/${order.id}`} className={`${secondary} !px-2.5 !py-1 !text-xs`}>
                        <Eye className="h-3 w-3 text-blue-600" />
                        Details
                      </Link>
                    </div>
                  </div>
                  <div className="space-y-1.5 px-3.5 py-2 text-xs text-slate-600">
                    <div>
                      {order.items
                        .map(
                          item =>
                            `${item.name || item.productName || "Item"}${item.variant_name ? ` (${item.variant_name})` : ""} × ${item.quantity ?? 1} @ ${formatInr(Number(item.unit_price ?? item.price ?? 0))}`,
                        )
                        .join(" · ")}
                    </div>
                    {(summary.status === "Partial" || summary.status === "Pending") && (
                      <div className="flex flex-wrap items-center gap-4 rounded-lg bg-slate-50 px-2.5 py-1 text-[11px]">
                        <span>
                          Received <strong className="font-semibold text-emerald-700">{formatInr(summary.paidAmount)}</strong>
                        </span>
                        <span>
                          Due <strong className="font-semibold text-amber-700">{formatInr(summary.balanceDue)}</strong>
                        </span>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </section>

          <RecordOfflinePaymentModal
            order={paymentTarget}
            onClose={() => setPaymentTarget(null)}
            onSaved={() => setRefreshKey(key => key + 1)}
          />
        </>
      )}
    </Page>
  );
}

export function DistributorEditor() {
  const { distributorId } = useParams();
  const path = distributorId ? distributorPath(distributorId) : undefined;
  const result = useDistributorData<Distributor>(path);
  return (
    <Page
      back={path ?? distributorApiPath}
      backLabel={path ? "Back to profile" : "All distributors / retailers"}
      title={path ? "Edit distributor / retailer" : "Add distributor / retailer"}
      subtitle={
        path
          ? "Update role, contact details, address, and compliance records"
          : "Onboard a new distributor or retailer partner"
      }
      icon={<Store className="h-5 w-5" />}
    >
      {path && !result?.data ? (
        <Message error={result?.error} loading="Loading…" />
      ) : (
        <DistributorForm key={distributorId ?? "new"} distributor={result?.data} />
      )}
    </Page>
  );
}

function DistributorForm({ distributor }: { distributor?: Distributor }) {
  const navigate = useNavigate();
  const [role, setRole] = useState<DistributorRole>(roleLabel(distributor?.role));
  const [gstRegistered, setGstRegistered] = useState<Distributor["gstRegistered"]>(
    distributor?.gstRegistered || "Not provided",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const saveOnly = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "save";
    setBusy(true);
    setError("");
    try {
      const values = Object.fromEntries(form);
      if (distributor) {
        await api.put(distributorPath(distributor.id), values);
        toast.success(`${role} updated.`);
        navigate(distributorPath(distributor.id), { replace: true });
      } else {
        requestId.current ||= crypto.randomUUID();
        const { data } = await api.post<{ id: string }>(distributorApiPath, { ...values, requestId: requestId.current });
        toast.success(`${role} added.`);
        navigate(
          saveOnly ? distributorPath(data.id) : `/admin/orders/new-offline?distributorId=${encodeURIComponent(data.id)}`,
          { replace: true },
        );
      }
    } catch (err) {
      setError(distributorError(err, "Could not save the record."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-6">
      <Section
        title="Partner details"
        subtitle="Select role (Distributor or Retailer) and enter identity and contact details"
        icon={<User className="h-4 w-4" />}
        accent="blue"
      >
        <Field label="Role *" span>
          <select
            className={input}
            name="role"
            value={role}
            onChange={event => setRole(event.target.value as DistributorRole)}
            required
          >
            <option value="Distributor">Distributor</option>
            <option value="Retailer">Retailer</option>
          </select>
        </Field>
        <Field label="Full name *" span>
          <input
            className={input}
            name="name"
            defaultValue={distributor?.name}
            maxLength={160}
            placeholder="e.g., Suresh Mondal"
            required
          />
        </Field>
        <Field label="Phone number *">
          <div className="relative">
            <Phone className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              className={`${input} pl-10`}
              name="phone"
              type="tel"
              defaultValue={distributor?.phone}
              maxLength={24}
              placeholder="+91 98765 43210"
              required
            />
          </div>
        </Field>
        <Field label="Email" hint="Optional">
          <div className="relative">
            <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              className={`${input} pl-10`}
              name="email"
              type="email"
              defaultValue={distributor?.email}
              maxLength={160}
              placeholder="distributor@example.com"
            />
          </div>
        </Field>
      </Section>

      <Section
        title="Address"
        subtitle="Location details including village, post office, police station, and PIN"
        icon={<MapPin className="h-4 w-4" />}
        accent="emerald"
      >
        <Field label="Street / Landmark" hint="Optional" span>
          <input
            className={input}
            name="addressLine"
            defaultValue={distributor?.addressLine ?? (!distributor?.village ? distributor?.address : "")}
            maxLength={240}
            placeholder="House / plot no., street, or nearby landmark"
          />
        </Field>
        <Field label="Village / Town *">
          <input
            className={input}
            name="village"
            defaultValue={distributor?.village}
            maxLength={160}
            placeholder="Village or town name"
            required
          />
        </Field>
        <Field label="P.O. (Post Office)" hint="Optional">
          <input className={input} name="postOffice" defaultValue={distributor?.postOffice} maxLength={160} placeholder="Post office name" />
        </Field>
        <Field label="P.S. (Police Station)" hint="Optional">
          <input
            className={input}
            name="policeStation"
            defaultValue={distributor?.policeStation}
            maxLength={160}
            placeholder="Police station name"
          />
        </Field>
        <Field label="District *">
          <input className={input} name="district" defaultValue={distributor?.district} maxLength={160} placeholder="District name" required />
        </Field>
        <Field label="State *">
          <input className={input} name="state" defaultValue={distributor?.state} maxLength={160} placeholder="State name" required />
        </Field>
        <Field label="PIN code *" hint="6 digits">
          <input
            className={`${input} font-mono tracking-wider`}
            name="pincode"
            defaultValue={distributor?.pincode}
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            title="Enter a 6-digit PIN code"
            placeholder="700001"
            required
          />
        </Field>
      </Section>

      <Section
        title="Tax and identity"
        subtitle="Optional PAN, Aadhaar, and GST registration details"
        icon={<ShieldCheck className="h-4 w-4" />}
        accent="violet"
      >
        <Field label="PAN" hint="Optional · 10 characters">
          <input
            className={`${input} font-mono uppercase tracking-wider`}
            name="pan"
            defaultValue={distributor?.pan}
            pattern="[A-Za-z]{5}[0-9]{4}[A-Za-z]"
            maxLength={10}
            title="Enter a valid 10-character PAN (e.g., ABCDE1234F)"
            placeholder="ABCDE1234F"
            autoComplete="off"
          />
        </Field>
        <Field label="Aadhaar number" hint="Optional · 12 digits">
          <input
            className={`${input} font-mono tracking-wider`}
            name="aadharNumber"
            defaultValue={distributor?.aadharNumber}
            inputMode="numeric"
            pattern="[0-9]{12}"
            maxLength={12}
            title="Enter a 12-digit Aadhaar number"
            placeholder="123456789012"
            autoComplete="off"
          />
        </Field>
        <Field label="GST registered">
          <select
            className={input}
            name="gstRegistered"
            value={gstRegistered}
            onChange={event => setGstRegistered(event.target.value as Distributor["gstRegistered"])}
          >
            <option>Not provided</option>
            <option>Yes</option>
            <option>No</option>
          </select>
        </Field>
        {gstRegistered === "Yes" && (
          <Field label="GSTIN *" hint="15 characters">
            <input
              className={`${input} font-mono uppercase tracking-wider`}
              name="gstin"
              defaultValue={distributor?.gstin}
              maxLength={15}
              placeholder="22ABCDE1234F1Z5"
              required
            />
          </Field>
        )}
      </Section>

      {error && <Message error={error} loading="" />}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-5 py-4 shadow-xs">
        <p className="text-xs text-slate-500">
          Fields marked with <span className="font-semibold text-rose-500">*</span> are mandatory.
        </p>
        <div className="flex flex-wrap items-center gap-2.5">
          {!distributor && (
            <button className={secondary} disabled={busy} type="submit" value="save">
              Save {role}
            </button>
          )}
          <button className={primary} disabled={busy} type="submit">
            {busy ? "Saving…" : distributor ? "Save Changes" : "Save & Create Order"}
          </button>
        </div>
      </div>
    </form>
  );
}
