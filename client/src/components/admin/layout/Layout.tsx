import { Outlet } from "react-router-dom";
import Sidebar from "./Sidebar";

const Layout = () => {
  return (
    <div className="fixed inset-0 flex overflow-clip bg-gray-100">
      <Sidebar />

      <main className="min-w-0 flex-1 overflow-auto overscroll-contain p-6">
        <Outlet />
      </main>
    </div>
  );
};

export default Layout;
