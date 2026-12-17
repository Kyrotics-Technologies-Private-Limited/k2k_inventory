import api from "./api";
import { cachedGet, invalidateRequestCache } from "./requestCache";
import type {
  Category,
  CategoryFormData,
  CategoryProduct,
  ProductReorderItem,
  ReorderItem,
} from "../../types/category";

const CATEGORY_CACHE_TTL_MS = 30_000;

export const categoryApi = {
  getAll: async (params?: {
    active?: boolean;
    showInMenu?: boolean;
    tree?: boolean;
  }, signal?: AbortSignal): Promise<Category[]> => {
    const cacheKey = `categories:list:${JSON.stringify(params || {})}`;
    return cachedGet<Category[]>(cacheKey, "/categories", {
      config: { params },
      ttlMs: CATEGORY_CACHE_TTL_MS,
      signal,
    });
  },

  getById: async (id: string): Promise<Category> => {
    const response = await api.get<Category>(`/categories/${id}`);
    return response.data;
  },

  create: async (data: CategoryFormData): Promise<Category> => {
    const response = await api.post<Category>("/categories", data);
    invalidateRequestCache("categories:");
    return response.data;
  },

  update: async (
    id: string,
    data: Partial<CategoryFormData> & { isActive?: boolean; parentCategoryId?: string | null }
  ): Promise<Category> => {
    const response = await api.put<Category>(`/categories/${id}`, data);
    invalidateRequestCache("categories:");
    return response.data;
  },

  delete: async (id: string): Promise<{ message: string; id: string }> => {
    const response = await api.delete(`/categories/${id}`);
    invalidateRequestCache("categories:");
    return response.data;
  },

  reorder: async (items: ReorderItem[]): Promise<{ message: string; count: number }> => {
    const response = await api.put("/categories/reorder", items);
    invalidateRequestCache("categories:");
    return response.data;
  },

  getProducts: async (categoryId: string): Promise<CategoryProduct[]> => {
    const response = await api.get<CategoryProduct[]>(`/categories/${categoryId}/products`);
    return response.data;
  },

  assignProduct: async (
    categoryId: string,
    productId: string,
    opts?: { isFeatured?: boolean }
  ): Promise<unknown> => {
    const response = await api.post(`/categories/${categoryId}/products`, {
      productId,
      ...opts,
    });
    invalidateRequestCache("categories:");
    return response.data;
  },

  removeProduct: async (
    categoryId: string,
    productId: string
  ): Promise<{ removed: boolean }> => {
    const response = await api.delete(`/categories/${categoryId}/products/${productId}`);
    invalidateRequestCache("categories:");
    return response.data;
  },

  reorderProducts: async (
    categoryId: string,
    items: ProductReorderItem[]
  ): Promise<{ message: string }> => {
    const response = await api.put(`/categories/${categoryId}/products/reorder`, items);
    invalidateRequestCache("categories:");
    return response.data;
  },

  patchMembership: async (
    categoryId: string,
    productId: string,
    data: { isFeatured?: boolean; sortOrder?: number }
  ): Promise<unknown> => {
    const response = await api.patch(
      `/categories/${categoryId}/products/${productId}`,
      data
    );
    invalidateRequestCache("categories:");
    return response.data;
  },

  rebuildManifest: async (): Promise<unknown> => {
    const response = await api.post("/catalog/manifest/rebuild");
    invalidateRequestCache("categories:");
    return response.data;
  },

  /** @deprecated Use getAll — kept for existing admin pages */
  getAllCategories: async (signal?: AbortSignal): Promise<Category[]> => {
    return categoryApi.getAll(undefined, signal);
  },
};

export type { Category };
