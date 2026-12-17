import { isAxiosError } from "axios";
import api from "./api";

export type CouponStatus = "active" | "disabled" | "redeemed" | "expired";

interface Coupon {
  id: string;
  batchId: string | null;
  batchNumber: string | null;
  planName: string;
  codeLast4: string;
  code: string | null;
  status: CouponStatus;
  expiresAt: string | null;
  validThrough: string | null;
  redeemedAt: string | null;
  redeemedByUid: string | null;
}

interface CouponPage {
  items: Coupon[];
  nextCursor: string | null;
}

export async function getCoupons(cursor?: string, limit?: number) {
  const { data } = await api.get<CouponPage>("/membership/coupons", { params: { cursor, limit } });
  return data;
}

export async function issueCoupons(input: {
  planId: string;
  quantity: number;
  validThrough?: string;
}) {
  const { data } = await api.post<{ batchNumber: string; codes: string[]; expiresAt: string | null; validThrough: string }>(
    "/membership/coupons", input,
  );
  return data;
}

export async function disableCouponBatch(id: string) {
  const { data } = await api.post<{ disabledCount: number }>(
    "/membership/coupon-batches/" + encodeURIComponent(id) + "/disable",
  );
  return data.disabledCount;
}

export async function disableCoupon(id: string) {
  await api.post("/membership/coupons/" + encodeURIComponent(id) + "/disable");
}

export async function getCouponError(error: unknown, fallback: string) {
  if (!isAxiosError(error)) return fallback;
  try {
    const data = error.response?.data;
    const body = data instanceof Blob ? JSON.parse(await data.text()) : data;
    return typeof body?.error === "string" ? body.error : fallback;
  } catch {
    return fallback;
  }
}
