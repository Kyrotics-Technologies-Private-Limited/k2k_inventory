import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "react-toastify";
import {
  AlertCircle,
  ArrowLeft,
  Building2,
  Package,
  Plus,
  ShoppingBag,
  Trash2,
} from "lucide-react";
import api from "../../services/api/api";
import {
  distributorApiPath,
  distributorError,
  distributorPath,
} from "../../services/api/distributorApi";
import type { Distributor, DistributorSummary } from "../../services/api/distributorApi";
import { productApi } from "../../services/api/productApi";
import variantApi from "../../services/api/variantApi";
import { orderApi } from "../../services/api/orderApi";
import type { Product } from "../../types";
import type { Variant } from "../../types/variant";

interface LineDraft {
  key: string;
  productId: string;
  variantId: string;
  quantity: string;
  unitPrice: string;
}

const OFFLINE_PAYMENT_METHODS = [
  "Cash",
  "UPI",
  "Bank Transfer",
  "Cheque",
  "Credit",
  "Card",
  "Other",
] as const;

const OFFLINE_PAYMENT_STATUSES = ["Paid", "Pending", "Partial"] as const;

const inputClass =
  "w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-2xs transition placeholder:text-slate-400 hover:border-slate-400 focus:border-blue-600 focus:outline-none focus:ring-4 focus:ring-blue-600/10";

function formatInr(value: number) {
  return `₹${value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function makeLine(index: number): LineDraft {
  return {
    key: `line-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`,
    productId: "",
    variantId: "",
    quantity: "1",
    unitPrice: "",
  };
}

export default function CreateOfflineOrder() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const preselectedDistributorId = searchParams.get("distributorId") || "";

  const [distributors, setDistributors] = useState<DistributorSummary[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [variants, setVariants] = useState<Variant[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [distributorId, setDistributorId] = useState(preselectedDistributorId);
  const [selectedDistributor, setSelectedDistributor] = useState<Distributor | null>(null);
  const [lines, setLines] = useState<LineDraft[]>(() => [makeLine(0)]);
  const [shippingFee, setShippingFee] = useState("0");
  const [paymentMethod, setPaymentMethod] = useState<(typeof OFFLINE_PAYMENT_METHODS)[number]>("Bank Transfer");
  const [paymentStatus, setPaymentStatus] = useState<(typeof OFFLINE_PAYMENT_STATUSES)[number]>("Paid");
  const [transactionId, setTransactionId] = useState("");
  const [initialStatus, setInitialStatus] = useState<"Placed" | "Delivered">("Placed");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const requestIdRef = useRef("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    Promise.all([
      api.get<DistributorSummary[]>(distributorApiPath),
      productApi.getAllProducts(),
      variantApi.getVariants(),
    ])
      .then(([distRes, prods, vars]) => {
        if (!active) return;
        const activeDistributors = distRes.data.filter(d => !d.disabled);
        setDistributors(activeDistributors);
        setProducts(
          prods.filter(p => !["disabled", "draft"].includes(String(p.status || "active").toLowerCase())),
        );
        setVariants(vars);
        if (preselectedDistributorId && !activeDistributors.some(d => d.id === preselectedDistributorId)) {
          setDistributorId("");
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setLoadError(distributorError(err, "Failed to load distributors and inventory."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [preselectedDistributorId]);

  useEffect(() => {
    if (!distributorId) {
      setSelectedDistributor(null);
      return;
    }
    const controller = new AbortController();
    api
      .get<Distributor>(distributorPath(distributorId), { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setSelectedDistributor(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSelectedDistributor(null);
      });
    return () => controller.abort();
  }, [distributorId]);

  const variantsByProduct = useMemo(() => {
    const map = new Map<string, Variant[]>();
    for (const v of variants) {
      const list = map.get(v.productId) || [];
      list.push(v);
      map.set(v.productId, list);
    }
    return map;
  }, [variants]);

  const variantById = useMemo(() => {
    const map = new Map<string, Variant>();
    for (const v of variants) {
      map.set(v.id, v);
    }
    return map;
  }, [variants]);

  const requestedByVariant = useMemo(() => {
    const counts = new Map<string, number>();
    for (const line of lines) {
      if (!line.variantId) continue;
      const qty = Math.max(0, Number.parseInt(line.quantity, 10) || 0);
      counts.set(line.variantId, (counts.get(line.variantId) || 0) + qty);
    }
    return counts;
  }, [lines]);

  const { subtotal, parsedShipping, grandTotal, totalUnits } = useMemo(() => {
    let sub = 0;
    let units = 0;
    for (const line of lines) {
      const qty = Number.parseInt(line.quantity, 10);
      const price = Number.parseFloat(line.unitPrice);
      if (Number.isFinite(qty) && qty > 0) {
        units += qty;
        if (Number.isFinite(price) && price >= 0) {
          sub += qty * price;
        }
      }
    }
    const ship = Number.parseFloat(shippingFee);
    const validShip = Number.isFinite(ship) && ship >= 0 ? Math.round(ship * 100) / 100 : 0;
    const roundedSub = Math.round(sub * 100) / 100;
    return {
      subtotal: roundedSub,
      parsedShipping: validShip,
      grandTotal: Math.round((roundedSub + validShip) * 100) / 100,
      totalUnits: units,
    };
  }, [lines, shippingFee]);

  function updateLine(key: string, patch: Partial<LineDraft>) {
    setLines(prev => prev.map(line => (line.key === key ? { ...line, ...patch } : line)));
  }

  function handleProductChange(key: string, productId: string) {
    const productVariants = variantsByProduct.get(productId) || [];
    const firstAvailable = productVariants.find(v => v.inStock && v.units_in_stock > 0) || productVariants[0];
    updateLine(key, {
      productId,
      variantId: firstAvailable?.id || "",
      unitPrice: firstAvailable ? String(firstAvailable.price ?? 0) : "",
    });
  }

  function handleVariantChange(key: string, variantId: string) {
    const variant = variantById.get(variantId);
    updateLine(key, {
      variantId,
      unitPrice: variant ? String(variant.price ?? 0) : "",
    });
  }

  function addLine() {
    setLines(prev => [...prev, makeLine(prev.length)]);
  }

  function removeLine(key: string) {
    setLines(prev => (prev.length > 1 ? prev.filter(line => line.key !== key) : prev));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitError("");

    if (!distributorId) {
      setSubmitError("Select an active distributor before creating the order.");
      return;
    }

    const payloadItems: Array<{ productId: string; variantId: string; quantity: number; unit_price: number }> = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.productId || !line.variantId) {
        setSubmitError(`Select a product and variant for row ${i + 1}.`);
        return;
      }
      const quantity = Number(line.quantity);
      if (!Number.isSafeInteger(quantity) || quantity < 1) {
        setSubmitError(`Enter a positive whole-number quantity for row ${i + 1}.`);
        return;
      }
      const unitPrice = Number(line.unitPrice);
      if (line.unitPrice.trim() === "" || !Number.isFinite(unitPrice) || unitPrice < 0) {
        setSubmitError(`Enter a valid non-negative unit price for row ${i + 1}.`);
        return;
      }
      const variant = variantById.get(line.variantId);
      const totalForVariant = requestedByVariant.get(line.variantId) || 0;
      if (variant && (!variant.inStock || totalForVariant > variant.units_in_stock)) {
        setSubmitError(
          `Insufficient stock for ${variant.weight}: requested ${totalForVariant}, available ${variant.units_in_stock}.`,
        );
        return;
      }
      payloadItems.push({
        productId: line.productId,
        variantId: line.variantId,
        quantity,
        unit_price: Math.round(unitPrice * 100) / 100,
      });
    }

    setSubmitting(true);
    try {
      requestIdRef.current ||= crypto.randomUUID();
      const result = await orderApi.createOfflineOrder({
        requestId: requestIdRef.current,
        distributorId,
        items: payloadItems,
        shipping_fee: parsedShipping,
        payment_method: paymentMethod,
        payment_status: paymentStatus,
        transaction_id: transactionId.trim() || undefined,
        notes: notes.trim() || undefined,
        initialStatus,
      });
      toast.success(`Offline bulk order #${result.orderNumber} created.`);
      navigate(`/admin/orders/${result.orderId}`, { replace: true });
    } catch (err: unknown) {
      setSubmitError(distributorError(err, "Could not create the offline bulk order."));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-10">
      <Link
        to="/admin/orders?tab=offline"
        className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-600 shadow-2xs transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Back to Offline Orders
      </Link>

      <header className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200/90 bg-gradient-to-r from-white via-white to-blue-50/60 p-5 shadow-xs sm:flex-row sm:items-center sm:px-6">
        <div className="flex items-start gap-3 sm:items-center">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm shadow-blue-600/20">
            <ShoppingBag className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
              Create Offline Bulk Order
            </h1>
            <p className="mt-0.5 text-xs text-slate-500 sm:text-sm">
              Record a distributor bulk sale with custom per-order pricing using shared live stock
            </p>
          </div>
        </div>
        <Link
          to="/admin/distributors/new"
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 shadow-2xs transition hover:bg-slate-50"
        >
          <Plus className="h-3.5 w-3.5" />
          New Distributor
        </Link>
      </header>

      {loading && (
        <div className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-4 py-4 text-sm text-slate-600">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
          <span>Loading distributors and stock catalog…</span>
        </div>
      )}

      {loadError && (
        <div role="alert" className="flex items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
          <span>{loadError}</span>
        </div>
      )}

      {!loading && !loadError && (
        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Distributor Selection */}
          <section className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
            <div className="flex items-center gap-3 border-b border-slate-100 bg-slate-50/70 px-5 py-3.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600 ring-1 ring-blue-600/15">
                <Building2 className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Distributor</h2>
                <p className="text-xs text-slate-500">Choose an active onboarded distributor for billing and stock dispatch</p>
              </div>
            </div>

            <div className="grid gap-4 p-5 lg:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="text-sm font-medium text-slate-700">
                  Select Distributor <span className="text-rose-500">*</span>
                </span>
                <select
                  className={inputClass}
                  value={distributorId}
                  onChange={e => setDistributorId(e.target.value)}
                  required
                >
                  <option value="">Choose a distributor…</option>
                  {distributors.map(d => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.phone}){d.gstin ? ` · GSTIN ${d.gstin}` : ""}
                    </option>
                  ))}
                </select>
                {distributors.length === 0 && (
                  <p className="text-xs text-amber-700">
                    No active distributors found.{" "}
                    <Link to="/admin/distributors/new" className="font-semibold underline">
                      Onboard a distributor first
                    </Link>
                    .
                  </p>
                )}
              </label>

              {selectedDistributor && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs text-slate-600 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">{selectedDistributor.name}</span>
                    {selectedDistributor.gstin && (
                      <span className="rounded bg-indigo-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-700">
                        GSTIN: {selectedDistributor.gstin}
                      </span>
                    )}
                  </div>
                  <p>{selectedDistributor.address}</p>
                  <p className="text-slate-500">
                    Phone: {selectedDistributor.phone}
                    {selectedDistributor.email ? ` · ${selectedDistributor.email}` : ""}
                  </p>
                </div>
              )}
            </div>
          </section>

          {/* Items & Custom Per-Order Pricing */}
          <section className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/70 px-5 py-3.5">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-600/15">
                  <Package className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Order Items &amp; Custom Pricing</h2>
                  <p className="text-xs text-slate-500">
                    Prices are GST-inclusive and can be customized per offline order; quantities deduct from shared inventory
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={addLine}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Item
              </button>
            </div>

            <div className="divide-y divide-slate-100 p-5 space-y-4">
              {lines.map((line, index) => {
                const productVariants = line.productId ? variantsByProduct.get(line.productId) || [] : [];
                const variant = line.variantId ? variantById.get(line.variantId) : undefined;
                const qtyNum = Number.parseInt(line.quantity, 10) || 0;
                const priceNum = Number.parseFloat(line.unitPrice);
                const lineTotal = Number.isFinite(priceNum) && priceNum >= 0 && qtyNum > 0 ? qtyNum * priceNum : 0;
                const totalForVariant = line.variantId ? requestedByVariant.get(line.variantId) || 0 : 0;
                const overStock = Boolean(variant && (!variant.inStock || totalForVariant > variant.units_in_stock));

                return (
                  <div key={line.key} className="pt-4 first:pt-0 space-y-3">
                    <div className="grid gap-3 md:grid-cols-12 md:items-end">
                      <div className="md:col-span-4">
                        <label className="block space-y-1">
                          <span className="text-xs font-medium text-slate-600">
                            Product #{index + 1} <span className="text-rose-500">*</span>
                          </span>
                          <select
                            className={inputClass}
                            value={line.productId}
                            onChange={e => handleProductChange(line.key, e.target.value)}
                            required
                          >
                            <option value="">Select product…</option>
                            {products.map(p => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <div className="md:col-span-3">
                        <label className="block space-y-1">
                          <span className="text-xs font-medium text-slate-600">
                            Variant (Stock) <span className="text-rose-500">*</span>
                          </span>
                          <select
                            className={inputClass}
                            value={line.variantId}
                            onChange={e => handleVariantChange(line.key, e.target.value)}
                            disabled={!line.productId}
                            required
                          >
                            <option value="">Select variant…</option>
                            {productVariants.map(v => (
                              <option key={v.id} value={v.id} disabled={!v.inStock || v.units_in_stock <= 0}>
                                {v.weight} — {v.units_in_stock} in stock (Catalog {formatInr(v.price)})
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <div className="md:col-span-2">
                        <label className="block space-y-1">
                          <span className="text-xs font-medium text-slate-600">
                            Quantity <span className="text-rose-500">*</span>
                          </span>
                          <input
                            type="number"
                            min={1}
                            step={1}
                            max={variant ? Math.max(1, variant.units_in_stock) : undefined}
                            className={inputClass}
                            value={line.quantity}
                            onChange={e => updateLine(line.key, { quantity: e.target.value })}
                            required
                          />
                        </label>
                      </div>

                      <div className="md:col-span-2">
                        <label className="block space-y-1">
                          <span className="text-xs font-medium text-slate-600">
                            Unit Price (₹) <span className="text-rose-500">*</span>
                          </span>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            className={inputClass}
                            value={line.unitPrice}
                            onChange={e => updateLine(line.key, { unitPrice: e.target.value })}
                            placeholder="0.00"
                            required
                          />
                        </label>
                      </div>

                      <div className="flex items-center justify-between gap-2 md:col-span-1 md:justify-end">
                        <span className="text-xs font-semibold text-slate-900 md:hidden">
                          {formatInr(lineTotal)}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeLine(line.key)}
                          disabled={lines.length === 1}
                          title="Remove item"
                          className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-500 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                      <div className="flex flex-wrap items-center gap-3">
                        {variant && (
                          <>
                            <span>
                              Available stock: <strong className="text-slate-800">{variant.units_in_stock}</strong>
                            </span>
                            <span>
                              Catalog price: <strong className="text-slate-800">{formatInr(variant.price)}</strong>
                            </span>
                          </>
                        )}
                        {overStock && (
                          <span className="font-semibold text-rose-600">
                            Requested quantity exceeds available stock!
                          </span>
                        )}
                      </div>
                      <div className="font-semibold text-slate-900">
                        Line Total: <span className="tabular-nums">{formatInr(lineTotal)}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Payment & Summary */}
          <div className="grid gap-6 lg:grid-cols-12">
            <section className="lg:col-span-7 overflow-hidden rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs space-y-4">
              <h2 className="text-sm font-semibold text-slate-900">Payment &amp; Fulfillment Details</h2>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-600">Payment Method</span>
                  <select
                    className={inputClass}
                    value={paymentMethod}
                    onChange={e => setPaymentMethod(e.target.value as (typeof OFFLINE_PAYMENT_METHODS)[number])}
                  >
                    {OFFLINE_PAYMENT_METHODS.map(m => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-600">Payment Status</span>
                  <select
                    className={inputClass}
                    value={paymentStatus}
                    onChange={e => setPaymentStatus(e.target.value as (typeof OFFLINE_PAYMENT_STATUSES)[number])}
                  >
                    {OFFLINE_PAYMENT_STATUSES.map(s => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-600">Transaction / UTR / Cheque Ref.</span>
                  <input
                    type="text"
                    className={inputClass}
                    value={transactionId}
                    onChange={e => setTransactionId(e.target.value)}
                    maxLength={160}
                    placeholder="Optional payment reference"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-600">Initial Order Status</span>
                  <select
                    className={inputClass}
                    value={initialStatus}
                    onChange={e => setInitialStatus(e.target.value as "Placed" | "Delivered")}
                  >
                    <option value="Placed">Placed (Dispatch pending)</option>
                    <option value="Delivered">Delivered (Completed &amp; invoice ready)</option>
                  </select>
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-600">Shipping / Transport Fee (₹)</span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    className={inputClass}
                    value={shippingFee}
                    onChange={e => setShippingFee(e.target.value)}
                  />
                </label>

                <label className="block space-y-1.5 sm:col-span-2">
                  <span className="text-xs font-medium text-slate-600">Order Notes</span>
                  <textarea
                    rows={2}
                    maxLength={1000}
                    className={inputClass}
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder="Optional remarks, vehicle/transport info, or agreed terms"
                  />
                </label>
              </div>
            </section>

            <section className="lg:col-span-5 flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs space-y-4">
              <div className="space-y-3">
                <h2 className="text-sm font-semibold text-slate-900">Order Summary</h2>
                <dl className="space-y-2 text-sm">
                  <div className="flex justify-between text-slate-600">
                    <dt>Total Units</dt>
                    <dd className="font-semibold text-slate-900">{totalUnits}</dd>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <dt>Items Subtotal (incl. GST)</dt>
                    <dd className="font-semibold tabular-nums text-slate-900">{formatInr(subtotal)}</dd>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <dt>Shipping / Handling</dt>
                    <dd className="font-semibold tabular-nums text-slate-900">{formatInr(parsedShipping)}</dd>
                  </div>
                  <div className="flex justify-between border-t border-slate-200 pt-3 text-base font-bold text-slate-900">
                    <dt>Grand Total</dt>
                    <dd className="tabular-nums text-blue-700">{formatInr(grandTotal)}</dd>
                  </div>
                </dl>
              </div>

              {submitError && (
                <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                  <span>{submitError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ShoppingBag className="h-4 w-4" />
                {submitting ? "Creating Offline Order…" : "Create Offline Bulk Order"}
              </button>
            </section>
          </div>
        </form>
      )}
    </div>
  );
}
