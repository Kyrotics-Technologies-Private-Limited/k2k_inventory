import React, { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  MagnifyingGlassIcon,
  FunnelIcon,
  EnvelopeIcon,
  PhoneIcon,
  UserCircleIcon,
  ArrowDownTrayIcon,
} from "@heroicons/react/24/outline";

import api from "../../services/api/api";
import PageHeader from "../../components/common/PageHeader";
import Loader from "../../components/common/Loader";

interface Customer {
  id: string;
  name: string;
  email: string;
  phone: string;
  authMissing?: boolean;
  historicalProfileIds: string[];
  joinDate: string;
  orders: number;
  totalSpent: number;
  lastOrder: string | null;
  status: "active" | "inactive" | "new";
  location: string;
  membership?: {
    type: string;
    active: boolean;
    expiresAt: Date;
    discountPercentage: number;
  };
}

const CustomersManagement: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [membershipFilter, setMembershipFilter] = useState<string>("all");
  const [showAllCustomers, setShowAllCustomers] = useState(false);
  const [revenueFilter, setRevenueFilter] = useState<boolean>(false);

  // Handle URL parameters for revenue filtering
  useEffect(() => {
    const revenueFromUrl = searchParams.get('revenue');
    if (revenueFromUrl === 'true') {
      setRevenueFilter(true);
    }
  }, [searchParams]);

  // Fetch customers from backend API
  useEffect(() => {
    const controller = new AbortController();
    const fetchCustomers = async () => {
      setLoading(true);
      try {
        // Use absolute backend URL in dev if needed
        const apiUrl = "/admin/users?view=customers";
        const res = await api.get(apiUrl, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (!Array.isArray(res.data)) {
          throw new Error("API did not return an array of users");
        }

        // Older API instances may still return archived profiles in the list.
        const ids = new Set(res.data.map(user => user.id));
        const history = new Map<string, string[]>();
        const visible = res.data.filter(user => {
          const parent = user.adminArchivedUnder;
          if (!parent || parent === user.id || !ids.has(parent) || user.authMissing === false) return true;
          history.set(parent, [...(history.get(parent) || []), user.id]);
          return false;
        });
        const now = Date.now();
        const usersWithMemberships: Customer[] = visible.map((user: any) => {
          const expiresAt = new Date(user.membershipEndISO);
          const active = (user.isMember ?? user.isKpMember) === true && expiresAt.getTime() > now;
          const discount = user.discountPercentage;
          return {
            id: user.id,
            name: user.name || "Profile incomplete",
            email: user.email || "",
            phone: user.phone || user.contactPhone || "",
            authMissing: user.authMissing,
            historicalProfileIds: [...new Set<string>([...(user.historicalProfileIds || []), ...(history.get(user.id) || [])])],
            joinDate: user.joinDate,
            orders: user.ordersCount || 0,
            totalSpent: user.totalSpent || 0,
            lastOrder: user.lastOrder || null,
            status: user.status || "active",
            location: user.location || "",
            membership: active ? {
              type: user.membershipType || "Kishan Parivar Member",
              active, expiresAt,
              discountPercentage: Number.isFinite(discount) && discount >= 0 && discount <= 100 ? discount : 0,
            } : undefined,
          };
        });

        setCustomers(usersWithMemberships);
      } catch (error: any) {
        if (controller.signal.aborted || error?.name === "CanceledError" || error?.name === "AbortError") return;
        console.error("Failed to fetch customers:", error);
        setCustomers([]);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    fetchCustomers();
    return () => controller.abort();
  }, []);

  const { sortedCustomers, memberCount, nonMemberCount, membershipRate } = useMemo(() => {
    const sorted = [...customers].sort(
      (a, b) => new Date(b.joinDate).getTime() - new Date(a.joinDate).getTime()
    );
    let members = 0;
    for (const c of sorted) {
      if (c.membership?.active) members += 1;
    }
    const nonMembers = sorted.length - members;
    const rate = sorted.length > 0 ? Math.round((members / sorted.length) * 100) : 0;
    return {
      sortedCustomers: sorted,
      memberCount: members,
      nonMemberCount: nonMembers,
      membershipRate: rate,
    };
  }, [customers]);

  const filteredCustomers = useMemo(() => {
    const phoneQuery = searchTerm.replace(/[\s()-]/g, "");
    const localPhone = phoneQuery.match(/^(?:\+?91|0)?([6-9]\d{9})$/)?.[1];
    const searchLower = searchTerm.toLowerCase();
    return sortedCustomers.filter((customer) => {
      const revenueMatch = !revenueFilter || (customer.orders > 0 && customer.totalSpent > 0);
      const matchesSearch =
        customer.name.toLowerCase().includes(searchLower) ||
        customer.email.toLowerCase().includes(searchLower) ||
        (localPhone ? customer.phone === "+91" + localPhone : customer.phone.includes(phoneQuery));
      const matchesStatus = statusFilter === "all" || customer.status === statusFilter;
      const matchesMembership =
        membershipFilter === "all" ||
        (membershipFilter === "member" && customer.membership?.active) ||
        (membershipFilter === "non-member" && !customer.membership?.active);
      return revenueMatch && matchesSearch && matchesStatus && matchesMembership;
    });
  }, [sortedCustomers, revenueFilter, searchTerm, statusFilter, membershipFilter]);

  // Show only latest 10 customers by default, unless showAllCustomers is true or filters are applied
  const hasActiveFilters = searchTerm || statusFilter !== "all" || membershipFilter !== "all" || revenueFilter;
  const displayCustomers = (showAllCustomers || hasActiveFilters) 
    ? filteredCustomers 
    : filteredCustomers.slice(0, 10);

  const viewCustomerDetails = (customerId: string) => {
    navigate(`/admin/customers/${customerId}`);
  };

  const handleExportExcel = async () => {
    try {
    if (filteredCustomers.length === 0) return;
    const exportData = filteredCustomers.map((customer) => ({
      "Customer ID": customer.id,
      Name: customer.name,
      Email: customer.email,
      Phone: customer.phone,
      "Join Date": customer.joinDate ? new Date(customer.joinDate).toLocaleDateString() : "",
      "Membership Type": customer.membership?.active ? customer.membership.type : "Non-Member",
      "Membership Status": customer.membership?.active ? "Active" : "Inactive",
      "Membership Expires": customer.membership?.active ? customer.membership.expiresAt.toLocaleDateString() : "N/A",
      "Discount Percentage": customer.membership?.active ? `${customer.membership.discountPercentage}%` : "0%",
      Orders: customer.orders,
      "Total Spent": customer.totalSpent,
      "Last Order": customer.lastOrder ? new Date(customer.lastOrder).toLocaleDateString() : "",
      Status: customer.status.charAt(0).toUpperCase() + customer.status.slice(1),
      Location: customer.location,
    }));
    const [XLSX, { saveAs }] = await Promise.all([import("xlsx"), import("file-saver")]);
    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Customers");
    const excelBuffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
    const data = new Blob([excelBuffer], { type: "application/octet-stream" });
    saveAs(data, `customers_${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch (error) {
      console.error("Excel export failed:", error);
      window.alert("Could not export Excel. Please try again.");
    }
  };

  return (
    <div className="container mx-auto space-y-6 px-4 py-8">
      <PageHeader
        title={revenueFilter ? "Revenue Customers" : "Customers Management"}
        description={
          revenueFilter
            ? "Customers who have placed revenue-generating orders"
            : "Manage and analyze your customer base"
        }
        actions={
          <div className="mt-4 sm:mt-0 flex space-x-3">
            {revenueFilter && (
              <button
                type="button"
                className="button inline-flex items-center px-4 py-2 border border-gray-300 rounded-md shadow-sm text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 cursor-pointer"
                onClick={() => {
                  setRevenueFilter(false);
                  navigate("/admin/customers", { replace: true });
                }}
              >
                Clear Revenue Filter
              </button>
            )}
            <button
              type="button"
              className="button inline-flex items-center px-4 py-2 border border-gray-300 rounded-md shadow-sm text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 cursor-pointer"
              onClick={handleExportExcel}
              disabled={filteredCustomers.length === 0}
            >
              <ArrowDownTrayIcon className="h-5 w-5 mr-2" />
              Export
            </button>
          </div>
        }
      />

      {/* Membership Summary */}
      <div className="mb-6 bg-white shadow rounded-lg p-4">
        <h3 className="text-lg font-semibold text-gray-800 mb-4">Membership Overview</h3>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div 
            className="text-center p-3 bg-blue-50 rounded-lg cursor-pointer hover:bg-blue-100 transition-colors"
            onClick={() => {
              setMembershipFilter('all');
              setStatusFilter('all');
              setRevenueFilter(false);
              setSearchTerm('');
              setShowAllCustomers(true);
            }}
          >
            <p className="text-2xl font-bold text-blue-600">{customers.length}</p>
            <p className="text-sm text-blue-600">Total Customers</p>
          </div>
          <div 
            className="text-center p-3 bg-purple-50 rounded-lg cursor-pointer hover:bg-purple-100 transition-colors"
            onClick={() => {
              setMembershipFilter('member');
              setShowAllCustomers(true);
            }}
          >
            <p className="text-2xl font-bold text-purple-600">
              {memberCount}
            </p>
            <p className="text-sm text-purple-600">Kishanparivar Members</p>
          </div>
          <div 
            className="text-center p-3 bg-gray-50 rounded-lg cursor-pointer hover:bg-gray-100 transition-colors"
            onClick={() => {
              setMembershipFilter('non-member');
              setShowAllCustomers(true);
            }}
          >
            <p className="text-2xl font-bold text-gray-600">
              {nonMemberCount}
            </p>
            <p className="text-sm text-gray-600">Non-Members</p>
          </div>
          <div className="text-center p-3 bg-green-50 rounded-lg">
            <p className="text-2xl font-bold text-green-600">
              {membershipRate}%
            </p>
            <p className="text-sm text-green-600">Membership Rate</p>
          </div>
        </div>
      </div>

      {/* Filters and Search */}
      <div className="mb-6 bg-white shadow rounded-lg p-4">
        <div className="sm:flex sm:items-center space-y-3 sm:space-y-0 sm:space-x-4">
          <div className="relative flex-1">
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
              <MagnifyingGlassIcon className="h-5 w-5 text-gray-400" />
            </div>
            <input
              type="text"
              className="block w-full pl-10 pr-3 py-2 border border-gray-300 rounded-md leading-5 bg-white placeholder-gray-500 focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm"
              placeholder="Search customers by name, email or phone..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <div className="flex items-center">
            <FunnelIcon className="h-5 w-5 text-gray-400 mr-2" />
            <select
              className="button block w-full pl-3 pr-10 py-2 text-base border border-gray-300 focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm rounded-md"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="new">New</option>
            </select>
          </div>
          <div className="flex items-center">
            <FunnelIcon className="h-5 w-5 text-gray-400 mr-2" />
            <select
              className="button block w-full pl-3 pr-10 py-2 text-base border border-gray-300 focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm rounded-md"
              value={membershipFilter}
              onChange={(e) => setMembershipFilter(e.target.value)}
            >
              <option value="all">All Customers</option>
              <option value="member">Kishanparivar Members</option>
              <option value="non-member">Non-Members</option>
            </select>
          </div>
        </div>
      </div>

      {/* Customers Table */}
      <div className="bg-white shadow rounded-lg overflow-hidden">
        {loading ? (
          <Loader text="Loading customers..." />
        ) : displayCustomers.length === 0 ? (
          <div className="text-center p-12">
            <p className="text-gray-500">
              No customers found matching your criteria
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th
                    scope="col"
                    className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                  >
                    Customer
                  </th>
                  <th
                    scope="col"
                    className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                  >
                    Contact
                  </th>
                  <th
                    scope="col"
                    className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                  >
                    Joined
                  </th>
                  <th
                    scope="col"
                    className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                  >
                    Membership
                  </th>
                  <th
                    scope="col"
                    className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                  >
                    Status
                  </th>
                  <th
                    scope="col"
                    className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider"
                  >
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {displayCustomers.map((customer) => (
                  <tr key={customer.id} className="hover:bg-gray-50">
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="flex items-center">
                        <div className="flex items-center">
                          <UserCircleIcon className="flex-shrink-0 h-10 w-10 text-gray-400 mr-3" />
                          <div>
                            <div
                              className="text-sm font-medium text-gray-900 hover:text-blue-600 cursor-pointer"
                              onClick={() => viewCustomerDetails(customer.id)}
                              title="View Details"
                            >
                              {customer.name}
                            </div>
                            <div className="text-sm text-gray-500">
                              {customer.authMissing ? "No linked Firebase account" : customer.location}
                            </div>
                            {customer.historicalProfileIds.map((id, index) => (
                              <button key={id} type="button"
                                className="block text-xs text-blue-600 hover:underline"
                                onClick={() => viewCustomerDetails(id)}>
                                View previous profile &amp; orders
                                {customer.historicalProfileIds.length > 1 && ` (${index + 1})`}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm text-gray-900 flex items-center">
                        <EnvelopeIcon className="flex-shrink-0 h-4 w-4 text-gray-400 mr-2" />
                        {customer.email}
                      </div>
                      <div className="text-sm text-gray-500 flex items-center mt-1">
                        <PhoneIcon className="flex-shrink-0 h-4 w-4 text-gray-400 mr-2" />
                        {customer.phone || "Unavailable"}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm text-gray-500">
                        {customer.joinDate ? new Date(customer.joinDate).toLocaleDateString() : "Unavailable"}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      {customer.membership?.active ? (
                        <div className="flex flex-col">
                          <span className="px-2 inline-flex text-xs leading-5 font-semibold rounded-full bg-purple-100 text-purple-800 mb-1">
                            {customer.membership.type}
                          </span>
                          <div className="text-xs text-gray-500">
                            <div>Expires: {customer.membership.expiresAt.toLocaleDateString()}</div>
                            <div>Discount: {customer.membership.discountPercentage}%</div>
                          </div>
                        </div>
                      ) : (
                        <span className="px-2 inline-flex text-xs leading-5 font-semibold rounded-full bg-gray-100 text-gray-600">
                          Non-Member
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span
                        className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${customer.status === "active"
                            ? "bg-green-100 text-green-800"
                            : customer.status === "new"
                              ? "bg-blue-100 text-blue-800"
                              : "bg-gray-100 text-gray-800"
                          }`}
                      >
                        {customer.status.charAt(0).toUpperCase() +
                          customer.status.slice(1)}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                      <div className="flex justify-end space-x-3">
                        <button
                          onClick={() => viewCustomerDetails(customer.id)}
                          className="button text-blue-600 hover:text-blue-900"
                          title="View Details"
                        >
                          {/* <PencilIcon className="h-5 w-5" /> */}
                        </button>
                        <button
                          onClick={() => viewCustomerDetails(customer.id)}
                          className="button bg-blue-600 text-white hover:bg-blue-700 border border-blue-600 px-3 py-1 rounded"
                          title="View Orders"
                        >
                          View Orders
                        </button>
                        {/* <button
                          onClick={() => console.log("Delete", customer.id)}
                          className="text-red-600 hover:text-red-900"
                          title="Delete Customer"
                        >
                          <TrashIcon className="h-5 w-5" />
                        </button> */}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* View More Button and Pagination */}
      <div className="mt-4 flex items-center justify-between">
        <div className="text-sm text-gray-500">
          {hasActiveFilters ? (
            <>
              Showing <span className="font-medium">{displayCustomers.length}</span> of{" "}
              <span className="font-medium">{filteredCustomers.length}</span>{" "}
              filtered customers
            </>
          ) : (
            <>
              Showing <span className="font-medium">{displayCustomers.length}</span> of{" "}
              <span className="font-medium">{customers.length}</span>{" "}
              customers
              {!showAllCustomers && filteredCustomers.length > 10 && (
                <span className="text-blue-600 ml-2">
                  (Latest 10 customers)
                </span>
              )}
            </>
          )}
        </div>
        <div className="flex space-x-2">
          {!hasActiveFilters && !showAllCustomers && filteredCustomers.length > 10 && (
            <button
              onClick={() => setShowAllCustomers(true)}
              className="button px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors text-sm font-medium"
            >
              View All Customers
            </button>
          )}
          {!hasActiveFilters && showAllCustomers && (
            <button
              onClick={() => setShowAllCustomers(false)}
              className="button px-4 py-2 bg-gray-600 text-white rounded-md hover:bg-gray-700 transition-colors text-sm font-medium"
            >
              Show Latest 10
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default CustomersManagement;
