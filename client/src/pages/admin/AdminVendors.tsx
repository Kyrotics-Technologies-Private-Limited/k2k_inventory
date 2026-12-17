import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "react-toastify";
import {
  AlertCircle, ArrowLeft, Award, Building2, Calendar, Check, ClipboardList,
  Download, FileSpreadsheet, FileText, Mail, MapPin, Package, PackagePlus, Pencil, Phone,
  Plus, Search, ShieldCheck, Store, Upload, User, Users,
} from "lucide-react";
import api from "../../services/api/api";
import { productApi } from "../../services/api/productApi";
import {
  businessTypes, downloadVendorAttachment, exportExcelRows, gstModes, paymentStatuses,
  procurementApiPath, procurementExcelColumns, readVendorAttachment, receiptUnitOptions,
  vendorApiPath, vendorError, vendorExcelColumns, vendorPath, vendorRoles,
} from "../../services/api/vendorApi";
import type {
  GstMode, PaymentStatus, ProcurementExportRow, Vendor, VendorExportRow, VendorReceipt, VendorSummary,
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

function useVendorData<T>(path: string | undefined) {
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
  }, [path]);
  return result?.path === path ? result : undefined;
}

function Page({ title, subtitle, back, backLabel = "Back", icon, children, actions }: {
  title: string;
  subtitle?: string;
  back?: string;
  backLabel?: string;
  icon?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-8">
      {back && (
        <Link
          to={back}
          className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-600 shadow-2xs transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {backLabel}
        </Link>
      )}
      <header className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200/90 bg-gradient-to-r from-white via-white to-blue-50/60 p-5 shadow-xs sm:flex-row sm:items-center sm:px-6">
        <div className="flex items-start gap-3.5 sm:items-center">
          {icon && (
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm shadow-blue-600/20">
              {icon}
            </div>
          )}
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">{title}</h1>
            {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2.5">{actions}</div>}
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
    const filtered = result?.data?.filter(vendor => {
      const label = categoryLabel(vendor.category);
      if (filter !== "All" && label !== filter) return false;
      return [vendor.name, vendor.businessType ?? "", vendor.phone].some(value => value.toLowerCase().includes(query)) ||
        (phoneQuery && vendor.phone.replace(/\D/g, "").includes(phoneQuery));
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
      await exportExcelRows(rows, "Vendors", "vendors");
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
                  {["Vendor", "Category", "Supplier role", "Phone", "Procurement"].map(label => (
                    <th key={label} scope="col" className="px-3 py-3">{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {matches.map(vendor => (
                  <tr key={vendor.id} className="transition hover:bg-slate-50/80">
                    <td className="px-3 py-3.5">
                      <div className="flex items-center gap-3">
                        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-bold ${
                          vendor.category === "Business"
                            ? "bg-indigo-100 text-indigo-700"
                            : "bg-emerald-100 text-emerald-700"
                        }`}>
                          {vendor.name.trim().charAt(0).toUpperCase() || "V"}
                        </div>
                        <div>
                          <Link className="font-semibold text-slate-900 hover:text-blue-600" to={vendorPath(vendor.id)}>
                            {vendor.name}
                          </Link>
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
                      <Link className={`${secondary} !px-3 !py-1.5 !text-xs`} to={`${vendorPath(vendor.id)}/procurement`}>
                        <PackagePlus className="h-3.5 w-3.5 text-blue-600" />
                        Procurement
                      </Link>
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

function DetailList({ items }: { items: [string, string | undefined][] }) {
  const visible = items.filter(([, value]) => Boolean(value));
  if (visible.length === 0) return null;
  return (
    <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 sm:col-span-2">
      {visible.map(([label, value]) => (
        <div key={label} className="rounded-xl border border-slate-100 bg-slate-50/60 px-3.5 py-2.5">
          <dt className="text-xs font-medium text-slate-500">{label}</dt>
          <dd className="mt-0.5 break-words whitespace-pre-line text-sm font-medium text-slate-900">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function VendorProfile() {
  const { vendorId = "" } = useParams();
  const path = vendorPath(vendorId);
  const result = useVendorData<Vendor>(path);
  const receipts = useVendorData<VendorReceipt[]>(`${path}/procurements`);
  const vendor = result?.data;
  const business = vendor?.category === "Business";

  return (
    <Page
      back={vendorApiPath}
      backLabel="All vendors"
      title={vendor?.name || "Vendor"}
      subtitle={vendor ? `${categoryLabel(vendor.category)}${business && vendor.businessType ? ` · ${vendor.businessType}` : !business && vendor.role ? ` · ${vendor.role}` : ""}` : undefined}
      icon={business ? <Building2 className="h-5 w-5" /> : <User className="h-5 w-5" />}
      actions={vendor && <>
        <Link className={secondary} to={`${path}/edit`}>
          <Pencil className="h-4 w-4" />
          Edit Vendor
        </Link>
        <Link className={primary} to={`${path}/procurement`}>
          <PackagePlus className="h-4 w-4" />
          Procurement
        </Link>
      </>}
    >
      {!vendor && <Message loading="Loading vendor…" error={result?.error} />}
      {vendor && <>
        <Section title="Vendor details" icon={<User className="h-4 w-4" />} accent="blue">
          <DetailList items={[
            ["Category", categoryLabel(vendor.category)],
            ["Supplier role", !business ? vendor.role || "" : ""],
            ["Business type", business ? vendor.businessType || "" : ""],
            ["Registration No./ CIN", business ? vendor.registrationNumber || "" : ""],
            ["Proprietor name", business ? vendor.proprietorName || "" : ""],
            ["Contact person", vendor.contactName],
            ["Phone", vendor.phone],
            ["Email", vendor.email],
          ]} />
        </Section>

        <Section title={business ? "Billing address" : "Address"} icon={<MapPin className="h-4 w-4" />} accent="emerald">
          <DetailList items={vendor.village ? [
            ["Street / Landmark", vendor.addressLine || ""],
            ["Village / Town", vendor.village],
            ["P.O. (Post Office)", vendor.postOffice || ""],
            ["P.S. (Police Station)", vendor.policeStation || ""],
            ["District", vendor.district || ""],
            ["State", vendor.state || ""],
            ["PIN code", vendor.pincode || ""],
          ] : [
            [business ? "Billing address" : "Address", vendor.address || ""],
          ]} />
        </Section>

        <Section title="Tax and compliance" icon={<ShieldCheck className="h-4 w-4" />} accent="violet">
          <DetailList items={[
            ["PAN", vendor.pan],
            ["Aadhaar number", vendor.aadharNumber],
            ["GST registration", business ? vendor.gstRegistered || "" : ""],
            ["GSTIN", business ? vendor.gstin : ""],
            ["FSSAI number", business ? vendor.fssaiNumber : ""],
            ["FSSAI validity date", business && vendor.fssaiExpiry ? displayDate(vendor.fssaiExpiry) : ""],
          ]} />
          {business && vendor.certificateName && (
            <div className="sm:col-span-2">
              <p className="mb-1.5 text-xs font-medium text-slate-500">FSSAI certificate</p>
              <Attachment path={`${path}/certificate`} name={vendor.certificateName} />
            </div>
          )}
        </Section>

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
              <ClipboardList className="h-4 w-4 text-blue-600" />
              Procurement history
            </h2>
            {receipts?.data && (
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                {receipts.data.length} {receipts.data.length === 1 ? "entry" : "entries"}
              </span>
            )}
          </div>
          {!receipts?.data && <Message error={receipts?.error} loading="Loading procurement history…" />}
          {receipts?.data?.length === 0 && (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
              <Package className="mx-auto h-8 w-8 text-slate-300" />
              <p className="mt-2 text-sm font-medium text-slate-700">No procurements recorded yet.</p>
              <p className="mt-1 text-xs text-slate-500">Use Procurement to log the first purchase from this vendor.</p>
            </div>
          )}
          {receipts?.data?.map(receipt => {
            const isProcurement = receipt.totalCost != null;
            return (
              <article key={receipt.id} className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-5 py-3">
                  <div className="flex items-center gap-2.5">
                    <Calendar className="h-4 w-4 text-blue-600" />
                    <h3 className="text-sm font-semibold text-slate-900">{displayDate(receipt.receivedDate)}</h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {receipt.paymentStatus && (
                      <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${paymentBadgeClasses(receipt.paymentStatus)}`}>
                        {receipt.paymentStatus}
                      </span>
                    )}
                    {receipt.reference && (
                      <span className="inline-flex items-center gap-1.5 rounded-lg bg-white px-2.5 py-1 text-xs font-medium text-slate-600 ring-1 ring-slate-200">
                        <FileText className="h-3.5 w-3.5 text-slate-400" />
                        {receipt.reference}
                      </span>
                    )}
                  </div>
                </div>
                <div className="p-5">
                  {isProcurement ? (
                    <div className="space-y-3 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="font-semibold text-slate-900">{receipt.product || receipt.items[0]?.product}</p>
                          <p className="mt-0.5 text-xs text-slate-500">
                            {receipt.quantity} {receipt.unit} @ {formatInr(receipt.ratePerUnit ?? 0)} / {receipt.unit}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-xs text-slate-500">Total Procurement Cost</p>
                          <p className="text-base font-bold text-slate-900">{formatInr(receipt.totalCost ?? 0)}</p>
                        </div>
                      </div>
                      <div className="grid gap-2 rounded-xl bg-slate-50/80 px-3.5 py-2.5 text-xs text-slate-600 sm:grid-cols-2">
                        {receipt.gstMode && receipt.gstMode !== "GST Not Applicable" && (
                          <>
                            <div className="flex justify-between gap-2">
                              <span>Base Amount (excl. GST)</span>
                              <span className="font-semibold text-slate-900">{formatInr(receipt.taxableAmount ?? 0)}</span>
                            </div>
                            <div className="flex justify-between gap-2">
                              <span>CGST (2.5%) + SGST (2.5%)</span>
                              <span className="font-semibold text-slate-900">
                                {formatInr(receipt.cgstAmount ?? 0)} + {formatInr(receipt.sgstAmount ?? 0)}
                              </span>
                            </div>
                          </>
                        )}
                        <div className="flex justify-between gap-2">
                          <span>{receipt.gstMode && receipt.gstMode !== "GST Not Applicable" ? "Purchase Amount (incl. GST)" : "Purchase Amount"}</span>
                          <span className="font-semibold text-emerald-700">{formatInr(receipt.purchaseAmount ?? 0)}</span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span>Transportation</span>
                          <span className="font-semibold text-slate-900">{formatInr(receipt.transportationCost ?? 0)}</span>
                        </div>
                        {receipt.paymentStatus === "Partial" && (
                          <>
                            <div className="flex justify-between gap-2">
                              <span>Paid Amount</span>
                              <span className="font-semibold text-slate-900">{formatInr(receipt.paidAmount ?? 0)}</span>
                            </div>
                            <div className="flex justify-between gap-2">
                              <span>Balance Due</span>
                              <span className="font-semibold text-amber-700">{formatInr(receipt.balanceDue ?? 0)}</span>
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  ) : (
                    <ul className="divide-y divide-slate-100">
                      {receipt.items.map((item, index) => (
                        <li key={index} className="py-2.5 first:pt-0 last:pb-0 text-sm">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="font-semibold text-slate-900">{item.product}</p>
                            <span className="rounded-lg bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                              {item.quantity} {item.unit} received
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-slate-500">
                            {[
                              item.batch && `Batch ${item.batch}`,
                              item.packedDate && `Packed ${displayDate(item.packedDate)}`,
                              item.expiryDate && `Expiry or best before ${displayDate(item.expiryDate)}`,
                            ].filter(Boolean).join(" · ")}
                          </p>
                          {(item.rejectedQuantity ?? 0) > 0 && (
                            <p className="mt-1.5 inline-flex items-center gap-1.5 rounded-lg bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700">
                              <AlertCircle className="h-3.5 w-3.5" />
                              {item.rejectedQuantity} {item.unit} rejected · {item.rejectionReason}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {receipt.notes && (
                    <p className="mt-3 rounded-xl bg-slate-50 px-3.5 py-2.5 whitespace-pre-wrap text-xs text-slate-600">
                      {receipt.notes}
                    </p>
                  )}
                  {receipt.attachmentName && (
                    <div className="mt-3">
                      <Attachment name={receipt.attachmentName} path={`${path}/procurements/${receipt.id}/attachment`} />
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </section>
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
        subtitle={business ? "Mandatory PAN, Aadhaar, and optional GST registration" : "Mandatory PAN and Aadhaar identity details"}
        icon={<ShieldCheck className="h-4 w-4" />}
        accent="violet"
      >
        <Field label="PAN *" hint="10 characters">
          <input
            className={`${input} font-mono uppercase tracking-wider`}
            name="pan"
            defaultValue={vendor?.pan}
            pattern="[A-Za-z]{5}[0-9]{4}[A-Za-z]"
            maxLength={10}
            title="Enter a valid 10-character PAN (e.g., ABCDE1234F)"
            placeholder="ABCDE1234F"
            autoComplete="off"
            required
          />
        </Field>
        <Field label="Aadhaar number *" hint="12 digits">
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
            required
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
  const result = useVendorData<VendorReceipt[]>(procurementApiPath);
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
      return [entry.vendorName ?? "", productName, entry.reference ?? ""]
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
      await exportExcelRows(rows, "Procurements", "procurements");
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
              placeholder="Search by vendor, product, or reference…"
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
                  {["Date", "Vendor", "Product / Item", "Qty & Rate", "GST", "Total Cost", "Payment"].map(label => (
                    <th key={label} scope="col" className="px-3 py-3">{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {matches.map(entry => {
                  const itemName = entry.product || entry.items[0]?.product || "—";
                  const qty = entry.quantity ?? entry.items[0]?.quantity;
                  const unitLabel = entry.unit ?? entry.items[0]?.unit ?? "";
                  const hasCost = entry.totalCost != null;
                  return (
                    <tr key={entry.id} className="transition hover:bg-slate-50/80">
                      <td className="px-3 py-3.5 whitespace-nowrap font-medium text-slate-900">
                        {displayDate(entry.receivedDate)}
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
                        <div className="font-medium text-slate-900">{itemName}</div>
                        {entry.reference && <div className="text-xs text-slate-500">{entry.reference}</div>}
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
                            {entry.paymentStatus === "Partial" && (
                              <div className="mt-1 text-xs text-amber-700">
                                Due {formatInr(entry.balanceDue ?? 0)}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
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

  return (
    <Page
      back={backPath}
      backLabel={backLabel}
      title="Procurement"
      subtitle={result?.data ? `Record procurement entry for ${result.data.name}` : "Record a procurement entry"}
      icon={<PackagePlus className="h-5 w-5" />}
    >
      {path ? (
        result?.data
          ? <ReceiptForm key={vendorId} vendor={result.data} vendors={vendorsResult?.data} returnTo={path} />
          : <Message loading="Loading vendor…" error={result?.error} />
      ) : (
        vendorsResult?.data ? (
          vendorsResult.data.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
              <Store className="mx-auto h-8 w-8 text-slate-300" />
              <p className="mt-2 text-sm font-medium text-slate-700">Add a vendor before recording a procurement.</p>
              <Link className={`${primary} mt-4`} to={`${vendorApiPath}/new`}>
                <Plus className="h-4 w-4" />
                Add Vendor
              </Link>
            </div>
          ) : (
            <ReceiptForm key="new-procurement" vendors={vendorsResult.data} returnTo={procurementApiPath} />
          )
        ) : (
          <Message loading="Loading vendors…" error={vendorsResult?.error} />
        )
      )}
    </Page>
  );
}

export const ProcurementEditor = VendorReceiptEditor;

function RadioCards<T extends string>({ legend, name, options, value, onChange }: {
  legend: string;
  name: string;
  options: readonly T[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <fieldset className="space-y-2 sm:col-span-2">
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
                className="sr-only"
              />
              <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition ${
                selected ? "border-blue-600 bg-blue-600" : "border-slate-300 bg-white"
              }`}>
                {selected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
              </span>
              <span>{option}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

const mustardSeedOption = "raw:mustard-seed";

function ReceiptForm({ vendor, vendors, returnTo }: {
  vendor?: Vendor;
  vendors?: VendorSummary[];
  returnTo: string;
}) {
  const navigate = useNavigate();
  const requestId = useRef("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const today = new Date();
  const localDate = [today.getFullYear(), today.getMonth() + 1, today.getDate()]
    .map(part => String(part).padStart(2, "0")).join("-");

  const [procurementDate, setProcurementDate] = useState(localDate);
  const [selectedVendorId, setSelectedVendorId] = useState(vendor?.id ?? "");
  const [products, setProducts] = useState<Product[]>([]);
  const [productsLoading, setProductsLoading] = useState(true);
  const [productsError, setProductsError] = useState("");
  const [selectedProductId, setSelectedProductId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [unit, setUnit] = useState<string>("kg");
  const [ratePerUnit, setRatePerUnit] = useState("");
  const [transportationCost, setTransportationCost] = useState("0");
  const [gstMode, setGstMode] = useState<GstMode>("GST Not Applicable");
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>("Pending");
  const [paidAmount, setPaidAmount] = useState("");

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

  const vendorOptions: { id: string; label: string }[] = vendors?.length
    ? vendors.map(v => ({ id: v.id, label: `${v.name} – ${categoryLabel(v.category)}` }))
    : vendor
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
  const paidNum = paymentStatus === "Paid"
    ? totalCost
    : paymentStatus === "Partial"
      ? Math.round(Math.max(0, Number(paidAmount) || 0) * 100) / 100
      : 0;
  const balanceDue = Math.round(Math.max(0, totalCost - paidNum) * 100) / 100;
  const fieldControl = `${input} h-11`;
  const isMustardSeed = selectedProductId === mustardSeedOption;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!selectedVendorId) {
      setError("Select a vendor.");
      return;
    }
    const chosenProduct = products.find(item => item.id === selectedProductId);
    if (!isMustardSeed && !chosenProduct) {
      setError("Select a procurement item.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      requestId.current ||= crypto.randomUUID();
      await api.post(procurementApiPath, {
        vendorId: selectedVendorId,
        receivedDate: procurementDate,
        product: isMustardSeed ? "Mustard Seed" : chosenProduct?.name,
        productId: chosenProduct?.id,
        quantity: Number(quantity),
        unit: isMustardSeed ? "kg" : unit,
        ratePerUnit: Number(ratePerUnit),
        transportationCost: Number(transportationCost || 0),
        gstMode,
        paymentStatus,
        paidAmount: paymentStatus === "Partial" ? Number(paidAmount) : undefined,
        requestId: requestId.current,
      });
      toast.success("Procurement saved.");
      navigate(vendor ? vendorPath(selectedVendorId) : returnTo, { replace: true });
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
              <option value={mustardSeedOption}>Mustard Seed</option>
              {products.map(product => (
                <option key={product.id} value={product.id}>{product.name}</option>
              ))}
            </select>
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
            value={paymentStatus}
            onChange={setPaymentStatus}
          />

          {paymentStatus === "Partial" && (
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
              {paymentStatus === "Partial" && (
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
              <button
                className={`${primary} h-11 w-full`}
                disabled={busy || productsLoading || products.length === 0}
                type="submit"
              >
                {busy ? "Saving…" : "Save Procurement"}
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
