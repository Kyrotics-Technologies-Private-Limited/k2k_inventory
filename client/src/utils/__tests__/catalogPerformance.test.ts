import { describe, expect, it, vi } from "vitest";
import { productApi } from "../../services/api/productApi";

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("../../services/api/api", () => ({ default: api }));

describe("Inventory catalog performance contract", () => {
  it("requests catalog and variant alerts together without the dashboard endpoint", async () => {
    const response = { products: [{ id: "ghee", stockStatus: "low_stock" }], outOfStockVariants: [{ product: "Ghee", variant: "100g" }] };
    api.get.mockClear().mockResolvedValueOnce({ data: response });
    expect(await productApi.getCatalogWithStockAlerts()).toEqual(response);
    expect(api.get).toHaveBeenCalledExactlyOnceWith("/products", { params: { includeStockAlerts: true } });
  });
  it("keeps the existing product-array API unchanged for other screens", async () => {
    const products = [{ id: "ghee" }];
    api.get.mockClear().mockResolvedValueOnce({ data: products });
    expect(await productApi.getAllProducts()).toEqual(products);
    expect(api.get).toHaveBeenCalledExactlyOnceWith("/products");
  });
});
