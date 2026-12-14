import { db } from "./firebase/firebase";
import api from "./api/api";
import {
  collection,
  doc,
  getDocs,
  setDoc,
  deleteDoc,
  query,
  orderBy,
  updateDoc,
  serverTimestamp,
} from "firebase/firestore";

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
  availableUnits: number;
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

export type ComboInput = Omit<ComboDocument, "id" | "availableUnits">;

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

const COMBOS_COLLECTION = "combos";
const PRODUCTS_COLLECTION = "products";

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
    api.get<{ availability: { id: string; units: number }[] }>("/admin/stock/combo-availability"),
  ]);
  const available = new Map(availabilityData.availability.map((entry) => [entry.id, entry.units]));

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
      availableUnits: available.get(data.id) ?? 0,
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
  const productsRef = collection(db, PRODUCTS_COLLECTION);
  const snapshot = await getDocs(productsRef);
  
  // For each product, also query its variants subcollection if variants aren't embedded
  const products = await Promise.all(
    snapshot.docs.map(async (d) => {
      const data = d.data();
      let variants = Array.isArray(data.variants) ? data.variants : [];

      if (variants.length === 0) {
        try {
          const variantsRef = collection(db, PRODUCTS_COLLECTION, d.id, "variants");
          const variantsSnap = await getDocs(variantsRef);
          variants = variantsSnap.docs.map((vDoc) => {
            const vData = vDoc.data();
            return {
              id: vDoc.id,
              weight: vData.weight || "Standard",
              price: typeof vData.price === "number" ? vData.price : 0,
            };
          });
        } catch (e) {
          console.warn(`Failed to fetch subcollection variants for product ${d.id}`, e);
        }
      }

      return {
        id: d.id,
        name: data.name || "Product",
        isSample: Boolean(data.isSample),
        variants,
      };
    })
  );

  return products;
}

/**
 * Create a new Combo document in Firestore
 */
export async function createCombo(input: ComboInput): Promise<string> {
  const combosRef = collection(db, COMBOS_COLLECTION);
  const newComboRef = doc(combosRef);
  const comboId = newComboRef.id;

  const comboData: Record<string, any> = {
    title: input.name,
    name: input.name,
    slug: input.slug,
    description: input.description || "",
    shortDescription: input.shortDescription || "",
    images: input.images,
    comboPrice: Number(input.pricing.comboPrice) || 0,
    kpMemberPrice: input.pricing.kpMemberPrice ? Number(input.pricing.kpMemberPrice) : null,
    originalTotalPrice: Number(input.pricing.originalTotalPrice) || 0,
    pricing: {
      comboPrice: Number(input.pricing.comboPrice) || 0,
      kpMemberPrice: input.pricing.kpMemberPrice ? Number(input.pricing.kpMemberPrice) : null,
      originalTotalPrice: Number(input.pricing.originalTotalPrice) || 0,
      savingsAmount: Number(input.pricing.savingsAmount) || 0,
      gstPercentage: Number(input.pricing.gstPercentage) || 5,
    },
    items: input.items || [],
    status: input.status || "active",
    categoryIds: input.categoryIds || ["combo-packs"],
    isBestseller: Boolean(input.isBestseller),
    isSample: Boolean(input.isSample),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if ((input as any).origin) comboData.origin = (input as any).origin;
  if ((input as any).sku) comboData.sku = (input as any).sku;
  if ((input as any).warehouseName) comboData.warehouseName = (input as any).warehouseName;
  if ((input as any).rank !== undefined && (input as any).rank !== null) comboData.rank = (input as any).rank;
  if ((input as any).badges && (input as any).badges.length > 0) comboData.badges = (input as any).badges;
  if ((input as any).healthBadges && (input as any).healthBadges.length > 0) comboData.healthBadges = (input as any).healthBadges;

  await setDoc(newComboRef, comboData);

  return comboId;
}

/** Update combo details and composition. */
export async function updateCombo(comboId: string, input: Partial<ComboInput>): Promise<void> {
  await updateDoc(doc(db, COMBOS_COLLECTION, comboId), {
    ...input,
    ...(input.name ? { title: input.name } : {}),
    ...(input.pricing?.comboPrice !== undefined ? { comboPrice: input.pricing.comboPrice } : {}),
    ...(input.pricing?.kpMemberPrice !== undefined ? { kpMemberPrice: input.pricing.kpMemberPrice } : {}),
    ...(input.pricing?.originalTotalPrice !== undefined ? { originalTotalPrice: input.pricing.originalTotalPrice } : {}),
    updatedAt: serverTimestamp(),
  });
}

/**
 * Fetch stock history audit log for a combo
 */
export async function getComboStockHistory(comboId: string): Promise<StockHistoryEntry[]> {
  const historyRef = collection(db, COMBOS_COLLECTION, comboId, "stockHistory");
  const q = query(historyRef, orderBy("timestamp", "desc"));
  const snapshot = await getDocs(q);

  return snapshot.docs.map((docSnap) => {
    const d = docSnap.data();
    let ts = d.timestamp;
    if (ts && typeof ts.toDate === "function") {
      ts = ts.toDate().toISOString();
    } else {
      ts = new Date().toISOString();
    }
    return {
      id: docSnap.id,
      changeType: d.changeType || "manual_adjustment",
      previousStock: d.previousStock ?? 0,
      changeQuantity: d.changeQuantity ?? 0,
      newStock: d.newStock ?? 0,
      referenceId: d.referenceId || "",
      timestamp: String(ts),
    };
  });
}

/**
 * Delete a Combo document
 */
export async function deleteCombo(comboId: string): Promise<void> {
  await deleteDoc(doc(db, COMBOS_COLLECTION, comboId));
}
