import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Download, Pencil, ShoppingBag, X } from "lucide-react";
import { getOilCakeSales, stockError, updateOilCakeSale } from "../../../services/api/stockApi";
import type { OilCakePaymentStatus, StockMovement } from "../../../services/api/stockApi";

const numberFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
const currencyFormat = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
});
const istCalendarFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
});
const outlineButton = "inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-xs transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";
const fieldClass = "block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-200 disabled:bg-slate-50";

function istTodayString(now = new Date()) {
  const parts = istCalendarFormat.formatToParts(now);
  return ["year", "month", "day"].map(type => parts.find(p => p.type === type)?.value ?? "").join("-");
}

function shiftIsoDate(isoDate: string, { days = 0, months = 0 }: { days?: number; months?: number }) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (months !== 0) {
    const targetMonth = date.getUTCMonth() + months;
    date.setUTCDate(1);
    date.setUTCMonth(targetMonth);
    const maxDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(d, maxDay));
  }
  if (days !== 0) {
    date.setUTCDate(date.getUTCDate() + days);
  }
  return date.toISOString().slice(0, 10);
}

function formatPostedAt(timestamp: StockMovement["postedAt"]) {
  const date = typeof timestamp === "string"
    ? new Date(timestamp)
    : new Date(1000 * ("_seconds" in timestamp ? timestamp._seconds : timestamp.seconds));
  return Number.isNaN(date.getTime()) ? "Unavailable" : dateFormat.format(date);
}

export default function OilCakeSalesList({
  refreshKey,
  cakeAvailable = 0,
  onUpdated,
}: {
  refreshKey: number;
  cakeAvailable?: number;
  onUpdated?: () => void;
}) {
  const [sales, setSales] = useState<StockMovement[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [pageSize, setPageSize] = useState<number>(10);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [localRefresh, setLocalRefresh] = useState(0);
  const scopeKey = [startDate, endDate, pageSize, refreshKey, localRefresh].join("::");
  const [pagination, setPagination] = useState<{ scope: string; index: number; cursors: (string | undefined)[] }>({
    scope: scopeKey,
    index: 0,
    cursors: [undefined],
  });
  const pageIndex = pagination.scope === scopeKey ? pagination.index : 0;
  const currentAfter = pagination.scope === scopeKey ? pagination.cursors[pageIndex] : undefined;
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editingSale, setEditingSale] = useState<StockMovement | null>(null);
  const [editSaleDate, setEditSaleDate] = useState("");
  const [editQuantityKg, setEditQuantityKg] = useState("");
  const [editPricePerKg, setEditPricePerKg] = useState("");
  const [editTotalPrice, setEditTotalPrice] = useState("");
  const [editTotalEditedManually, setEditTotalEditedManually] = useState(false);
  const [editBuyerName, setEditBuyerName] = useState("");
  const [editBuyerPhone, setEditBuyerPhone] = useState("");
  const [editPaymentStatus, setEditPaymentStatus] = useState<OilCakePaymentStatus | "">("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState("");
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    getOilCakeSales(controller.signal, {
      after: currentAfter,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      limit: pageSize,
    })
      .then(result => {
        if (controller.signal.aborted) return;
        setSales(result.sales);
        setCursor(result.nextCursor);
      })
      .catch(err => {
        if (!controller.signal.aborted) setError(stockError(err, "Unable to load oil cake sales."));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [scopeKey, pageIndex, currentAfter]);

  function goNextPage() {
    if (!cursor || loading) return;
    const baseCursors = pagination.scope === scopeKey ? pagination.cursors.slice(0, pageIndex + 1) : [undefined];
    setPagination({
      scope: scopeKey,
      index: pageIndex + 1,
      cursors: [...baseCursors, cursor],
    });
  }

  function goPrevPage() {
    if (pageIndex <= 0 || loading) return;
    const baseCursors = pagination.scope === scopeKey ? pagination.cursors : [undefined];
    setPagination({
      scope: scopeKey,
      index: Math.max(0, pageIndex - 1),
      cursors: baseCursors,
    });
  }

  async function handleExportExcel() {
    if (exporting) return;
    setExporting(true);
    setError("");
    const controller = new AbortController();
    try {
      const { sales: allSales } = await getOilCakeSales(controller.signal, {
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        all: true,
      });
      if (allSales.length === 0) {
        setError("No oil cake sales in this date range to export.");
        return;
      }
      const rows = allSales.map(entry => ({
        "Sale Date": entry.details.saleDate || "",
        "Posted At (IST)": formatPostedAt(entry.postedAt),
        "Quantity (kg)": Number(((entry.details.cakeGrams ?? 0) / 1000).toFixed(3)),
        "Price per kg (INR)": entry.details.pricePerKg ?? 0,
        "Total Price (INR)": entry.details.totalPrice ?? 0,
        "Buyer Name": entry.details.buyerName || "",
        "Buyer Phone": entry.details.buyerPhone || "",
        "Payment Status": entry.details.paymentStatus || "Not recorded",
        "Previous Buyer / Notes": entry.details.notes || "",
      }));
      const [XLSX, { saveAs }] = await Promise.all([import("xlsx"), import("file-saver")]);
      const worksheet = XLSX.utils.json_to_sheet(rows);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, "Oil Cake Sales");
      const excelBuffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
      const blob = new Blob([excelBuffer], { type: "application/octet-stream" });
      const dateSuffix = startDate || endDate
        ? `${startDate || "start"}_to_${endDate || "today"}`
        : istTodayString();
      saveAs(blob, `mustard_oil_cake_sales_${dateSuffix}.xlsx`);
    } catch (err) {
      setError(stockError(err, "Could not export oil cake sales to Excel."));
    } finally {
      setExporting(false);
    }
  }

  function openEditModal(entry: StockMovement) {
    const kgNum = (entry.details.cakeGrams ?? 0) / 1000;
    const rateNum = entry.details.pricePerKg ?? 0;
    const totalNum = entry.details.totalPrice ?? 0;
    const computedTotal = Math.round(kgNum * rateNum * 100) / 100;

    setEditingSale(entry);
    setEditSaleDate(entry.details.saleDate || istTodayString());
    setEditQuantityKg(kgNum > 0 ? String(kgNum) : "");
    setEditPricePerKg(String(rateNum));
    setEditTotalPrice(String(totalNum));
    setEditTotalEditedManually(Math.abs(totalNum - computedTotal) > 0.009);
    setEditBuyerName(entry.details.buyerName || entry.details.notes || "");
    setEditBuyerPhone(entry.details.buyerPhone || "");
    setEditPaymentStatus(entry.details.paymentStatus || "");
    setEditError("");
  }

  function closeEditModal() {
    if (editBusy) return;
    setEditingSale(null);
    setEditError("");
  }

  function recomputeEditTotal(nextKg: string, nextRate: string, manualOverride = editTotalEditedManually) {
    if (manualOverride) return;
    const kg = Number(nextKg);
    const rate = Number(nextRate);
    if (nextKg.trim() !== "" && nextRate.trim() !== "" && Number.isFinite(kg) && kg >= 0 && Number.isFinite(rate) && rate >= 0) {
      setEditTotalPrice(String(Math.round(kg * rate * 100) / 100));
    } else {
      setEditTotalPrice("");
    }
  }

  const editOldCakeGrams = editingSale?.details.cakeGrams ?? 0;
  const editMaxCakeGrams = cakeAvailable + editOldCakeGrams;
  const editCakeGrams = editQuantityKg.trim() === "" ? NaN : Math.round(Number(editQuantityKg) * 1000);
  const editValidWeight = Number.isSafeInteger(editCakeGrams) && editCakeGrams > 0;
  const editParsedRate = editPricePerKg.trim() === "" ? NaN : Number(editPricePerKg);
  const editValidRate = Number.isFinite(editParsedRate) && editParsedRate >= 0;
  const editParsedTotal = editTotalPrice.trim() === "" ? NaN : Number(editTotalPrice);
  const editValidTotal = Number.isFinite(editParsedTotal) && editParsedTotal >= 0;
  const canSaveEdit = Boolean(editingSale) && editSaleDate !== "" && editBuyerName.trim() !== "" &&
    editPaymentStatus !== "" && editValidWeight && editValidRate && editValidTotal && editCakeGrams <= editMaxCakeGrams;

  async function handleSaveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingSale || !canSaveEdit || !editPaymentStatus || editBusy) return;
    setEditBusy(true);
    setEditError("");
    setNotice("");
    try {
      await updateOilCakeSale(editingSale.id, {
        saleDate: editSaleDate,
        cakeGrams: editCakeGrams,
        pricePerKg: Math.round(editParsedRate * 100) / 100,
        totalPrice: Math.round(editParsedTotal * 100) / 100,
        buyerName: editBuyerName.trim(),
        buyerPhone: editBuyerPhone.trim(),
        paymentStatus: editPaymentStatus,
      });
      setEditingSale(null);
      setNotice("Oil cake sale updated.");
      if (onUpdated) {
        onUpdated();
      } else {
        setLocalRefresh(v => v + 1);
      }
    } catch (err) {
      setEditError(stockError(err, "Unable to update oil cake sale."));
    } finally {
      setEditBusy(false);
    }
  }

  const today = istTodayString();
  const presets = [
    { label: "Today", start: today, end: today },
    { label: "Last week", start: shiftIsoDate(today, { days: -6 }), end: today },
    { label: "Last month", start: shiftIsoDate(today, { months: -1 }), end: today },
  ];

  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-orange-50/50 px-5 py-4">
        <h2 className="flex items-center gap-2.5 font-semibold text-slate-900">
          <span className="rounded-lg bg-orange-100 p-1.5 text-orange-700">
            <ShoppingBag size={18} />
          </span>
          Oil cake sales
        </h2>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5">
            {presets.map(preset => {
              const active = startDate === preset.start && endDate === preset.end;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setStartDate(preset.start);
                    setEndDate(preset.end);
                  }}
                  className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "bg-orange-600 text-white"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
          <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
            <span>From</span>
            <input
              type="date"
              value={startDate}
              max={endDate || undefined}
              onChange={event => setStartDate(event.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-200"
            />
          </label>
          <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
            <span>To</span>
            <input
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={event => setEndDate(event.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-200"
            />
          </label>
          {(startDate || endDate) && (
            <button
              type="button"
              onClick={() => {
                setStartDate("");
                setEndDate("");
              }}
              className="cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Clear dates
            </button>
          )}
          <button
            type="button"
            onClick={handleExportExcel}
            disabled={loading || exporting || sales.length === 0}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download size={14} />
            {exporting ? "Exporting…" : "Export Excel"}
          </button>
        </div>
      </header>

      {error && (
        <p role="alert" className="border-b border-rose-100 bg-rose-50 px-5 py-2.5 text-sm text-rose-700">
          {error}
        </p>
      )}

      {notice && (
        <p role="status" className="border-b border-emerald-100 bg-emerald-50 px-5 py-2.5 text-sm font-medium text-emerald-700">
          {notice}
        </p>
      )}

      {loading ? (
        <p role="status" className="px-5 py-4 text-sm text-slate-600">Loading oil cake sales…</p>
      ) : sales.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wide text-slate-600">
              <tr>
                <th scope="col" className="px-5 py-3">Sale date</th>
                <th scope="col" className="px-5 py-3">Quantity</th>
                <th scope="col" className="px-5 py-3">Rate / kg</th>
                <th scope="col" className="px-5 py-3">Total price</th>
                <th scope="col" className="px-5 py-3">Buyer Name</th>
                <th scope="col" className="px-5 py-3">Payment Status</th>
                <th scope="col" className="px-5 py-3">Recorded (IST)</th>
                <th scope="col" className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sales.map(entry => (
                <tr key={entry.id} className="align-top transition-colors hover:bg-slate-50/80">
                  <td className="whitespace-nowrap px-5 py-3.5 font-medium text-slate-900">
                    {entry.details.saleDate || "—"}
                  </td>
                  <td className="whitespace-nowrap px-5 py-3.5 tabular-nums text-slate-800">
                    {numberFormat.format((entry.details.cakeGrams ?? 0) / 1000)} kg
                  </td>
                  <td className="whitespace-nowrap px-5 py-3.5 tabular-nums text-slate-700">
                    ₹{currencyFormat.format(entry.details.pricePerKg ?? 0)}
                  </td>
                  <td className="whitespace-nowrap px-5 py-3.5 font-semibold tabular-nums text-orange-800">
                    ₹{currencyFormat.format(entry.details.totalPrice ?? 0)}
                  </td>
                  <td className="px-5 py-3.5 text-slate-600">
                    <div>{entry.details.buyerName || (entry.details.notes ? <span title="Previous buyer or notes field">{entry.details.notes}</span> : "-")}</div>
                    {entry.details.buyerPhone && (
                      <div className="text-xs text-slate-500">{entry.details.buyerPhone}</div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-5 py-3.5">
                    <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${entry.details.paymentStatus === "Paid" ? "bg-emerald-100 text-emerald-800" : entry.details.paymentStatus === "Non Paid" ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-500"}`}>
                      {entry.details.paymentStatus || "Not recorded"}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-5 py-3.5 text-xs text-slate-500">
                    {formatPostedAt(entry.postedAt)}
                  </td>
                  <td className="whitespace-nowrap px-5 py-3.5 text-right">
                    <button
                      type="button"
                      onClick={() => openEditModal(entry)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-xs transition-colors hover:border-orange-300 hover:bg-orange-50 hover:text-orange-800"
                    >
                      <Pencil size={13} />
                      Edit
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="px-5 py-4 text-sm text-slate-600">
          {(startDate || endDate)
            ? "No oil cake sales in the selected date range."
            : pageIndex > 0
              ? "No more oil cake sales on this page."
              : "No oil cake sales recorded yet."}
        </p>
      )}

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/50 px-5 py-3">
        <div className="flex items-center gap-3 text-xs text-slate-600">
          <span>
            Page <strong className="text-slate-900">{pageIndex + 1}</strong>
          </span>
          <label className="flex items-center gap-1.5">
            <span>Rows per page</span>
            <select
              value={pageSize}
              onChange={event => setPageSize(Number(event.target.value))}
              disabled={loading}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900"
            >
              {[10, 20, 50].map(size => (
                <option key={size} value={size}>{size}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={goPrevPage}
            disabled={pageIndex === 0 || loading}
            className={outlineButton}
          >
            Previous
          </button>
          <button
            type="button"
            onClick={goNextPage}
            disabled={!cursor || loading}
            className={outlineButton}
          >
            Next
          </button>
        </div>
      </footer>

      {editingSale && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-oil-cake-sale-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs"
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl"
          >
            <header className="flex items-center justify-between gap-3 border-b border-orange-100 bg-orange-50/70 px-5 py-4">
              <div>
                <h3 id="edit-oil-cake-sale-title" className="font-semibold text-slate-900">
                  Edit oil cake sale
                </h3>
                <p className="text-xs text-slate-600">
                  Max allowed: {numberFormat.format(editMaxCakeGrams / 1000)} kg
                  {" "}(available {numberFormat.format(cakeAvailable / 1000)} kg + this sale {numberFormat.format(editOldCakeGrams / 1000)} kg)
                </p>
              </div>
              <button
                type="button"
                disabled={editBusy}
                aria-label="Close edit oil cake sale dialog"
                onClick={closeEditModal}
                className="cursor-pointer rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-orange-100/70 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <X size={18} />
              </button>
            </header>

            <fieldset disabled={editBusy} className="space-y-4 p-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5 text-sm font-medium text-slate-700">
                  <span>Sale date (IST)</span>
                  <input
                    required
                    type="date"
                    value={editSaleDate}
                    onChange={event => setEditSaleDate(event.target.value)}
                    className={fieldClass}
                  />
                </label>
                <label className="block space-y-1.5 text-sm font-medium text-slate-700">
                  <span>Oil cake sold (kg)</span>
                  <input
                    required
                    type="number"
                    min="0.001"
                    step="0.001"
                    value={editQuantityKg}
                    onChange={event => {
                      const next = event.target.value;
                      setEditQuantityKg(next);
                      recomputeEditTotal(next, editPricePerKg);
                    }}
                    className={fieldClass}
                  />
                </label>
                <label className="block space-y-1.5 text-sm font-medium text-slate-700">
                  <span>Price per kg (₹)</span>
                  <input
                    required
                    type="number"
                    min="0"
                    step="0.01"
                    value={editPricePerKg}
                    onChange={event => {
                      const next = event.target.value;
                      setEditPricePerKg(next);
                      recomputeEditTotal(editQuantityKg, next);
                    }}
                    className={fieldClass}
                  />
                </label>
                <label className="block space-y-1.5 text-sm font-medium text-slate-700">
                  <span>Total price (₹)</span>
                  <input
                    required
                    type="number"
                    min="0"
                    step="0.01"
                    value={editTotalPrice}
                    onChange={event => {
                      setEditTotalEditedManually(event.target.value.trim() !== "");
                      setEditTotalPrice(event.target.value);
                      if (event.target.value.trim() === "") {
                        recomputeEditTotal(editQuantityKg, editPricePerKg, false);
                      }
                    }}
                    className={fieldClass}
                  />
                </label>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <label className="block space-y-1.5 text-sm font-medium text-slate-700">
                  <span>Buyer Name</span>
                  <input
                    required
                    type="text"
                    maxLength={500}
                    value={editBuyerName}
                    onChange={event => setEditBuyerName(event.target.value)}
                    className={fieldClass}
                  />
                </label>
                <label className="block space-y-1.5 text-sm font-medium text-slate-700">
                  <span>Buyer Phone <span className="font-normal text-slate-400">(optional)</span></span>
                  <input
                    type="tel"
                    maxLength={30}
                    value={editBuyerPhone}
                    onChange={event => setEditBuyerPhone(event.target.value)}
                    className={fieldClass}
                  />
                </label>
                <label className="block space-y-1.5 text-sm font-medium text-slate-700">
                  <span>Payment Status</span>
                  <select
                    required
                    value={editPaymentStatus}
                    onChange={event => setEditPaymentStatus(event.target.value as OilCakePaymentStatus | "")}
                    className={fieldClass}
                  >
                    <option value="" disabled>Select payment status</option>
                    <option value="Paid">Paid</option>
                    <option value="Non Paid">Non Paid</option>
                  </select>
                </label>
              </div>

              {editValidWeight && editCakeGrams > editMaxCakeGrams && (
                <p className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-sm font-medium text-rose-700">
                  Only {numberFormat.format(editMaxCakeGrams / 1000)} kg of oil cake available (including this sale).
                </p>
              )}

              {editError && (
                <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-sm text-rose-700">
                  {editError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 pt-4">
                <button
                  type="button"
                  disabled={editBusy}
                  onClick={closeEditModal}
                  className={outlineButton}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!canSaveEdit || editBusy}
                  className="cursor-pointer rounded-xl bg-orange-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {editBusy ? "Saving…" : "Save changes"}
                </button>
              </div>
            </fieldset>
          </form>
        </div>
      )}
    </section>
  );
}
