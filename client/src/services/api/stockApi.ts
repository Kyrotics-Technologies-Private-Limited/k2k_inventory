import { isAxiosError } from "axios";
import api from "./api";

export type StockItem =
  | "gheeBulk" | "ghee100" | "ghee250" | "ghee500"
  | "mustardSeed" | "mustardOilBulk" | "mustardOil1L" | "mustardOilCake";
export type BottleItem = Extract<StockItem, "ghee100" | "ghee250" | "ghee500" | "mustardOil1L">;
export type StockUnit = "g" | "mL" | "bottles" | "units";
export type OilCakePaymentStatus = "Paid" | "Non Paid";

export interface StockBalance {
  item: StockItem;
  unit: StockUnit;
  quantity: number;
  gramsPerLitre?: number;
}

interface StockChange {
  item: string;
  unit: StockUnit;
  delta: number;
  before: number;
  after: number;
}

type StockTimestamp = string | { _seconds: number; _nanoseconds: number }
  | { seconds: number; nanoseconds: number };

export interface StockMovement {
  id: string;
  type: string;
  postedAt: StockTimestamp;
  source: { procurementId?: string; lotId?: string; movementId?: string; orderId?: string } | null;
  details: {
    productionDate?: string;
    producedAt?: StockTimestamp;
    seedGrams?: number;
    oilGrams?: number;
    cakeGrams?: number;
    saleDate?: string;
    pricePerKg?: number;
    totalPrice?: number;
    buyerName?: string;
    buyerPhone?: string;
    paymentStatus?: OilCakePaymentStatus;
    notes?: string;
    receivedKg?: number;
    conversion?: StockConversion & { millilitres: number };
    reason?: string;
  };
  changes: StockChange[];
}

interface MovementPage {
  movements: StockMovement[];
  nextCursor: string | null;
}

export type StockConversion =
  | { method: "measured"; millilitres: number }
  | { method: "factor"; millilitresPerKg: number };

const endpoint = "/admin/stock";

export async function getStockBalances(signal: AbortSignal) {
  const { data } = await api.get<{ balances: StockBalance[] }>(`${endpoint}/balances`, { signal });
  return data.balances;
}

export async function getStockMovements(
  signal: AbortSignal,
  options?: {
    after?: string;
    productionDate?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    pipeline?: "ghee" | "mustard-oil";
  },
) {
  const { data } = await api.get<MovementPage>(`${endpoint}/movements`, {
    signal,
    params: {
      after: options?.after || undefined,
      productionDate: options?.productionDate || undefined,
      startDate: options?.startDate || undefined,
      endDate: options?.endDate || undefined,
      limit: options?.limit,
      pipeline: options?.pipeline,
    },
  });
  return data;
}

export async function getOilCakeSales(
  signal: AbortSignal,
  options?: {
    after?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    all?: boolean;
  },
) {
  const { data } = await api.get<{ sales: StockMovement[]; nextCursor: string | null }>(`${endpoint}/oil-cake-sales`, {
    signal,
    params: {
      after: options?.after || undefined,
      startDate: options?.startDate || undefined,
      endDate: options?.endDate || undefined,
      limit: options?.limit,
      all: options?.all ? "true" : undefined,
    },
  });
  return data;
}

export async function postStockPacking(operationId: string, counts: Partial<Record<BottleItem, number>>) {
  await api.post(`${endpoint}/movements`, { type: "packing", operationId, counts });
}

export async function postOilProduction(lot: {
  operationId?: string;
  lotId?: string;
  productionDate: string;
  seedGrams: number;
  oilGrams: number;
  cakeGrams: number;
  conversion?: StockConversion;
}) {
  const { data } = await api.post<{ replayed: boolean }>(`${endpoint}/movements`, {
    type: "production", ...lot,
  });
  return data;
}

export async function postOilCakeSale(sale: {
  operationId: string;
  saleDate: string;
  cakeGrams: number;
  pricePerKg: number;
  totalPrice: number;
  buyerName: string;
  buyerPhone?: string;
  paymentStatus: OilCakePaymentStatus;
}) {
  const { data } = await api.post<{ replayed: boolean }>(`${endpoint}/movements`, {
    type: "oilCakeSale",
    ...sale,
  });
  return data;
}

export async function updateOilCakeSale(
  saleId: string,
  sale: {
    saleDate: string;
    cakeGrams: number;
    pricePerKg: number;
    totalPrice: number;
    buyerName: string;
    buyerPhone?: string;
    paymentStatus: OilCakePaymentStatus;
  },
) {
  const { data } = await api.put<{ id: string; details: StockMovement["details"] }>(
    `${endpoint}/oil-cake-sales/${encodeURIComponent(saleId)}`,
    sale,
  );
  return data;
}

export function stockError(error: unknown, fallback: string) {
  if (isAxiosError<{ error?: string }>(error) && typeof error.response?.data?.error === "string") {
    return error.response.data.error;
  }
  return fallback;
}
