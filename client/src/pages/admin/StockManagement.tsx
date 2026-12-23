import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  Archive,
  ArrowDown,
  Boxes,
  Droplets,
  Factory,
  History,
  Info,
  Package,
  PackageCheck,
  RefreshCw,
  Scale,
  ShoppingBag,
  Sprout,
  X,
} from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import OilCakeSaleForm from "../../components/admin/stock/OilCakeSaleForm";
import OilCakeSalesList from "../../components/admin/stock/OilCakeSalesList";
import OilProductionForm from "../../components/admin/stock/OilProductionForm";
import ProductionLotFlow from "../../components/admin/stock/ProductionLotFlow";
import {
  getStockBalances, getStockMovements, postStockPacking, stockError,
} from "../../services/api/stockApi";
import type { BottleItem, StockBalance, StockItem, StockMovement, StockUnit } from "../../services/api/stockApi";

const items: Record<StockItem, { label: string; unit: StockUnit }> = {
  gheeBulk: { label: "Unpackaged ghee", unit: "mL" },
  ghee100: { label: "Ghee · 100 mL", unit: "bottles" },
  ghee250: { label: "Ghee · 250 mL", unit: "bottles" },
  ghee500: { label: "Ghee · 500 mL", unit: "bottles" },
  mustardSeed: { label: "Mustard seed", unit: "g" },
  mustardOilBulk: { label: "Unpackaged mustard oil", unit: "mL" },
  mustardOil1L: { label: "Mustard oil · 1 L", unit: "bottles" },
  mustardOilCake: { label: "Oil cake", unit: "g" },
};

const bottleSizes: Record<BottleItem, number> = {
  ghee100: 100, ghee250: 250, ghee500: 500, mustardOil1L: 1000,
};

interface Pipeline {
  name: string;
  items: StockItem[];
  packages: BottleItem[];
  bulk: StockItem;
}

const pipelines: Record<"ghee" | "mustard-oil", Pipeline> = {
  ghee: {
    name: "Ghee",
    items: ["gheeBulk", "ghee100", "ghee250", "ghee500"],
    packages: ["ghee100", "ghee250", "ghee500"],
    bulk: "gheeBulk",
  },
  "mustard-oil": {
    name: "Mustard Oil",
    items: ["mustardSeed", "mustardOilBulk", "mustardOil1L", "mustardOilCake"],
    packages: ["mustardOil1L"],
    bulk: "mustardOilBulk",
  },
};

const movementLabels: Record<string, string> = {
  receipt: "Vendor receipt", production: "Production lot", packing: "Packing run",
  oilCakeSale: "Oil cake sale",
  adjustment: "Adjustment", reversal: "Reversal", sale: "Sale",
  saleReversal: "Sale reversal", opening: "Opening count",
};

const movementBadgeStyles: Record<string, string> = {
  receipt: "bg-emerald-100 text-emerald-800 border-emerald-200",
  production: "bg-amber-100 text-amber-800 border-amber-200",
  packing: "bg-indigo-100 text-indigo-800 border-indigo-200",
  oilCakeSale: "bg-orange-100 text-orange-800 border-orange-200",
  adjustment: "bg-violet-100 text-violet-800 border-violet-200",
  reversal: "bg-rose-100 text-rose-800 border-rose-200",
  sale: "bg-sky-100 text-sky-800 border-sky-200",
  saleReversal: "bg-orange-100 text-orange-800 border-orange-200",
  opening: "bg-slate-100 text-slate-700 border-slate-200",
};

const bottleCardThemes: Record<BottleItem, {
  card: string;
  iconBg: string;
  titleText: string;
  inputCard: string;
}> = {
  ghee100: {
    card: "border-sky-200 bg-sky-50/50",
    iconBg: "bg-sky-100 text-sky-700",
    titleText: "text-sky-900",
    inputCard: "border-sky-200/80 bg-sky-50/40 focus-within:border-sky-400 focus-within:bg-white",
  },
  ghee250: {
    card: "border-indigo-200 bg-indigo-50/50",
    iconBg: "bg-indigo-100 text-indigo-700",
    titleText: "text-indigo-900",
    inputCard: "border-indigo-200/80 bg-indigo-50/40 focus-within:border-indigo-400 focus-within:bg-white",
  },
  ghee500: {
    card: "border-emerald-200 bg-emerald-50/50",
    iconBg: "bg-emerald-100 text-emerald-700",
    titleText: "text-emerald-900",
    inputCard: "border-emerald-200/80 bg-emerald-50/40 focus-within:border-emerald-400 focus-within:bg-white",
  },
  mustardOil1L: {
    card: "border-teal-200 bg-teal-50/50",
    iconBg: "bg-teal-100 text-teal-700",
    titleText: "text-teal-900",
    inputCard: "border-teal-200/80 bg-teal-50/40 focus-within:border-teal-400 focus-within:bg-white",
  },
};

const numberFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
const currencyFormat = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
});
const productionDateFormat = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeZone: "Asia/Kolkata",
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

function formatQuantity(quantity: number, unit: StockUnit) {
  if (unit === "bottles") return `${numberFormat.format(quantity)} ${Math.abs(quantity) === 1 ? "bottle" : "bottles"}`;
  if (unit === "units") return `${numberFormat.format(quantity)} ${Math.abs(quantity) === 1 ? "unit" : "units"}`;
  return `${numberFormat.format(quantity / 1000)} ${unit === "g" ? "kg" : "L"}`;
}

function parseTimestamp(timestamp: StockMovement["postedAt"]) {
  return typeof timestamp === "string"
    ? new Date(timestamp)
    : new Date(1000 * ("_seconds" in timestamp ? timestamp._seconds : timestamp.seconds));
}

function formatDate(timestamp: StockMovement["postedAt"]) {
  const date = parseTimestamp(timestamp);
  return Number.isNaN(date.getTime()) ? "Unavailable" : dateFormat.format(date);
}

function formatDateOnly(timestamp: StockMovement["postedAt"]) {
  const date = parseTimestamp(timestamp);
  return Number.isNaN(date.getTime()) ? "Unavailable" : productionDateFormat.format(date);
}

function productionDay(movement: StockMovement) {
  if (movement.details.productionDate) return movement.details.productionDate;
  const date = parseTimestamp(movement.details.producedAt ?? movement.postedAt);
  return Number.isNaN(date.getTime()) ? "" : istTodayString(date);
}

function formatProductionDay(movement: StockMovement) {
  return formatDateOnly(`${productionDay(movement)}T00:00:00+05:30`);
}

function timestampMs(timestamp?: StockMovement["postedAt"]) {
  if (!timestamp) return 0;
  const time = parseTimestamp(timestamp).getTime();
  return Number.isNaN(time) ? 0 : time;
}

function PackingForm({ pipeline, available, refreshing, onPosted }: {
  pipeline: Pipeline;
  available: number;
  refreshing: boolean;
  onPosted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Partial<Record<BottleItem, string>>>({});
  const operationId = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const counts = pipeline.packages.map(item => [item, Number(values[item] ?? 0)] as const);
  const valid = counts.every(([, count]) => Number.isSafeInteger(count) && count >= 0);
  const needed = counts.reduce((total, [item, count]) => total + count * bottleSizes[item], 0);
  const canPost = valid && Number.isSafeInteger(needed) && needed > 0 && needed <= available;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canPost || busy || refreshing) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      operationId.current ??= crypto.randomUUID();
      await postStockPacking(operationId.current, Object.fromEntries(counts.filter(([, count]) => count > 0)));
      operationId.current = null;
      setValues({});
      setNotice("Packing run posted.");
      onPosted();
    } catch (error) {
      setError(stockError(error, "Unable to post packing. Retry with the same counts to check the original submission."));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <div>
        <button
          type="button"
          onClick={() => {
            setError("");
            setNotice("");
            setOpen(true);
          }}
          className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700"
        >
          <Package size={18} />
          Record packing
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="overflow-hidden rounded-2xl border border-indigo-200/80 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-100 bg-indigo-50/60 px-5 py-3.5">
        <h2 className="flex items-center gap-2.5 font-semibold text-slate-900">
          <span className="rounded-lg bg-indigo-100 p-1.5 text-indigo-700">
            <Package size={18} />
          </span>
          Record packing
        </h2>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-white/90 px-3 py-1 text-xs font-medium text-indigo-700 ring-1 ring-indigo-200/70">
            Available bulk: {formatQuantity(available, "mL")}
          </span>
          <button
            type="button"
            disabled={busy}
            aria-label="Close record packing form"
            onClick={() => setOpen(false)}
            className="cursor-pointer rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-indigo-100/70 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X size={16} />
          </button>
        </div>
      </div>
      <div className="space-y-4 p-5">
        <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-3">
          {pipeline.packages.map(item => {
            const theme = bottleCardThemes[item];
            return (
              <label key={item} className={`block space-y-1.5 rounded-xl border p-3.5 text-sm font-medium text-slate-700 transition-colors ${theme.inputCard}`}>
                <span className="block">{items[item].label} bottles</span>
                <input
                  type="number" min="0" step="1" value={values[item] ?? ""} placeholder="0"
                  onChange={event => {
                    operationId.current = null;
                    setError("");
                    setNotice("");
                    setValues({ ...values, [item]: event.target.value });
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
                />
              </label>
            );
          })}
        </fieldset>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div aria-live="polite" className="text-sm text-slate-600">
            {valid && needed > 0 ? (
              <div className="space-y-1 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2.5 text-indigo-950">
                <p><strong>{formatQuantity(needed, "mL")}</strong> of unpackaged stock will be used.</p>
                <p className="text-indigo-800">{counts.filter(([, count]) => count > 0).map(([item, count]) => (
                  `${numberFormat.format(count)} × ${bottleSizes[item] === 1000 ? "1 L" : `${bottleSizes[item]} mL`}`
                )).join(", ")} will be added to packaged stock.</p>
                {needed > available && <p className="font-semibold text-rose-700">Only {formatQuantity(available, "mL")} available.</p>}
              </div>
            ) : <p className="text-slate-500">Enter the number of filled bottles to preview the stock changes.</p>}
          </div>
          <button type="submit" disabled={busy || refreshing || !canPost}
            className="cursor-pointer rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">
            {busy ? "Posting…" : "Post packing run"}
          </button>
        </div>
        {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-sm text-rose-700">{error}</p>}
        {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-sm font-medium text-emerald-700">{notice}</p>}
      </div>
    </form>
  );
}

function MovementRow({ movement, pipelineItems }: { movement: StockMovement; pipelineItems: StockItem[] }) {
  const { source, details } = movement;
  const badgeStyle = movementBadgeStyles[movement.type] ?? "bg-slate-100 text-slate-700 border-slate-200";
  return (
    <tr className="align-top transition-colors hover:bg-slate-50/80">
      <td className="whitespace-nowrap px-5 py-3.5 text-slate-600">
        {movement.type === "production" ? formatDateOnly(movement.postedAt) : formatDate(movement.postedAt)}
        {(details.productionDate || details.producedAt) && <span className="block text-xs text-slate-500">Produced {formatProductionDay(movement)}</span>}
      </td>
      <td className="px-5 py-3.5">
        <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badgeStyle}`}>
          {movementLabels[movement.type] ?? movement.type}
        </span>
        <div className="mt-1 space-y-0.5">
          {source?.orderId && <Link to={`/admin/orders/${source.orderId}`} className="block text-xs font-medium text-blue-700 hover:underline">
            View order
          </Link>}
          {details.oilGrams !== undefined && <span className="block text-xs text-slate-600">
            {formatQuantity(details.oilGrams, "g")} oil produced
          </span>}
          {details.cakeGrams !== undefined && movement.type !== "oilCakeSale" && <span className="block text-xs text-slate-600">
            {formatQuantity(details.cakeGrams, "g")} oil cake produced
          </span>}
          {movement.type === "oilCakeSale" && (
            <>
              {details.saleDate && (
                <span className="block text-xs text-slate-600">Sale date: {details.saleDate}</span>
              )}
              {details.pricePerKg !== undefined && details.totalPrice !== undefined && (
                <span className="block text-xs font-medium text-orange-800">
                  ₹{currencyFormat.format(details.pricePerKg)}/kg · Total ₹{currencyFormat.format(details.totalPrice)}
                </span>
              )}
              {(details.buyerName || details.notes) && (
                <span className="block text-xs text-slate-600">
                  {details.buyerName
                    ? `Buyer: ${details.buyerName}${details.buyerPhone ? ` (${details.buyerPhone})` : ""}`
                    : details.notes}
                </span>
              )}
              <span className="block text-xs text-slate-600">Payment: {details.paymentStatus || "Not recorded"}</span>
            </>
          )}
          {details.reason && <span className="block text-xs text-slate-600">{details.reason}</span>}
        </div>
      </td>
      <td className="px-5 py-3.5">
        <ul className="space-y-1">
          {movement.changes.filter(({ item }) => pipelineItems.includes(item as StockItem)).map(({ item, unit, delta }) => (
            <li key={item} className="whitespace-nowrap text-slate-700">
              <span className={`inline-block rounded-md px-1.5 py-0.5 text-xs font-semibold ${delta > 0 ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}>
                {delta > 0 ? "+" : ""}{formatQuantity(delta, unit)}
              </span>{" "}{items[item as StockItem].label}
            </li>
          ))}
        </ul>
      </td>
    </tr>
  );
}

export default function StockManagement() {
  const [params] = useSearchParams();
  const rawPipeline = params.get("pipeline");
  const selected: "ghee" | "mustard-oil" | "oil-cake" =
    rawPipeline === "mustard-oil"
      ? "mustard-oil"
      : rawPipeline === "oil-cake"
        ? "oil-cake"
        : "ghee";
  const pipeline = selected === "oil-cake" ? null : pipelines[selected];
  const [balances, setBalances] = useState<StockBalance[] | null>(null);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [pageSize, setPageSize] = useState<number>(10);
  const [refresh, setRefresh] = useState(0);
  const [productionDate, setProductionDate] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const dateFilter = selected === "mustard-oil" ? productionDate || undefined : undefined;
  const startFilter = dateFilter ? undefined : startDate || undefined;
  const endFilter = dateFilter ? undefined : endDate || undefined;
  const scopeKey = [selected, dateFilter ?? "", startFilter ?? "", endFilter ?? "", pageSize, refresh].join("::");
  const [pagination, setPagination] = useState<{ scope: string; index: number; cursors: (string | undefined)[] }>({
    scope: scopeKey,
    index: 0,
    cursors: [undefined],
  });
  const pageIndex = pagination.scope === scopeKey ? pagination.index : 0;
  const currentAfter = pagination.scope === scopeKey ? pagination.cursors[pageIndex] : undefined;
  const [loading, setLoading] = useState(true);
  const [loadingPage, setLoadingPage] = useState(false);
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    const isInitialLoad = balances === null;
    if (isInitialLoad) setLoading(true);
    setLoadingPage(true);
    setError("");
    setHistoryError("");

    if (selected === "oil-cake") {
      getStockBalances(controller.signal)
        .then(nextBalances => {
          if (controller.signal.aborted) return;
          setBalances(nextBalances);
        })
        .catch(err => {
          if (!controller.signal.aborted) setError(stockError(err, "Unable to load warehouse stock."));
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
            setLoadingPage(false);
          }
        });
      return () => controller.abort();
    }

    const movementRequest = getStockMovements(controller.signal, {
      after: currentAfter,
      productionDate: dateFilter,
      startDate: startFilter,
      endDate: endFilter,
      limit: pageSize,
      pipeline: selected,
    });

    if (isInitialLoad || pageIndex === 0) {
      Promise.all([getStockBalances(controller.signal), movementRequest])
        .then(([nextBalances, history]) => {
          if (controller.signal.aborted) return;
          setBalances(nextBalances);
          setMovements(history.movements);
          setCursor(history.nextCursor);
        })
        .catch(err => {
          if (!controller.signal.aborted) setError(stockError(err, "Unable to load warehouse stock."));
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
            setLoadingPage(false);
          }
        });
    } else {
      movementRequest
        .then(history => {
          if (controller.signal.aborted) return;
          setMovements(history.movements);
          setCursor(history.nextCursor);
        })
        .catch(err => {
          if (!controller.signal.aborted) setHistoryError(stockError(err, "Unable to load stock movements page."));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoadingPage(false);
        });
    }
    return () => controller.abort();
  }, [scopeKey, pageIndex, currentAfter]);

  function goNextPage() {
    if (!cursor || loading || loadingPage) return;
    const baseCursors = pagination.scope === scopeKey ? pagination.cursors.slice(0, pageIndex + 1) : [undefined];
    setPagination({
      scope: scopeKey,
      index: pageIndex + 1,
      cursors: [...baseCursors, cursor],
    });
  }

  function goPrevPage() {
    if (pageIndex <= 0 || loading || loadingPage) return;
    const baseCursors = pagination.scope === scopeKey ? pagination.cursors : [undefined];
    setPagination({
      scope: scopeKey,
      index: Math.max(0, pageIndex - 1),
      cursors: baseCursors,
    });
  }

  const isOrderMovement = (movement: StockMovement) =>
    movement.type === "sale" || movement.type === "saleReversal";
  const visibleMovements = pipeline
    ? movements.filter(
        movement =>
          movement.type !== "receipt" &&
          !isOrderMovement(movement) &&
          movement.changes.some(change => pipeline.items.includes(change.item as StockItem)),
      )
    : [];
  const latestProductionLot = visibleMovements
    .filter(movement => movement.type === "production" && movement.details.seedGrams !== undefined)
    .reduce<StockMovement | null>((latest, movement) => {
      if (!latest) return movement;
      const movementDay = productionDay(movement);
      const latestDay = productionDay(latest);
      return movementDay > latestDay || (movementDay === latestDay && timestampMs(movement.postedAt) > timestampMs(latest.postedAt)) ? movement : latest;
    }, null);
  const latestLotOilMillilitres = latestProductionLot
    ? (latestProductionLot.details.conversion?.millilitres
      ?? latestProductionLot.changes.find(change => change.item === "mustardOilBulk")?.delta
      ?? 0)
    : 0;
  const latestLotDensity = latestProductionLot?.details.conversion?.method === "factor"
    ? Math.round(1_000_000 / latestProductionLot.details.conversion.millilitresPerKg)
    : undefined;
  const balanceByItem = new Map(balances?.map(balance => [balance.item, balance]));
  const quantities = new Map(balances?.map(balance => [balance.item, balance.quantity]));
  const refreshData = () => {
    request.current?.abort();
    setLoading(true);
    setRefresh(value => value + 1);
  };

  const gheeBulkQty = quantities.get("gheeBulk") ?? 0;
  const gheeDensity = balanceByItem.get("gheeBulk")?.gramsPerLitre;
  const gheeBulkGrams = gheeDensity !== undefined ? (gheeBulkQty * gheeDensity) / 1000 : null;
  const mustardSeedQty = quantities.get("mustardSeed") ?? 0;
  const oilBulkQty = quantities.get("mustardOilBulk") ?? 0;
  const oilDensity = balanceByItem.get("mustardOilBulk")?.gramsPerLitre;
  const oilBulkGrams = oilDensity !== undefined ? (oilBulkQty * oilDensity) / 1000 : null;
  const oilCakeQty = quantities.get("mustardOilCake") ?? 0;
  const oilBottlesQty = quantities.get("mustardOil1L") ?? 0;
  const isGhee = selected === "ghee";

  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-8">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-blue-700 p-5 text-white shadow-md sm:px-6">
        <div className="flex items-center gap-3.5">
          <span className="rounded-xl bg-white/15 p-2.5 text-white ring-1 ring-white/25 backdrop-blur-xs">
            <Archive size={22} />
          </span>
          <div>
            <h1 className="text-xl font-bold tracking-tight sm:text-2xl">Stock Management</h1>
            <p className="text-xs text-blue-100 sm:text-sm">Track bulk receipts, packing runs, and packaged inventory</p>
          </div>
        </div>
        <button type="button" disabled={loading} onClick={refreshData}
          className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-white/15 px-3.5 py-2 text-sm font-medium text-white ring-1 ring-white/30 backdrop-blur-xs transition-colors hover:bg-white/25 disabled:cursor-not-allowed disabled:opacity-50">
          <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </header>

      <nav aria-label="Stock pipelines" className="flex w-fit gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xs">
        {Object.entries(pipelines).map(([id, option]) => {
          const active = id === selected;
          const activeClass = id === "ghee"
            ? "bg-amber-600 text-white shadow-sm"
            : "bg-emerald-600 text-white shadow-sm";
          const inactiveClass = id === "ghee"
            ? "text-slate-600 hover:bg-amber-50 hover:text-amber-800"
            : "text-slate-600 hover:bg-emerald-50 hover:text-emerald-800";
          return (
            <Link key={id} to={`?pipeline=${id}`} aria-current={active ? "page" : undefined}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-all ${active ? activeClass : inactiveClass}`}>
              {id === "ghee" ? <Droplets size={15} /> : <Sprout size={15} />}
              {option.name}
            </Link>
          );
        })}
        <Link
          to="?pipeline=oil-cake"
          aria-current={selected === "oil-cake" ? "page" : undefined}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-all ${
            selected === "oil-cake"
              ? "bg-orange-600 text-white shadow-sm"
              : "text-slate-600 hover:bg-orange-50 hover:text-orange-800"
          }`}
        >
          <ShoppingBag size={15} />
          Oil Cake
        </Link>
      </nav>

      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{error}</p>}
      {loading && !balances && <p role="status" className="text-sm text-slate-600">Loading warehouse stock…</p>}
      {balances && (
        <>
          {isGhee ? (
            <div aria-label="Ghee warehouse balances" className="space-y-4">
              <section aria-labelledby="ghee-flow-heading" className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 id="ghee-flow-heading" className="text-sm font-bold uppercase tracking-wider text-amber-950">
                      Ghee Stock Balances
                    </h2>
                    <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                      Live Balances
                    </span>
                  </div>
                  <span className="text-xs font-medium text-slate-500">
                    Current warehouse inventory by stock item
                  </span>
                </div>

                <div>
                  <div className="mb-2 flex items-center gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-amber-900">Unpackaged Ghee</h3>
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">Bulk Stock</span>
                  </div>
                  <dl className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_2.25rem_minmax(0,1fr)] sm:items-center sm:gap-x-0">
                    <div className="flex h-full items-start justify-between gap-3 rounded-2xl border border-orange-200 border-l-4 border-l-orange-500 bg-orange-50/50 p-4 shadow-xs">
                      <div>
                        <dt className="flex flex-wrap items-center gap-2 text-sm font-semibold text-orange-950">
                          Unpackaged ghee
                          <span className="rounded-md bg-orange-100 px-2 py-0.5 text-xs font-bold text-orange-800">Kilograms (kg)</span>
                        </dt>
                        <dd className="mt-2 text-3xl font-bold tabular-nums text-slate-900">
                          {gheeBulkGrams !== null ? `≈ ${formatQuantity(gheeBulkGrams, "g")}` : "—"}
                        </dd>
                        <p className="mt-1 text-xs font-medium text-orange-700/90">
                          {gheeDensity !== undefined
                            ? `Equivalent weight @ ${numberFormat.format(gheeDensity)} g/L`
                            : "Density factor unavailable"}
                        </p>
                      </div>
                      <span className="rounded-xl bg-orange-100 p-2.5 text-orange-700">
                        <Scale size={20} />
                      </span>
                    </div>

                    <div aria-hidden="true" className="flex items-center justify-center gap-1.5 text-xs font-semibold text-amber-700 sm:hidden">
                      <ArrowDown size={15} /> Equivalent bulk volume in litres
                    </div>

                    <div aria-hidden="true" className="hidden items-center justify-center sm:flex">
                      <span
                        title="Equivalent volume of the same unpackaged ghee stock"
                        className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-slate-200 bg-slate-50 text-xs font-bold text-slate-500"
                      >
                        =
                      </span>
                    </div>

                    <div className="flex h-full items-start justify-between gap-3 rounded-2xl border border-amber-200 border-l-4 border-l-amber-500 bg-amber-50/50 p-4 shadow-xs">
                      <div>
                        <dt className="flex flex-wrap items-center gap-2 text-sm font-semibold text-amber-900">
                          Unpackaged ghee
                          <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">Litres (L)</span>
                        </dt>
                        <dd className="mt-2 text-3xl font-bold tabular-nums text-slate-900">
                          {formatQuantity(gheeBulkQty, "mL")}
                        </dd>
                        <p className="mt-1 text-xs font-medium text-amber-700/90">Volume in bulk containers</p>
                      </div>
                      <span className="rounded-xl bg-amber-100 p-2.5 text-amber-700">
                        <Droplets size={20} />
                      </span>
                    </div>
                  </dl>

                </div>

                <div>
                  <div className="mb-2 flex items-center gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-950">Packed Ghee</h3>
                    <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-800">Retail Bottles</span>
                  </div>
                  <dl aria-label="Packed Ghee" className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    {pipelines.ghee.packages.map(item => {
                      const theme = bottleCardThemes[item];
                      const qty = quantities.get(item) ?? 0;
                      const sizeLabel = `${bottleSizes[item]} mL`;
                      return (
                        <div key={item} className={`flex items-start justify-between gap-3 rounded-2xl border p-4 shadow-xs ${theme.card}`}>
                          <div>
                            <dt className="flex items-baseline gap-1.5">
                              <span className={`text-lg font-medium tracking-tight ${theme.titleText}`}>
                                {sizeLabel}
                              </span>
                              <span className="text-xs font-medium text-slate-500">Ghee</span>
                            </dt>
                            <dd className="mt-1.5 text-2xl font-semibold tabular-nums text-slate-900">
                              {formatQuantity(qty, items[item].unit)}
                            </dd>
                            <p className="mt-1 text-xs font-medium text-slate-500">
                              {qty > 0 ? `${formatQuantity(qty * bottleSizes[item], "mL")} net packed` : "Ready to pack from bulk"}
                            </p>
                          </div>
                          <span className={`rounded-xl p-2 ${theme.iconBg}`}>
                            <PackageCheck size={18} />
                          </span>
                        </div>
                      );
                    })}
                  </dl>
                </div>
              </section>
            </div>
          ) : selected === "mustard-oil" ? (
            <div aria-label={`${pipeline?.name ?? "Mustard Oil"} warehouse balances`} className="space-y-4">
              <section aria-labelledby="oil-balances-heading" className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 id="oil-balances-heading" className="text-sm font-bold uppercase tracking-wider text-emerald-950">
                      Mustard Oil Stock Balances
                    </h2>
                    <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                      Live Balances
                    </span>
                  </div>
                  <span className="text-xs font-medium text-slate-500">
                    Current warehouse inventory by stock item
                  </span>
                </div>

                <div>
                  <div className="mb-2 flex items-center gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">Raw Seed &amp; By-Product</h3>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">Independent Stocks</span>
                  </div>
                  <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="flex h-full items-start justify-between gap-3 rounded-2xl border border-amber-200 border-l-4 border-l-amber-500 bg-amber-50/50 p-4 shadow-xs">
                      <div className="min-w-0">
                        <dt className="flex flex-wrap items-center gap-2 text-sm font-semibold text-amber-950">
                          <span>{items.mustardSeed.label}</span>
                          <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">Kilograms (kg)</span>
                        </dt>
                        <dd className="mt-2 text-3xl font-bold tabular-nums text-slate-900">
                          {formatQuantity(mustardSeedQty, "g")}
                        </dd>
                        <p className="mt-1 text-xs font-medium text-amber-700/90">Available raw seed stock</p>
                      </div>
                      <span className="shrink-0 rounded-xl bg-amber-100 p-2.5 text-amber-700">
                        <Sprout size={20} />
                      </span>
                    </div>

                    <div className="flex h-full items-start justify-between gap-3 rounded-2xl border border-orange-200 border-l-4 border-l-orange-500 bg-orange-50/50 p-4 shadow-xs">
                      <div className="min-w-0">
                        <dt className="flex flex-wrap items-center gap-2 text-sm font-semibold text-orange-950">
                          <span>{items.mustardOilCake.label}</span>
                          <span className="rounded-md bg-orange-100 px-2 py-0.5 text-xs font-bold text-orange-800">Kilograms (kg)</span>
                        </dt>
                        <dd className="mt-2 text-3xl font-bold tabular-nums text-slate-900">
                          {formatQuantity(oilCakeQty, "g")}
                        </dd>
                        <p className="mt-1 text-xs font-medium text-orange-700/90">Milling by-product in warehouse</p>
                      </div>
                      <span className="shrink-0 rounded-xl bg-orange-100 p-2.5 text-orange-700">
                        <Boxes size={20} />
                      </span>
                    </div>
                  </dl>
                </div>

                <div>
                  <div className="mb-2 flex items-center gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-900">Mustard Oil Inventory</h3>
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">Bulk &amp; Packed</span>
                  </div>
                  <dl className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_2.25rem_minmax(0,1fr)_1rem_minmax(0,1fr)] lg:items-center lg:gap-x-0">
                    <div className="flex h-full items-start justify-between gap-3 rounded-2xl border border-emerald-200 border-l-4 border-l-emerald-500 bg-emerald-50/50 p-4 shadow-xs">
                      <div className="min-w-0">
                        <dt className="flex flex-wrap items-center gap-2 text-sm font-semibold text-emerald-950">
                          <span>Unpackaged oil</span>
                          <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">Kilograms (kg)</span>
                        </dt>
                        <dd className="mt-2 text-3xl font-bold tabular-nums text-slate-900">
                          {oilBulkGrams !== null ? `≈ ${formatQuantity(oilBulkGrams, "g")}` : "—"}
                        </dd>
                        <p className="mt-1 text-xs font-medium text-emerald-700/90">
                          {oilDensity !== undefined
                            ? `Equivalent weight @ ${numberFormat.format(oilDensity)} g/L`
                            : "Density unavailable"}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-xl bg-emerald-100 p-2.5 text-emerald-700">
                        <Scale size={20} />
                      </span>
                    </div>

                    <div aria-hidden="true" className="flex items-center justify-center gap-1.5 text-xs font-semibold text-teal-700 lg:hidden">
                      <ArrowDown size={15} /> Equivalent bulk volume in litres
                    </div>
                    <div aria-hidden="true" className="hidden items-center justify-center lg:flex">
                      <span
                        title="Equivalent volume of the same unpackaged oil stock"
                        className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-slate-200 bg-slate-50 text-xs font-bold text-slate-500"
                      >
                        =
                      </span>
                    </div>

                    <div className="flex h-full items-start justify-between gap-3 rounded-2xl border border-teal-200 border-l-4 border-l-teal-500 bg-teal-50/50 p-4 shadow-xs">
                      <div className="min-w-0">
                        <dt className="flex flex-wrap items-center gap-2 text-sm font-semibold text-teal-950">
                          <span>Unpackaged oil</span>
                          <span className="rounded-md bg-teal-100 px-2 py-0.5 text-xs font-bold text-teal-800">Litres (L)</span>
                        </dt>
                        <dd className="mt-2 text-3xl font-bold tabular-nums text-slate-900">
                          {formatQuantity(oilBulkQty, "mL")}
                        </dd>
                        <p className="mt-1 text-xs font-medium text-teal-700/90">Volume in bulk containers</p>
                      </div>
                      <span className="shrink-0 rounded-xl bg-teal-100 p-2.5 text-teal-700">
                        <Droplets size={20} />
                      </span>
                    </div>

                    <div aria-hidden="true" className="hidden lg:block" />

                    <div className="flex h-full items-start justify-between gap-3 rounded-2xl border border-sky-200 border-t-4 border-t-sky-500 bg-sky-50/40 p-4 shadow-xs">
                      <div className="min-w-0">
                        <dt className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-800">
                          <span>Mustard oil</span>
                          <span className="rounded-md bg-sky-100 px-2 py-0.5 text-xs font-bold text-sky-800">1 L bottles</span>
                        </dt>
                        <dd className="mt-2 text-3xl font-bold tabular-nums text-slate-900">
                          {formatQuantity(oilBottlesQty, "bottles")}
                        </dd>
                        <p className="mt-1 text-xs font-medium text-sky-700/90">Packed retail stock</p>
                      </div>
                      <span className="shrink-0 rounded-xl bg-sky-100 p-2.5 text-sky-700">
                        <PackageCheck size={20} />
                      </span>
                    </div>
                  </dl>
                </div>

                <p className="flex items-center gap-2 rounded-xl border border-teal-200 bg-teal-50/70 px-3.5 py-2 text-sm font-medium text-teal-900">
                  <Info size={16} className="shrink-0 text-teal-600" />
                  The 1 L, 2 L and 3 L variants share the same stock of filled 1 L bottles.
                </p>
              </section>
            </div>
          ) : null}

          <div className="flex flex-wrap items-start gap-3">
            <div hidden={selected !== "mustard-oil"} className="has-[form]:w-full">
              <OilProductionForm seedAvailable={quantities.get("mustardSeed") ?? 0}
                gramsPerLitre={balanceByItem.get("mustardOilBulk")?.gramsPerLitre ?? NaN}
                refreshing={loading} onPosted={refreshData} />
            </div>
            {Object.entries(pipelines).map(([id, option]) => (
              <div key={id} hidden={id !== selected} className="has-[form]:w-full">
                <PackingForm pipeline={option} available={quantities.get(option.bulk) ?? 0} refreshing={loading} onPosted={refreshData} />
              </div>
            ))}
            <div hidden={selected !== "oil-cake"} className="has-[form]:w-full">
              <OilCakeSaleForm cakeAvailable={oilCakeQty} refreshing={loading} onPosted={refreshData} />
            </div>
          </div>

          {selected === "mustard-oil" && (
            <section
              aria-labelledby="lot-production-flow-heading"
              className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-lg bg-emerald-100 p-1.5 text-emerald-700">
                    <Factory size={16} />
                  </span>
                  <h2 id="lot-production-flow-heading" className="text-sm font-bold uppercase tracking-wider text-emerald-950">
                    Production Lot Flow
                  </h2>
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                    Latest Lot
                  </span>
                  {latestProductionLot && (latestProductionLot.details.productionDate || latestProductionLot.details.producedAt) && (
                    <span className="text-xs font-medium text-slate-500">
                      Produced {formatProductionDay(latestProductionLot)}
                    </span>
                  )}
                </div>
                <span className="text-xs font-medium text-slate-500">
                  Seed → Oil &amp; Cake (kg) → Oil (L)
                </span>
              </div>

              {latestProductionLot ? (
                <ProductionLotFlow
                  seedGrams={latestProductionLot.details.seedGrams ?? 0}
                  oilGrams={latestProductionLot.details.oilGrams ?? 0}
                  oilMillilitres={latestLotOilMillilitres}
                  cakeGrams={latestProductionLot.details.cakeGrams ?? 0}
                  gramsPerLitre={latestLotDensity}
                />
              ) : (
                <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-3 text-sm text-slate-600">
                  {dateFilter
                    ? "No production lots on this date."
                    : "No production lots in the movements loaded so far. Record a production lot or filter by production date to view its milling flow."}
                </p>
              )}
            </section>
          )}

          {selected === "oil-cake" && (
            <OilCakeSalesList
              refreshKey={refresh}
              cakeAvailable={oilCakeQty}
              onUpdated={refreshData}
            />
          )}

          {pipeline && (
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-blue-50/50 px-5 py-4">
              <h2 className="flex items-center gap-2.5 font-semibold text-slate-900">
                <span className="rounded-lg bg-blue-100 p-1.5 text-blue-700">
                  <History size={18} />
                </span>
                Movement history
              </h2>
              <div className="flex flex-wrap items-center gap-2.5">
                {(() => {
                  const today = istTodayString();
                  const presets = [
                    { label: "Today", start: today, end: today },
                    { label: "Last week", start: shiftIsoDate(today, { days: -6 }), end: today },
                    { label: "Last month", start: shiftIsoDate(today, { months: -1 }), end: today },
                  ];
                  return (
                    <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5">
                      {presets.map(preset => {
                        const active = !productionDate && startDate === preset.start && endDate === preset.end;
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => {
                              setProductionDate("");
                              setStartDate(preset.start);
                              setEndDate(preset.end);
                            }}
                            className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                              active
                                ? "bg-blue-600 text-white"
                                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  );
                })()}
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
                  <span>From</span>
                  <input
                    type="date"
                    value={startDate}
                    max={endDate || undefined}
                    onChange={event => {
                      setProductionDate("");
                      setStartDate(event.target.value);
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                  />
                </label>
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
                  <span>To</span>
                  <input
                    type="date"
                    value={endDate}
                    min={startDate || undefined}
                    onChange={event => {
                      setProductionDate("");
                      setEndDate(event.target.value);
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                  />
                </label>
                {selected === "mustard-oil" && (
                  <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
                    <span>Production date</span>
                    <input
                      type="date"
                      value={productionDate}
                      onChange={event => {
                        setStartDate("");
                        setEndDate("");
                        setProductionDate(event.target.value);
                      }}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                    />
                  </label>
                )}
                {(startDate || endDate || productionDate) && (
                  <button
                    type="button"
                    onClick={() => {
                      setStartDate("");
                      setEndDate("");
                      setProductionDate("");
                    }}
                    className="cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                  >
                    Clear dates
                  </button>
                )}
                <span className="rounded-full bg-white px-2.5 py-1 text-xs font-medium text-slate-600 ring-1 ring-slate-200">
                  Times in IST
                </span>
              </div>
            </header>
            {loading || loadingPage ? (
              <p role="status" className="px-5 py-4 text-sm text-slate-600">Loading movements…</p>
            ) : visibleMovements.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wide text-slate-600">
                    <tr>
                      <th scope="col" className="px-5 py-3">Posted</th>
                      <th scope="col" className="px-5 py-3">Movement</th>
                      <th scope="col" className="px-5 py-3">Stock changes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleMovements.map(movement => (
                      <MovementRow
                        key={movement.id}
                        movement={movement}
                        pipelineItems={pipeline.items}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="px-5 py-4 text-sm text-slate-600">
                {dateFilter
                  ? "No production lots on this date."
                  : (startFilter || endFilter)
                    ? "No stock movements in the selected date range."
                    : pageIndex > 0
                      ? "No more movements on this page."
                      : "No stock movements yet."}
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
                    disabled={loading || loadingPage}
                    className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900"
                  >
                    {[10, 20, 50].map(size => (
                      <option key={size} value={size}>{size}</option>
                    ))}
                  </select>
                </label>
                {historyError && <span role="alert" className="text-rose-700">{historyError}</span>}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={goPrevPage}
                  disabled={pageIndex === 0 || loading || loadingPage}
                  className={outlineButton}
                >
                  Previous
                </button>
                <button
                  type="button"
                  onClick={goNextPage}
                  disabled={!cursor || loading || loadingPage}
                  className={outlineButton}
                >
                  Next
                </button>
              </div>
            </footer>
          </section>
          )}
        </>
      )}
    </div>
  );
}
