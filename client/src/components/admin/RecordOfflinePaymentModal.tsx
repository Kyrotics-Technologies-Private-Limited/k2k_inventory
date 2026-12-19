import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AlertCircle, CreditCard, X } from "lucide-react";
import { toast } from "react-toastify";
import { orderApi } from "../../services/api/orderApi";
import { distributorError } from "../../services/api/distributorApi";

export type OfflinePaymentStatus = "Pending" | "Partial" | "Paid";
export type OfflinePaymentMode = "Online" | "Offline";

export interface OfflineOrderPaymentTarget {
  id: string;
  orderNumber?: string;
  distributorName?: string;
  total_amount: number;
  payment_status?: string;
  paidAmount?: number;
  balanceDue?: number;
}

export function localTodayDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatInr(amount: number) {
  return `₹${amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function offlinePaymentBadgeClasses(status?: string) {
  if (status === "Paid") return "bg-emerald-50 text-emerald-700 ring-emerald-600/20";
  if (status === "Partial") return "bg-blue-50 text-blue-700 ring-blue-600/20";
  return "bg-amber-50 text-amber-800 ring-amber-600/20";
}

export function computeOfflineOrderPaymentSummary(order?: {
  total_amount?: number;
  payment_status?: string;
  paidAmount?: number;
  balanceDue?: number;
} | null) {
  const totalAmount = Math.round(Number(order?.total_amount ?? 0) * 100) / 100;
  const paidAmount = Math.round(
    (order?.paidAmount ?? (order?.payment_status === "Paid" ? totalAmount : 0)) * 100,
  ) / 100;
  const balanceDue = Math.round(
    (order?.balanceDue ?? (order?.payment_status === "Pending" ? totalAmount : Math.max(0, totalAmount - paidAmount))) * 100,
  ) / 100;
  const status: OfflinePaymentStatus =
    order?.payment_status === "Paid" || (totalAmount > 0 && balanceDue === 0 && paidAmount >= totalAmount)
      ? "Paid"
      : order?.payment_status === "Partial" || (paidAmount > 0 && balanceDue > 0)
        ? "Partial"
        : "Pending";
  return { totalAmount, paidAmount, balanceDue, status };
}

export function RecordOfflinePaymentModal({
  order,
  onClose,
  onSaved,
}: {
  order: OfflineOrderPaymentTarget | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  if (!order) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="record-offline-payment-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-xl"
        onClick={event => event.stopPropagation()}
      >
        <RecordOfflinePaymentForm key={order.id} order={order} onClose={onClose} onSaved={onSaved} />
      </div>
    </div>
  );
}

const fieldClass =
  "w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-2xs transition placeholder:text-slate-400 hover:border-slate-400 focus:border-blue-600 focus:outline-none focus:ring-4 focus:ring-blue-600/10";

function RecordOfflinePaymentForm({
  order,
  onClose,
  onSaved,
}: {
  order: OfflineOrderPaymentTarget;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { totalAmount, paidAmount, balanceDue } = computeOfflineOrderPaymentSummary(order);
  const requestId = useRef("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [paidDate, setPaidDate] = useState(localTodayDate);
  const [amount, setAmount] = useState(String(balanceDue));
  const [paymentMode, setPaymentMode] = useState<OfflinePaymentMode | "">("");
  const [transactionId, setTransactionId] = useState("");
  const [notes, setNotes] = useState("");

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !busy) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  const parsedAmount = Number(amount);
  const enteredAmount = Number.isFinite(parsedAmount) && parsedAmount > 0
    ? Math.round(parsedAmount * 100) / 100
    : 0;
  const projectedPaid = Math.round((paidAmount + enteredAmount) * 100) / 100;
  const projectedBalance = Math.round(Math.max(0, totalAmount - projectedPaid) * 100) / 100;
  const projectedStatus: OfflinePaymentStatus = projectedBalance === 0 ? "Paid" : "Partial";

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
      requestId.current ||= crypto.randomUUID();
      await orderApi.recordOfflinePayment(order.id, {
        requestId: requestId.current,
        paidDate,
        amount: enteredAmount,
        paymentMode,
        transactionId: transactionId.trim(),
        notes: notes.trim(),
      });
      toast.success(projectedStatus === "Paid" ? "Order marked as Paid." : "Partial payment recorded.");
      onSaved();
      onClose();
    } catch (err) {
      setError(distributorError(err, "Could not record the payment."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/80 px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-600 ring-1 ring-violet-600/15">
            <CreditCard className="h-4 w-4" />
          </div>
          <div>
            <h2 id="record-offline-payment-title" className="text-base font-semibold text-slate-900">
              Record Payment Received
            </h2>
            <p className="text-xs text-slate-500">
              Order #{order.orderNumber || order.id}
              {order.distributorName ? ` · ${order.distributorName}` : ""}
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
            <p className="text-slate-500">Order Total</p>
            <p className="mt-0.5 text-sm font-bold tabular-nums text-slate-900">{formatInr(totalAmount)}</p>
          </div>
          <div>
            <p className="text-slate-500">Received So Far</p>
            <p className="mt-0.5 text-sm font-bold tabular-nums text-emerald-700">{formatInr(paidAmount)}</p>
          </div>
          <div>
            <p className="text-slate-500">Balance Due</p>
            <p className="mt-0.5 text-sm font-bold tabular-nums text-amber-700">{formatInr(balanceDue)}</p>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-slate-700">
              Payment Date <span className="text-rose-500">*</span>
            </span>
            <input
              className={fieldClass}
              name="paidDate"
              type="date"
              value={paidDate}
              onChange={event => setPaidDate(event.target.value)}
              disabled={busy}
              required
            />
          </label>

          <label className="block space-y-1.5">
            <span className="flex items-center justify-between text-sm font-medium text-slate-700">
              <span>
                Amount Received (₹) <span className="text-rose-500">*</span>
              </span>
              {enteredAmount === balanceDue && (
                <span className="text-xs font-normal text-slate-400">Full balance</span>
              )}
            </span>
            <div className="flex gap-2">
              <input
                className={fieldClass}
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
                  className="shrink-0 rounded-xl border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                >
                  Full
                </button>
              )}
            </div>
          </label>

          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-slate-700">
              Payment Mode <span className="text-rose-500">*</span>
            </span>
            <select
              className={fieldClass}
              name="paymentMode"
              value={paymentMode}
              onChange={event => setPaymentMode(event.target.value as OfflinePaymentMode | "")}
              disabled={busy}
              required
            >
              <option value="" disabled>
                Select payment mode
              </option>
              <option value="Online">Online</option>
              <option value="Offline">Offline</option>
            </select>
          </label>

          <label className="block space-y-1.5">
            <span className="flex items-center justify-between text-sm font-medium text-slate-700">
              <span>Transaction ID</span>
              <span className="text-xs font-normal text-slate-400">Optional</span>
            </span>
            <input
              className={fieldClass}
              name="transactionId"
              value={transactionId}
              onChange={event => setTransactionId(event.target.value)}
              maxLength={160}
              placeholder="Transaction ID, UTR, or cheque ref."
              disabled={busy}
            />
          </label>

          <label className="block space-y-1.5 sm:col-span-2">
            <span className="flex items-center justify-between text-sm font-medium text-slate-700">
              <span>Notes</span>
              <span className="text-xs font-normal text-slate-400">Optional</span>
            </span>
            <input
              className={fieldClass}
              name="notes"
              value={notes}
              onChange={event => setNotes(event.target.value)}
              maxLength={500}
              placeholder="Installment details, cheque number, or remarks"
              disabled={busy}
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-3 text-xs">
          <div className="space-y-0.5">
            <p className="text-slate-500">After this payment</p>
            <p className="font-medium text-slate-800">
              Total Received:{" "}
              <span className="font-bold tabular-nums text-emerald-700">{formatInr(projectedPaid)}</span>
              {" · "}
              Remaining Due:{" "}
              <span className="font-bold tabular-nums text-amber-700">{formatInr(projectedBalance)}</span>
            </p>
          </div>
          <span
            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${offlinePaymentBadgeClasses(projectedStatus)}`}
          >
            {projectedStatus}
          </span>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800"
          >
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-100 bg-slate-50/70 px-5 py-3.5">
        <button
          type="button"
          className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
          onClick={onClose}
          disabled={busy}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs transition hover:bg-blue-700 disabled:opacity-50"
          disabled={busy}
        >
          {busy ? "Saving…" : "Save Payment"}
        </button>
      </div>
    </form>
  );
}
