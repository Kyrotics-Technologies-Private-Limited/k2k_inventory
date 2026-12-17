import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { toast } from "react-toastify";
import {
  CircleAlert,
  CircleCheck,
  Download,
  Info,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Ban,
  Tag,
  X,
} from "lucide-react";
import type { Membership } from "../../../types/MembershipSettings";
import ConfirmationModal from "../../common/ConfirmationModal";
import {
  disableCoupon,
  disableCouponBatch,
  getCouponError,
  getCoupons,
  issueCoupons,
} from "../../../services/api/membershipCouponApi";
import type { CouponStatus } from "../../../services/api/membershipCouponApi";

const statuses: CouponStatus[] = ["active", "redeemed", "disabled", "expired"];

const couponStatusStyles: Record<CouponStatus, string> = {
  active: "bg-emerald-50 text-emerald-700 border-emerald-200",
  redeemed: "bg-blue-50 text-blue-700 border-blue-200",
  disabled: "bg-gray-100 text-gray-600 border-gray-200",
  expired: "bg-red-50 text-red-700 border-red-200",
};

const fieldClass =
  "w-full rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-sm text-gray-900 placeholder-gray-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 transition-colors";
const labelClass = "block text-xs font-semibold uppercase tracking-wide text-gray-600 mb-1.5";

const formatDateTime = (value: string | null) =>
  value
    ? new Date(value).toLocaleString("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Kolkata",
      })
    : "—";

type CouponPage = Awaited<ReturnType<typeof getCoupons>>;
type Coupon = CouponPage["items"][number];

function formatValidThrough(coupon: Coupon): string {
  if (coupon.validThrough) {
    const validCutoff = Date.parse(`${coupon.validThrough}T18:30:00.000Z`);
    const expiresMs = coupon.expiresAt ? Date.parse(coupon.expiresAt) : NaN;
    if (Number.isFinite(validCutoff) && (!Number.isFinite(expiresMs) || expiresMs >= validCutoff)) {
      return coupon.validThrough;
    }
  }
  return formatDateTime(coupon.expiresAt);
}

const batchKey = (coupon: Coupon) => coupon.batchId ?? coupon.batchNumber ?? "legacy";

function groupByBatch(coupons: Coupon[]) {
  const batches = new Map<string, Coupon[]>();
  for (const coupon of coupons) {
    const key = batchKey(coupon);
    const batch = batches.get(key) ?? [];
    batch.push(coupon);
    batches.set(key, batch);
  }
  return batches;
}

export default function MembershipCoupons({ plans }: { plans: Membership[] }) {
  const [planId, setPlanId] = useState("");
  const [quantity, setQuantity] = useState("10");
  const [validThrough, setValidThrough] = useState("");
  const [filter, setFilter] = useState<CouponStatus | "all">("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [page, setPage] = useState<CouponPage>({ items: [], nextCursor: null });
  const [busy, setBusy] = useState(true);
  const actionInProgress = useRef(false);
  const [error, setError] = useState("");
  const [openBatch, setOpenBatch] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [batchToDisable, setBatchToDisable] = useState<Coupon | null>(null);
  const [disableTargetId, setDisableTargetId] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    getCoupons()
      .then((result) => {
        if (current) setPage(result);
      })
      .catch(async (failure) => {
        const message = await getCouponError(failure, "Could not load coupons.");
        if (current) setError(message);
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, []);

  const reload = async (cursor?: string) => {
    const result = await getCoupons(cursor);
    setPage((previous) => ({
      items: cursor ? [...previous.items, ...result.items] : result.items,
      nextCursor: result.nextCursor,
    }));
    return result;
  };

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    if (busy || actionInProgress.current) return;
    actionInProgress.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (failure) {
      const message = await getCouponError(failure, fallback);
      setError(message);
      toast.error(message);
    } finally {
      actionInProgress.current = false;
      setBusy(false);
    }
  };

  const exportBatches = (key?: string) => {
    void run(async () => {
      const { utils, writeFile } = await import("xlsx");
      const records = new Map<string, Coupon>();
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const result = await getCoupons(cursor, 50);
        for (const coupon of result.items) {
          if (!key || batchKey(coupon) === key) records.set(coupon.id, coupon);
        }
        cursor = result.nextCursor ?? undefined;
        if (cursor) {
          if (cursors.has(cursor)) throw new Error("Coupon export did not finish.");
          cursors.add(cursor);
        }
      } while (cursor);

      if (!records.size) {
        toast.info("No coupons are available to export.");
        return;
      }

      const workbook = utils.book_new();
      let unnumbered = 0;
      for (const batch of groupByBatch([...records.values()]).values()) {
        const number = batch[0].batchNumber;
        const rows = batch.map(coupon => ({
          "Batch Number": coupon.batchNumber ?? "",
          "Coupon Code": coupon.code ?? "Full code unavailable",
          Plan: coupon.planName,
          Status: coupon.status,
          "Valid Through (IST)": coupon.validThrough ?? "",
          "Expiry Timestamp": coupon.expiresAt ?? "",
          "Redeemed At": coupon.redeemedAt ?? "",
        }));
        utils.book_append_sheet(workbook, utils.json_to_sheet(rows), number ? "Batch " + number : "Unnumbered " + ++unnumbered, true);
      }
      const number = records.values().next().value?.batchNumber;
      writeFile(workbook, key ? "membership-coupons-" + (number ?? "unnumbered") + ".xlsx" : "membership-coupons-all-batches.xlsx");
    }, "Could not export coupons. Please try again.");
  };

  const generate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const count = Number(quantity);
    if (!selectedPlanId || !Number.isInteger(count) || count < 1 || count > 100) return;
    void run(async () => {
      const result = await issueCoupons({
        planId: selectedPlanId,
        quantity: count,
        validThrough: validThrough || undefined,
      });
      toast.success(`Generated ${result.codes.length} coupons (Batch #${result.batchNumber}).`);
      setOpenBatch(null);
      setFilter("all");
      setSearchTerm("");
      try {
        const { items } = await reload();
        const generatedBatch = items.find(coupon => coupon.batchNumber === result.batchNumber);
        if (generatedBatch) setOpenBatch(batchKey(generatedBatch));
      } catch {
        setError("Coupons were generated, but the list could not refresh. Use Refresh to try again.");
      }
    }, "Could not confirm coupon generation. Refresh the list before trying again.");
  };

  const confirmDisableBatch = () => {
    if (!batchToDisable?.batchId) return;
    const { batchId } = batchToDisable;
    setBatchToDisable(null);
    void run(async () => {
      const count = await disableCouponBatch(batchId);
      setPage(previous => ({
        ...previous,
        items: previous.items.map(coupon =>
          coupon.batchId === batchId && coupon.status === "active"
            ? { ...coupon, status: "disabled", code: null }
            : coupon
        ),
      }));
      setNotice(count ? `Disabled ${count} unused coupons in the batch.` : "No active coupons remained to disable.");
      try {
        await reload();
      } catch {
        setError("The batch was disabled, but the list could not refresh. Use Refresh to try again.");
      }
    }, "Could not disable the batch. Refresh the list to see its latest status.");
  };

  const confirmDisableCoupon = () => {
    if (!disableTargetId) return;
    const id = disableTargetId;
    setDisableTargetId(null);
    void run(async () => {
      await disableCoupon(id);
      setPage((previous) => ({
        ...previous,
        items: previous.items.map((coupon) =>
          coupon.id === id ? { ...coupon, status: "disabled", code: null } : coupon
        ),
      }));
      setNotice("Coupon disabled.");
      toast.success("Coupon disabled successfully.");
    }, "Could not disable the coupon. Refresh the list to see its latest status.");
  };

  const activePlans = plans.filter((plan) => plan.isActive !== false && plan.duration === 12);
  const selectedPlanId = activePlans.some((plan) => plan.id === planId) ? planId : "";
  const queryLower = searchTerm.trim().toLowerCase();
  const coupons = page.items.filter((coupon) => {
    const statusOk = filter === "all" || coupon.status === filter;
    if (!statusOk) return false;
    if (!queryLower) return true;
    return [coupon.code, coupon.codeLast4, coupon.batchNumber, coupon.planName].some((val) =>
      String(val ?? "").toLowerCase().includes(queryLower)
    );
  });

  const disableTarget = page.items.find((c) => c.id === disableTargetId) ?? null;

  const batches = groupByBatch(coupons);
  const selectedBatchKey = openBatch && batches.has(openBatch)
    ? openBatch
    : batches.keys().next().value;
  const selectedBatch = selectedBatchKey ? batches.get(selectedBatchKey) : undefined;
  const hasActiveBatchCoupons = selectedBatchKey && page.items.some(
    (coupon) => batchKey(coupon) === selectedBatchKey && coupon.status === "active"
  );

  return (
    <section id="membership-coupons" className="space-y-6">
      {/* Batch Generator Card */}
      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-gray-200 bg-gray-50/50 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600 border border-blue-100">
              <Tag className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base font-bold text-gray-800">Issue Membership Coupons</h2>
              <p className="text-xs text-gray-500">
                Generate single-use activation codes for active 12-month plans (1–100 codes per batch).
              </p>
            </div>
          </div>
        </div>

        <form className="p-6 space-y-5" onSubmit={generate}>
          {activePlans.length === 0 && (
            <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                No active 12-month membership plans are available. Create or activate a plan under the{" "}
                <strong>Plans</strong> tab to issue coupons.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
            <div>
              <label htmlFor="coupon-plan" className={labelClass}>
                Membership Plan <span className="text-red-500">*</span>
              </label>
              <select
                id="coupon-plan"
                className={`${fieldClass} cursor-pointer`}
                value={selectedPlanId}
                onChange={(event) => setPlanId(event.target.value)}
                required
              >
                <option value="">Choose an active yearly plan</option>
                {activePlans.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.type} ({plan.duration} mo · ₹{plan.price})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="coupon-quantity" className={labelClass}>
                Quantity <span className="text-red-500">*</span>
              </label>
              <input
                id="coupon-quantity"
                className={fieldClass}
                type="number"
                min="1"
                max="100"
                step="1"
                value={quantity}
                onChange={(event) => setQuantity(event.target.value)}
                required
              />
              <p className="mt-1 text-xs text-gray-500">Maximum 100 codes per batch</p>
            </div>

            <div>
              <label htmlFor="coupon-expiry-date" className={labelClass}>Valid through (IST)</label>
              <input id="coupon-expiry-date" className={fieldClass} type="date"
                min={new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date())}
                value={validThrough} onChange={event => setValidThrough(event.target.value)}
                aria-describedby={validThrough ? undefined : "coupon-expiry-default"} />
              {!validThrough && (
                <p id="coupon-expiry-default" className="mt-1 text-xs text-gray-500">
                  Leave blank for the default three-month deadline.
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-gray-100 pt-4">
            <p className="inline-flex items-center gap-1.5 text-xs text-gray-500">
              <Info className="h-4 w-4 text-gray-400 shrink-0" aria-hidden="true" />
              <span>Coupons expire at midnight IST after the valid-through date. A successful claim gives one year of membership.</span>
            </p>
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-colors"
              disabled={busy || !selectedPlanId}
            >
              {busy ? (
                <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="h-4 w-4" aria-hidden="true" />
              )}
              Generate Coupons
            </button>
          </div>
        </form>

        {/* Action feedback */}
        {(notice || error) && (
          <div className="space-y-3 border-t border-gray-100 bg-gray-50/40 px-6 py-4">
            {notice && (
              <div
                role="status"
                className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800"
              >
                <div className="flex items-center gap-2">
                  <CircleCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{notice}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setNotice("")}
                  aria-label="Dismiss notice"
                  className="rounded p-1 text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
              >
                <div className="flex items-center gap-2">
                  <CircleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setError("")}
                  aria-label="Dismiss error"
                  className="rounded p-1 text-red-700 hover:bg-red-100 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Coupons Table Card (Normal Table Layout) */}
      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="flex flex-col justify-between gap-4 border-b border-gray-200 bg-gray-50/50 px-6 py-4 lg:flex-row lg:items-center">
          <div>
            <h3 className="flex items-center gap-2 text-base font-bold text-gray-800">
              <span>Issued Coupons</span>
              <span className="rounded-full bg-gray-200 px-2.5 py-0.5 text-xs font-semibold text-gray-700">
                {coupons.length}
              </span>
            </h3>
            {page.nextCursor && (
              <p className="mt-0.5 text-xs text-gray-500">Search and filters apply to loaded coupons.</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <label className="relative min-w-[210px] flex-1 sm:flex-initial">
              <span className="sr-only">Search loaded coupons</span>
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400"
              />
              <input
                type="text"
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                placeholder="Search code ending, batch, plan..."
                className="w-full rounded-lg border border-gray-300 bg-white py-2 pl-9 pr-8 text-sm text-gray-900 placeholder-gray-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm("")}
                  aria-label="Clear coupon search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-gray-400 hover:text-gray-600 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </label>

            <select
              aria-label="Status (loaded coupons)"
              className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 capitalize focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 cursor-pointer"
              value={filter}
              onChange={(event) => setFilter(event.target.value as typeof filter)}
            >
              <option value="all">All statuses</option>
              {statuses.map((status) => (
                <option key={status} value={status} className="capitalize">
                  {status.charAt(0).toUpperCase() + status.slice(1)}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 cursor-pointer transition-colors"
              disabled={busy}
              onClick={() => void run(() => reload(), "Could not refresh coupons.")}
            >
              <RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} aria-hidden="true" />
              Refresh
            </button>
          </div>
        </div>

        {page.items.length > 0 && (
          <div className="flex justify-end border-t border-gray-200 px-6 py-3">
            <button type="button" disabled={busy} onClick={() => exportBatches()}
              className="inline-flex items-center gap-2 rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50 cursor-pointer transition-colors">
              <Download className="h-4 w-4" aria-hidden="true" />
              Export all batches
            </button>
          </div>
        )}
        {batches.size > 0 && (
          <div role="group" aria-label="Coupon batches"
            className="flex flex-wrap gap-2 border-t border-gray-200 bg-gray-50 px-6 pt-3">
            {[...batches].map(([key, batch]) => (
              <button key={key} type="button" aria-pressed={selectedBatchKey === key}
                className={`rounded-t-lg border px-4 py-2.5 text-sm font-semibold cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-green-700 ${selectedBatchKey === key
                  ? "border-green-700 bg-green-700 text-white"
                  : "border-green-200 bg-white text-green-800 hover:bg-green-50"}`}
                onClick={() => setOpenBatch(key)}>
                {batch[0].batchNumber ? `Batch ${batch[0].batchNumber}` : "Unnumbered batch"}
              </button>
            ))}
          </div>
        )}
        {selectedBatch && selectedBatchKey ? (
        <div className="border-t border-gray-200">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-6 py-3">
            <h3 className="text-sm font-semibold text-gray-900">
              {selectedBatch[0].batchNumber ? `Batch ${selectedBatch[0].batchNumber}` : "Unnumbered batch"}
            </h3>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy || !selectedBatch[0].batchId || (!hasActiveBatchCoupons && !page.nextCursor)}
                onClick={() => setBatchToDisable(selectedBatch[0])}
                className="inline-flex items-center gap-2 rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer transition-colors">
                <Ban className="h-4 w-4" aria-hidden="true" />
                Disable batch
              </button>
              <button type="button" disabled={busy} onClick={() => exportBatches(selectedBatchKey)}
                className="inline-flex items-center gap-2 rounded-lg border border-green-200 px-3 py-2 text-sm font-semibold text-green-800 hover:bg-green-50 disabled:opacity-50 cursor-pointer transition-colors">
                <Download className="h-4 w-4" aria-hidden="true" />
                Export batch
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
            <thead className="bg-gray-50">
              <tr>
                {[
                  "Coupon code",
                  "Plan",
                  "Status",
                  "Valid Through",
                  "Redemption",
                  "Actions",
                ].map((title, idx) => (
                  <th
                    scope="col"
                    className={`whitespace-nowrap px-6 py-3 text-xs font-semibold uppercase tracking-wider text-gray-500 ${
                      idx === 5 ? "text-right" : "text-left"
                    }`}
                    key={title}
                  >
                    {title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 bg-white">
              {selectedBatch.map((coupon) => (
                <tr className="hover:bg-gray-50 transition-colors" key={coupon.id}>
                  <td className="whitespace-nowrap px-6 py-4">
                    <span className="rounded bg-gray-100 px-2 py-0.5 font-mono text-xs font-semibold text-gray-800 border border-gray-200">
                      {coupon.code ?? (coupon.codeLast4 ? `•••• ${coupon.codeLast4}` : "Unavailable")}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 font-medium text-gray-900">
                    {coupon.planName}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4">
                    <span
                      className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold capitalize ${
                        couponStatusStyles[coupon.status]
                      }`}
                    >
                      {coupon.status}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-gray-700">
                    {formatValidThrough(coupon)}
                  </td>
                  <td className="px-6 py-4 text-gray-700">
                    {formatDateTime(coupon.redeemedAt)}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-right">
                    {coupon.status === "active" ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-3 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50 cursor-pointer transition-colors"
                        disabled={busy}
                        onClick={() => setDisableTargetId(coupon.id)}
                      >
                        <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                        Disable
                      </button>
                    ) : (
                      <span className="text-xs text-gray-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>

        ) : (
          <p className="border-t border-gray-200 px-6 py-8 text-center text-sm text-gray-500">
            {busy ? "Loading coupons…" : error && !page.items.length ? "Use Refresh to load coupons." : "No matching coupons found."}
          </p>
        )}

        {(page.nextCursor || page.items.length > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-gray-200 bg-gray-50/50 px-6 py-3 text-sm text-gray-600">
            <span>
              Showing <strong className="font-semibold text-gray-900">{coupons.length}</strong> of{" "}
              <strong className="font-semibold text-gray-900">{page.items.length}</strong> loaded coupons
            </span>
            {page.nextCursor && (
              <button
                type="button"
                className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50 cursor-pointer transition-colors"
                disabled={busy}
                onClick={() => void run(() => reload(page.nextCursor ?? undefined), "Could not load more coupons.")}
              >
                {busy && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Load more
              </button>
            )}
          </div>
        )}
      </div>

      <ConfirmationModal
        isOpen={batchToDisable !== null}
        title="Disable coupon batch"
        message={`Disable all active, unused coupons in batch ${batchToDisable?.batchNumber ?? ""}? Redeemed and expired coupons will keep their status.`}
        confirmText="Disable batch"
        cancelText="Cancel"
        type="warning"
        onConfirm={confirmDisableBatch}
        onCancel={() => setBatchToDisable(null)}
      />

      {/* Disable Coupon Confirmation Modal */}
      <ConfirmationModal
        isOpen={disableTargetId !== null}
        title="Disable Coupon"
        message={`Are you sure you want to disable coupon ending in •••• ${disableTarget?.codeLast4 ?? ""}?\n\nOnce disabled, it can no longer be redeemed by any customer.`}
        confirmText="Disable Coupon"
        cancelText="Cancel"
        type="warning"
        onConfirm={confirmDisableCoupon}
        onCancel={() => setDisableTargetId(null)}
      />
    </section>
  );
}
