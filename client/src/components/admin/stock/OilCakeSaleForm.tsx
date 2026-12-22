import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { ShoppingBag, X } from "lucide-react";
import { postOilCakeSale, stockError } from "../../../services/api/stockApi";
import type { OilCakePaymentStatus } from "../../../services/api/stockApi";

const numberFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
const currencyFormat = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fieldClass = "block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-200 disabled:bg-slate-50";

function istTodayDate() {
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  return ["year", "month", "day"].map(type => parts.find(p => p.type === type)?.value ?? "").join("-");
}

export default function OilCakeSaleForm({
  cakeAvailable,
  refreshing,
  onPosted,
}: {
  cakeAvailable: number;
  refreshing: boolean;
  onPosted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const operationId = useRef<string | null>(null);
  const [saleDate, setSaleDate] = useState(istTodayDate);
  const [quantityKg, setQuantityKg] = useState("");
  const [pricePerKg, setPricePerKg] = useState("");
  const [totalPrice, setTotalPrice] = useState("");
  const [totalEditedManually, setTotalEditedManually] = useState(false);
  const [buyerName, setBuyerName] = useState("");
  const [buyerPhone, setBuyerPhone] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<OilCakePaymentStatus | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const cakeGrams = quantityKg.trim() === "" ? NaN : Math.round(Number(quantityKg) * 1000);
  const validWeight = Number.isSafeInteger(cakeGrams) && cakeGrams > 0;
  const parsedRate = pricePerKg.trim() === "" ? NaN : Number(pricePerKg);
  const validRate = Number.isFinite(parsedRate) && parsedRate >= 0;
  const parsedTotal = totalPrice.trim() === "" ? NaN : Number(totalPrice);
  const validTotal = Number.isFinite(parsedTotal) && parsedTotal >= 0;
  const canPost = saleDate !== "" && buyerName.trim() !== "" && paymentStatus !== "" && validWeight && validRate && validTotal && cakeGrams <= cakeAvailable;

  function recomputeTotal(nextKg: string, nextRate: string, manualOverride = totalEditedManually) {
    if (manualOverride) return;
    const kg = Number(nextKg);
    const rate = Number(nextRate);
    if (nextKg.trim() !== "" && nextRate.trim() !== "" && Number.isFinite(kg) && kg >= 0 && Number.isFinite(rate) && rate >= 0) {
      setTotalPrice(String(Math.round(kg * rate * 100) / 100));
    } else {
      setTotalPrice("");
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canPost || !paymentStatus || refreshing || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      operationId.current ??= crypto.randomUUID();
      const { replayed } = await postOilCakeSale({
        operationId: operationId.current,
        saleDate,
        cakeGrams,
        pricePerKg: Math.round(parsedRate * 100) / 100,
        totalPrice: Math.round(parsedTotal * 100) / 100,
        buyerName: buyerName.trim(),
        ...(buyerPhone.trim() ? { buyerPhone: buyerPhone.trim() } : {}),
        paymentStatus,
      });
      operationId.current = null;
      setNotice(replayed ? "Oil cake sale was already recorded." : "Oil cake sale recorded.");
      setQuantityKg("");
      setPricePerKg("");
      setTotalPrice("");
      setTotalEditedManually(false);
      setBuyerName("");
      setBuyerPhone("");
      setPaymentStatus("");
      onPosted();
    } catch (err) {
      setError(stockError(err, "Unable to record oil cake sale. Retry with the same values to check the submission."));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => {
          setError("");
          setNotice("");
          setOpen(true);
        }}
        className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-orange-700"
      >
        <ShoppingBag size={18} />
        Record oil cake sale
      </button>
    );
  }

  return (
    <form onSubmit={submit} className="overflow-hidden rounded-2xl border border-orange-200/80 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-orange-100 bg-orange-50/60 px-5 py-3.5">
        <h2 className="flex items-center gap-2.5 font-semibold text-slate-900">
          <span className="rounded-lg bg-orange-100 p-1.5 text-orange-700">
            <ShoppingBag size={18} />
          </span>
          Record oil cake sale
        </h2>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-white/90 px-3 py-1 text-xs font-medium text-orange-700 ring-1 ring-orange-200/70">
            Oil cake available: {numberFormat.format(cakeAvailable / 1000)} kg
          </span>
          <button
            type="button"
            disabled={busy}
            aria-label="Close record oil cake sale form"
            onClick={() => setOpen(false)}
            className="cursor-pointer rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-orange-100/70 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X size={16} />
          </button>
        </div>
      </div>
      <div className="space-y-4 p-5">
        <fieldset
          disabled={busy}
          className="space-y-4"
          onChange={() => {
            operationId.current = null;
            setError("");
            setNotice("");
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block space-y-1.5 rounded-xl border border-orange-200/70 bg-orange-50/30 p-3.5 text-sm font-medium text-slate-700">
              <span>Sale date (IST)</span>
              <input
                required
                type="date"
                value={saleDate}
                onChange={event => setSaleDate(event.target.value)}
                className={fieldClass}
              />
            </label>
            <label className="block space-y-1.5 rounded-xl border border-orange-200/70 bg-orange-50/30 p-3.5 text-sm font-medium text-slate-700">
              <span>Oil cake sold (kg)</span>
              <input
                required
                type="number"
                min="0.001"
                step="0.001"
                placeholder="e.g. 25"
                value={quantityKg}
                onChange={event => {
                  const next = event.target.value;
                  setQuantityKg(next);
                  recomputeTotal(next, pricePerKg);
                }}
                className={fieldClass}
              />
            </label>
            <label className="block space-y-1.5 rounded-xl border border-orange-200/70 bg-orange-50/30 p-3.5 text-sm font-medium text-slate-700">
              <span>Price per kg (₹)</span>
              <input
                required
                type="number"
                min="0"
                step="0.01"
                placeholder="e.g. 32"
                value={pricePerKg}
                onChange={event => {
                  const next = event.target.value;
                  setPricePerKg(next);
                  recomputeTotal(quantityKg, next);
                }}
                className={fieldClass}
              />
            </label>
            <label className="block space-y-1.5 rounded-xl border border-orange-200/70 bg-orange-50/30 p-3.5 text-sm font-medium text-slate-700">
              <span>Total price (₹)</span>
              <input
                required
                type="number"
                min="0"
                step="0.01"
                placeholder="0.00"
                value={totalPrice}
                onChange={event => {
                  setTotalEditedManually(event.target.value.trim() !== "");
                  setTotalPrice(event.target.value);
                  if (event.target.value.trim() === "") {
                    recomputeTotal(quantityKg, pricePerKg, false);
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
                placeholder="Enter buyer name"
                value={buyerName}
                onChange={event => setBuyerName(event.target.value)}
                className={fieldClass}
              />
            </label>
            <label className="block space-y-1.5 text-sm font-medium text-slate-700">
              <span>Buyer Phone <span className="font-normal text-slate-400">(optional)</span></span>
              <input
                type="tel"
                maxLength={30}
                placeholder="Enter buyer phone"
                value={buyerPhone}
                onChange={event => setBuyerPhone(event.target.value)}
                className={fieldClass}
              />
            </label>
            <label className="block space-y-1.5 text-sm font-medium text-slate-700">
              <span>Payment Status</span>
              <select required className={fieldClass} value={paymentStatus}
                onChange={event => setPaymentStatus(event.target.value as OilCakePaymentStatus | "")}>
                <option value="" disabled>Select payment status</option>
                <option value="Paid">Paid</option>
                <option value="Non Paid">Non Paid</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div aria-live="polite" className="text-sm text-slate-600">
              {validWeight && validRate && validTotal ? (
                <div className="rounded-xl border border-orange-200 bg-orange-50/70 px-3.5 py-2.5 text-orange-950">
                  Deduct <strong>{numberFormat.format(cakeGrams / 1000)} kg</strong> from oil cake stock ·{" "}
                  <strong>₹{currencyFormat.format(parsedRate)}/kg</strong> · Total{" "}
                  <strong>₹{currencyFormat.format(parsedTotal)}</strong>
                </div>
              ) : (
                <p className="text-slate-500">Enter the sale date, kg sold, and price per kg.</p>
              )}
              {validWeight && cakeGrams > cakeAvailable && (
                <p className="mt-1 font-medium text-rose-700">
                  Only {numberFormat.format(cakeAvailable / 1000)} kg of oil cake available.
                </p>
              )}
            </div>
            <button
              type="submit"
              disabled={!canPost || refreshing || busy}
              className="cursor-pointer rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? "Recording…" : "Record oil cake sale"}
            </button>
          </div>
        </fieldset>
        {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-sm text-rose-700">{error}</p>}
        {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-sm font-medium text-emerald-700">{notice}</p>}
      </div>
    </form>
  );
}
