import { Outlet } from "react-router-dom";
import { Suspense } from "react";
import Sidebar from "./Sidebar";
import Loader from "../../common/Loader";

const Layout = () => {
  return (
    <div className="fixed inset-0 flex overflow-clip bg-gray-100">
      <Sidebar />

      <main className="min-w-0 flex-1 overflow-auto overscroll-contain p-6">
        <Suspense fallback={<Loader text="Loading page..." />}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  );
};

export default Layout;
