import api from "./api";
import type { Product, ProductStatus } from "../../types/index";
import type { outOfStockVariants } from "./dashApi";

// const BASE_URL = "http://localhost:5566/api/products";

export const productApi = {
  // CREATE a new product
  createProduct: async (product: Omit<Product, "id">) => {
    const response = await api.post(`/products/create`, product);
    return response.data as Product;
  },

  // GET all products
  getAllProducts: async (): Promise<Product[]> => {
    const response = await api.get(`/products`);
    return response.data;
  },

  getCatalogWithStockAlerts: async (): Promise<{ products: Product[]; outOfStockVariants: outOfStockVariants[] }> => {
    const { data } = await api.get('/products', { params: { includeStockAlerts: true } });
    return data;
  },

  // GET single product by ID
  getProductById: async (id: string): Promise<Product> => {
    const response = await api.get(`/products/${id}`);
    return response.data;
  },

  // PATCH product visibility status
  patchProductStatus: async (id: string, status: ProductStatus): Promise<Product> => {
    const response = await api.patch(`/products/${id}/status`, { status });
    return response.data;
  },

  // UPDATE product
  updateProduct: async (
    id: string,
    updatedProduct: Partial<Omit<Product, "id">>
  ): Promise<Product> => {
    const response = await api.put(`/products/${id}`, updatedProduct);
    return response.data;
  },

  // DELETE product
  deleteProduct: async (id: string): Promise<{ message: string }> => {
    const response = await api.delete(`/products/${id}`);
    return response.data;
  },

  // TRACEABILITY: guarded permanent product code management
  changeTraceabilityCode: async (productId: string, code: string, reason?: string) => {
    const response = await api.post(`/admin/traceability/change-code`, {
      productId,
      code,
      reason,
    });
    return response.data as {
      ok: boolean;
      productId: string;
      oldCode: string | null;
      newCode: string;
      unchanged?: boolean;
    };
  },

  // TRACEABILITY: integrity issues for a product's root link
  getTraceabilityIntegrity: async (productId: string) => {
    const response = await api.get(`/admin/traceability/integrity/${productId}`);
    return response.data as { productId: string; ok: boolean; issues: unknown[] };
  },

  // TRACEABILITY: list allocated/retired product codes
  getTraceabilityCodes: async () => {
    const response = await api.get(`/admin/traceability/codes`);
    return response.data as {
      count: number;
      codes: { code: string; productId?: string | null; retiredProductId?: string | null }[];
    };
  },

  // TRACEABILITY: reconcile roots vs products (dryRun defaults to true)
  reconcileTraceability: async (dryRun = true) => {
    const response = await api.post(`/admin/traceability/reconcile`, { dryRun });
    return response.data;
  },

  fetchProducts: async () => {
    const response = await api.get(`/products`);
    return response.data; // Assuming the products are in response.data
  },

  // Helper to convert file to Base64 Data URL
  fileToDataUrl: async (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = (err) => reject(err);
      reader.readAsDataURL(file);
    });
  },

  // UPLOAD gallery images
  uploadGalleryImages: async (files: FileList | File[]) => {
    try {
      const formData = new FormData();
      Array.from(files).forEach((file) => {
        formData.append("gallery", file);
      });
      const response = await api.post(`/products/upload-gallery`, formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      return response.data.urls as string[];
    } catch (err) {
      console.warn("Backend upload failed, falling back to local base64 Data URLs:", err);
      return Promise.all(
        Array.from(files).map((file) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(file);
          })
        )
      );
    }
  },

  // UPLOAD main image
  uploadMainImage: async (file: File) => {
    try {
      const formData = new FormData();
      formData.append("mainImage", file);
      const response = await api.post(`/products/upload-main-image`, formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      return response.data.url as string;
    } catch (err) {
      console.warn("Backend upload failed, falling back to local base64 Data URL:", err);
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
    }
  },

  // UPLOAD badge image
  uploadBadgeImage: async (file: File) => {
    try {
      const formData = new FormData();
      formData.append("badgeImage", file);
      const response = await api.post(`/products/upload-badge-image`, formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      return response.data.url as string;
    } catch (err) {
      console.warn("Backend upload failed, falling back to local base64 Data URL:", err);
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
    }
  },

  // UPLOAD multiple badge images
  uploadMultipleBadgeImages: async (files: FileList | File[]) => {
    try {
      const formData = new FormData();
      Array.from(files).forEach((file) => {
        formData.append("badgeImages", file);
      });
      const response = await api.post(`/products/upload-multiple-badge-images`, formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      return response.data.urls as string[];
    } catch (err) {
      console.warn("Backend upload failed, falling back to local base64 Data URLs:", err);
      return Promise.all(
        Array.from(files).map((file) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(file);
          })
        )
      );
    }
  },

  // UPLOAD multiple health badge images
  uploadMultipleHealthBadgeImages: async (files: FileList | File[]) => {
    try {
      const formData = new FormData();
      Array.from(files).forEach((file) => {
        formData.append("healthBadgeImages", file);
      });
      const response = await api.post(`/products/upload-multiple-health-badge-images`, formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      return response.data.urls as string[];
    } catch (err) {
      console.warn("Backend upload failed, falling back to local base64 Data URLs:", err);
      return Promise.all(
        Array.from(files).map((file) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(file);
          })
        )
      );
    }
  },
};
