import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { FiAlertCircle, FiCheckCircle, FiLayers, FiLoader, FiX } from "react-icons/fi";
import type { CreateMembershipInput, Membership } from "../../../types/MembershipSettings";

interface MembershipPlanModalProps {
  isOpen: boolean;
  editingPlan: Membership | null;
  saving: boolean;
  onClose: () => void;
  onSubmit: (payload: CreateMembershipInput) => Promise<void>;
}

interface PlanFormDraft {
  type: string;
  description: string;
  originalPrice: string;
  price: string;
  duration: string;
  discountPercentage: string;
  isActive: boolean;
}

const inputBaseClass =
  "w-full rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-sm text-gray-900 placeholder-gray-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 transition-colors";
const labelClass = "block text-xs font-semibold uppercase tracking-wide text-gray-600 mb-1.5";

function createInitialDraft(plan: Membership | null): PlanFormDraft {
  if (!plan) {
    return {
      type: "",
      description: "",
      originalPrice: "",
      price: "",
      duration: "12",
      discountPercentage: "",
      isActive: true,
    };
  }

  return {
    type: plan.type || "",
    description: plan.description || "",
    originalPrice: String(plan.originalPrice ?? plan.price ?? ""),
    price: String(plan.price ?? ""),
    duration: String(plan.duration ?? 1),
    discountPercentage: String(plan.discountPercentage ?? 0),
    isActive: plan.isActive !== false,
  };
}

function formatDurationPreview(months: number): string {
  if (!Number.isFinite(months) || months < 1) return "";
  if (months === 1) return "1 month";
  if (months % 12 === 0) {
    const years = months / 12;
    return years === 1 ? "1 year" : `${years} years`;
  }
  return `${months} months`;
}

export default function MembershipPlanModal({
  isOpen,
  editingPlan,
  saving,
  onClose,
  onSubmit,
}: MembershipPlanModalProps) {
  const [draft, setDraft] = useState<PlanFormDraft>(() => createInitialDraft(editingPlan));
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setDraft(createInitialDraft(editingPlan));
    setValidationError(null);
  }, [isOpen, editingPlan]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, saving, onClose]);

  if (!isOpen) return null;

  const parsedOriginal = Number(draft.originalPrice);
  const parsedPrice = Number(draft.price);
  const parsedDuration = Number(draft.duration);
  const parsedDiscount = Number(draft.discountPercentage);

  const hasValidPrices =
    draft.originalPrice.trim() !== "" &&
    draft.price.trim() !== "" &&
    Number.isFinite(parsedOriginal) &&
    Number.isFinite(parsedPrice) &&
    parsedOriginal > 0 &&
    parsedPrice > 0;

  const priceExceedsOriginal = hasValidPrices && parsedPrice > parsedOriginal;

  const computedPlanSavingsPct =
    hasValidPrices && !priceExceedsOriginal
      ? Math.round(((parsedOriginal - parsedPrice) / parsedOriginal) * 100)
      : null;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setValidationError(null);

    if (!draft.type.trim()) {
      setValidationError("Please enter a membership plan name (e.g., Gold, Kishan Parivar).");
      return;
    }
    if (!Number.isFinite(parsedOriginal) || parsedOriginal <= 0) {
      setValidationError("Original plan price must be greater than ₹0.");
      return;
    }
    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      setValidationError("Discounted plan price must be greater than ₹0.");
      return;
    }
    if (parsedPrice > parsedOriginal) {
      setValidationError("Discounted plan price cannot exceed the original plan price.");
      return;
    }
    if (!Number.isInteger(parsedDuration) || parsedDuration < 1) {
      setValidationError("Duration must be a whole number of at least 1 month.");
      return;
    }
    if (!Number.isFinite(parsedDiscount) || parsedDiscount < 0 || parsedDiscount > 100) {
      setValidationError("Member product discount must be between 0% and 100%.");
      return;
    }

    await onSubmit({
      type: draft.type.trim(),
      description: draft.description.trim(),
      originalPrice: parsedOriginal,
      price: parsedPrice,
      duration: parsedDuration,
      discountPercentage: parsedDiscount,
      isActive: draft.isActive,
    });
  };

  const durationPreview = formatDurationPreview(parsedDuration);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="membership-plan-modal-title"
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm transition-opacity"
        onClick={() => {
          if (!saving) onClose();
        }}
      />

      {/* Modal Panel */}
      <div className="relative w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl border border-gray-200 bg-white shadow-2xl animate-fadeIn">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-gray-200 bg-gray-50/70 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600 border border-blue-100">
              <FiLayers className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 id="membership-plan-modal-title" className="text-lg font-semibold text-gray-900">
                {editingPlan ? "Edit Membership Plan" : "Create Membership Plan"}
              </h2>
              <p className="text-xs text-gray-500 mt-0.5">
                Configure plan pricing, validity period, and member product discount.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors cursor-pointer disabled:opacity-50"
            aria-label="Close modal"
          >
            <FiX className="h-5 w-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {validationError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
            >
              <FiAlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{validationError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Plan Type */}
            <div className="sm:col-span-1">
              <label htmlFor="plan-type" className={labelClass}>
                Plan Name / Type <span className="text-red-500">*</span>
              </label>
              <input
                id="plan-type"
                type="text"
                value={draft.type}
                onChange={(e) => setDraft((prev) => ({ ...prev, type: e.target.value }))}
                placeholder="e.g., Kishan Parivar Gold"
                className={inputBaseClass}
                required
              />
            </div>

            {/* Duration */}
            <div className="sm:col-span-1">
              <label htmlFor="plan-duration" className={labelClass}>
                Validity Duration <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <input
                  id="plan-duration"
                  type="number"
                  min="1"
                  step="1"
                  value={draft.duration}
                  onChange={(e) => setDraft((prev) => ({ ...prev, duration: e.target.value }))}
                  placeholder="12"
                  className={`${inputBaseClass} pr-20`}
                  required
                />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs font-medium text-gray-400">
                  months
                </span>
              </div>
              {durationPreview && (
                <p className="mt-1 text-xs text-gray-500">Valid for {durationPreview} from activation</p>
              )}
            </div>

            {/* Original Price */}
            <div>
              <label htmlFor="plan-original-price" className={labelClass}>
                Original Plan Price <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-sm font-medium text-gray-400">
                  ₹
                </span>
                <input
                  id="plan-original-price"
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={draft.originalPrice}
                  onChange={(e) => setDraft((prev) => ({ ...prev, originalPrice: e.target.value }))}
                  placeholder="499"
                  className={`${inputBaseClass} pl-8`}
                  required
                />
              </div>
            </div>

            {/* Discounted Price */}
            <div>
              <label htmlFor="plan-price" className={labelClass}>
                Selling / Discounted Price <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-sm font-medium text-gray-400">
                  ₹
                </span>
                <input
                  id="plan-price"
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={draft.price}
                  onChange={(e) => setDraft((prev) => ({ ...prev, price: e.target.value }))}
                  placeholder="299"
                  className={`${inputBaseClass} pl-8 ${
                    priceExceedsOriginal ? "border-red-300 focus:border-red-500 focus:ring-red-500/20" : ""
                  }`}
                  required
                />
              </div>
              {priceExceedsOriginal ? (
                <p className="mt-1 text-xs text-red-600">
                  Selling price cannot be higher than original price.
                </p>
              ) : computedPlanSavingsPct !== null && computedPlanSavingsPct > 0 ? (
                <p className="mt-1 text-xs text-emerald-700 font-medium">
                  Customer saves {computedPlanSavingsPct}% on plan fee
                </p>
              ) : null}
            </div>

            {/* Product Discount */}
            <div>
              <label htmlFor="plan-discount" className={labelClass}>
                Member Product Discount <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <input
                  id="plan-discount"
                  type="number"
                  min="0"
                  max="100"
                  step="0.1"
                  value={draft.discountPercentage}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, discountPercentage: e.target.value }))
                  }
                  placeholder="15"
                  className={`${inputBaseClass} pr-10`}
                  required
                />
                <span className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-sm font-medium text-gray-400">
                  %
                </span>
              </div>
              <p className="mt-1 text-xs text-gray-500">Storewide discount on eligible products</p>
            </div>

            {/* Active Toggle */}
            <div className="flex flex-col justify-center">
              <span className={labelClass}>Plan Visibility</span>
              <label className="flex items-center gap-3 rounded-lg border border-gray-200 bg-gray-50/70 px-3.5 py-2.5 cursor-pointer hover:bg-gray-100/70 transition-colors">
                <input
                  type="checkbox"
                  checked={draft.isActive}
                  onChange={(e) => setDraft((prev) => ({ ...prev, isActive: e.target.checked }))}
                  className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                />
                <span className="text-sm font-medium text-gray-700">
                  Active (available on storefront & coupons)
                </span>
              </label>
            </div>
          </div>

          {/* Description */}
          <div>
            <label htmlFor="plan-description" className={labelClass}>
              Description & Member Benefits
            </label>
            <textarea
              id="plan-description"
              rows={3}
              value={draft.description}
              onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
              placeholder="Describe the benefits included in this membership tier..."
              className={inputBaseClass}
            />
          </div>

          {/* Live Summary Preview */}
          {draft.type.trim() && hasValidPrices && !priceExceedsOriginal && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-100 bg-blue-50/60 px-4 py-3 text-xs text-blue-900">
              <div className="flex items-center gap-2 font-medium">
                <FiCheckCircle className="h-4 w-4 text-blue-600 shrink-0" aria-hidden="true" />
                <span>
                  <span className="font-semibold">{draft.type.trim()}</span>
                  {durationPreview ? ` · ${durationPreview}` : ""}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <span>
                  Fee:{" "}
                  {parsedOriginal > parsedPrice && (
                    <span className="line-through text-blue-600/70 mr-1">
                      ₹{parsedOriginal.toLocaleString("en-IN")}
                    </span>
                  )}
                  <strong className="font-semibold">₹{parsedPrice.toLocaleString("en-IN")}</strong>
                </span>
                {draft.discountPercentage.trim() !== "" && Number.isFinite(parsedDiscount) && (
                  <span className="rounded-full bg-white px-2.5 py-0.5 font-semibold text-emerald-700 border border-emerald-200">
                    {parsedDiscount}% off products
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Modal Footer */}
          <div className="flex items-center justify-end gap-3 border-t border-gray-200 pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || priceExceedsOriginal}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving && <FiLoader className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {editingPlan ? "Save Changes" : "Create Plan"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
