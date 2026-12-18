import api from "./api/api";
import { productApi } from "./api/productApi";
import variantApi from "./api/variantApi";

export interface ComboItemInput {
  productId: string;
  variantId: string;
  productName: string;
  variantName: string;
  quantity: number;
  unitPriceSnapshot?: number;
}

export interface ComboPricingInput {
  comboPrice: number;
  kpMemberPrice?: number | null;
  originalTotalPrice: number;
  savingsAmount?: number;
  gstPercentage?: number;
}

export interface ComboDocument {
  id: string;
  name: string;
  slug: string;
  description?: string;
  shortDescription?: string;
  origin?: string;
  sku?: string;
  warehouseName?: string;
  rank?: number;
  images: {
    main: string;
    gallery?: string[];
    banner?: string;
  };
  pricing: ComboPricingInput;
  inStock: boolean;
  items: ComboItemInput[];
  status: "active" | "draft" | "hidden";
  categoryIds?: string[];
  isBestseller?: boolean;
  isSample?: boolean;
  badges?: { image: string; text: string }[];
  healthBadges?: { image: string; title: string; description: string }[];
  createdAt?: string;
  updatedAt?: string;
}

export type ComboInput = Omit<ComboDocument, "id" | "inStock">;

export interface StockHistoryEntry {
  id: string;
  changeType: "manual_adjustment" | "order_deduction" | "order_cancellation_restock";
  previousStock: number;
  changeQuantity: number;
  newStock: number;
  referenceId: string;
  timestamp: string;
}

export interface ProductSnapshot {
  id: string;
  name: string;
  isSample?: boolean;
  variants?: { id: string; weight: string; price: number }[];
}

// const COMBOS_COLLECTION = "combos";
// const PRODUCTS_COLLECTION = "products";

/**
 * Fetch all combos through the Inventory admin API
 */
export async function getAllCombos(): Promise<ComboDocument[]> {
  const [{ data: combos }, { data: availabilityData }] = await Promise.all([
    api.get<(Partial<ComboDocument> & {
      id: string;
      title?: string;
      comboPrice?: number;
      kpMemberPrice?: number;
      originalTotalPrice?: number;
    })[]>("/admin/combos"),
    api.get<{ availability: { id: string; units?: number; inStock?: boolean }[] }>("/admin/stock/combo-availability"),
  ]);
  const inStockById = new Map(
    availabilityData.availability.map((entry) => [
      entry.id,
      typeof entry.inStock === "boolean" ? entry.inStock : (entry.units ?? 0) > 0,
    ]),
  );

  return combos.map((data) => {
    return {
      id: data.id,
      name: data.name || data.title || "",
      slug: data.slug || "",
      description: data.description || "",
      shortDescription: data.shortDescription || "",
      images: data.images || { main: "", gallery: [] },
      pricing: {
        comboPrice: data.pricing?.comboPrice ?? data.comboPrice ?? 0,
        kpMemberPrice: data.pricing?.kpMemberPrice ?? data.kpMemberPrice ?? null,
        originalTotalPrice: data.pricing?.originalTotalPrice ?? data.originalTotalPrice ?? 0,
        savingsAmount: data.pricing?.savingsAmount ?? 0,
        gstPercentage: data.pricing?.gstPercentage ?? 5,
      },
      inStock: inStockById.get(data.id) ?? false,
      items: Array.isArray(data.items) ? data.items : [],
      status: data.status || "active",
      categoryIds: Array.isArray(data.categoryIds) ? data.categoryIds : ["combo-packs"],
      isBestseller: Boolean(data.isBestseller),
      isSample: Boolean(data.isSample),
      origin: data.origin || "",
      sku: data.sku || "",
      warehouseName: data.warehouseName || "",
      rank: typeof data.rank === "number" ? data.rank : undefined,
      badges: Array.isArray(data.badges) ? data.badges : [],
      healthBadges: Array.isArray(data.healthBadges) ? data.healthBadges : [],
      createdAt: data.createdAt ?? "",
      updatedAt: data.updatedAt ?? "",
    };
  });
}

/**
 * Search active products for constituent item picker
 */
export async function getProductsForPicker(): Promise<ProductSnapshot[]> {
  const [products, allVariants] = await Promise.all([
    productApi.getAllProducts(),
    variantApi.getVariants(),
  ]);

  const variantsByProduct = new Map<string, { id: string; weight: string; price: number }[]>();
  for (const v of allVariants) {
    if (!v.productId) continue;
    const list = variantsByProduct.get(v.productId) || [];
    list.push({
      id: v.id,
      weight: v.weight || "Standard",
      price: typeof v.price === "number" ? v.price : 0,
    });
    variantsByProduct.set(v.productId, list);
  }

  return products.map((p) => {
    const embeddedVariants = Array.isArray((p as any).variants) ? (p as any).variants : [];
    const fetchedVariants = variantsByProduct.get(p.id) || [];
    return {
      id: p.id,
      name: p.name || "Product",
      isSample: Boolean(p.isSample),
      variants: embeddedVariants.length > 0 ? embeddedVariants : fetchedVariants,
    };
  });
}

/**
 * Create a new Combo document via admin API
 */
export async function createCombo(input: ComboInput): Promise<string> {
  const { data } = await api.post<{ id: string }>("/admin/combos", input);
  return data.id;
}

/** Update combo details and composition. */
export async function updateCombo(comboId: string, input: Partial<ComboInput>): Promise<void> {
  await api.put(`/admin/combos/${encodeURIComponent(comboId)}`, input);
}

/**
 * Fetch stock history audit log for a combo
 */
export async function getComboStockHistory(comboId: string): Promise<StockHistoryEntry[]> {
  const { data } = await api.get<StockHistoryEntry[]>(
    `/admin/combos/${encodeURIComponent(comboId)}/stock-history`
  );
  return data;
}

/**
 * Delete a Combo document
 */
export async function deleteCombo(comboId: string): Promise<void> {
  await api.delete(`/admin/combos/${encodeURIComponent(comboId)}`);
}
