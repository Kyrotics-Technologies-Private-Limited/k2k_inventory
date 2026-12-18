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
import { localTodayDate } from "../../components/admin/RecordOfflinePaymentModal";
import type { OfflinePaymentMode, OfflinePaymentStatus } from "../../components/admin/RecordOfflinePaymentModal";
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

const OFFLINE_PAYMENT_STATUSES: OfflinePaymentStatus[] = ["Pending", "Partial", "Paid"];

const inputClass =
  "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 shadow-2xs transition placeholder:text-slate-400 hover:border-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15";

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
  const [paymentStatus, setPaymentStatus] = useState<OfflinePaymentStatus>("Pending");
  const [paymentMode, setPaymentMode] = useState<OfflinePaymentMode | "">("");
  const [paidAmount, setPaidAmount] = useState("");
  const [paymentDate, setPaymentDate] = useState(localTodayDate);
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

  const { subtotal, grandTotal, totalUnits } = useMemo(() => {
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
    const roundedSub = Math.round(sub * 100) / 100;
    return {
      subtotal: roundedSub,
      grandTotal: roundedSub,
      totalUnits: units,
    };
  }, [lines]);

  function updateLine(key: string, patch: Partial<LineDraft>) {
    setLines(prev => prev.map(line => (line.key === key ? { ...line, ...patch } : line)));
  }

  function handleProductChange(key: string, productId: string) {
    const productVariants = variantsByProduct.get(productId) || [];
    const firstAvailable = productVariants.find(v => v.inStock && v.packagedStock > 0) || productVariants[0];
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

  const parsedPaidInput = Number(paidAmount);
  const receivedAmount =
    paymentStatus === "Paid"
      ? grandTotal
      : paymentStatus === "Partial"
        ? (Number.isFinite(parsedPaidInput) && parsedPaidInput > 0 ? Math.round(parsedPaidInput * 100) / 100 : 0)
        : 0;
  const balanceDue = Math.round(Math.max(0, grandTotal - receivedAmount) * 100) / 100;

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
      const availableStock = variant?.packagedStock ?? 0;
      if (variant && (!variant.inStock || totalForVariant > availableStock)) {
        setSubmitError(
          `Insufficient packaged stock for ${variant.weight}: requested ${totalForVariant}, available ${availableStock}.`,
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

    if (paymentStatus !== "Pending" && !paymentMode) {
      setSubmitError("Select a payment mode (Online or Offline).");
      return;
    }
    if (paymentStatus === "Partial") {
      if (
        paidAmount.trim() === "" ||
        !Number.isFinite(parsedPaidInput) ||
        (grandTotal === 0 ? parsedPaidInput !== 0 : (receivedAmount <= 0 || receivedAmount >= grandTotal))
      ) {
        setSubmitError("Enter an amount received greater than ₹0 and less than the grand total.");
        return;
      }
    }

    setSubmitting(true);
    try {
      requestIdRef.current ||= crypto.randomUUID();
      const result = await orderApi.createOfflineOrder({
        requestId: requestIdRef.current,
        distributorId,
        items: payloadItems,
        payment_method: paymentStatus === "Pending" ? "" : paymentMode,
        payment_status: paymentStatus,
        paid_amount: paymentStatus === "Partial" ? receivedAmount : undefined,
        payment_date: paymentStatus !== "Pending" ? paymentDate : undefined,
        transaction_id: paymentStatus !== "Pending" ? transactionId.trim() || undefined : undefined,
        notes: notes.trim() || undefined,
        initialStatus,
      });
      toast.success(`Distributor order #${result.orderNumber} created.`);
      navigate(`/admin/orders/${result.orderId}`, { replace: true });
    } catch (err: unknown) {
      setSubmitError(distributorError(err, "Could not create the distributor order."));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-3 pb-6">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/90 bg-gradient-to-r from-white via-white to-blue-50/60 px-4 py-2.5 shadow-2xs">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white shadow-xs shadow-blue-600/20">
            <ShoppingBag className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight text-slate-900">
              Create Distributor Order
            </h1>
            <p className="text-xs text-slate-500">
              Record a distributor bulk sale with custom per-order pricing using shared live stock
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/admin/orders?tab=offline"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 shadow-2xs transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back
          </Link>
          <Link
            to="/admin/distributors/new"
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs transition hover:bg-slate-50"
          >
            <Plus className="h-3.5 w-3.5" />
            New Distributor
          </Link>
        </div>
      </header>

      {loading && (
        <div className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
          <span>Loading distributors and stock catalog…</span>
        </div>
      )}

      {loadError && (
        <div role="alert" className="flex items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-medium text-rose-800">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
          <span>{loadError}</span>
        </div>
      )}

      {!loading && !loadError && (
        <form onSubmit={handleSubmit} className="space-y-3">
          {/* Distributor Selection */}
          <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
            <div className="flex items-center gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2">
              <Building2 className="h-4 w-4 text-blue-600" />
              <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">Distributor</h2>
            </div>

            <div className={`grid gap-3 p-3.5 ${selectedDistributor ? "lg:grid-cols-12 lg:items-center" : ""}`}>
              <label className={`block space-y-1 ${selectedDistributor ? "lg:col-span-5" : "max-w-xl"}`}>
                <span className="text-xs font-medium text-slate-600">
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
                <div className="lg:col-span-7 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-600 space-y-0.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {selectedDistributor.name} · {selectedDistributor.phone}
                      {selectedDistributor.email ? ` · ${selectedDistributor.email}` : ""}
                    </span>
                    {selectedDistributor.gstin && (
                      <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-indigo-700">
                        GSTIN: {selectedDistributor.gstin}
                      </span>
                    )}
                  </div>
                  <p className="truncate text-slate-500" title={selectedDistributor.address}>
                    {selectedDistributor.address}
                  </p>
                </div>
              )}
            </div>
          </section>

          {/* Items & Custom Per-Order Pricing */}
          <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2">
              <div className="flex items-center gap-2">
                <Package className="h-4 w-4 text-emerald-600" />
                <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                  Order Items &amp; Custom Pricing
                </h2>
                <span className="hidden text-[11px] text-slate-400 sm:inline">
                  · Prices are GST-inclusive; deducts from shared stock
                </span>
              </div>
              <button
                type="button"
                onClick={addLine}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Item
              </button>
            </div>

            <div className="divide-y divide-slate-100 px-3.5 py-2.5 space-y-2.5">
              {lines.map((line, index) => {
                const productVariants = line.productId ? variantsByProduct.get(line.productId) || [] : [];
                const variant = line.variantId ? variantById.get(line.variantId) : undefined;
                const qtyNum = Number.parseInt(line.quantity, 10) || 0;
                const priceNum = Number.parseFloat(line.unitPrice);
                const lineTotal = Number.isFinite(priceNum) && priceNum >= 0 && qtyNum > 0 ? qtyNum * priceNum : 0;
                const totalForVariant = line.variantId ? requestedByVariant.get(line.variantId) || 0 : 0;
                const availableStock = variant?.packagedStock ?? 0;
                const overStock = Boolean(variant && (!variant.inStock || totalForVariant > availableStock));

                return (
                  <div key={line.key} className="pt-2.5 first:pt-0 space-y-1">
                    <div className="grid gap-2 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1.2fr)_84px_112px_96px_34px] md:items-end">
                      <label className="block space-y-1">
                        <span className="text-[11px] font-medium text-slate-600">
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

                      <label className="block space-y-1">
                        <span className="text-[11px] font-medium text-slate-600">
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
                            <option key={v.id} value={v.id} disabled={!v.inStock || (v.packagedStock ?? 0) <= 0}>
                              {v.weight} — {v.packagedStock ?? 0} in stock (Catalog {formatInr(v.price)})
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="block space-y-1">
                        <span className="text-[11px] font-medium text-slate-600">
                          Qty <span className="text-rose-500">*</span>
                        </span>
                        <input
                          type="number"
                          min={1}
                          step={1}
                          max={variant ? Math.max(1, variant.packagedStock ?? 0) : undefined}
                          className={inputClass}
                          value={line.quantity}
                          onChange={e => updateLine(line.key, { quantity: e.target.value })}
                          required
                        />
                      </label>

                      <label className="block space-y-1">
                        <span className="text-[11px] font-medium text-slate-600">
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

                      <div className="flex items-center justify-between md:block md:text-right md:pb-1.5">
                        <span className="text-[11px] font-medium text-slate-500 md:hidden">Line Total</span>
                        <span className="text-xs font-semibold tabular-nums text-slate-900">
                          {formatInr(lineTotal)}
                        </span>
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => removeLine(line.key)}
                          disabled={lines.length === 1}
                          title="Remove item"
                          className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-lg border border-slate-200 text-slate-500 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {(variant || overStock) && (
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                        {variant && (
                          <>
                            <span>
                              Stock: <strong className="text-slate-700">{variant.packagedStock ?? 0}</strong>
                            </span>
                            <span>
                              Catalog: <strong className="text-slate-700">{formatInr(variant.price)}</strong>
                            </span>
                          </>
                        )}
                        {overStock && (
                          <span className="font-semibold text-rose-600">
                            Requested quantity exceeds available stock!
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* Payment & Summary */}
          <div className="grid gap-3 lg:grid-cols-12 lg:items-start">
            <section className="lg:col-span-8 overflow-hidden rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-2xs space-y-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">Payment &amp; Fulfillment Details</h2>
              <div className="grid gap-2.5 sm:grid-cols-3">
                <div className="space-y-1">
                  <span className="block text-[11px] font-medium text-slate-600">Payment Status</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {OFFLINE_PAYMENT_STATUSES.map(status => {
                      const selected = paymentStatus === status;
                      return (
                        <label
                          key={status}
                          className={`flex cursor-pointer items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                            selected
                              ? "border-blue-600 bg-blue-50/70 text-blue-900"
                              : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                          }`}
                        >
                          <input
                            type="radio"
                            name="paymentStatus"
                            value={status}
                            checked={selected}
                            onChange={() => setPaymentStatus(status)}
                            className="sr-only"
                          />
                          <span>{status}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-600">
                    Payment Mode {paymentStatus !== "Pending" && <span className="text-rose-500">*</span>}
                  </span>
                  <select
                    className={inputClass}
                    value={paymentMode}
                    disabled={paymentStatus === "Pending"}
                    required={paymentStatus !== "Pending"}
                    onChange={e => setPaymentMode(e.target.value as OfflinePaymentMode | "")}
                  >
                    <option value="">{paymentStatus === "Pending" ? "Not paid yet" : "Select payment mode"}</option>
                    <option value="Online">Online</option>
                    <option value="Offline">Offline</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-600">Initial Order Status</span>
                  <select
                    className={inputClass}
                    value={initialStatus}
                    onChange={e => setInitialStatus(e.target.value as "Placed" | "Delivered")}
                  >
                    <option value="Placed">Placed (Dispatch pending)</option>
                    <option value="Delivered">Delivered (Invoice ready)</option>
                  </select>
                </label>
              </div>

              {paymentStatus === "Partial" && (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-600">
                      Amount Received (₹) <span className="text-rose-500">*</span>
                    </span>
                    <input
                      type="number"
                      min={grandTotal > 0 ? "0.01" : "0"}
                      max={grandTotal > 0 ? String(Math.max(0.01, Math.round((grandTotal - 0.01) * 100) / 100)) : "0"}
                      step="any"
                      className={inputClass}
                      value={paidAmount}
                      onChange={e => setPaidAmount(e.target.value)}
                      placeholder="Enter amount received from distributor"
                      required
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-600">Payment Date</span>
                    <input
                      type="date"
                      className={inputClass}
                      value={paymentDate}
                      onChange={e => setPaymentDate(e.target.value)}
                    />
                  </label>
                </div>
              )}

              <div className="grid gap-2.5 sm:grid-cols-2">
                {paymentStatus !== "Pending" && (
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-600">
                      Transaction ID {paymentMode === "Offline" ? "(Ref. / UTR)" : ""}
                    </span>
                    <input
                      type="text"
                      className={inputClass}
                      value={transactionId}
                      onChange={e => setTransactionId(e.target.value)}
                      maxLength={160}
                      placeholder="Enter transaction ID, UTR, or cheque ref."
                    />
                  </label>
                )}

                <label className={`block space-y-1 ${paymentStatus === "Pending" ? "sm:col-span-2" : ""}`}>
                  <span className="text-[11px] font-medium text-slate-600">Order Notes</span>
                  <input
                    type="text"
                    maxLength={1000}
                    className={inputClass}
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder="Optional remarks, vehicle/transport info, or agreed terms"
                  />
                </label>
              </div>
            </section>

            <section className="lg:col-span-4 rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-2xs space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">Order Summary</h2>
              <dl className="space-y-1.5 text-xs">
                <div className="flex justify-between text-slate-600">
                  <dt>Total Units</dt>
                  <dd className="font-semibold text-slate-900">{totalUnits}</dd>
                </div>
                <div className="flex justify-between text-slate-600">
                  <dt>Items Subtotal (incl. GST)</dt>
                  <dd className="font-semibold tabular-nums text-slate-900">{formatInr(subtotal)}</dd>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-bold text-slate-900">
                  <dt>Grand Total</dt>
                  <dd className="tabular-nums text-blue-700">{formatInr(grandTotal)}</dd>
                </div>
                {paymentStatus !== "Paid" && (
                  <div className="space-y-1 border-t border-slate-100 pt-1.5">
                    <div className="flex justify-between text-slate-600">
                      <dt>Amount Received</dt>
                      <dd className="font-semibold tabular-nums text-emerald-700">{formatInr(receivedAmount)}</dd>
                    </div>
                    <div className="flex justify-between text-amber-700">
                      <dt>Balance Due</dt>
                      <dd className="font-semibold tabular-nums">{formatInr(balanceDue)}</dd>
                    </div>
                  </div>
                )}
              </dl>

              {submitError && (
                <div role="alert" className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
                  <span>{submitError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ShoppingBag className="h-4 w-4" />
                {submitting ? "Creating Distributor Order…" : "Create Distributor Order"}
              </button>
            </section>
          </div>
        </form>
      )}
    </div>
  );
}
