import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import Layout from "./components/admin/layout/Layout";
import AdminDashboard from "./pages/admin/AdminDashboard";
import AdminProducts from "./pages/admin/AdminProducts";
import ProductDetailsPage from "./pages/admin/ProductDetailsPage";
import AdminOrders from "./pages/admin/AdminOrders";
import AdminCustomers from "./pages/admin/AdminCustomers";
import MembershipPage from "./pages/admin/MembershipPage";
import { ToastContainer, Bounce } from "react-toastify";
import VariantDetailsPage from "./pages/admin/VariantDetailsPage";
import VariantEditPage from "./pages/admin/VariantEditPage";
import AdminOrderDetailsPage from "./pages/admin/AdminOrderDetails";
import AdminSignupLogin from "./pages/admin/AdminSignupLogin";
import AdminLogin from "./pages/admin/AdminLogin";
import ProtectedRoute from "./utils/ProtectedRoute";
import CustomerDetailsPage from "./pages/admin/CustomerDetailsPage";
import ForgotPassword from "./pages/admin/ForgotPassword";
import OutOfStockPage from "./pages/admin/OutOfStockPage";
import FinanceAnalysis from "./pages/admin/FinanceAnalysis";
import ProductAnalysis from "./pages/admin/ProductAnalysis";
import Reports from "./pages/admin/Reports";
import CategoryManagement from "./pages/admin/CategoryManagement";
import AdminCombos from "./pages/admin/AdminCombos";
import StockManagement from "./pages/admin/StockManagement";
import {
  VendorDirectory, VendorProfile, VendorEditor, VendorReceiptEditor, ProcurementDirectory, ProcurementDetails, ProcurementEditor,
} from "./pages/admin/AdminVendors";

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
              <ProtectedRoute>
                <AdminDashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="dashboard"
            element={
              <ProtectedRoute>
                <AdminDashboard />
              </ProtectedRoute>
            }
          />

          {/* Products and Variants */}
          <Route
            path="products"
            element={
              <ProtectedRoute>
                <AdminProducts />
              </ProtectedRoute>
            }
          />
          <Route
            path="products/:id"
            element={
              <ProtectedRoute>
                <ProductDetailsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="categories"
            element={
              <ProtectedRoute>
                <CategoryManagement />
              </ProtectedRoute>
            }
          />
          <Route
            path="combos"
            element={
              <ProtectedRoute>
                <AdminCombos />
              </ProtectedRoute>
            }
          />
          <Route
            path="variants/:id"
            element={
              <ProtectedRoute>
                <VariantDetailsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="variants/:id/edit"
            element={
              <ProtectedRoute>
                <VariantEditPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="products/:productId/variants"
            element={
              <ProtectedRoute>
                <VariantDetailsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="products/:productId/variants/:variantId/edit"
            element={
              <ProtectedRoute>
                <VariantEditPage />
              </ProtectedRoute>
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
          <Route path="stock-management" element={<StockManagement />} />

          {/* Orders */}
          <Route
            path="orders"
            element={
              <ProtectedRoute>
                <AdminOrders />
              </ProtectedRoute>
            }
          />
          <Route
            path="orders/:orderId"
            element={
              <ProtectedRoute>
                <AdminOrderDetailsPage />
              </ProtectedRoute>
            }
          />

          {/* Customers */}
          <Route
            path="customers"
            element={
              <ProtectedRoute>
                <AdminCustomers />
              </ProtectedRoute>
            }
          />
          <Route
            path="membership"
            element={
              <ProtectedRoute>
                <MembershipPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="customers/:customerId"
            element={
              <ProtectedRoute>
                <CustomerDetailsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="out-of-stock"
            element={
              <ProtectedRoute>
                <OutOfStockPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="finance"
            element={
              <ProtectedRoute>
                <FinanceAnalysis />
              </ProtectedRoute>
            }
          />
          <Route
            path="product-analysis"
            element={
              <ProtectedRoute>
                <ProductAnalysis />
              </ProtectedRoute>
            }
          />
          <Route
            path="reports"
            element={
              <ProtectedRoute>
                <Reports />
              </ProtectedRoute>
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
    </BrowserRouter>
  );
}

export default App;
