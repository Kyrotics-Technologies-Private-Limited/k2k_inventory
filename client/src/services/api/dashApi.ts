import api from "./api";

// Preserve the date selected in the calendar rather than converting midnight to UTC.
export const dashboardCalendarDate = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export interface outOfStockVariants {
  product: string;
  variant: string;
  image?: string | null;
}

export interface StockVariant {
  product: string;
  variant: string;
  packagedStock: number;
  image?: string | null;
}

export interface ActiveProductSummary {
  id: string;
  name: string;
  category: string;
  image?: string | null;
  totalStock: number;
  variants: {
    id: string;
    name: string;
    weight: string;
    price: number;
    packagedStock: number;
  }[];
  unitsSoldPeriod: number;
  unitsSold3M: number;
  revenuePeriod: number;
}

export interface OverstockVariant extends StockVariant {
  category?: string;
}

export interface DashboardStatsResponse {
  totalRevenue: number;
  monthlyRevenue: number;
  monthlyOrders: number;
  totalOrders: number;
  totalCustomers: number;
  revenueCustomers: number;
  orderStatusCounts: {
    placed: number;
    processing: number;
    shipped: number;
    'out for delivery': number;
    delivered: number;
    cancelled: number;
    returned: number;
    returning: number;
    'return requested': number;
    lost: number;
  };
  revenueByCategory: Record<string, number>;
  salesByCategory: Record<string, number>;
  revenueChart: {
    date: string;
    revenue: number;
  }[];
  outOfStockVariants: outOfStockVariants[];
  bestsellersLast3Months: { productId: string; productName: string; totalSold: number; image?: string | null }[];
  top5BestsellersLast3Months: { productId: string; productName: string; totalSold: number; image?: string | null }[];
  quickSellersLastWeek: { productId: string; productName: string; totalSold: number; image?: string | null; variants?: { variantId: string; variantName: string; totalSold: number }[] }[];
  leastSellersLast3Months: { productId: string; productName: string; totalSold: number; image?: string | null }[];
  slowMoversLastWeek: { productId: string; productName: string; totalSold: number; image?: string | null; variants?: { variantId: string; variantName: string; totalSold: number }[] }[];
  lowStockVariants: StockVariant[];
  overstockVariants: OverstockVariant[];
  demandingProducts: { productId: string; productName: string; image?: string | null; lastWeekSales: number; percentile: number }[];
  activeProducts?: ActiveProductSummary[];
}

// API call function
export const fetchDashboardStats = async (
  startDate?: string,
  endDate?: string
): Promise<DashboardStatsResponse> => {
  const params = new URLSearchParams();
  if (startDate) params.append('startDate', startDate);
  if (endDate) params.append('endDate', endDate);

  const queryString = params.toString();
  const url = `/dashboard/stats${queryString ? `?${queryString}` : ''}`;

  const response = await api.get<DashboardStatsResponse>(url);
  return response.data;
};
