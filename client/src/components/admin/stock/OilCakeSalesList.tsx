import { useEffect, useRef, useState } from "react";
import { Download, ShoppingBag } from "lucide-react";
import { getOilCakeSales, stockError } from "../../../services/api/stockApi";
import type { StockMovement } from "../../../services/api/stockApi";

const numberFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
const currencyFormat = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
});
const istCalendarFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
});
const outlineButton = "inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-xs transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";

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

export default function OilCakeSalesList({ refreshKey }: { refreshKey: number }) {
  const [sales, setSales] = useState<StockMovement[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [pageSize, setPageSize] = useState<number>(10);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const scopeKey = [startDate, endDate, pageSize, refreshKey].join("::");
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
    </section>
  );
}
