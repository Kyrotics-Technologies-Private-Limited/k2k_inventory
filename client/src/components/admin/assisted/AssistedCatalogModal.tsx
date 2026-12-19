import { useMemo, useState } from "react";
import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import { Layers, Package, Plus, Search, X } from "lucide-react";
import type { AssistedCatalogCombo, AssistedCatalogProduct, AssistedCatalogVariant } from "../../../types/order";
import { formatInr, resolveAssistedComboUnitPrice, resolveAssistedVariantUnitPrice } from "../../../utils/assistedOrder";

interface Props {
  open: boolean;
  mode: "product" | "combo";
  onModeChange: (mode: "product" | "combo") => void;
  onClose: () => void;
  products: AssistedCatalogProduct[];
  combos: AssistedCatalogCombo[];
  isMember: boolean;
  discountPercentage: number;
  selectedCount: number;
  onAddProduct: (product: AssistedCatalogProduct, variant: AssistedCatalogVariant, quantity: number) => void;
  onAddCombo: (combo: AssistedCatalogCombo, quantity: number) => void;
}

export function AssistedCatalogModal({
  open,
  mode,
  onModeChange,
  onClose,
  products,
  combos,
  isMember,
  discountPercentage,
  selectedCount,
  onAddProduct,
  onAddCombo,
}: Props) {
  const [query, setQuery] = useState("");
  const [quantities, setQuantities] = useState<Record<string, number>>({});

  const getQty = (key: string) => Math.max(1, quantities[key] || 1);
  const setQty = (key: string, val: number) =>
    setQuantities((prev) => ({ ...prev, [key]: Math.max(1, Math.min(1000, Math.floor(val) || 1)) }));

  const filteredProducts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return products.flatMap((product) =>
      product.variants
        .filter((v) => !q || product.name.toLowerCase().includes(q) || v.weight.toLowerCase().includes(q))
        .map((variant) => ({ product, variant }))
    );
  }, [products, query]);

  const filteredCombos = useMemo(() => {
    const q = query.trim().toLowerCase();
    return combos.filter((c) => {
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.items.some((i) => `${i.productName || ""} ${i.variantName || ""}`.toLowerCase().includes(q))
      );
    });
  }, [combos, query]);

  const effectiveProductUnitPrice = (variant: AssistedCatalogVariant) =>
    resolveAssistedVariantUnitPrice(variant, isMember, discountPercentage);

  const effectiveComboUnitPrice = (combo: AssistedCatalogCombo) =>
    resolveAssistedComboUnitPrice(combo, isMember, discountPercentage);

  return (
    <Dialog open={open} onClose={onClose} className="relative z-50">
      <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]" aria-hidden="true" />
      <div className="fixed inset-0 flex items-center justify-center p-3 sm:p-6">
        <DialogPanel className="w-full max-w-2xl rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
          <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
            <div>
              <DialogTitle className="text-base font-bold text-slate-900">
                {mode === "combo" ? "Select Combo Bundle" : "Select Product & Variant"}
              </DialogTitle>
              <p className="text-xs text-slate-500 mt-0.5">
                {mode === "combo"
                  ? "Combos remain single commercial lines and validate against final packed bottles & jars."
                  : "Live final packed bottles & jars availability with customer pricing."}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close catalog dialog"
              className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-200 hover:text-slate-700 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="px-5 pt-3 pb-2.5 border-b border-slate-100 flex flex-wrap items-center gap-2.5">
            <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-50 text-xs">
              <button
                type="button"
                onClick={() => onModeChange("product")}
                className={`px-3 py-1 rounded-md font-semibold cursor-pointer ${
                  mode === "product" ? "bg-white text-blue-600 shadow-2xs" : "text-slate-600"
                }`}
              >
                Products
              </button>
              <button
                type="button"
                onClick={() => onModeChange("combo")}
                className={`px-3 py-1 rounded-md font-semibold cursor-pointer ${
                  mode === "combo" ? "bg-white text-emerald-700 shadow-2xs" : "text-slate-600"
                }`}
              >
                Combos
              </button>
            </div>
            <div className="relative flex-1 min-w-[180px]">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={mode === "combo" ? "Search combos..." : "Search product or variant weight..."}
                className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="p-4 overflow-y-auto space-y-2.5">
            {mode === "product" ? (
              filteredProducts.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  No matching products found.
                </div>
              ) : (
                filteredProducts.map(({ product, variant }) => {
                  const rowKey = `p:${product.id}:${variant.id}`;
                  const available = variant.availableUnits;
                  const outOfStock = !variant.mapped || available === null || available <= 0;
                  const effPrice = effectiveProductUnitPrice(variant);
                  const qty = getQty(rowKey);

                  return (
                    <div
                      key={rowKey}
                      className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border p-3 ${
                        outOfStock ? "border-rose-200 bg-rose-50/40" : "border-slate-200 bg-white hover:border-blue-300"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-14 h-14 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center shrink-0 overflow-hidden">
                          {product.image ? (
                            <img src={product.image} alt={product.name} className="w-full h-full object-contain p-1" />
                          ) : (
                            <Package className="h-6 w-6 text-slate-400" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold text-sm text-slate-900 truncate">
                            {product.name} · <span className="text-blue-700">{variant.weight}</span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-semibold text-emerald-700">
                              {isMember ? "Member:" : "Price:"} {formatInr(effPrice)}
                            </span>
                            {variant.originalPrice > effPrice && (
                              <span className="text-slate-400 line-through">{formatInr(variant.originalPrice)}</span>
                            )}
                            {!variant.mapped ? (
                              <span className="rounded-full bg-rose-100 text-rose-700 px-2 py-0.5 font-semibold">
                                Unmapped variant
                              </span>
                            ) : outOfStock ? (
                              <span className="rounded-full bg-rose-100 text-rose-700 px-2 py-0.5 font-semibold">
                                Out of Stock (0 avail.)
                              </span>
                            ) : (
                              <span className="rounded-full bg-emerald-50 text-emerald-700 px-2 py-0.5 font-medium">
                                {available} units available{variant.bottlesPerVariant > 1 ? ` (${variant.availablePackedBalance} × 1L packed)` : ""}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {!outOfStock && (
                          <input
                            type="number"
                            min={1}
                            max={available ?? undefined}
                            value={qty}
                            onChange={(e) => setQty(rowKey, Number.parseInt(e.target.value, 10))}
                            aria-label={`Quantity for ${product.name} ${variant.weight}`}
                            className="w-16 rounded-lg border border-slate-300 px-2 py-1.5 text-xs text-center font-semibold"
                          />
                        )}
                        <button
                          type="button"
                          disabled={outOfStock}
                          onClick={() => onAddProduct(product, variant, qty)}
                          className={`inline-flex items-center gap-1 px-3.5 py-2 rounded-lg text-xs font-semibold ${
                            outOfStock
                              ? "bg-slate-200 text-slate-400 cursor-not-allowed"
                              : "bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                          }`}
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {!variant.mapped ? "Unsupported" : outOfStock ? "Out of Stock" : "Add Product"}
                        </button>
                      </div>
                    </div>
                  );
                })
              )
            ) : filteredCombos.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                No matching combos found.
              </div>
            ) : (
              filteredCombos.map((combo) => {
                const rowKey = `c:${combo.id}`;
                const unavailable = !combo.supported || combo.maxBuildableUnits <= 0;
                const effPrice = effectiveComboUnitPrice(combo);
                const qty = getQty(rowKey);
                const compositionText = combo.items
                  .map((item) => `${item.quantity} × ${item.productName || item.productId} ${item.variantName || item.variantId}`)
                  .join(" + ");

                return (
                  <div
                    key={rowKey}
                    className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border p-3 ${
                      unavailable ? "border-rose-200 bg-rose-50/40" : "border-slate-200 bg-white hover:border-emerald-300"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-14 h-14 rounded-lg border border-emerald-200 bg-emerald-50 flex items-center justify-center shrink-0 overflow-hidden">
                        {combo.image ? (
                          <img src={combo.image} alt={combo.name} className="w-full h-full object-contain p-1" />
                        ) : (
                          <Layers className="h-6 w-6 text-emerald-600" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="font-semibold text-sm text-slate-900 truncate">{combo.name}</div>
                        <div className="text-xs text-slate-600 truncate">{compositionText}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold text-emerald-700">
                            {isMember ? "Member:" : "Combo:"} {formatInr(effPrice)}
                          </span>
                          {combo.originalTotalPrice > effPrice && (
                            <span className="text-slate-400 line-through">{formatInr(combo.originalTotalPrice)}</span>
                          )}
                          {!combo.supported ? (
                            <span className="rounded-full bg-rose-100 text-rose-700 px-2 py-0.5 font-semibold">
                              Missing variant mapping
                            </span>
                          ) : unavailable ? (
                            <span className="rounded-full bg-rose-100 text-rose-700 px-2 py-0.5 font-semibold">
                              Component Out of Stock
                            </span>
                          ) : (
                            <span className="rounded-full bg-emerald-50 text-emerald-700 px-2 py-0.5 font-medium">
                              Up to {combo.maxBuildableUnits} builds available
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {!unavailable && (
                        <input
                          type="number"
                          min={1}
                          max={combo.maxBuildableUnits}
                          value={qty}
                          onChange={(e) => setQty(rowKey, Number.parseInt(e.target.value, 10))}
                          aria-label={`Quantity for ${combo.name}`}
                          className="w-16 rounded-lg border border-slate-300 px-2 py-1.5 text-xs text-center font-semibold"
                        />
                      )}
                      <button
                        type="button"
                        disabled={unavailable}
                        onClick={() => onAddCombo(combo, qty)}
                        className={`inline-flex items-center gap-1 px-3.5 py-2 rounded-lg text-xs font-semibold ${
                          unavailable
                            ? "bg-slate-200 text-slate-400 cursor-not-allowed"
                            : "bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer"
                        }`}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {unavailable ? "Unavailable" : "Add Combo"}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs">
            <span className="text-slate-500">
              {selectedCount} {selectedCount === 1 ? "line" : "lines"} currently selected
            </span>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 rounded-lg bg-slate-800 text-white font-semibold hover:bg-slate-900 cursor-pointer"
            >
              Done
            </button>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}
