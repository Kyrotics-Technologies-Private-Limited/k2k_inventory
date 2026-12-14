import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  Archive,
  ArrowDown,
  ArrowRight,
  Boxes,
  Droplets,
  History,
  Info,
  Package,
  PackageCheck,
  RefreshCw,
  Scale,
  Sprout,
  X,
} from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import OilProductionForm from "../../components/admin/stock/OilProductionForm";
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
  steps: string[];
}

const pipelines: Record<"ghee" | "mustard-oil", Pipeline> = {
  ghee: {
    name: "Ghee",
    items: ["gheeBulk", "ghee100", "ghee250", "ghee500"],
    packages: ["ghee100", "ghee250", "ghee500"],
    bulk: "gheeBulk",
    steps: ["Vendor receipt in kg", "Unpackaged stock in litres", "Filled bottles by size", "Sales"],
  },
  "mustard-oil": {
    name: "Mustard Oil",
    items: ["mustardSeed", "mustardOilBulk", "mustardOil1L", "mustardOilCake"],
    packages: ["mustardOil1L"],
    bulk: "mustardOilBulk",
    steps: ["Mustard seed receipt", "Production lot", "Unpackaged stock in litres", "Filled 1 L bottles", "Sales"],
  },
};

const movementLabels: Record<string, string> = {
  receipt: "Vendor receipt", production: "Production lot", packing: "Packing run",
  adjustment: "Adjustment", reversal: "Reversal", sale: "Sale",
  saleReversal: "Sale reversal", opening: "Opening count",
};

const movementBadgeStyles: Record<string, string> = {
  receipt: "bg-emerald-100 text-emerald-800 border-emerald-200",
  production: "bg-amber-100 text-amber-800 border-amber-200",
  packing: "bg-indigo-100 text-indigo-800 border-indigo-200",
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
const dateFormat = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
});
const outlineButton = "inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-xs transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";

function formatQuantity(quantity: number, unit: StockUnit) {
  if (unit === "bottles") return `${numberFormat.format(quantity)} ${Math.abs(quantity) === 1 ? "bottle" : "bottles"}`;
  return `${numberFormat.format(quantity / 1000)} ${unit === "g" ? "kg" : "L"}`;
}

function formatDate(timestamp: StockMovement["postedAt"]) {
  const date = typeof timestamp === "string"
    ? new Date(timestamp)
    : new Date(1000 * ("_seconds" in timestamp ? timestamp._seconds : timestamp.seconds));
  return Number.isNaN(date.getTime()) ? "Unavailable" : dateFormat.format(date);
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
        {formatDate(movement.postedAt)}
        {details.producedAt && <span className="block text-xs text-slate-500">Produced {formatDate(details.producedAt)}</span>}
      </td>
      <td className="px-5 py-3.5">
        <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badgeStyle}`}>
          {movementLabels[movement.type] ?? movement.type}
        </span>
        <div className="mt-1 space-y-0.5">
          {source?.lotId && <span className="block text-xs text-slate-600">Lot {source.lotId}</span>}
          {source?.orderId && <Link to={`/admin/orders/${source.orderId}`} className="block text-xs font-medium text-blue-700 hover:underline">
            View order
          </Link>}
          {details.receivedKg !== undefined && <span className="block text-xs text-slate-600">{numberFormat.format(details.receivedKg)} kg received</span>}
          {movement.type === "receipt" && details.conversion && <span className="block text-xs text-slate-600">
            {formatQuantity(details.conversion.millilitres, "mL")} {details.conversion.method === "measured" ? "measured" : "converted"}
          </span>}
          {details.oilGrams !== undefined && <span className="block text-xs text-slate-600">
            {formatQuantity(details.oilGrams, "g")} oil produced
          </span>}
          {details.cakeGrams !== undefined && <span className="block text-xs text-slate-600">
            {formatQuantity(details.cakeGrams, "g")} oil cake produced
          </span>}
          {details.reason && <span className="block text-xs text-slate-600">{details.reason}</span>}
        </div>
      </td>
      <td className="px-5 py-3.5">
        <ul className="space-y-1">
          {movement.changes.filter(({ item }) => pipelineItems.includes(item)).map(({ item, unit, delta }) => (
            <li key={item} className="whitespace-nowrap text-slate-700">
              <span className={`inline-block rounded-md px-1.5 py-0.5 text-xs font-semibold ${delta > 0 ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}>
                {delta > 0 ? "+" : ""}{formatQuantity(delta, unit)}
              </span>{" "}{items[item].label}
            </li>
          ))}
        </ul>
      </td>
    </tr>
  );
}

export default function StockManagement() {
  const [params] = useSearchParams();
  const selected = params.get("pipeline") === "mustard-oil" ? "mustard-oil" : "ghee";
  const pipeline = pipelines[selected];
  const [balances, setBalances] = useState<StockBalance[] | null>(null);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [productionDate, setProductionDate] = useState("");
  const dateFilter = selected === "mustard-oil" ? productionDate || undefined : undefined;
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setLoadingMore(false);
    setError("");
    setHistoryError("");
    Promise.all([getStockBalances(controller.signal), getStockMovements(controller.signal, undefined, dateFilter)])
      .then(([nextBalances, history]) => {
        if (controller.signal.aborted) return;
        setBalances(nextBalances);
        setMovements(history.movements);
        setCursor(history.nextCursor);
      })
      .catch(error => {
        if (!controller.signal.aborted) setError(stockError(error, "Unable to load warehouse stock."));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [refresh, dateFilter]);

  async function loadMore() {
    const controller = request.current;
    if (!cursor || !controller || loading || loadingMore) return;
    setLoadingMore(true);
    setHistoryError("");
    try {
      const history = await getStockMovements(controller.signal, cursor, dateFilter);
      if (controller.signal.aborted) return;
      setMovements(current => [...current, ...history.movements]);
      setCursor(history.nextCursor);
    } catch (error) {
      if (!controller.signal.aborted) setHistoryError(stockError(error, "Unable to load older stock movements."));
    } finally {
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  }

  const visibleMovements = movements.filter(movement => movement.changes.some(change => pipeline.items.includes(change.item)));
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
      </nav>

      <section aria-label={`${pipeline.name} pipeline`}
        className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-5 py-4 shadow-xs ${
          isGhee
            ? "border-amber-200 bg-amber-50/70"
            : "border-emerald-200 bg-emerald-50/70"
        }`}>
        <ol className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-sm font-medium text-slate-700">
          {pipeline.steps.map((step, index) => (
            <li key={step} className="flex items-center gap-2.5">
              {index > 0 && <ArrowRight aria-hidden="true" size={15} className={isGhee ? "text-amber-400" : "text-emerald-400"} />}
              <span className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-xs font-bold ${
                isGhee ? "bg-amber-200/80 text-amber-900" : "bg-emerald-200/80 text-emerald-900"
              }`}>
                {index + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <Link to="/admin/procurements"
          className={`inline-flex items-center gap-1 rounded-lg bg-white px-3 py-1.5 text-sm font-semibold shadow-2xs ring-1 transition-colors ${
            isGhee
              ? "text-amber-700 ring-amber-200 hover:bg-amber-50"
              : "text-emerald-700 ring-emerald-200 hover:bg-emerald-50"
          }`}>
          View procurements <ArrowRight size={14} />
        </Link>
      </section>

      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{error}</p>}
      {loading && !balances && <p role="status" className="text-sm text-slate-600">Loading warehouse stock…</p>}
      {balances && (
        <>
          {isGhee ? (
            <div aria-label="Ghee warehouse balances" className="space-y-4">
              <section aria-labelledby="ghee-flow-heading" className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 id="ghee-flow-heading" className="text-sm font-bold uppercase tracking-wider text-amber-950">
                      Ghee Stock Flow
                    </h2>
                    <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                      Live Balances
                    </span>
                  </div>
                  <span className="text-xs font-medium text-slate-500">
                    Unpackaged (kg) → Unpackaged (L) → Packed Bottles
                  </span>
                </div>

                <div className="mt-4">
                  <div className="mb-2 flex items-center gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-amber-900">Unpackaged Ghee</h3>
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">Bulk Stock</span>
                  </div>
                  <dl className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_2.5rem_minmax(0,1fr)] sm:items-center sm:gap-x-0">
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
                      <ArrowDown size={15} /> Converts to litres
                    </div>

                    <div aria-hidden="true" className="hidden items-center sm:flex">
                      <span className="flex-1 border-t-2 border-slate-300" />
                      <svg width="8" height="12" viewBox="0 0 8 12" className="shrink-0 text-amber-500">
                        <path d="M0 1 L7 6 L0 11 Z" fill="currentColor" />
                      </svg>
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

                  <div aria-hidden="true" className="my-2 flex items-center justify-center gap-1.5 text-xs font-semibold text-indigo-700 sm:hidden">
                    <ArrowDown size={15} /> Packs into retail bottles
                  </div>

                  <div aria-hidden="true" className="relative hidden h-20 sm:block">
                    <span className="absolute left-[76%] top-0 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-amber-500" />
                    <span className="absolute left-[76%] top-0 h-7 -translate-x-1/2 border-l-2 border-slate-300" />
                    <span className="absolute bottom-1.5 left-[16.1%] right-[16.1%] top-7 rounded-t-xl border-l-2 border-r-2 border-t-2 border-slate-300" />
                    <span className="absolute bottom-1.5 left-1/2 top-7 -translate-x-1/2 border-l-2 border-slate-300" />
                    <span className="absolute left-1/2 top-7 z-10 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-full border border-indigo-200 bg-indigo-50 px-3 py-0.5 text-[11px] font-bold uppercase tracking-wider text-indigo-800">
                      Packed Ghee · Retail Bottles
                    </span>
                    <svg width="12" height="8" viewBox="0 0 12 8" className="absolute bottom-0 left-[16.1%] -translate-x-1/2 text-sky-500">
                      <path d="M1 0 H11 L6 7 Z" fill="currentColor" />
                    </svg>
                    <svg width="12" height="8" viewBox="0 0 12 8" className="absolute bottom-0 left-1/2 -translate-x-1/2 text-indigo-500">
                      <path d="M1 0 H11 L6 7 Z" fill="currentColor" />
                    </svg>
                    <svg width="12" height="8" viewBox="0 0 12 8" className="absolute bottom-0 left-[83.9%] -translate-x-1/2 text-emerald-500">
                      <path d="M1 0 H11 L6 7 Z" fill="currentColor" />
                    </svg>
                  </div>

                  <div className="mb-2 flex items-center gap-2 sm:hidden">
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
          ) : (
            <div aria-label={`${pipeline.name} warehouse balances`} className="space-y-4">
              <section aria-labelledby="oil-flow-heading" className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 id="oil-flow-heading" className="text-sm font-bold uppercase tracking-wider text-emerald-950">
                      Mustard Oil Stock Flow
                    </h2>
                    <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                      Live Balances
                    </span>
                  </div>
                  <span className="text-xs font-medium text-slate-500">
                    Seed → Oil &amp; Cake (kg) → Oil (L) → 1 L Bottles
                  </span>
                </div>

                <dl className="flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)_2rem_minmax(0,1fr)_2rem_minmax(0,1fr)] lg:grid-rows-2 lg:items-stretch lg:gap-x-0 lg:gap-y-4">
                  {/* Box 1: Mustard seed (kg) */}
                  <div className="flex h-full items-start justify-between gap-2.5 rounded-2xl border border-amber-200 border-l-4 border-l-amber-500 bg-amber-50/50 p-4 shadow-xs lg:col-start-1 lg:row-start-1 lg:row-span-2 lg:self-center lg:h-auto lg:min-h-[124px]">
                    <div className="min-w-0">
                      <dt className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-amber-950">
                        <span>{items.mustardSeed.label}</span>
                        <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-800">kg</span>
                      </dt>
                      <dd className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
                        {formatQuantity(mustardSeedQty, "g")}
                      </dd>
                      <p className="mt-1 text-xs font-medium text-amber-700/90">Raw seed input</p>
                    </div>
                    <span className="shrink-0 rounded-xl bg-amber-100 p-2 text-amber-700">
                      <Sprout size={18} />
                    </span>
                  </div>

                  {/* Desktop fork top connector: Seed -> Oil (kg) */}
                  <div aria-hidden="true" className="relative hidden lg:col-start-2 lg:row-start-1 lg:block">
                    <span className="absolute -bottom-[8px] left-0 w-1/2 border-t-2 border-slate-300" />
                    <span className="absolute -bottom-[8px] left-1/2 right-1.5 top-1/2 rounded-tl-xl border-l-2 border-t-2 border-slate-300" />
                    <svg width="8" height="12" viewBox="0 0 8 12" className="absolute right-0 top-1/2 -translate-y-1/2 text-emerald-500">
                      <path d="M0 1 L7 6 L0 11 Z" fill="currentColor" />
                    </svg>
                  </div>

                  {/* Desktop fork bottom connector: Seed -> Oil cake (kg) */}
                  <div aria-hidden="true" className="relative hidden lg:col-start-2 lg:row-start-2 lg:block">
                    <span className="absolute -top-[8px] bottom-1/2 left-1/2 right-1.5 rounded-bl-xl border-b-2 border-l-2 border-slate-300" />
                    <svg width="8" height="12" viewBox="0 0 8 12" className="absolute bottom-1/2 right-0 translate-y-1/2 text-orange-500">
                      <path d="M0 1 L7 6 L0 11 Z" fill="currentColor" />
                    </svg>
                  </div>

                  {/* Mobile step indicator */}
                  <div aria-hidden="true" className="flex items-center justify-center gap-1.5 text-xs font-semibold text-emerald-700 lg:hidden">
                    <ArrowDown size={15} /> Produces oil &amp; oil cake
                  </div>

                  {/* Box 2: Mustard oil (kg) */}
                  <div className="flex h-full min-h-[124px] items-start justify-between gap-2.5 rounded-2xl border border-emerald-200 border-l-4 border-l-emerald-500 bg-emerald-50/50 p-4 shadow-xs lg:col-start-3 lg:row-start-1">
                    <div className="min-w-0">
                      <dt className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-emerald-950">
                        <span>Mustard oil</span>
                        <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[11px] font-bold text-emerald-800">kg</span>
                      </dt>
                      <dd className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
                        {oilBulkGrams !== null ? `≈ ${formatQuantity(oilBulkGrams, "g")}` : "—"}
                      </dd>
                      <p className="mt-1 text-xs font-medium text-emerald-700/90">
                        {oilDensity !== undefined ? `@ ${numberFormat.format(oilDensity)} g/L` : "Density unavailable"}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-xl bg-emerald-100 p-2 text-emerald-700">
                      <Scale size={18} />
                    </span>
                  </div>

                  {/* Mobile step indicator */}
                  <div aria-hidden="true" className="flex items-center justify-center gap-1.5 text-xs font-semibold text-teal-700 lg:hidden">
                    <ArrowDown size={15} /> Converts to litres
                  </div>

                  {/* Desktop connector: Oil (kg) -> Oil (L) */}
                  <div aria-hidden="true" className="hidden items-center lg:col-start-4 lg:row-start-1 lg:flex">
                    <span className="flex-1 border-t-2 border-slate-300" />
                    <svg width="8" height="12" viewBox="0 0 8 12" className="shrink-0 text-teal-500">
                      <path d="M0 1 L7 6 L0 11 Z" fill="currentColor" />
                    </svg>
                  </div>

                  {/* Box 4: Mustard oil (L) */}
                  <div className="flex h-full min-h-[124px] items-start justify-between gap-2.5 rounded-2xl border border-teal-200 border-l-4 border-l-teal-500 bg-teal-50/50 p-4 shadow-xs lg:col-start-5 lg:row-start-1">
                    <div className="min-w-0">
                      <dt className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-teal-950">
                        <span>Mustard oil</span>
                        <span className="rounded-md bg-teal-100 px-1.5 py-0.5 text-[11px] font-bold text-teal-800">Litres (L)</span>
                      </dt>
                      <dd className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
                        {formatQuantity(oilBulkQty, "mL")}
                      </dd>
                      <p className="mt-1 text-xs font-medium text-teal-700/90">Unpackaged bulk</p>
                    </div>
                    <span className="shrink-0 rounded-xl bg-teal-100 p-2 text-teal-700">
                      <Droplets size={18} />
                    </span>
                  </div>

                  {/* Mobile step indicator */}
                  <div aria-hidden="true" className="flex items-center justify-center gap-1.5 text-xs font-semibold text-sky-700 lg:hidden">
                    <ArrowDown size={15} /> Packs into 1 L bottles
                  </div>

                  {/* Desktop connector: Oil (L) -> 1 L bottles */}
                  <div aria-hidden="true" className="hidden items-center lg:col-start-6 lg:row-start-1 lg:flex">
                    <span className="flex-1 border-t-2 border-slate-300" />
                    <svg width="8" height="12" viewBox="0 0 8 12" className="shrink-0 text-sky-500">
                      <path d="M0 1 L7 6 L0 11 Z" fill="currentColor" />
                    </svg>
                  </div>

                  {/* Box 5: Mustard oil · 1 L (bottles) */}
                  <div className="flex h-full min-h-[124px] items-start justify-between gap-2.5 rounded-2xl border border-sky-200 border-t-4 border-t-sky-500 bg-sky-50/40 p-4 shadow-xs lg:col-start-7 lg:row-start-1">
                    <div className="min-w-0">
                      <dt className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-800">
                        <span>Mustard oil</span>
                        <span className="rounded-md bg-sky-100 px-1.5 py-0.5 text-[11px] font-bold text-sky-800">1 L bottles</span>
                      </dt>
                      <dd className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
                        {formatQuantity(oilBottlesQty, "bottles")}
                      </dd>
                      <p className="mt-1 text-xs font-medium text-sky-700/90">Packed retail stock</p>
                    </div>
                    <span className="shrink-0 rounded-xl bg-sky-100 p-2 text-sky-700">
                      <PackageCheck size={18} />
                    </span>
                  </div>

                  {/* Mobile divider for by-product */}
                  <div aria-hidden="true" className="flex items-center justify-center gap-1.5 pt-1 text-xs font-semibold text-orange-700 lg:hidden">
                    <ArrowDown size={15} /> By-product from mustard seed
                  </div>

                  {/* Box 3: Oil cake (kg) */}
                  <div className="flex h-full min-h-[124px] items-start justify-between gap-2.5 rounded-2xl border border-orange-200 border-l-4 border-l-orange-500 bg-orange-50/50 p-4 shadow-xs lg:col-start-3 lg:row-start-2">
                    <div className="min-w-0">
                      <dt className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-orange-950">
                        <span>{items.mustardOilCake.label}</span>
                        <span className="rounded-md bg-orange-100 px-1.5 py-0.5 text-[11px] font-bold text-orange-800">kg</span>
                      </dt>
                      <dd className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
                        {formatQuantity(oilCakeQty, "g")}
                      </dd>
                      <p className="mt-1 text-xs font-medium text-orange-700/90">Milling by-product</p>
                    </div>
                    <span className="shrink-0 rounded-xl bg-orange-100 p-2 text-orange-700">
                      <Boxes size={18} />
                    </span>
                  </div>
                </dl>

                <p className="flex items-center gap-2 rounded-xl border border-teal-200 bg-teal-50/70 px-3.5 py-2 text-sm font-medium text-teal-900">
                  <Info size={16} className="shrink-0 text-teal-600" />
                  The 1 L, 2 L and 3 L variants share the same stock of filled 1 L bottles.
                </p>
              </section>
            </div>
          )}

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
          </div>

          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-blue-50/50 px-5 py-4">
              <h2 className="flex items-center gap-2.5 font-semibold text-slate-900">
                <span className="rounded-lg bg-blue-100 p-1.5 text-blue-700">
                  <History size={18} />
                </span>
                Movement history
              </h2>
              <div className="flex flex-wrap items-center gap-3">
                {selected === "mustard-oil" && (
                  <label className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600">
                    <span>Production date</span>
                    <input type="date" value={productionDate} onChange={event => setProductionDate(event.target.value)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200" />
                  </label>
                )}
                <span className="rounded-full bg-white px-2.5 py-1 text-xs font-medium text-slate-600 ring-1 ring-slate-200">
                  Times in IST
                </span>
              </div>
            </header>
            {loading ? (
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
                    {visibleMovements.map(movement => <MovementRow key={movement.id} movement={movement} pipelineItems={pipeline.items} />)}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="px-5 py-4 text-sm text-slate-600">
                {dateFilter ? "No production lots on this date."
                  : cursor ? "No movements for this pipeline in the records loaded so far." : "No stock movements yet."}
              </p>
            )}
            {(cursor || historyError) && <footer className="space-y-2 border-t border-slate-100 bg-slate-50/50 px-5 py-3">
              {historyError && <p role="alert" className="text-sm text-rose-700">{historyError}</p>}
              {cursor && <button type="button" onClick={loadMore} disabled={loading || loadingMore} className={outlineButton}>
                {loadingMore ? "Loading…" : "Load older movements"}
              </button>}
            </footer>}
          </section>
        </>
      )}
    </div>
  );
}
