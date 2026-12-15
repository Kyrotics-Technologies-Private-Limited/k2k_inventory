import { isAxiosError } from "axios";
import api from "./api";

export type StockItem =
  | "gheeBulk" | "ghee100" | "ghee250" | "ghee500"
  | "mustardSeed" | "mustardOilBulk" | "mustardOil1L" | "mustardOilCake";
export type BottleItem = Extract<StockItem, "ghee100" | "ghee250" | "ghee500" | "mustardOil1L">;
export type StockUnit = "g" | "mL" | "bottles";

export interface StockBalance {
  item: StockItem;
  unit: StockUnit;
  quantity: number;
  gramsPerLitre?: number;
}

interface StockChange extends Omit<StockBalance, "quantity"> {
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
    producedAt?: StockTimestamp;
    seedGrams?: number;
    oilGrams?: number;
    cakeGrams?: number;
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

export async function getStockMovements(signal: AbortSignal, after?: string, productionDate?: string) {
  const { data } = await api.get<MovementPage>(`${endpoint}/movements`, {
    signal,
    params: { after, productionDate },
  });
  return data;
}

export async function postStockPacking(operationId: string, counts: Partial<Record<BottleItem, number>>) {
  await api.post(`${endpoint}/movements`, { type: "packing", operationId, counts });
}

export async function postOilProduction(lot: {
  operationId?: string;
  lotId?: string;
  producedAt: string;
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

export function stockError(error: unknown, fallback: string) {
  if (isAxiosError<{ error?: string }>(error) && typeof error.response?.data?.error === "string") {
    return error.response.data.error;
  }
  return fallback;
}
