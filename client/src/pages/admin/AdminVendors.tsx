import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "react-toastify";
import {
  AlertCircle, ArrowLeft, Award, Ban, Building2, Calendar, Check, ClipboardList, CreditCard,
  Download, ExternalLink, Eye, FileSpreadsheet, FileText, Mail, MapPin, Package, PackagePlus, Pencil, Phone,
  Plus, Search, ShieldCheck, Store, Upload, User, Users, X,
} from "lucide-react";
import api from "../../services/api/api";
import { productApi } from "../../services/api/productApi";
import {
  businessTypes, downloadVendorAttachment, exportExcelRows, gstModes, paymentAttachmentPath, paymentStatuses,
  procurementApiPath, procurementExcelColumns, procurementPath, readVendorAttachment, receiptUnitOptions,
  vendorApiPath, vendorError, vendorExcelColumns, vendorPath, vendorRoles,
} from "../../services/api/vendorApi";
import type {
  GstMode, PaymentMode, PaymentStatus, ProcurementExportRow, ProcurementPayment, Vendor, VendorExportRow, VendorReceipt, VendorSummary,
} from "../../services/api/vendorApi";
import type { Product } from "../../types/index";
import { extractGSTFromInclusivePrice, splitGST } from "../../utils/gstCalculations";

const primary =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50";
const secondary =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 shadow-2xs transition hover:border-slate-400 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400 disabled:cursor-not-allowed disabled:opacity-50";
const input =
  "w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-2xs transition placeholder:text-slate-400 hover:border-slate-400 focus:border-blue-600 focus:outline-none focus:ring-4 focus:ring-blue-600/10 read-only:bg-slate-50 read-only:text-slate-600";
const acceptedFiles = ".pdf,.png,.jpg,.jpeg";

const sectionAccents = {
  blue: "bg-blue-50 text-blue-600 ring-1 ring-blue-600/15",
  emerald: "bg-emerald-50 text-emerald-600 ring-1 ring-emerald-600/15",
  violet: "bg-violet-50 text-violet-600 ring-1 ring-violet-600/15",
  amber: "bg-amber-50 text-amber-600 ring-1 ring-amber-600/15",
  slate: "bg-slate-100 text-slate-700 ring-1 ring-slate-300/60",
} as const;

type Accent = keyof typeof sectionAccents;

function useVendorData<T>(path: string | undefined, refreshKey = 0) {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api.get<T>(path, { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setResult({ path, data });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setResult({ path, error: vendorError(error, "Could not load vendor information.") });
        }
      });
    return () => controller.abort();
  }, [path, refreshKey]);
  return result?.path === path ? result : undefined;
}

function Page({ title, titleBadge, subtitle, back, backLabel = "Back", icon, children, actions, compact }: {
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
          className={`inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white font-medium text-slate-600 shadow-2xs transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 ${compact ? "px-3 py-1 text-xs" : "px-3.5 py-1.5 text-xs"}`}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {backLabel}
        </Link>
      )}
      <header className={`flex flex-col justify-between gap-3 rounded-2xl border border-slate-200/90 bg-gradient-to-r from-white via-white to-blue-50/60 shadow-xs sm:flex-row sm:items-center ${compact ? "px-4 py-3" : "p-5 sm:px-6"}`}>
        <div className="flex items-start gap-3 sm:items-center">
          {icon && (
            <div className={`flex shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm shadow-blue-600/20 ${compact ? "h-9 w-9" : "h-11 w-11"}`}>
              {icon}
            </div>
          )}
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className={`font-bold tracking-tight text-slate-900 ${compact ? "text-lg sm:text-xl" : "text-xl sm:text-2xl"}`}>{title}</h1>
              {titleBadge}
            </div>
            {subtitle && <p className="mt-0.5 text-xs sm:text-sm text-slate-500">{subtitle}</p>}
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
      <div role="alert" className="flex items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
        <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
        <span>{error}</span>
      </div>
    );
  }
  return (
    <div role="status" className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-4 py-4 text-sm text-slate-600 shadow-2xs">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
      <span>{loading}</span>
    </div>
  );
}

function Field({ label, hint, span, children }: {
  label: string;
  hint?: string;
  span?: boolean;
  children: ReactNode;
}) {
  const required = label.endsWith(" *");
  const text = required ? label.slice(0, -2) : label;
  return (
    <label className={`block space-y-1.5 ${span ? "sm:col-span-2" : ""}`}>
      <span className="flex items-center justify-between gap-2 text-sm font-medium text-slate-700">
        <span>
          {text}
          {required && <span className="ml-0.5 text-rose-500" aria-hidden="true">*</span>}
        </span>
        {hint && <span className="text-xs font-normal text-slate-400">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

function Section({ title, subtitle, icon, accent = "blue", action, children }: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  accent?: Accent;
  action?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/70 px-5 py-3.5">
        <div className="flex items-center gap-3">
          {icon && (
            <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${sectionAccents[accent]}`}>
              {icon}
            </div>
          )}
          <div>
            <h2 id={headingId} className="text-sm font-semibold text-slate-900">{title}</h2>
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
      await downloadVendorAttachment(path, name);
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

function detectAttachmentMime(bytes: Uint8Array, name: string) {
  if (bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 5 &&
      bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) {
    return "application/pdf";
  }
  const lower = name.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".pdf")) return "application/pdf";
  return "";
}

function InvoicePreview({ path, name, compact }: { path: string; name: string; compact?: boolean }) {
  const [state, setState] = useState<{ path: string; url?: string; mime?: string; error?: string }>();

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = "";
    api.get<Blob>(path, { responseType: "blob", signal: controller.signal })
      .then(async ({ data }) => {
        const buffer = await data.arrayBuffer();
        if (controller.signal.aborted) return;
        const mime = detectAttachmentMime(new Uint8Array(buffer), name);
        objectUrl = URL.createObjectURL(new Blob([buffer], { type: mime || data.type || "application/octet-stream" }));
        setState({ path, url: objectUrl, mime });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setState({ path, error: "Could not load invoice preview." });
        }
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, name]);

  const active = state?.path === path ? state : undefined;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Attachment path={path} name={name} />
        {active?.url && (
          <a
            href={active.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
          >
            <ExternalLink className="h-3.5 w-3.5 text-slate-500" />
            Open full size
          </a>
        )}
      </div>

      {!active && (
        <div role="status" className={`flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-xs text-slate-500 ${compact ? "py-4" : "py-6"}`}>
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
          <span>Loading invoice preview…</span>
        </div>
      )}

      {active?.error && (
        <p className="text-xs text-slate-500">{active.error} Use the download button above to view it.</p>
      )}

      {active?.url && active.mime?.startsWith("image/") && (
        <div className={`flex justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-100/70 ${compact ? "p-2" : "p-3"}`}>
          <img
            src={active.url}
            alt={`Invoice ${name}`}
            className={`${compact ? "max-h-64" : "max-h-[34rem]"} w-auto max-w-full rounded-lg bg-white object-contain shadow-2xs`}
          />
        </div>
      )}

      {active?.url && active.mime === "application/pdf" && (
        <iframe
          src={active.url}
          title={`Invoice ${name}`}
          className={`${compact ? "h-64" : "h-[34rem]"} w-full rounded-xl border border-slate-200 bg-white`}
        />
      )}
    </div>
  );
}

function categoryLabel(category: VendorSummary["category"]) {
  return category === "Business" ? "Business" : "Individual/Unregistered";
}

function CategoryBadge({ category }: { category: VendorSummary["category"] }) {
  const business = category === "Business";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
      business
        ? "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-600/15"
        : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/15"
    }`}>
      {business ? <Building2 className="h-3 w-3" /> : <User className="h-3 w-3" />}
      {categoryLabel(category)}
    </span>
  );
}

export function VendorDirectory() {
  const result = useVendorData<VendorSummary[]>(vendorApiPath);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"All" | "Individual/Unregistered" | "Business">("All");
  const allVendors = result?.data ?? [];

  const { businessCount, individualCount, matches } = useMemo(() => {
    const query = search.trim().toLowerCase();
    const phoneQuery = /^[+\d() -]+$/.test(query) ? query.replace(/\D/g, "") : "";
    let business = 0;
    for (const v of allVendors) {
      if (v.category === "Business") business += 1;
    }
    const filtered = result?.data
      ?.filter(vendor => {
        const label = categoryLabel(vendor.category);
        if (filter !== "All" && label !== filter) return false;
        return [vendor.name, vendor.businessType ?? "", vendor.phone].some(value => value.toLowerCase().includes(query)) ||
          (phoneQuery && vendor.phone.replace(/\D/g, "").includes(phoneQuery));
      })
      .slice()
      .sort((a, b) => {
        const aDisabled = Boolean(a.disabled);
        const bDisabled = Boolean(b.disabled);
        if (aDisabled !== bDisabled) return aDisabled ? 1 : -1;
        return a.name.localeCompare(b.name);
      });
    return {
      businessCount: business,
      individualCount: allVendors.length - business,
      matches: filtered,
    };
  }, [allVendors, result?.data, search, filter]);
  const [exporting, setExporting] = useState(false);

  async function exportVendors() {
    if (exporting || !matches?.length) return;
    setExporting(true);
    try {
      const { data } = await api.get<VendorExportRow[]>(`${vendorApiPath}/export`);
      const visibleIds = new Set(matches.map(v => v.id));
      const rows = data
        .filter(row => visibleIds.has(row.id))
        .sort((a, b) => {
          const aDisabled = Boolean(a.disabled);
          const bDisabled = Boolean(b.disabled);
          if (aDisabled !== bDisabled) return aDisabled ? 1 : -1;
          return a.name.localeCompare(b.name);
        })
        .map(row => ({
          ...vendorExcelColumns(row),
          "Total Procurements": row.procurementCount,
          "Total Procurement Cost (₹)": row.totalProcurementCost,
          "Total Paid Amount (₹)": row.totalPaidAmount,
          "Total Balance Due (₹)": row.totalBalanceDue,
        }));
      if (rows.length === 0) {
        toast.info("No vendors to export.");
        return;
      }
      await exportExcelRows(rows, "Vendors", "vendors", {
        primaryHeaderRgb: "1E3A8A",
        secondaryHeaderRgb: "0F766E",
        secondaryHeaderKeys: [
          "Total Procurements",
          "Total Procurement Cost (₹)",
          "Total Paid Amount (₹)",
          "Total Balance Due (₹)",
        ],
      });
      toast.success("Vendors exported to Excel.");
    } catch (err) {
      toast.error(vendorError(err, "Could not export vendors."));
    } finally {
      setExporting(false);
    }
  }

  return (
    <Page
      title="Vendors"
      subtitle="Manage suppliers, farmers, aggregators, and business partners"
      icon={<Store className="h-5 w-5" />}
      actions={
        <>
          <button
            type="button"
            className={secondary}
            onClick={exportVendors}
            disabled={exporting || !matches || matches.length === 0}
          >
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            {exporting ? "Exporting…" : "Export Excel"}
          </button>
          <Link to={`${vendorApiPath}/new`} className={primary}>
            <Plus className="h-4 w-4" />
            Add Vendor
          </Link>
        </>
      }
    >
      {result?.data && (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Total Vendors</p>
              <p className="text-xl font-bold text-slate-900">{allVendors.length}</p>
            </div>
          </div>
          <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
              <User className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Individual / Unregistered</p>
              <p className="text-xl font-bold text-slate-900">{individualCount}</p>
            </div>
          </div>
          <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Building2 className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Business Entities</p>
              <p className="text-xl font-bold text-slate-900">{businessCount}</p>
            </div>
          </div>
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 bg-slate-50/60 p-4 sm:flex-row sm:items-center">
          <div className="relative w-full max-w-md">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              aria-label="Search vendors"
              className={`${input} pl-10`}
              type="search"
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="Search by name, business type, or phone…"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-white p-1">
            {(["All", "Individual/Unregistered", "Business"] as const).map(option => (
              <button
                key={option}
                type="button"
                onClick={() => setFilter(option)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  filter === option
                    ? "bg-blue-600 text-white shadow-2xs"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                {option}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto p-4">
          {!matches && <Message error={result?.error} loading="Loading vendors…" />}
          {matches?.length === 0 && (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
                <Store className="h-6 w-6" />
              </div>
              <p className="mt-3 text-sm font-medium text-slate-700">
                {search.trim() || filter !== "All" ? "No vendors match your filters." : "No vendors added yet."}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {search.trim() || filter !== "All" ? "Try clearing your search or switching category." : "Add your first vendor to start recording procurements."}
              </p>
            </div>
          )}
          {matches && matches.length > 0 && (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {["Vendor", "Category", "Supplier role", "Phone", "Actions"].map(label => (
                    <th key={label} scope="col" className="px-3 py-3">{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {matches.map(vendor => (
                  <tr key={vendor.id} className={`transition ${vendor.disabled ? "bg-slate-50/70 opacity-75 hover:bg-slate-100/70" : "hover:bg-slate-50/80"}`}>
                    <td className="px-3 py-3.5">
                      <div className="flex items-center gap-3">
                        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-bold ${
                          vendor.disabled
                            ? "bg-slate-200 text-slate-500"
                            : vendor.category === "Business"
                              ? "bg-indigo-100 text-indigo-700"
                              : "bg-emerald-100 text-emerald-700"
                        }`}>
                          {vendor.name.trim().charAt(0).toUpperCase() || "V"}
                        </div>
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link className="font-semibold text-slate-900 hover:text-blue-600" to={vendorPath(vendor.id)}>
                              {vendor.name}
                            </Link>
                            {vendor.disabled && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 ring-1 ring-rose-600/20">
                                Disabled
                              </span>
                            )}
                          </div>
                          {vendor.businessType && (
                            <div className="text-xs text-slate-500">{vendor.businessType}</div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3.5"><CategoryBadge category={vendor.category} /></td>
                    <td className="px-3 py-3.5">
                      {vendor.category !== "Business" && vendor.role ? (
                        <span className="inline-flex rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
                          {vendor.role}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-3.5 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 text-slate-700">
                        <Phone className="h-3.5 w-3.5 text-slate-400" />
                        {vendor.phone}
                      </span>
                    </td>
                    <td className="px-3 py-3.5 whitespace-nowrap">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Link className={`${secondary} !px-3 !py-1.5 !text-xs`} to={vendorPath(vendor.id)}>
                          <Eye className="h-3.5 w-3.5 text-blue-600" />
                          View
                        </Link>
                        {vendor.disabled ? (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-500">
                            <Ban className="h-3 w-3" />
                            Disabled
                          </span>
                        ) : (
                          <Link className={`${secondary} !px-3 !py-1.5 !text-xs`} to={`${vendorPath(vendor.id)}/procurement`}>
                            <PackagePlus className="h-3.5 w-3.5 text-blue-600" />
                            Procurement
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

function displayDate(value: string) {
  return new Date(`${value}T00:00:00Z`).toLocaleDateString("en-IN", { dateStyle: "medium", timeZone: "UTC" });
}

function formatInr(amount: number) {
  return `₹${amount.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

function paymentBadgeClasses(status?: PaymentStatus) {
  if (status === "Paid") return "bg-emerald-50 text-emerald-700 ring-emerald-600/20";
  if (status === "Partial") return "bg-blue-50 text-blue-700 ring-blue-600/20";
  return "bg-amber-50 text-amber-700 ring-amber-600/20";
}

function localTodayDate() {
  const today = new Date();
  return [today.getFullYear(), today.getMonth() + 1, today.getDate()]
    .map(part => String(part).padStart(2, "0")).join("-");
}

function computePaymentSummary(entry?: VendorReceipt | null) {
  if (!entry) {
    return { hasCost: false, totalCost: 0, paidAmount: 0, balanceDue: 0 };
  }
  const hasCost = entry.totalCost != null;
  const totalCost = Math.round((entry.totalCost ?? 0) * 100) / 100;
  const paidAmount = Math.round(
    (entry.paidAmount ?? (entry.paymentStatus === "Paid" ? totalCost : 0)) * 100,
  ) / 100;
  const balanceDue = Math.round(
    (entry.balanceDue ?? (entry.paymentStatus === "Pending" ? totalCost : Math.max(0, totalCost - paidAmount))) * 100,
  ) / 100;
  return { hasCost, totalCost, paidAmount, balanceDue };
}

function CompactPanel({ title, icon, accent = "blue", action, children }: {
  title: string;
  icon?: ReactNode;
  accent?: Accent;
  action?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          {icon && (
            <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${sectionAccents[accent]}`}>
              {icon}
            </div>
          )}
          <h2 id={headingId} className="text-xs font-semibold uppercase tracking-wide text-slate-700">{title}</h2>
        </div>
        {action}
      </div>
      <div className="p-3.5">{children}</div>
    </section>
  );
}

function CompactInfoGrid({ items, columns = "grid-cols-2 sm:grid-cols-3" }: {
  items: { label: string; value?: ReactNode; span?: boolean; mono?: boolean; tone?: "default" | "emerald" | "amber" }[];
  columns?: string;
}) {
  const visible = items.filter(item => item.value !== undefined && item.value !== "" && item.value !== null && item.value !== false);
  if (visible.length === 0) return null;
  return (
    <dl className={`grid gap-x-4 gap-y-2.5 ${columns}`}>
      {visible.map(item => {
        const toneClass = item.tone === "emerald"
          ? "text-emerald-700"
          : item.tone === "amber"
            ? "text-amber-700"
            : "text-slate-900";
        return (
          <div key={item.label} className={`min-w-0 ${item.span ? "col-span-full" : ""}`}>
            <dt className="text-[11px] font-medium text-slate-400">{item.label}</dt>
            <dd className={`mt-0.5 break-words whitespace-pre-line text-xs sm:text-sm font-medium ${toneClass} ${item.mono ? "font-mono" : ""}`}>
              {item.value}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function VendorProfile() {
  const { vendorId = "" } = useParams();
  const path = vendorPath(vendorId);
  const [refreshKey, setRefreshKey] = useState(0);
  const [statusBusy, setStatusBusy] = useState(false);
  const [paymentTarget, setPaymentTarget] = useState<VendorReceipt | null>(null);
  const result = useVendorData<Vendor>(path, refreshKey);
  const receipts = useVendorData<VendorReceipt[]>(`${path}/procurements`, refreshKey);
  const vendor = result?.data;
  const business = vendor?.category === "Business";
  const receiptList = receipts?.data ?? [];
  const vendorTotals = receiptList.reduce(
    (acc, item) => {
      const summary = computePaymentSummary(item);
      if (!summary.hasCost) return acc;
      acc.spend = Math.round((acc.spend + summary.totalCost) * 100) / 100;
      acc.paid = Math.round((acc.paid + summary.paidAmount) * 100) / 100;
      acc.due = Math.round((acc.due + summary.balanceDue) * 100) / 100;
      return acc;
    },
    { spend: 0, paid: 0, due: 0 },
  );

  async function toggleVendorStatus() {
    if (!vendor || statusBusy) return;
    const nextDisabled = !vendor.disabled;
    setStatusBusy(true);
    try {
      await api.patch(`${path}/status`, { disabled: nextDisabled });
      toast.success(nextDisabled ? "Vendor disabled." : "Vendor enabled.");
      setRefreshKey(key => key + 1);
    } catch (err) {
      toast.error(vendorError(err, "Could not update vendor status."));
    } finally {
      setStatusBusy(false);
    }
  }

  return (
    <Page
      compact
      back={vendorApiPath}
      backLabel="All vendors"
      title={vendor?.name || "Vendor"}
      titleBadge={vendor?.disabled && (
        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-700 ring-1 ring-rose-600/20">
          <Ban className="h-3 w-3" />
          Disabled
        </span>
      )}
      subtitle={vendor ? `${categoryLabel(vendor.category)}${business && vendor.businessType ? ` · ${vendor.businessType}` : !business && vendor.role ? ` · ${vendor.role}` : ""}` : undefined}
      icon={business ? <Building2 className="h-4 w-4" /> : <User className="h-4 w-4" />}
      actions={vendor && <>
        <Link className={`${secondary} !px-3 !py-1.5 !text-xs`} to={`${path}/edit`}>
          <Pencil className="h-3.5 w-3.5" />
          Edit Vendor
        </Link>
        {!vendor.disabled && (
          <Link className={`${primary} !px-3 !py-1.5 !text-xs`} to={`${path}/procurement`}>
            <PackagePlus className="h-3.5 w-3.5" />
            Procurement
          </Link>
        )}
      </>}
    >
      {!vendor && <Message loading="Loading vendor…" error={result?.error} />}
      {vendor && <>
        <div className="grid gap-3 lg:grid-cols-3">
          <CompactPanel title="Vendor details" icon={<User className="h-3.5 w-3.5" />} accent="blue">
            <CompactInfoGrid
              columns="grid-cols-2"
              items={[
                { label: "Category", value: categoryLabel(vendor.category) },
                { label: "Supplier role", value: !business ? vendor.role || "" : "" },
                { label: "Business type", value: business ? vendor.businessType || "" : "" },
                { label: "Reg. No. / CIN", value: business ? vendor.registrationNumber || "" : "" },
                { label: "Proprietor", value: business ? vendor.proprietorName || "" : "" },
                { label: "Contact person", value: vendor.contactName },
                { label: "Phone", value: vendor.phone },
                { label: "Email", value: vendor.email, span: true },
              ]}
            />
          </CompactPanel>

          <CompactPanel title={business ? "Billing address" : "Address"} icon={<MapPin className="h-3.5 w-3.5" />} accent="emerald">
            <CompactInfoGrid
              columns="grid-cols-2"
              items={vendor.village ? [
                { label: "Street / Landmark", value: vendor.addressLine || "", span: true },
                { label: "Village / Town", value: vendor.village },
                { label: "P.O.", value: vendor.postOffice || "" },
                { label: "P.S.", value: vendor.policeStation || "" },
                { label: "District", value: vendor.district || "" },
                { label: "State", value: vendor.state || "" },
                { label: "PIN code", value: vendor.pincode || "" },
              ] : [
                { label: business ? "Billing address" : "Address", value: vendor.address || "", span: true },
              ]}
            />
          </CompactPanel>

          <CompactPanel title="Tax & compliance" icon={<ShieldCheck className="h-3.5 w-3.5" />} accent="violet">
            <CompactInfoGrid
              columns="grid-cols-2"
              items={[
                { label: "PAN", value: vendor.pan, mono: true },
                { label: "Aadhaar", value: vendor.aadharNumber, mono: true },
                { label: "GST registered", value: business ? vendor.gstRegistered || "" : "" },
                { label: "GSTIN", value: business ? vendor.gstin : "", mono: true },
                { label: "FSSAI number", value: business ? vendor.fssaiNumber : "", mono: true },
                { label: "FSSAI validity", value: business && vendor.fssaiExpiry ? displayDate(vendor.fssaiExpiry) : "" },
              ]}
            />
            {business && vendor.certificateName && (
              <div className="mt-2.5 border-t border-slate-100 pt-2.5">
                <p className="mb-1 text-[11px] font-medium text-slate-400">FSSAI certificate</p>
                <Attachment path={`${path}/certificate`} name={vendor.certificateName} />
              </div>
            )}
          </CompactPanel>
        </div>

        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <ClipboardList className="h-4 w-4 text-blue-600" />
                Procurement history
              </h2>
              {receipts?.data && (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                  {receipts.data.length}
                </span>
              )}
            </div>
            {receiptList.some(item => item.totalCost != null) && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-slate-600">
                  Spend <strong className="tabular-nums text-slate-900">{formatInr(vendorTotals.spend)}</strong>
                </span>
                <span className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 text-emerald-700">
                  Paid <strong className="tabular-nums">{formatInr(vendorTotals.paid)}</strong>
                </span>
                {vendorTotals.due > 0 && (
                  <span className="rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-1 text-amber-700">
                    Due <strong className="tabular-nums">{formatInr(vendorTotals.due)}</strong>
                  </span>
                )}
              </div>
            )}
          </div>
          {!receipts?.data && <Message error={receipts?.error} loading="Loading procurement history…" />}
          {receipts?.data?.length === 0 && (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center">
              <Package className="mx-auto h-6 w-6 text-slate-300" />
              <p className="mt-1.5 text-sm font-medium text-slate-700">No procurements recorded yet.</p>
              <p className="mt-0.5 text-xs text-slate-500">Use Procurement to log the first purchase from this vendor.</p>
            </div>
          )}
          {receipts?.data?.map(receipt => {
            const summary = computePaymentSummary(receipt);
            const isProcurement = summary.hasCost;
            return (
              <article key={receipt.id} className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-3.5 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                      <Calendar className="h-3.5 w-3.5 text-blue-600" />
                      {displayDate(receipt.receivedDate)}
                    </span>
                    {receipt.paymentStatus && (
                      <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${paymentBadgeClasses(receipt.paymentStatus)}`}>
                        {receipt.paymentStatus}
                      </span>
                    )}
                    {receipt.paymentMode && (
                      <span className="inline-flex items-center rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 ring-1 ring-slate-200">
                        {receipt.paymentMode}
                      </span>
                    )}
                    {receipt.transactionId && (
                      <span className="break-all font-mono text-[11px] text-slate-500">UTR: {receipt.transactionId}</span>
                    )}
                    {receipt.reference && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200">
                        <FileText className="h-3 w-3 text-slate-400" />
                        {receipt.reference}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {isProcurement && summary.balanceDue > 0 && (
                      <button
                        type="button"
                        onClick={() => setPaymentTarget(receipt)}
                        className={`${primary} !px-2.5 !py-1 !text-xs`}
                      >
                        <CreditCard className="h-3 w-3" />
                        Record Payment
                      </button>
                    )}
                    <Link
                      to={procurementPath(receipt.id)}
                      className={`${secondary} !px-2.5 !py-1 !text-xs`}
                    >
                      <Eye className="h-3 w-3 text-blue-600" />
                      Details
                    </Link>
                  </div>
                </div>
                <div className="px-3.5 py-2.5">
                  {isProcurement ? (
                    <div className="space-y-2 text-sm">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <Link to={procurementPath(receipt.id)} className="font-semibold text-slate-900 hover:text-blue-600">
                            {receipt.product || receipt.items[0]?.product}
                          </Link>
                          <span className="text-xs text-slate-500">
                            {receipt.quantity} {receipt.unit} @ {formatInr(receipt.ratePerUnit ?? 0)}/{receipt.unit}
                          </span>
                        </div>
                        <p className="text-sm font-bold tabular-nums text-slate-900">
                          {formatInr(receipt.totalCost ?? 0)}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-slate-50 px-3 py-1.5 text-xs text-slate-600">
                        {receipt.gstMode && receipt.gstMode !== "GST Not Applicable" && (
                          <>
                            <span>
                              Base <strong className="font-semibold text-slate-900">{formatInr(receipt.taxableAmount ?? 0)}</strong>
                            </span>
                            <span>
                              GST (2.5%+2.5%) <strong className="font-semibold text-slate-900">{formatInr(receipt.cgstAmount ?? 0)} + {formatInr(receipt.sgstAmount ?? 0)}</strong>
                            </span>
                          </>
                        )}
                        <span>
                          Purchase <strong className="font-semibold text-emerald-700">{formatInr(receipt.purchaseAmount ?? 0)}</strong>
                        </span>
                        {(receipt.transportationCost ?? 0) > 0 && (
                          <span>
                            Transport <strong className="font-semibold text-slate-900">{formatInr(receipt.transportationCost ?? 0)}</strong>
                          </span>
                        )}
                        {(receipt.paymentStatus === "Partial" || receipt.paymentStatus === "Pending") && (
                          <>
                            <span>
                              Paid <strong className="font-semibold text-slate-900">{formatInr(summary.paidAmount)}</strong>
                            </span>
                            <span>
                              Due <strong className="font-semibold text-amber-700">{formatInr(summary.balanceDue)}</strong>
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  ) : (
                    <ul className="divide-y divide-slate-100">
                      {receipt.items.map((item, index) => (
                        <li key={index} className="py-1.5 first:pt-0 last:pb-0 text-sm">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="font-semibold text-slate-900">{item.product}</p>
                            <span className="rounded-md bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-700">
                              {item.quantity} {item.unit} received
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-slate-500">
                            {[
                              item.batch && `Batch ${item.batch}`,
                              item.packedDate && `Packed ${displayDate(item.packedDate)}`,
                              item.expiryDate && `Expiry or best before ${displayDate(item.expiryDate)}`,
                            ].filter(Boolean).join(" · ")}
                          </p>
                          {(item.rejectedQuantity ?? 0) > 0 && (
                            <p className="mt-1 inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700">
                              <AlertCircle className="h-3 w-3" />
                              {item.rejectedQuantity} {item.unit} rejected · {item.rejectionReason}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {(receipt.notes || receipt.attachmentName) && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      {receipt.notes && (
                        <p className="rounded-lg bg-slate-50 px-2.5 py-1.5 whitespace-pre-wrap text-xs text-slate-600">
                          {receipt.notes}
                        </p>
                      )}
                      {receipt.attachmentName && (
                        <Attachment name={receipt.attachmentName} path={`${path}/procurements/${receipt.id}/attachment`} />
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </section>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/90 bg-white px-4 py-3 shadow-2xs">
          <div>
            <p className="text-xs font-semibold text-slate-800">
              {vendor.disabled ? "Vendor is disabled" : "Vendor status"}
            </p>
            <p className="text-xs text-slate-500">
              {vendor.disabled
                ? "Disabled vendors appear at the bottom of the vendors list and cannot be selected for new procurements."
                : "Disable this vendor to move them to the bottom of the list and hide them from new procurements."}
            </p>
          </div>
          {vendor.disabled ? (
            <button
              type="button"
              disabled={statusBusy}
              onClick={toggleVendorStatus}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              {statusBusy ? "Enabling…" : "Enable Vendor"}
            </button>
          ) : (
            <button
              type="button"
              disabled={statusBusy}
              onClick={toggleVendorStatus}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 shadow-2xs transition hover:border-rose-300 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Ban className="h-3.5 w-3.5" />
              {statusBusy ? "Disabling…" : "Disable Vendor"}
            </button>
          )}
        </div>

        <RecordPaymentModal
          entry={paymentTarget}
          onClose={() => setPaymentTarget(null)}
          onSaved={() => setRefreshKey(key => key + 1)}
        />
      </>}
    </Page>
  );
}

export function VendorEditor() {
  const { vendorId } = useParams();
  const path = vendorId ? vendorPath(vendorId) : undefined;
  const result = useVendorData<Vendor>(path);
  return (
    <Page
      back={path ?? vendorApiPath}
      backLabel={path ? "Back to vendor" : "All vendors"}
      title={path ? "Edit vendor" : "Add vendor"}
      subtitle={path ? "Update supplier details, address, and compliance records" : "Onboard a new individual supplier or registered business partner"}
      icon={<Store className="h-5 w-5" />}
    >
      {path && !result?.data
        ? <Message error={result?.error} loading="Loading vendor…" />
        : <VendorForm key={vendorId ?? "new"} vendor={result?.data} />}
    </Page>
  );
}

function VendorForm({ vendor }: { vendor?: Vendor }) {
  const navigate = useNavigate();
  const [category, setCategory] = useState<"Individual/Unregistered" | "Business">(
    vendor?.category === "Business" ? "Business" : "Individual/Unregistered",
  );
  const [gstRegistered, setGstRegistered] = useState<Vendor["gstRegistered"]>(vendor?.gstRegistered || "Not provided");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef("");
  const business = category === "Business";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const saveOnly = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "save";
    setBusy(true);
    setError("");
    try {
      const certificate = await readVendorAttachment(form.get("certificate"));
      form.delete("certificate");
      const removeCertificate = form.get("removeCertificate") === "on";
      form.delete("removeCertificate");
      const values = {
        ...Object.fromEntries(form),
        certificate: certificate ?? (removeCertificate ? null : undefined),
      };
      if (vendor) {
        await api.put(vendorPath(vendor.id), values);
        toast.success("Vendor updated.");
        navigate(vendorPath(vendor.id), { replace: true });
      } else {
        requestId.current ||= crypto.randomUUID();
        const { data } = await api.post<{ id: string }>(vendorApiPath, { ...values, requestId: requestId.current });
        toast.success("Vendor added.");
        const path = vendorPath(data.id);
        navigate(saveOnly ? path : `${path}/procurement`, { replace: true });
      }
    } catch (err) {
      setError(vendorError(err, "Could not save the vendor."));
    } finally {
      setBusy(false);
    }
  }

  const categoryCards = [
    {
      value: "Individual/Unregistered" as const,
      title: "Individual/Unregistered",
      description: "Farmers, aggregators, or local suppliers without company/GST registration",
      icon: <User className="h-5 w-5" />,
    },
    {
      value: "Business" as const,
      title: "Business",
      description: "Companies, FPOs, cooperatives, LLPs, partnerships, or proprietorships",
      icon: <Building2 className="h-5 w-5" />,
    },
  ];

  return (
    <form onSubmit={submit} className="space-y-6">
      <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Vendor category</h2>
            <p className="text-xs text-slate-500">Choose whether you are onboarding an individual supplier or a business entity</p>
          </div>
        </div>
        <input type="hidden" name="category" value={category} />
        <div className="grid gap-3 sm:grid-cols-2">
          {categoryCards.map(option => {
            const active = category === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => setCategory(option.value)}
                className={`group flex items-start gap-3.5 rounded-xl border p-4 text-left transition ${
                  active
                    ? "border-blue-600 bg-blue-50/70 ring-2 ring-blue-600/20 shadow-2xs"
                    : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/60"
                }`}
              >
                <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition ${
                  active
                    ? "bg-blue-600 text-white shadow-xs"
                    : "bg-slate-100 text-slate-500 group-hover:bg-slate-200/70 group-hover:text-slate-700"
                }`}>
                  {option.icon}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-sm font-semibold ${active ? "text-blue-950" : "text-slate-900"}`}>
                      {option.title}
                    </span>
                    <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition ${
                      active
                        ? "border-blue-600 bg-blue-600 text-white"
                        : "border-slate-300 bg-white text-transparent"
                    }`}>
                      <Check className="h-3 w-3" />
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-500">{option.description}</p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <Section
        title="Vendor details"
        subtitle={business ? "Primary business identity and point of contact" : "Supplier identity, contact details, and role"}
        icon={business ? <Building2 className="h-4 w-4" /> : <User className="h-4 w-4" />}
        accent="blue"
      >
        <Field label={business ? "Legal business name *" : "Full name *"}>
          <input
            className={input}
            name="name"
            defaultValue={vendor?.name}
            maxLength={160}
            placeholder={business ? "e.g., Green Harvest Foods Pvt. Ltd." : "e.g., Ramesh Kumar"}
            required
          />
        </Field>
        {business && <>
          <Field label="Proprietor name *">
            <input
              className={input}
              name="proprietorName"
              defaultValue={vendor?.proprietorName}
              maxLength={160}
              placeholder="Owner or authorized proprietor name"
              required
            />
          </Field>
          <Field label="Business type *">
            <select className={input} name="businessType" required defaultValue={vendor?.businessType ?? ""}>
              <option value="" disabled>Select business type</option>
              {businessTypes.map(type => <option key={type}>{type}</option>)}
            </select>
          </Field>
          <Field label="Registration No./ CIN" hint="Optional">
            <input
              className={`${input} font-mono`}
              name="registrationNumber"
              defaultValue={vendor?.registrationNumber}
              maxLength={160}
              placeholder="CIN or registration number"
            />
          </Field>
          <Field label="Contact person *">
            <input
              className={input}
              name="contactName"
              defaultValue={vendor?.contactName}
              maxLength={160}
              placeholder="Primary contact full name"
              required
            />
          </Field>
        </>}
        <Field label="Phone number *">
          <div className="relative">
            <Phone className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              className={`${input} pl-10`}
              name="phone"
              type="tel"
              defaultValue={vendor?.phone}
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
              defaultValue={vendor?.email}
              maxLength={160}
              placeholder="vendor@example.com"
            />
          </div>
        </Field>
        {!business && (
          <Field label="Supplier role *">
            <select className={input} name="role" required
              defaultValue={vendorRoles.includes(vendor?.role ?? "") ? vendor?.role : ""}>
              <option value="" disabled>Select a role</option>
              {vendorRoles.map(role => <option key={role}>{role}</option>)}
            </select>
          </Field>
        )}
      </Section>

      <Section
        title={business ? "Billing address" : "Address"}
        subtitle="Location details including village, post office, police station, and PIN"
        icon={<MapPin className="h-4 w-4" />}
        accent="emerald"
      >
        <Field label="Street / Landmark" hint="Optional" span>
          <input
            className={input}
            name="addressLine"
            defaultValue={vendor?.addressLine ?? (!vendor?.village ? vendor?.address : "")}
            maxLength={240}
            placeholder="House / plot no., street, or nearby landmark"
          />
        </Field>
        <Field label="Village / Town *">
          <input className={input} name="village" defaultValue={vendor?.village} maxLength={160} placeholder="Village or town name" required />
        </Field>
        <Field label="P.O. (Post Office)" hint="Optional">
          <input className={input} name="postOffice" defaultValue={vendor?.postOffice} maxLength={160} placeholder="Post office name" />
        </Field>
        <Field label="P.S. (Police Station)" hint="Optional">
          <input className={input} name="policeStation" defaultValue={vendor?.policeStation} maxLength={160} placeholder="Police station name" />
        </Field>
        <Field label="District *">
          <input className={input} name="district" defaultValue={vendor?.district} maxLength={160} placeholder="District name" required />
        </Field>
        <Field label="State *">
          <input className={input} name="state" defaultValue={vendor?.state} maxLength={160} placeholder="State name" required />
        </Field>
        <Field label="PIN code *" hint="6 digits">
          <input
            className={`${input} font-mono tracking-wider`}
            name="pincode"
            defaultValue={vendor?.pincode}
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
        subtitle={business ? "Optional PAN, Aadhaar, and GST registration details" : "Optional PAN and Aadhaar identity details"}
        icon={<ShieldCheck className="h-4 w-4" />}
        accent="violet"
      >
        <Field label="PAN" hint="Optional · 10 characters">
          <input
            className={`${input} font-mono uppercase tracking-wider`}
            name="pan"
            defaultValue={vendor?.pan}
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
            defaultValue={vendor?.aadharNumber}
            inputMode="numeric"
            pattern="[0-9]{12}"
            maxLength={12}
            title="Enter a 12-digit Aadhaar number"
            placeholder="123456789012"
            autoComplete="off"
          />
        </Field>
        {business && <>
          <Field label="GST registered">
            <select
              className={input}
              name="gstRegistered"
              value={gstRegistered}
              onChange={event => setGstRegistered(event.target.value as Vendor["gstRegistered"])}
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
                defaultValue={vendor?.gstin}
                maxLength={15}
                placeholder="22ABCDE1234F1Z5"
                required
              />
            </Field>
          )}
        </>}
      </Section>

      {business && (
        <Section
          title="Food safety"
          subtitle="FSSAI licensing details and certificate upload"
          icon={<Award className="h-4 w-4" />}
          accent="amber"
        >
          <Field label="FSSAI licence or registration number" hint="14 digits">
            <input
              className={`${input} font-mono tracking-wider`}
              name="fssaiNumber"
              defaultValue={vendor?.fssaiNumber}
              inputMode="numeric"
              pattern="[0-9]{14}"
              maxLength={14}
              placeholder="12345678901234"
            />
          </Field>
          <Field label="Validity date">
            <input className={input} name="fssaiExpiry" type="date" defaultValue={vendor?.fssaiExpiry} />
          </Field>
          <div className="space-y-2.5 sm:col-span-2">
            <Field label="FSSAI certificate" hint="PDF, PNG, or JPEG up to 512 KB">
              <div className="flex items-center gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-3 transition hover:border-blue-400 hover:bg-blue-50/30">
                <Upload className="h-4 w-4 shrink-0 text-slate-400" />
                <input
                  className="w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-blue-600 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white hover:file:bg-blue-700"
                  name="certificate"
                  type="file"
                  accept={acceptedFiles}
                />
              </div>
            </Field>
            {vendor?.certificateName && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                <Attachment path={`${vendorPath(vendor.id)}/certificate`} name={vendor.certificateName} />
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
                  <input type="checkbox" name="removeCertificate" className="rounded border-slate-300 text-blue-600 focus:ring-blue-500" />
                  Remove current certificate
                </label>
              </div>
            )}
          </div>
        </Section>
      )}

      {error && <Message error={error} loading="" />}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-5 py-4 shadow-xs">
        <p className="text-xs text-slate-500">
          Fields marked with <span className="font-semibold text-rose-500">*</span> are mandatory.
        </p>
        <div className="flex flex-wrap items-center gap-2.5">
          {!vendor && (
            <button className={secondary} disabled={busy} type="submit" value="save">
              Save Vendor
            </button>
          )}
          <button className={primary} disabled={busy} type="submit">
            {busy ? "Saving…" : vendor ? "Save Changes" : "Save & Procurement"}
          </button>
        </div>
      </div>
    </form>
  );
}

export function ProcurementDirectory() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [paymentTarget, setPaymentTarget] = useState<VendorReceipt | null>(null);
  const result = useVendorData<VendorReceipt[]>(procurementApiPath, refreshKey);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"All" | PaymentStatus>("All");
  const entries = result?.data ?? [];

  const { totalSpend, totalPaid, totalDue, matches } = useMemo(() => {
    const query = search.trim().toLowerCase();
    let spend = 0;
    let paid = 0;
    let due = 0;
    for (const item of entries) {
      spend += item.totalCost ?? 0;
      paid += item.paidAmount != null ? item.paidAmount : (item.paymentStatus === "Paid" ? (item.totalCost ?? 0) : 0);
      due += item.balanceDue != null ? item.balanceDue : (item.paymentStatus === "Pending" ? (item.totalCost ?? 0) : 0);
    }
    const filtered = result?.data?.filter(entry => {
      if (statusFilter !== "All" && (entry.paymentStatus ?? "Pending") !== statusFilter) return false;
      const productName = entry.product || entry.items[0]?.product || "";
      return [entry.vendorName ?? "", productName, entry.reference ?? "", entry.transactionId ?? ""]
        .some(value => value.toLowerCase().includes(query));
    });
    return { totalSpend: spend, totalPaid: paid, totalDue: due, matches: filtered };
  }, [entries, result?.data, search, statusFilter]);
  const [exporting, setExporting] = useState(false);

  async function exportProcurements() {
    if (exporting || !matches?.length) return;
    setExporting(true);
    try {
      const { data } = await api.get<ProcurementExportRow[]>(`${procurementApiPath}/export`);
      const visibleIds = new Set(matches.map(entry => entry.id));
      const vendorKeys = Object.keys(vendorExcelColumns(null));
      const rows = data
        .filter(row => visibleIds.has(row.id))
        .map(row => ({
          ...procurementExcelColumns(row),
          ...vendorExcelColumns(row.vendorDetails ?? {
            id: row.vendorId ?? "",
            name: row.vendorName ?? "",
            category: row.vendorCategory ?? "Individual/Unregistered",
          }),
        }));
      if (rows.length === 0) {
        toast.info("No procurements to export.");
        return;
      }
      await exportExcelRows(rows, "Procurements", "procurements", {
        primaryHeaderRgb: "1E3A8A",
        secondaryHeaderRgb: "334155",
        secondaryHeaderKeys: vendorKeys,
      });
      toast.success("Procurements exported to Excel.");
    } catch (err) {
      toast.error(vendorError(err, "Could not export procurements."));
    } finally {
      setExporting(false);
    }
  }

  return (
    <Page
      title="Procurements"
      subtitle="View all vendor procurements, GST breakdowns, and payment statuses"
      icon={<ClipboardList className="h-5 w-5" />}
      actions={
        <>
          <button
            type="button"
            className={secondary}
            onClick={exportProcurements}
            disabled={exporting || !matches || matches.length === 0}
          >
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            {exporting ? "Exporting…" : "Export Excel"}
          </button>
          <Link to={`${procurementApiPath}/new`} className={primary}>
            <Plus className="h-4 w-4" />
            New Procurement
          </Link>
        </>
      }
    >
      {result?.data && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
              <ClipboardList className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Total Procurements</p>
              <p className="text-xl font-bold text-slate-900">{entries.length}</p>
            </div>
          </div>
          <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Package className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Total Spend</p>
              <p className="text-xl font-bold tabular-nums text-slate-900">{formatInr(Math.round(totalSpend * 100) / 100)}</p>
            </div>
          </div>
          <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
              <Check className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Total Paid</p>
              <p className="text-xl font-bold tabular-nums text-emerald-700">{formatInr(Math.round(totalPaid * 100) / 100)}</p>
            </div>
          </div>
          <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
              <AlertCircle className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Balance Due</p>
              <p className="text-xl font-bold tabular-nums text-amber-700">{formatInr(Math.round(totalDue * 100) / 100)}</p>
            </div>
          </div>
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 bg-slate-50/60 p-4 sm:flex-row sm:items-center">
          <div className="relative w-full max-w-md">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              aria-label="Search procurements"
              className={`${input} pl-10`}
              type="search"
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="Search by vendor, product, reference, or transaction ID…"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-white p-1">
            {(["All", ...paymentStatuses] as const).map(status => (
              <button
                key={status}
                type="button"
                onClick={() => setStatusFilter(status)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  statusFilter === status
                    ? "bg-blue-600 text-white shadow-2xs"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                {status}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto p-4">
          {!matches && <Message error={result?.error} loading="Loading procurements…" />}
          {matches?.length === 0 && (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
                <ClipboardList className="h-6 w-6" />
              </div>
              <p className="mt-3 text-sm font-medium text-slate-700">
                {search.trim() || statusFilter !== "All" ? "No procurements match your filters." : "No procurements recorded yet."}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {search.trim() || statusFilter !== "All" ? "Try clearing your search or changing status." : "Click New Procurement to record your first purchase."}
              </p>
            </div>
          )}
          {matches && matches.length > 0 && (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {["Date", "Vendor", "Product / Item", "Qty & Rate", "GST", "Total Cost", "Payment", "Details"].map(label => (
                    <th key={label} scope="col" className="px-3 py-3">{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {matches.map(entry => {
                  const itemName = entry.product || entry.items[0]?.product || "—";
                  const qty = entry.quantity ?? entry.items[0]?.quantity;
                  const unitLabel = entry.unit ?? entry.items[0]?.unit ?? "";
                  const summary = computePaymentSummary(entry);
                  const hasCost = summary.hasCost;
                  return (
                    <tr key={entry.id} className="transition hover:bg-slate-50/80">
                      <td className="px-3 py-3.5 whitespace-nowrap font-medium text-slate-900">
                        <Link className="hover:text-blue-600 hover:underline" to={procurementPath(entry.id)}>
                          {displayDate(entry.receivedDate)}
                        </Link>
                      </td>
                      <td className="px-3 py-3.5">
                        {entry.vendorId ? (
                          <div>
                            <Link className="font-semibold text-blue-600 hover:text-blue-700 hover:underline" to={vendorPath(entry.vendorId)}>
                              {entry.vendorName || "Vendor"}
                            </Link>
                            {entry.vendorCategory && (
                              <div className="mt-0.5 text-xs text-slate-500">{categoryLabel(entry.vendorCategory)}</div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-700">{entry.vendorName || "—"}</span>
                        )}
                      </td>
                      <td className="px-3 py-3.5">
                        <Link className="font-medium text-slate-900 hover:text-blue-600 hover:underline" to={procurementPath(entry.id)}>
                          {itemName}
                        </Link>
                        {entry.reference && <div className="text-xs text-slate-500">{entry.reference}</div>}
                        {entry.transactionId && <div className="break-all text-xs text-slate-500">Transaction ID: {entry.transactionId}</div>}
                        {entry.attachmentName && (
                          <div className="mt-1.5">
                            <Attachment name={entry.attachmentName} path={`${procurementApiPath}/${entry.id}/attachment`} />
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3.5 whitespace-nowrap text-slate-700">
                        {qty != null ? (
                          <div>
                            <span className="font-medium text-slate-900">{qty} {unitLabel}</span>
                            {entry.ratePerUnit != null && (
                              <div className="text-xs text-slate-500">@ {formatInr(entry.ratePerUnit)}/{unitLabel}</div>
                            )}
                          </div>
                        ) : "—"}
                      </td>
                      <td className="px-3 py-3.5 whitespace-nowrap text-xs text-slate-600">
                        {entry.gstMode && entry.gstMode !== "GST Not Applicable" ? (
                          <div>
                            <span className="font-medium text-slate-800">{entry.gstMode}</span>
                            <div className="text-slate-500">{formatInr(entry.gstAmount ?? 0)}</div>
                          </div>
                        ) : (
                          <span className="text-slate-400">N/A</span>
                        )}
                      </td>
                      <td className="px-3 py-3.5 whitespace-nowrap">
                        {hasCost ? (
                          <div>
                            <span className="font-bold tabular-nums text-slate-900">{formatInr(entry.totalCost ?? 0)}</span>
                            {(entry.transportationCost ?? 0) > 0 && (
                              <div className="text-xs text-slate-500">incl. {formatInr(entry.transportationCost ?? 0)} transport</div>
                            )}
                          </div>
                        ) : "—"}
                      </td>
                      <td className="px-3 py-3.5 whitespace-nowrap">
                        {entry.paymentStatus ? (
                          <div>
                            <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${paymentBadgeClasses(entry.paymentStatus)}`}>
                              {entry.paymentStatus}
                            </span>
                            {entry.paymentMode && <div className="mt-1 text-xs text-slate-500">{entry.paymentMode}</div>}
                            {hasCost && summary.balanceDue > 0 && (
                              <div className="mt-1 text-xs text-amber-700">
                                Due {formatInr(summary.balanceDue)}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-3 py-3.5 whitespace-nowrap">
                        <div className="flex w-max flex-nowrap items-center gap-1.5">
                          <Link className={`${secondary} shrink-0 !px-3 !py-1.5 !text-xs`} to={procurementPath(entry.id)}>
                            <Eye className="h-3.5 w-3.5 text-blue-600" />
                            View
                          </Link>
                          {hasCost && summary.balanceDue > 0 && (
                            <button
                              type="button"
                              onClick={() => setPaymentTarget(entry)}
                              className={`${primary} shrink-0 !px-2.5 !py-1.5 !text-xs`}
                            >
                              <CreditCard className="h-3.5 w-3.5" />
                              Record Payment
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
      <RecordPaymentModal
        entry={paymentTarget}
        onClose={() => setPaymentTarget(null)}
        onSaved={() => setRefreshKey(key => key + 1)}
      />
    </Page>
  );
}

function PaymentHistoryItem({ procurementId, payment, index }: {
  procurementId: string;
  payment: ProcurementPayment;
  index: number;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const attachPath = payment.attachmentName ? paymentAttachmentPath(procurementId, payment.id) : "";

  return (
    <div className="rounded-lg border border-slate-200/80 bg-slate-50/50 px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center rounded-md bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 ring-1 ring-slate-200">
            {payment.isInitial ? "Initial" : `#${index + 1}`}
          </span>
          {payment.paidDate && (
            <span className="text-xs font-medium text-slate-700">{displayDate(payment.paidDate)}</span>
          )}
          {payment.paymentMode && (
            <span className="inline-flex items-center rounded-md bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700">
              {payment.paymentMode}
            </span>
          )}
          {payment.transactionId && (
            <span className="break-all font-mono text-[11px] text-slate-600">UTR: {payment.transactionId}</span>
          )}
        </div>
        <span className="text-sm font-bold tabular-nums text-emerald-700">{formatInr(payment.amount)}</span>
      </div>
      {payment.notes && (
        <p className="mt-1 whitespace-pre-wrap text-xs text-slate-600">{payment.notes}</p>
      )}
      {payment.attachmentName && attachPath && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Attachment path={attachPath} name={payment.attachmentName} />
          <button
            type="button"
            onClick={() => setPreviewOpen(open => !open)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
          >
            <Eye className="h-3 w-3 text-slate-500" />
            {previewOpen ? "Hide" : "Preview"}
          </button>
          {previewOpen && (
            <div className="mt-1.5 w-full">
              <InvoicePreview compact path={attachPath} name={payment.attachmentName} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ProcurementDetails() {
  const { procurementId = "" } = useParams();
  const path = procurementId ? procurementPath(procurementId) : undefined;
  const [refreshKey, setRefreshKey] = useState(0);
  const [showPayModal, setShowPayModal] = useState(false);
  const result = useVendorData<VendorReceipt>(path, refreshKey);
  const entry = result?.data;
  const itemName = entry ? (entry.product || entry.items?.[0]?.product || "Procurement") : "Procurement";
  const qty = entry ? (entry.quantity ?? entry.items?.[0]?.quantity) : undefined;
  const unitLabel = entry ? (entry.unit ?? entry.items?.[0]?.unit ?? "") : "";
  const rate = entry ? (entry.ratePerUnit ?? entry.items?.[0]?.ratePerUnit) : undefined;
  const { hasCost, totalCost, paidAmount, balanceDue } = computePaymentSummary(entry);
  const payments = entry?.payments ?? [];

  return (
    <Page
      compact
      back={procurementApiPath}
      backLabel="All procurements"
      title={entry?.vendorName ? (
        <>
          <span className="font-medium text-slate-500">Vendor:</span>{" "}
          <span className="font-bold text-blue-700">{entry.vendorName}</span>
        </>
      ) : "Procurement"}
      titleBadge={entry && (
        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-300/70">
          <Package className="h-3 w-3 text-slate-500" />
          {itemName}
        </span>
      )}
      subtitle={entry ? displayDate(entry.receivedDate) : "Procurement details"}
      icon={<ClipboardList className="h-4 w-4" />}
      actions={entry && (
        <>
          {hasCost && (entry.items?.length ?? 0) <= 1 && (
            <Link className={`${secondary} !px-3 !py-1.5 !text-xs`} to={`${procurementPath(entry.id)}/edit`}>
              <Pencil className="h-3.5 w-3.5 text-blue-600" /> Edit Procurement
            </Link>
          )}
          {entry.paymentStatus && (
            <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${paymentBadgeClasses(entry.paymentStatus)}`}>
              {entry.paymentStatus}
            </span>
          )}
          {hasCost && balanceDue > 0 && (
            <button type="button" className={`${primary} !px-3 !py-1.5 !text-xs`} onClick={() => setShowPayModal(true)}>
              <CreditCard className="h-3.5 w-3.5" />
              Record Payment
            </button>
          )}
          {entry.vendorId && (
            <Link className={`${secondary} !px-3 !py-1.5 !text-xs`} to={vendorPath(entry.vendorId)}>
              <Store className="h-3.5 w-3.5 text-blue-600" />
              View Vendor
            </Link>
          )}
        </>
      )}
    >
      {!entry && <Message error={result?.error} loading="Loading procurement details…" />}
      {entry && (
        <>
          {hasCost && (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 shadow-2xs">
                <p className="text-[11px] font-medium text-slate-400">Total Cost</p>
                <p className="mt-0.5 text-base font-bold tabular-nums text-slate-900">{formatInr(totalCost)}</p>
              </div>
              <div className="rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 shadow-2xs">
                <p className="text-[11px] font-medium text-slate-400">Paid Amount</p>
                <p className="mt-0.5 text-base font-bold tabular-nums text-emerald-700">{formatInr(paidAmount)}</p>
              </div>
              <div className="rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 shadow-2xs">
                <p className="text-[11px] font-medium text-slate-400">Balance Due</p>
                <p className={`mt-0.5 text-base font-bold tabular-nums ${balanceDue > 0 ? "text-amber-700" : "text-slate-900"}`}>
                  {formatInr(balanceDue)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 shadow-2xs">
                <p className="text-[11px] font-medium text-slate-400">Quantity & Rate</p>
                <p className="mt-0.5 text-sm font-semibold text-slate-900">
                  {qty != null ? `${qty} ${unitLabel}` : "—"}
                  {rate != null && <span className="ml-1 text-xs font-normal text-slate-500">@ {formatInr(rate)}/{unitLabel}</span>}
                </p>
              </div>
            </div>
          )}

          <div className="grid items-start gap-3.5 lg:grid-cols-12">
            <div className="space-y-3.5 lg:col-span-7">
              <CompactPanel title="Procurement details" icon={<ClipboardList className="h-3.5 w-3.5" />} accent="blue">
                <CompactInfoGrid
                  columns="grid-cols-2 sm:grid-cols-3"
                  items={[
                    { label: "Date", value: displayDate(entry.receivedDate) },
                    {
                      label: "Vendor",
                      value: entry.vendorId ? (
                        <>
                          <Link className="text-blue-600 hover:underline" to={vendorPath(entry.vendorId)}>
                            {entry.vendorName || "Vendor"}
                          </Link>
                          {entry.vendorCategory && (
                            <span className="block text-[11px] font-normal text-slate-500">{categoryLabel(entry.vendorCategory)}</span>
                          )}
                        </>
                      ) : (entry.vendorName || "—"),
                    },
                    { label: "Product / Item", value: itemName },
                    { label: "Quantity", value: qty != null ? `${qty} ${unitLabel}` : "—" },
                    { label: "Rate per unit", value: rate != null ? `${formatInr(rate)}${unitLabel ? ` / ${unitLabel}` : ""}` : "—" },
                    { label: "Reference", value: entry.reference },
                    { label: "Notes", value: entry.notes, span: true },
                  ]}
                />

                {!hasCost && entry.items?.length > 0 && (
                  <ul className="mt-3 divide-y divide-slate-100 border-t border-slate-100 pt-2.5">
                    {entry.items.map((item, index) => (
                      <li key={index} className="py-2 first:pt-0 last:pb-0 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-semibold text-slate-900">{item.product}</p>
                          <span className="rounded-md bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-700">
                            {item.quantity} {item.unit} received
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {[
                            item.batch && `Batch ${item.batch}`,
                            item.packedDate && `Packed ${displayDate(item.packedDate)}`,
                            item.expiryDate && `Expiry or best before ${displayDate(item.expiryDate)}`,
                          ].filter(Boolean).join(" · ")}
                        </p>
                        {(item.rejectedQuantity ?? 0) > 0 && (
                          <p className="mt-1 inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700">
                            <AlertCircle className="h-3 w-3" />
                            {item.rejectedQuantity} {item.unit} rejected · {item.rejectionReason}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </CompactPanel>

              {hasCost && (
                <CompactPanel title="Cost & GST breakdown" icon={<FileText className="h-3.5 w-3.5" />} accent="emerald">
                  <CompactInfoGrid
                    columns="grid-cols-2 sm:grid-cols-3"
                    items={[
                      { label: "GST Option", value: entry.gstMode || "GST Not Applicable" },
                      ...(entry.gstMode && entry.gstMode !== "GST Not Applicable" ? [
                        { label: "Taxable Amount", value: formatInr(entry.taxableAmount ?? 0) },
                        { label: "CGST + SGST", value: `${formatInr(entry.cgstAmount ?? 0)} + ${formatInr(entry.sgstAmount ?? 0)}` },
                        { label: "Total GST", value: formatInr(entry.gstAmount ?? 0) },
                      ] : []),
                      {
                        label: entry.gstMode && entry.gstMode !== "GST Not Applicable" ? "Purchase (incl. GST)" : "Purchase Amount",
                        value: formatInr(entry.purchaseAmount ?? 0),
                        tone: "emerald" as const,
                      },
                      { label: "Transportation", value: formatInr(entry.transportationCost ?? 0) },
                      { label: "Total Cost", value: formatInr(entry.totalCost ?? 0) },
                    ]}
                  />
                </CompactPanel>
              )}

              <CompactPanel
                title={`Payment history${payments.length ? ` (${payments.length})` : ""}`}
                icon={<CreditCard className="h-3.5 w-3.5" />}
                accent="violet"
                action={hasCost && balanceDue > 0 ? (
                  <button type="button" className={`${primary} !px-2.5 !py-1 !text-xs`} onClick={() => setShowPayModal(true)}>
                    <CreditCard className="h-3 w-3" />
                    Record Payment
                  </button>
                ) : undefined}
              >
                {payments.length > 0 ? (
                  <div className="space-y-2">
                    {payments.map((payment, index) => (
                      <PaymentHistoryItem
                        key={payment.id}
                        procurementId={entry.id}
                        payment={payment}
                        index={index}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    {balanceDue > 0 ? "No payments recorded yet. Click Record Payment to add an installment." : "No payment history available."}
                  </p>
                )}
              </CompactPanel>
            </div>

            <div className="space-y-3.5 lg:col-span-5">
              <CompactPanel title="Payment & invoice" icon={<CreditCard className="h-3.5 w-3.5" />} accent="violet">
                <CompactInfoGrid
                  columns="grid-cols-2"
                  items={[
                    {
                      label: "Status",
                      value: entry.paymentStatus ? (
                        <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${paymentBadgeClasses(entry.paymentStatus)}`}>
                          {entry.paymentStatus}
                        </span>
                      ) : "—",
                    },
                    { label: "Latest Mode", value: entry.paymentMode || "—" },
                    { label: "Latest Transaction ID", value: entry.transactionId || "—", mono: true, span: true },
                  ]}
                />
                <div className="mt-3 border-t border-slate-100 pt-3">
                  <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-slate-400">Uploaded Invoice</p>
                  {entry.attachmentName ? (
                    <InvoicePreview compact name={entry.attachmentName} path={`${procurementPath(entry.id)}/attachment`} />
                  ) : (
                    <p className="text-xs text-slate-500">No invoice uploaded</p>
                  )}
                </div>
              </CompactPanel>
            </div>
          </div>
        </>
      )}
      <RecordPaymentModal
        entry={showPayModal && entry ? entry : null}
        onClose={() => setShowPayModal(false)}
        onSaved={() => setRefreshKey(key => key + 1)}
      />
    </Page>
  );
}

export function VendorReceiptEditor() {
  const { vendorId } = useParams();
  const path = vendorId ? vendorPath(vendorId) : undefined;
  const result = useVendorData<Vendor>(path);
  const vendorsResult = useVendorData<VendorSummary[]>(vendorId ? undefined : vendorApiPath);
  const backPath = path ?? procurementApiPath;
  const backLabel = path ? "Back to vendor" : "All procurements";
  const activeVendors = vendorsResult?.data?.filter(v => !v.disabled);

  return (
    <Page
      back={backPath}
      backLabel={backLabel}
      title="Procurement"
      subtitle={result?.data ? `Record procurement entry for ${result.data.name}` : "Record a procurement entry"}
      icon={<PackagePlus className="h-5 w-5" />}
    >
      {path ? (
        result?.data ? (
          result.data.disabled ? (
            <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-6 text-center">
              <Ban className="mx-auto h-8 w-8 text-amber-600" />
              <p className="mt-2 text-sm font-semibold text-slate-900">This vendor is currently disabled.</p>
              <p className="mt-1 text-xs text-slate-600">Enable {result.data.name} from the vendor details page before recording a new procurement.</p>
              <Link className={`${primary} mt-4`} to={path}>
                Go to Vendor Details
              </Link>
            </div>
          ) : (
            <ReceiptForm key={vendorId} vendor={result.data} vendors={activeVendors} returnTo={path} />
          )
        ) : (
          <Message loading="Loading vendor…" error={result?.error} />
        )
      ) : (
        activeVendors ? (
          activeVendors.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
              <Store className="mx-auto h-8 w-8 text-slate-300" />
              <p className="mt-2 text-sm font-medium text-slate-700">
                {vendorsResult?.data?.length
                  ? "All vendors are currently disabled. Enable a vendor or add a new one before recording a procurement."
                  : "Add a vendor before recording a procurement."}
              </p>
              <Link className={`${primary} mt-4`} to={vendorsResult?.data?.length ? vendorApiPath : `${vendorApiPath}/new`}>
                <Plus className="h-4 w-4" />
                {vendorsResult?.data?.length ? "Manage Vendors" : "Add Vendor"}
              </Link>
            </div>
          ) : (
            <ReceiptForm key="new-procurement" vendors={activeVendors} returnTo={procurementApiPath} />
          )
        ) : (
          <Message loading="Loading vendors…" error={vendorsResult?.error} />
        )
      )}
    </Page>
  );
}

export function ProcurementEditor() {
  const { procurementId } = useParams();
  const path = procurementId ? procurementPath(procurementId) : undefined;
  const result = useVendorData<VendorReceipt>(path);
  const vendors = useVendorData<VendorSummary[]>(path ? vendorApiPath : undefined);
  if (!path) return <VendorReceiptEditor />;
  const entry = result?.data;
  return (
    <Page back={path} backLabel="Procurement details" title="Edit Procurement"
      subtitle="Update the existing procurement entry" icon={<Pencil className="h-5 w-5" />}>
      {entry && vendors?.data ? (
        entry.totalCost == null || (entry.items?.length ?? 0) > 1 ? (
          <Message loading="" error="This legacy or multi-item receipt cannot be edited using the single-item procurement form." />
        ) : (
          <ReceiptForm key={entry.id} entry={entry} vendors={vendors.data} returnTo={path} />
        )
      ) : <Message loading="Loading procurement details and vendors." error={result?.error || vendors?.error} />}
    </Page>
  );
}

function RadioCards<T extends string>({ legend, name, options, value, onChange, disabled }: {
  legend: string;
  name: string;
  options: readonly T[];
  value: T;
  onChange: (next: T) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="space-y-2 sm:col-span-2">
      <legend className="text-sm font-medium text-slate-700">{legend}</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        {options.map(option => {
          const selected = value === option;
          return (
            <label
              key={option}
              className={`flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 py-2 text-center text-sm font-medium transition ${
                selected
                  ? "border-blue-600 bg-blue-50/70 text-blue-950 ring-2 ring-blue-600/20"
                  : "border-slate-300 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50"
              }`}
            >
              <input
                type="radio"
                name={name}
                value={option}
                checked={selected}
                onChange={() => onChange(option)}
                className="h-4 w-4 shrink-0 accent-blue-600"
              />
              <span>{option}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

const legacyMustardSeedOption = "raw:mustard-seed";
const mustardSeedOptions = [
  { id: "raw:black-mustard-seed", name: "Black Mustard Seed" },
  { id: "raw:yellow-mustard-seed", name: "Yellow Mustard Seed" },
] as const;
const invoiceLimitBytes = 512 * 1024;
const invoiceMimeTypes = new Set(["application/pdf", "image/png", "image/jpeg"]);

function isValidInvoiceFile(file: File) {
  const validType = invoiceMimeTypes.has(file.type) || /\.(pdf|png|jpe?g)$/i.test(file.name);
  return validType && file.size > 0 && file.size <= invoiceLimitBytes;
}

function formatFileSize(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

function InvoiceDropzone({ file, onChange, disabled }: {
  file: File | null;
  onChange: (next: File | null) => void;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const labelId = useId();
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState("");

  function pickFile(next: File | undefined | null) {
    if (!next) return;
    if (!isValidInvoiceFile(next)) {
      setFileError("Upload a PDF, PNG, or JPEG up to 512 KB.");
      onChange(null);
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    setFileError("");
    onChange(next);
  }

  function clearFile() {
    setFileError("");
    onChange(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  return (
    <div className="space-y-2 sm:col-span-2">
      <div className="flex items-center justify-between gap-2 text-sm font-medium text-slate-700">
        <span id={labelId}>Upload Invoice</span>
        <span className="text-xs font-normal text-slate-400">Optional · PDF, PNG, or JPEG up to 512 KB</span>
      </div>

      <input
        ref={inputRef}
        aria-labelledby={labelId}
        name="invoice"
        type="file"
        accept={acceptedFiles}
        disabled={disabled}
        className="sr-only"
        onChange={event => pickFile(event.target.files?.[0])}
      />

      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-labelledby={labelId}
        aria-disabled={disabled}
        onClick={() => {
          if (!disabled) inputRef.current?.click();
        }}
        onKeyDown={event => {
          if (!disabled && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragEnter={event => {
          event.preventDefault();
          event.stopPropagation();
          if (!disabled) setDragging(true);
        }}
        onDragOver={event => {
          event.preventDefault();
          event.stopPropagation();
          if (!disabled && !dragging) setDragging(true);
        }}
        onDragLeave={event => {
          event.preventDefault();
          event.stopPropagation();
          if (!event.currentTarget.contains(event.relatedTarget as Node)) {
            setDragging(false);
          }
        }}
        onDrop={event => {
          event.preventDefault();
          event.stopPropagation();
          setDragging(false);
          if (!disabled) pickFile(event.dataTransfer.files?.[0]);
        }}
        className={`flex min-h-36 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition ${
          disabled
            ? "cursor-not-allowed border-slate-200 bg-slate-100/70 opacity-60"
            : dragging
              ? "border-blue-500 bg-blue-50/80 ring-4 ring-blue-600/10"
              : file
                ? "border-blue-300 bg-blue-50/30 hover:border-blue-400"
                : "border-slate-300 bg-slate-50/70 hover:border-blue-400 hover:bg-blue-50/30"
        }`}
      >
        {file ? (
          <div className="flex w-full max-w-lg flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-white px-4 py-3 text-left shadow-2xs">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                <FileText className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-slate-900">{file.name}</p>
                <p className="text-xs text-slate-500">{formatFileSize(file.size)} · Ready to upload</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={disabled}
                onClick={event => {
                  event.stopPropagation();
                  inputRef.current?.click();
                }}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
              >
                Change
              </button>
              <button
                type="button"
                disabled={disabled}
                aria-label="Remove selected invoice"
                onClick={event => {
                  event.stopPropagation();
                  clearFile();
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-100"
              >
                <X className="h-3.5 w-3.5" />
                Remove
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className={`mx-auto flex h-12 w-12 items-center justify-center rounded-2xl transition ${
              dragging ? "bg-blue-600 text-white" : "bg-blue-50 text-blue-600"
            }`}>
              <Upload className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-800">
                {dragging ? "Drop invoice file here" : "Drag & drop invoice here, or click to browse"}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Supports PDF, PNG, or JPEG up to 512 KB
              </p>
            </div>
          </div>
        )}
      </div>

      {fileError && (
        <p role="alert" className="flex items-center gap-1.5 text-xs font-medium text-rose-600">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span>{fileError}</span>
        </p>
      )}
    </div>
  );
}

function RecordPaymentModal({ entry, onClose, onSaved }: {
  entry: VendorReceipt | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  if (!entry) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="record-payment-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-xl"
        onClick={event => event.stopPropagation()}
      >
        <RecordPaymentForm key={entry.id} entry={entry} onClose={onClose} onSaved={onSaved} />
      </div>
    </div>
  );
}

function RecordPaymentForm({ entry, onClose, onSaved }: {
  entry: VendorReceipt;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { totalCost, paidAmount, balanceDue } = computePaymentSummary(entry);
  const requestId = useRef("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [paidDate, setPaidDate] = useState(localTodayDate);
  const [amount, setAmount] = useState(String(balanceDue));
  const [paymentMode, setPaymentMode] = useState<PaymentMode | "">("");
  const [transactionId, setTransactionId] = useState("");
  const [notes, setNotes] = useState("");
  const [invoiceFile, setInvoiceFile] = useState<File | null>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !busy) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  const itemName = entry.product || entry.items?.[0]?.product || "Procurement";
  const parsedAmount = Number(amount);
  const enteredAmount = Number.isFinite(parsedAmount) && parsedAmount > 0
    ? Math.round(parsedAmount * 100) / 100
    : 0;
  const projectedPaid = Math.round((paidAmount + enteredAmount) * 100) / 100;
  const projectedBalance = Math.round(Math.max(0, totalCost - projectedPaid) * 100) / 100;
  const projectedStatus: PaymentStatus = projectedBalance === 0 ? "Paid" : "Partial";
  const fieldControl = `${input} h-11`;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!Number.isFinite(parsedAmount) || enteredAmount <= 0) {
      setError("Enter a positive payment amount.");
      return;
    }
    if (enteredAmount > balanceDue) {
      setError(`Payment amount cannot exceed the remaining balance due (${formatInr(balanceDue)}).`);
      return;
    }
    if (!paymentMode) {
      setError("Select a payment mode.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const attachment = await readVendorAttachment(invoiceFile);
      requestId.current ||= crypto.randomUUID();
      await api.post(`${procurementPath(entry.id)}/payments`, {
        paidDate,
        amount: enteredAmount,
        paymentMode,
        transactionId: paymentMode === "Online" ? transactionId.trim() : "",
        notes: notes.trim(),
        attachment,
        requestId: requestId.current,
      });
      toast.success(projectedStatus === "Paid" ? "Procurement marked as Paid." : "Partial payment recorded.");
      onSaved();
      onClose();
    } catch (err) {
      setError(vendorError(err, "Could not record the payment."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/80 px-5 py-4">
        <div className="flex items-center gap-3">
          <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${sectionAccents.violet}`}>
            <CreditCard className="h-4 w-4" />
          </div>
          <div>
            <h2 id="record-payment-title" className="text-base font-semibold text-slate-900">Record Payment</h2>
            <p className="text-xs text-slate-500">
              {itemName}{entry.vendorName ? ` · ${entry.vendorName}` : ""}
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={onClose}
          aria-label="Close modal"
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-200/70 hover:text-slate-700 disabled:opacity-50"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="space-y-4 p-5">
        <div className="grid gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 text-xs sm:grid-cols-3">
          <div>
            <p className="text-slate-500">Total Cost</p>
            <p className="mt-0.5 text-sm font-bold tabular-nums text-slate-900">{formatInr(totalCost)}</p>
          </div>
          <div>
            <p className="text-slate-500">Paid So Far</p>
            <p className="mt-0.5 text-sm font-bold tabular-nums text-emerald-700">{formatInr(paidAmount)}</p>
          </div>
          <div>
            <p className="text-slate-500">Balance Due</p>
            <p className="mt-0.5 text-sm font-bold tabular-nums text-amber-700">{formatInr(balanceDue)}</p>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Payment Date *">
            <input
              className={fieldControl}
              name="paidDate"
              type="date"
              value={paidDate}
              onChange={event => setPaidDate(event.target.value)}
              disabled={busy}
              required
            />
          </Field>

          <Field
            label="Payment Amount (₹) *"
            hint={
              enteredAmount !== balanceDue
                ? undefined
                : "Full balance"
            }
          >
            <div className="flex gap-2">
              <input
                className={fieldControl}
                name="amount"
                type="number"
                min="0.01"
                max={String(balanceDue)}
                step="any"
                value={amount}
                onChange={event => setAmount(event.target.value)}
                disabled={busy}
                required
              />
              {enteredAmount !== balanceDue && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setAmount(String(balanceDue))}
                  className={`${secondary} shrink-0 !px-3 !text-xs`}
                >
                  Full
                </button>
              )}
            </div>
          </Field>

          <Field label="Payment Mode *">
            <select
              className={fieldControl}
              name="paymentMode"
              value={paymentMode}
              onChange={event => setPaymentMode(event.target.value as PaymentMode | "")}
              disabled={busy}
              required
            >
              <option value="" disabled>Select payment mode</option>
              <option value="Online">Online</option>
              <option value="Offline">Offline</option>
            </select>
          </Field>

          {paymentMode === "Online" && (
            <Field label="Transaction ID" hint="Optional">
              <input
                className={fieldControl}
                name="transactionId"
                value={transactionId}
                onChange={event => setTransactionId(event.target.value)}
                maxLength={160}
                placeholder="Enter transaction ID or UTR"
                disabled={busy}
              />
            </Field>
          )}

          <Field label="Notes" hint="Optional" span>
            <input
              className={fieldControl}
              name="notes"
              value={notes}
              onChange={event => setNotes(event.target.value)}
              maxLength={500}
              placeholder="Cheque number, installment details, or remarks"
              disabled={busy}
            />
          </Field>

          <InvoiceDropzone file={invoiceFile} onChange={setInvoiceFile} disabled={busy} />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-3 text-xs">
          <div className="space-y-0.5">
            <p className="text-slate-500">After this payment</p>
            <p className="font-medium text-slate-800">
              Total Paid: <span className="font-bold tabular-nums text-emerald-700">{formatInr(projectedPaid)}</span>
              {" · "}
              Remaining Due: <span className="font-bold tabular-nums text-amber-700">{formatInr(projectedBalance)}</span>
            </p>
          </div>
          <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${paymentBadgeClasses(projectedStatus)}`}>
            {projectedStatus}
          </span>
        </div>

        {error && <Message error={error} loading="" />}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-100 bg-slate-50/70 px-5 py-3.5">
        <button type="button" className={secondary} onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className={primary} disabled={busy}>
          {busy ? "Saving…" : "Save Payment"}
        </button>
      </div>
    </form>
  );
}

function ReceiptForm({ vendor, vendors, returnTo, entry }: {
  vendor?: Vendor;
  vendors?: VendorSummary[];
  returnTo: string;
  entry?: VendorReceipt;
}) {
  const navigate = useNavigate();
  const requestId = useRef("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const originalItem = entry?.items?.[0];
  const originalProduct = entry?.product || originalItem?.product || "";
  const originalSeedOption = mustardSeedOptions.find(option => originalProduct.trim().toLowerCase().replace(/s$/, "") === option.name.toLowerCase());
  const originalProductId = originalSeedOption?.id || (/\bmustard[\s-]+seeds?\s*$/i.test(originalProduct) ? legacyMustardSeedOption : entry?.productId || originalItem?.productId || (entry ? "existing:product" : ""));
  const hasInstallments = Boolean(entry?.payments?.some(payment => !payment.isInitial && payment.id !== "initial"));
  const [procurementDate, setProcurementDate] = useState(entry?.receivedDate || localTodayDate());
  const [selectedVendorId, setSelectedVendorId] = useState(entry?.vendorId ?? vendor?.id ?? "");
  const [products, setProducts] = useState<Product[]>([]);
  const [productsLoading, setProductsLoading] = useState(true);
  const [productsError, setProductsError] = useState("");
  const [selectedProductId, setSelectedProductId] = useState(originalProductId);
  const [quantity, setQuantity] = useState(String(entry?.quantity ?? originalItem?.quantity ?? ""));
  const [unit, setUnit] = useState<string>(entry?.unit || originalItem?.unit || "kg");
  const [ratePerUnit, setRatePerUnit] = useState(String(entry?.ratePerUnit ?? originalItem?.ratePerUnit ?? ""));
  const [transportationCost, setTransportationCost] = useState(String(entry?.transportationCost ?? 0));
  const [gstMode, setGstMode] = useState<GstMode>(entry?.gstMode ?? "GST Not Applicable");
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>(entry?.paymentStatus ?? "Pending");
  const [paymentMode, setPaymentMode] = useState<PaymentMode | "">(entry?.paymentMode ?? "");
  const [transactionId, setTransactionId] = useState(entry?.transactionId ?? "");
  const [reference, setReference] = useState(entry?.reference ?? "");
  const [notes, setNotes] = useState(entry?.notes ?? "");
  const [invoiceFile, setInvoiceFile] = useState<File | null>(null);
  const [paidAmount, setPaidAmount] = useState(String(entry?.paidAmount ?? ""));

  useEffect(() => {
    let active = true;
    productApi.getAllProducts()
      .then(list => {
        if (!active) return;
        const sorted = list.filter(product => !/\bmust[au]rd[\s-]+(?:seeds?[\s-]+)?oil\b|\bmustard[\s-]+seeds?\s*$/i.test(product.name))
          .sort((a, b) => a.name.localeCompare(b.name));
        setProducts(sorted);
        setProductsLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setProductsError("Could not load catalog products.");
        setProductsLoading(false);
      });
    return () => { active = false; };
  }, []);

  const activeVendors = vendors?.filter(v => !v.disabled || v.id === entry?.vendorId) ?? [];
  const vendorOptions: { id: string; label: string }[] = activeVendors.length
    ? activeVendors.map(v => ({ id: v.id, label: `${v.name} – ${categoryLabel(v.category)}` }))
    : vendor && !vendor.disabled
      ? [{ id: vendor.id, label: `${vendor.name} – ${categoryLabel(vendor.category)}` }]
      : [];

  const qtyNum = Number(quantity) || 0;
  const rateNum = Number(ratePerUnit) || 0;
  const transportNum = Number(transportationCost) || 0;
  const enteredAmount = Math.round(Math.max(0, qtyNum) * Math.max(0, rateNum) * 100) / 100;
  let taxableAmount = enteredAmount;
  let gstAmount = 0;
  let purchaseAmount = enteredAmount;
  if (gstMode === "Including GST") {
    const extracted = extractGSTFromInclusivePrice(enteredAmount, 5);
    taxableAmount = extracted.taxableValue;
    gstAmount = extracted.gstAmount;
    purchaseAmount = extracted.grossAmount;
  } else if (gstMode === "Excluding GST") {
    gstAmount = Math.round(taxableAmount * 0.05 * 100) / 100;
    purchaseAmount = Math.round((taxableAmount + gstAmount) * 100) / 100;
  }
  const { cgst: cgstAmount, sgst: sgstAmount } = splitGST(gstAmount, true);
  const totalCost = Math.round((purchaseAmount + Math.max(0, transportNum)) * 100) / 100;
  const paidNum = hasInstallments ? computePaymentSummary(entry).paidAmount : paymentStatus === "Paid"
    ? totalCost
    : paymentStatus === "Partial"
      ? Math.round(Math.max(0, Number(paidAmount) || 0) * 100) / 100
      : 0;
  const balanceDue = Math.round(Math.max(0, totalCost - paidNum) * 100) / 100;
  const effectivePaymentStatus = hasInstallments ? (balanceDue === 0 ? "Paid" : paidNum > 0 ? "Partial" : "Pending") : paymentStatus;
  const fieldControl = `${input} h-11`;
  const selectedSeed = mustardSeedOptions.find(option => option.id === selectedProductId);
  const isMustardSeed = Boolean(selectedSeed) || (selectedProductId === legacyMustardSeedOption && originalProductId === legacyMustardSeedOption);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!selectedVendorId) {
      setError("Select a vendor.");
      return;
    }
    const chosenProduct = products.find(item => item.id === selectedProductId);
    const keepOriginal = Boolean(entry && selectedProductId === originalProductId);
    if (!isMustardSeed && !chosenProduct && !keepOriginal) {
      setError("Select a procurement item.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const attachment = await readVendorAttachment(invoiceFile);
      requestId.current ||= crypto.randomUUID();
      const payload = {
        vendorId: selectedVendorId,
        receivedDate: procurementDate,
        product: keepOriginal ? originalProduct : selectedSeed?.name || chosenProduct?.name,
        productId: keepOriginal ? (entry?.productId || originalItem?.productId || "") : chosenProduct?.id,
        quantity: Number(quantity),
        unit: isMustardSeed ? "kg" : unit,
        ratePerUnit: Number(ratePerUnit),
        transportationCost: Number(transportationCost || 0),
        gstMode,
        paymentStatus,
        paymentMode,
        paidAmount: paymentStatus === "Partial" ? Number(paidAmount) : undefined,
        transactionId: paymentMode === "Online" ? transactionId.trim() : "",
        reference,
        notes,
        attachment,
        requestId: requestId.current,
        revision: entry?.revision ?? 0,
      };
      if (entry) await api.put(procurementPath(entry.id), payload);
      else await api.post(procurementApiPath, payload);
      toast.success(entry ? "Procurement updated." : "Procurement saved.");
      navigate(entry ? returnTo : procurementApiPath, { replace: true });
    } catch (err) {
      setError(vendorError(err, "Could not save the procurement entry."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-6 lg:grid-cols-12">
      <div className="lg:col-span-8">
        <Section
          title="Procurement Entry"
          subtitle="Select vendor, procurement item, quantity, GST, and payment status"
          icon={<ClipboardList className="h-4 w-4" />}
          accent="blue"
        >
          <Field label="Procurement Date *">
            <input
              className={fieldControl}
              name="receivedDate"
              type="date"
              value={procurementDate}
              onChange={event => setProcurementDate(event.target.value)}
              required
            />
          </Field>

          <Field label="Select Vendor *">
            <select
              className={fieldControl}
              name="vendorId"
              value={selectedVendorId}
              onChange={event => setSelectedVendorId(event.target.value)}
              required
            >
              <option value="" disabled>Select a vendor</option>
              {vendorOptions.map(option => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
          </Field>

          <Field label="Product / Item *" span>
            <select
              className={fieldControl}
              name="productId"
              value={selectedProductId}
              onChange={event => setSelectedProductId(event.target.value)}
              required
            >
              <option value="" disabled>
                Select an item
              </option>
              {mustardSeedOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
              {entry && originalProductId === legacyMustardSeedOption && <option value={legacyMustardSeedOption}>{originalProduct} (existing item)</option>}
              {entry && originalProductId !== legacyMustardSeedOption && !originalSeedOption && !products.some(product => product.id === originalProductId) && (
                <option value={originalProductId}>{originalProduct} (existing item)</option>
              )}
              {products.map(product => (
                <option key={product.id} value={product.id}>{product.name}</option>
              ))}
            </select>
            {isMustardSeed && <p className="mt-1 text-xs text-slate-500">Both mustard seed types are added to the same Mustard Seed stock.</p>}
            {productsLoading && <p className="mt-1 text-xs text-slate-500">Loading catalog products…</p>}
            {productsError && <p className="mt-1 text-xs text-rose-600">{productsError}</p>}
          </Field>

          <Field label="Quantity *">
            <input
              className={fieldControl}
              name="quantity"
              type="number"
              min="0.0001"
              max="1000000000"
              step="any"
              placeholder="100"
              value={quantity}
              onChange={event => setQuantity(event.target.value)}
              required
            />
          </Field>

          <Field label="Unit *">
            <select
              className={fieldControl}
              name="unit"
              value={isMustardSeed ? "kg" : unit}
              disabled={isMustardSeed}
              onChange={event => setUnit(event.target.value)}
              required
            >
              {receiptUnitOptions.map(option => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </Field>

          <Field label="Rate per unit (₹) *">
            <input
              className={fieldControl}
              name="ratePerUnit"
              type="number"
              min="0"
              max="1000000000"
              step="any"
              placeholder="120"
              value={ratePerUnit}
              onChange={event => setRatePerUnit(event.target.value)}
              required
            />
          </Field>

          <Field label="Transportation (₹)">
            <input
              className={fieldControl}
              name="transportationCost"
              type="number"
              min="0"
              max="1000000000"
              step="any"
              placeholder="0"
              value={transportationCost}
              onChange={event => setTransportationCost(event.target.value)}
              required
            />
          </Field>

          <RadioCards
            legend="GST Option (CGST 2.5% + SGST 2.5%)"
            name="gstMode"
            options={gstModes}
            value={gstMode}
            onChange={setGstMode}
          />

          <RadioCards
            legend="Payment Status"
            name="paymentStatus"
            options={paymentStatuses}
            value={effectivePaymentStatus}
            onChange={setPaymentStatus}
            disabled={hasInstallments}
          />
          {hasInstallments && <p className="text-xs text-slate-500 sm:col-span-2">Recorded installments are preserved. Payment status is recalculated from total cost and recorded payments.</p>}

          <Field label="Payment Mode">
            <select className={fieldControl} name="paymentMode" value={paymentMode} disabled={hasInstallments}
              onChange={event => setPaymentMode(event.target.value as PaymentMode | "")}>
              <option value="">Select payment mode</option>
              <option value="Online">Online</option>
              <option value="Offline">Offline</option>
            </select>
          </Field>
          {paymentMode === "Online" && (
            <Field label="Transaction ID" hint="Optional">
              <input
                className={fieldControl}
                name="transactionId"
                value={transactionId}
                readOnly={hasInstallments}
                onChange={event => setTransactionId(event.target.value)}
                maxLength={160}
                placeholder="Enter transaction ID or UTR"
              />
            </Field>
          )}
          {entry?.attachmentName && <div className="sm:col-span-2 text-sm text-slate-600">Current invoice: <Attachment name={entry.attachmentName} path={`${procurementPath(entry.id)}/attachment`} />. Upload a replacement below if needed.</div>}
          <InvoiceDropzone file={invoiceFile} onChange={setInvoiceFile} disabled={busy} />
          <Field label="Reference" span><input className={fieldControl} value={reference} onChange={event => setReference(event.target.value)} maxLength={160} /></Field>
          <Field label="Notes" span><textarea className={input} value={notes} onChange={event => setNotes(event.target.value)} maxLength={1000} rows={3} /></Field>

          {!hasInstallments && paymentStatus === "Partial" && (
            <Field label="Paid Amount (₹) *" span>
              <input
                className={fieldControl}
                name="paidAmount"
                type="number"
                min={totalCost > 0 ? "0.01" : "0"}
                max={totalCost > 0 ? String(Math.max(0.01, totalCost - 0.01)) : "0"}
                step="any"
                placeholder="Enter amount paid"
                value={paidAmount}
                onChange={event => setPaidAmount(event.target.value)}
                required
              />
            </Field>
          )}
        </Section>
      </div>

      <div className="lg:col-span-4">
        <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs lg:sticky lg:top-6">
          <div className="flex items-center gap-3 border-b border-slate-100 bg-slate-50/70 px-5 py-3.5">
            <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${sectionAccents.emerald}`}>
              <FileText className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Cost Summary</h2>
              <p className="text-xs text-slate-500">Live procurement breakdown</p>
            </div>
          </div>

          <div className="space-y-4 p-5">
            <div className="space-y-2.5 text-sm">
              {gstMode !== "GST Not Applicable" && (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-600">GST-less Amount (Taxable)</span>
                    <span className="font-semibold tabular-nums text-slate-900">{formatInr(taxableAmount)}</span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-500">CGST (2.5%)</span>
                    <span className="font-medium tabular-nums text-slate-700">{formatInr(cgstAmount)}</span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-500">SGST (2.5%)</span>
                    <span className="font-medium tabular-nums text-slate-700">{formatInr(sgstAmount)}</span>
                  </div>
                </>
              )}
              <div className="flex items-center justify-between">
                <span className="text-slate-600">
                  {gstMode === "GST Not Applicable" ? "Purchase Amount" : "Total Amount (incl. GST)"}
                </span>
                <span className="font-semibold tabular-nums text-emerald-700">{formatInr(purchaseAmount)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Transportation</span>
                <span className="font-semibold tabular-nums text-slate-900">{formatInr(Math.max(0, transportNum))}</span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200/80 bg-slate-50/80 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-800">Total Procurement Cost</span>
                <span className="text-lg font-bold tabular-nums text-slate-900">{formatInr(totalCost)}</span>
              </div>
              {(effectivePaymentStatus === "Partial" || hasInstallments) && (
                <div className="mt-2.5 space-y-1 border-t border-slate-200/70 pt-2 text-xs">
                  <div className="flex items-center justify-between text-slate-600">
                    <span>Paid Amount</span>
                    <span className="font-semibold tabular-nums text-slate-900">{formatInr(paidNum)}</span>
                  </div>
                  <div className="flex items-center justify-between text-amber-700">
                    <span>Balance Due</span>
                    <span className="font-semibold tabular-nums">{formatInr(balanceDue)}</span>
                  </div>
                </div>
              )}
            </div>

            {error && <Message error={error} loading="" />}

            <div className="space-y-2.5 pt-1">
              {hasInstallments && totalCost < paidNum && <Message error="Total cost cannot be less than recorded payments." loading="" />}
              <button
                className={`${primary} h-11 w-full`}
                disabled={busy || (!entry && productsLoading) || (hasInstallments && totalCost < paidNum)}
                type="submit"
              >
                {busy ? "Saving…" : entry ? "Save Changes" : "Save Procurement"}
              </button>
              <Link className={`${secondary} h-11 w-full`} to={vendor ? vendorPath(selectedVendorId) : returnTo}>
                Cancel
              </Link>
            </div>
          </div>
        </div>
      </div>
    </form>
  );
}
