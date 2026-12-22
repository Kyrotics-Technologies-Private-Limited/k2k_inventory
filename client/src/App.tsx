import { lazy, Suspense } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import Layout from "./components/admin/layout/Layout";
import Loader from "./components/common/Loader";
const AdminDashboard = lazy(() => import("./pages/admin/AdminDashboard"));
const AdminProducts = lazy(() => import("./pages/admin/AdminProducts"));
const ProductDetailsPage = lazy(() => import("./pages/admin/ProductDetailsPage"));
const AdminOrders = lazy(() => import("./pages/admin/AdminOrders"));
const AdminCustomers = lazy(() => import("./pages/admin/AdminCustomers"));
const MembershipPage = lazy(() => import("./pages/admin/MembershipPage"));
import { ToastContainer, Bounce } from "react-toastify";
const VariantDetailsPage = lazy(() => import("./pages/admin/VariantDetailsPage"));
const VariantEditPage = lazy(() => import("./pages/admin/VariantEditPage"));
const AdminOrderDetailsPage = lazy(() => import("./pages/admin/AdminOrderDetails"));
const AdminSignupLogin = lazy(() => import("./pages/admin/AdminSignupLogin"));
const AdminLogin = lazy(() => import("./pages/admin/AdminLogin"));
import ProtectedRoute from "./utils/ProtectedRoute";
const CustomerDetailsPage = lazy(() => import("./pages/admin/CustomerDetailsPage"));
const ForgotPassword = lazy(() => import("./pages/admin/ForgotPassword"));
const OutOfStockPage = lazy(() => import("./pages/admin/OutOfStockPage"));
const FinanceAnalysis = lazy(() => import("./pages/admin/FinanceAnalysis"));
const ProductAnalysis = lazy(() => import("./pages/admin/ProductAnalysis"));
const Reports = lazy(() => import("./pages/admin/Reports"));
const CategoryManagement = lazy(() => import("./pages/admin/CategoryManagement"));
const AdminCombos = lazy(() => import("./pages/admin/AdminCombos"));
const StockManagement = lazy(() => import("./pages/admin/StockManagement"));
const VendorDirectory = lazy(() => import("./pages/admin/AdminVendors").then(m => ({ default: m.VendorDirectory })));
const VendorProfile = lazy(() => import("./pages/admin/AdminVendors").then(m => ({ default: m.VendorProfile })));
const VendorEditor = lazy(() => import("./pages/admin/AdminVendors").then(m => ({ default: m.VendorEditor })));
const VendorReceiptEditor = lazy(() => import("./pages/admin/AdminVendors").then(m => ({ default: m.VendorReceiptEditor })));
const ProcurementDirectory = lazy(() => import("./pages/admin/AdminVendors").then(m => ({ default: m.ProcurementDirectory })));
const ProcurementDetails = lazy(() => import("./pages/admin/AdminVendors").then(m => ({ default: m.ProcurementDetails })));
const ProcurementEditor = lazy(() => import("./pages/admin/AdminVendors").then(m => ({ default: m.ProcurementEditor })));
const DistributorDirectory = lazy(() => import("./pages/admin/AdminDistributors").then(m => ({ default: m.DistributorDirectory })));
const DistributorProfile = lazy(() => import("./pages/admin/AdminDistributors").then(m => ({ default: m.DistributorProfile })));
const DistributorEditor = lazy(() => import("./pages/admin/AdminDistributors").then(m => ({ default: m.DistributorEditor })));
const CreateOfflineOrder = lazy(() => import("./pages/admin/CreateOfflineOrder"));
const CreateAssistedOrder = lazy(() => import("./pages/admin/CreateAssistedOrder"));

function App() {
  return (
    <BrowserRouter>
      <ToastContainer
        position="top-right"
        autoClose={5000}
        hideProgressBar={false}
        newestOnTop={false}
        closeOnClick={true}
        rtl={false}
        pauseOnFocusLoss
        draggable
        pauseOnHover
        theme="light"
        style={{ marginTop: "3rem" }}
        className="!top-[3rem]"
        transition={Bounce}
      />

      <Suspense fallback={<Loader fullscreen text="Loading page..." />}>
      <Routes>
        {/* Public Routes */}
        <Route path="/admin/login" element={<AdminLogin />} />
        <Route path="/admin/signup" element={<AdminSignupLogin />} />
        <Route path="/admin/forgot-password" element={<ForgotPassword />} />

        {/* Protected Admin Routes */}
        <Route
          path="/admin"
          element={
            <ProtectedRoute>
              <Layout />
            </ProtectedRoute>
          }
        >
          {/* Dashboard */}
          <Route
            index
            element={
              <AdminDashboard />
            }
          />
          <Route
            path="dashboard"
            element={
              <AdminDashboard />
            }
          />

          {/* Products and Variants */}
          <Route
            path="products"
            element={
              <AdminProducts />
            }
          />
          <Route
            path="products/:id"
            element={
              <ProductDetailsPage />
            }
          />
          <Route
            path="categories"
            element={
              <CategoryManagement />
            }
          />
          <Route
            path="combos"
            element={
              <AdminCombos />
            }
          />
          <Route
            path="variants/:id"
            element={
              <VariantDetailsPage />
            }
          />
          <Route
            path="variants/:id/edit"
            element={
              <VariantEditPage />
            }
          />
          <Route
            path="products/:productId/variants"
            element={
              <VariantDetailsPage />
            }
          />
          <Route
            path="products/:productId/variants/:variantId/edit"
            element={
              <VariantEditPage />
            }
          />

          {/* Vendors */}
          <Route path="vendors" element={<VendorDirectory />} />
          <Route path="vendors/new" element={<VendorEditor />} />
          <Route path="vendors/:vendorId" element={<VendorProfile />} />
          <Route path="vendors/:vendorId/edit" element={<VendorEditor />} />
          <Route path="vendors/:vendorId/procurement" element={<VendorReceiptEditor />} />
          <Route path="vendors/:vendorId/receipts/new" element={<VendorReceiptEditor />} />

          {/* Procurements */}
          <Route path="procurements" element={<ProcurementDirectory />} />
          <Route path="procurements/new" element={<ProcurementEditor />} />
          <Route path="procurements/:procurementId" element={<ProcurementDetails />} />
          <Route path="procurements/:procurementId/edit" element={<ProcurementEditor />} />
          <Route path="stock-management" element={<StockManagement />} />

          {/* Distributors */}
          <Route path="distributors" element={<DistributorDirectory />} />
          <Route path="distributors/new" element={<DistributorEditor />} />
          <Route path="distributors/:distributorId" element={<DistributorProfile />} />
          <Route path="distributors/:distributorId/edit" element={<DistributorEditor />} />

          {/* Orders */}
          <Route
            path="orders"
            element={
              <AdminOrders />
            }
          />
          <Route
            path="orders/new-offline"
            element={
              <CreateOfflineOrder />
            }
          />
          <Route
            path="orders/new-assisted"
            element={
              <CreateAssistedOrder />
            }
          />
          <Route
            path="orders/:orderId"
            element={
              <AdminOrderDetailsPage />
            }
          />

          {/* Customers */}
          <Route
            path="customers"
            element={
              <AdminCustomers />
            }
          />
          <Route
            path="membership"
            element={
              <MembershipPage />
            }
          />
          <Route
            path="customers/:customerId"
            element={
              <CustomerDetailsPage />
            }
          />
          <Route
            path="out-of-stock"
            element={
              <OutOfStockPage />
            }
          />
          <Route
            path="finance"
            element={
              <FinanceAnalysis />
            }
          />
          <Route
            path="product-analysis"
            element={
              <ProductAnalysis />
            }
          />
          <Route
            path="reports"
            element={
              <Reports />
            }
          />
        </Route>

        {/* Aliases for Orders / My Orders */}
        <Route path="/orders" element={<Navigate to="/admin/orders" replace />} />
        <Route path="/orders/:orderId" element={<Navigate to="/admin/orders/:orderId" replace />} />
        <Route path="/my-orders" element={<Navigate to="/admin/orders" replace />} />
        <Route path="/my-orders/:orderId" element={<Navigate to="/admin/orders/:orderId" replace />} />

        {/* Root redirect */}
        <Route path="/" element={<Navigate to="/admin" replace />} />

        {/* Catch all other routes */}
        <Route path="*" element={<Navigate to="/admin" replace />} />
      </Routes>
      </Suspense>
    </BrowserRouter>
  );
}

export default App;
