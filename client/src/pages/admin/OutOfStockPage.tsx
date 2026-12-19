import React, { useEffect, useMemo, useRef, useState } from "react";
import { productApi } from "../../services/api/productApi";
import variantApi from "../../services/api/variantApi";
import type { Product } from "../../types";
import type { Variant } from "../../types/variant";
import { useNavigate, useLocation, Link } from "react-router-dom";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import Loader from "../../components/common/Loader";
import PageHeader from "../../components/common/PageHeader";

const OutOfStockPage: React.FC = () => {
  const [products, setProducts] = useState<Product[]>([]);
  const [variantsMap, setVariantsMap] = useState<Record<string, Variant[]>>({});
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();
  const location = useLocation();
  const loaded = useRef(false);

  const fetchProductsAndVariants = async () => {
    setLoading(true);
    try {
      const [allProducts, allVariants] = await Promise.all([productApi.getAllProducts(), variantApi.getVariants()]);
      setProducts(allProducts);
      
      // Fetch all variants in a single bulk request instead of N parallel requests

      
      const map: Record<string, Variant[]> = {};
      allProducts.forEach((product) => {
        map[product.id] = [];
      });
      
      allVariants.forEach((variant) => {
        if (map[variant.productId]) {
          map[variant.productId].push(variant);
        }
      });
      
      setVariantsMap(map);
      
    } catch (err) {
      console.error('Error fetching data:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!loaded.current || location.state?.refreshVariants) {
      loaded.current = true;
      void fetchProductsAndVariants();
    }
    if (location.state?.refreshVariants) {
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location.state, location.pathname, navigate]);

  // Filter active, non-sample products with out of stock (<= 0) or low stock (1..5) packaged stock
  const allProblemVariants = useMemo(() => {
    const filtered = products
      .filter((product) => {
        const status = (product.status || "active").toLowerCase();
        return !product.isSample && status !== "disabled" && status !== "draft";
      })
      .map((product) => {
        const variants = variantsMap[product.id] || [];
        const outOfStock = variants.filter((v) => (v.packagedStock ?? 0) <= 0);
        const lowStock = variants.filter(
          (v) => (v.packagedStock ?? 0) > 0 && (v.packagedStock ?? 0) <= 5
        );
        return {
          ...product,
          outOfStock,
          lowStock,
        };
      })
      .filter((p) => (p.outOfStock?.length ?? 0) > 0 || (p.lowStock?.length ?? 0) > 0);

    const list = filtered.flatMap((product) => [
      ...product.outOfStock.map((variant) => ({
        ...variant,
        product,
        issueType: 'outOfStock' as const,
      })),
      ...product.lowStock.map((variant) => ({
        ...variant,
        product,
        issueType: 'lowStock' as const,
      })),
    ]);

    list.sort((a, b) => {
      if (a.issueType === 'outOfStock' && b.issueType === 'lowStock') return -1;
      if (a.issueType === 'lowStock' && b.issueType === 'outOfStock') return 1;
      return 0;
    });

    return list;
  }, [products, variantsMap]);

  // Export to Excel function (must be after allProblemVariants is defined)
  const handleExportExcel = async () => {
    try {
    if (allProblemVariants.length === 0) {
      alert('No data to export');
      return;
    }
    const exportData = allProblemVariants.map((variant: any) => ({
      Product: variant.product.name,
      Category: variant.product.category || "—",
      Variant: variant.weight || 'Unnamed Variant',
      'Stock Status': variant.issueType === 'outOfStock' ? 'Out of Stock' : 'Low Stock',
      'Packaged Stock': variant.issueType === 'outOfStock' ? 0 : (variant.packagedStock ?? 0)
    }));
    const [XLSX, { saveAs }] = await Promise.all([import("xlsx"), import("file-saver")]);
    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Out of Stock");
    const excelBuffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
    const data = new Blob([excelBuffer], { type: "application/octet-stream" });
    const fileName = `out_of_stock_${new Date().toISOString().slice(0, 10)}.xlsx`;
    saveAs(data, fileName);
    } catch (error) {
      console.error("Excel export failed:", error);
      window.alert("Could not export Excel. Please try again.");
    }
  };

  return (
    <div className="container mx-auto space-y-6 px-4 py-8">
      <PageHeader
        title="Out of Stock & Low Stock Products"
        onBack={() => navigate('/admin/products')}
        backText="Back to Products"
        actions={
          <button
            onClick={fetchProductsAndVariants}
            disabled={loading}
            className="flex items-center px-3 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed font-medium text-sm cursor-pointer"
          >
            <ArrowPathIcon className={`w-4 h-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        }
      />
      {loading ? (
        <Loader text="Loading products and variants..." />
      ) : allProblemVariants.length === 0 ? (
        <div className="text-gray-500">All products are sufficiently stocked.</div>
      ) : (
        <div className="bg-white rounded-lg shadow overflow-hidden">
          <div className="flex justify-end p-4">
            <button
              onClick={handleExportExcel}
              className="px-4 py-2 bg-green-600 text-white rounded hover:bg-green-700 transition flex items-center gap-2 cursor-pointer"
            >
              Export to Excel
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Product
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Category
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Variant
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Stock Status
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Packaged Stock
                  </th>
                  <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {allProblemVariants.map((variant, variantIdx) => {
                  const stockItem = variant.warehouseStock?.item || "";
                  const stockLink = stockItem.startsWith("ghee")
                    ? "/admin/stock-management?pipeline=ghee"
                    : stockItem.startsWith("mustardOil")
                      ? "/admin/stock-management?pipeline=mustard-oil"
                      : "/admin/stock-management";
                  return (
                    <tr 
                      key={`${variant.id || variantIdx}-${variant.issueType}`} 
                      className={variant.issueType === 'outOfStock' ? 'hover:bg-red-50' : 'hover:bg-yellow-50'}
                    >
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="flex items-center">
                        {variant.product.images?.main && (
                          <img
                            src={variant.product.images.main}
                            alt={variant.product.name}
                            className="w-10 h-10 object-cover rounded mr-3 border"
                          />
                        )}
                        <div>
                          <div className="text-sm font-medium text-gray-900">{variant.product.name}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm text-gray-900 capitalize">{variant.product.category || "—"}</div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="flex items-center">
                        <div>
                          <span className="text-sm text-gray-900">
                            {variant.weight || 'Unnamed Variant'}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                        variant.issueType === 'outOfStock' 
                          ? 'bg-red-100 text-red-800' 
                          : 'bg-yellow-100 text-yellow-800'
                      }`}>
                        {variant.issueType === 'outOfStock' ? 'Out of Stock' : 'Low Stock'}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                      {variant.issueType === 'outOfStock' ? 0 : (variant.packagedStock ?? 0)}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-right text-sm">
                      <Link
                        to={stockLink}
                        className="text-xs font-semibold text-blue-600 hover:underline"
                      >
                        Manage Stock →
                      </Link>
                    </td>
                  </tr>
                );
              })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default OutOfStockPage;
