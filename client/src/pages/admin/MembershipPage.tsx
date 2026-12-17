import React, { useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";
import { FiEdit2, FiLayers, FiPlus, FiRefreshCw, FiTag, FiTrash2, FiUsers } from "react-icons/fi";
import { membershipApi } from "../../services/api/membershipApi";
import type { CreateMembershipInput, Membership } from "../../types/MembershipSettings";
import PageHeader from "../../components/common/PageHeader";
import Loader from "../../components/common/Loader";
import ConfirmationModal from "../../components/common/ConfirmationModal";
import MembershipCoupons from "../../components/admin/membership/MembershipCoupons";
import MembershipMembers from "../../components/admin/membership/MembershipMembers";
import MembershipPlanModal from "../../components/admin/membership/MembershipPlanModal";

const tabs = [
  { id: "members", label: "Members", icon: FiUsers },
  { id: "coupons", label: "Coupons", icon: FiTag },
  { id: "plans", label: "Plans", icon: FiLayers },
] as const;

const MembershipPage: React.FC = () => {
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("members");
  const [couponsOpened, setCouponsOpened] = useState(false);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [loading, setLoading] = useState(false);
  const plansLoaded = useRef(false);
  const [savingPlan, setSavingPlan] = useState(false);
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [editingMembership, setEditingMembership] = useState<Membership | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Membership | null>(null);

  useEffect(() => {
    if (tab !== "members" && !plansLoaded.current) {
      plansLoaded.current = true;
      void fetchMemberships();
    }
  }, [tab]);

  const fetchMemberships = async () => {
    setLoading(true);
    try {
      const data = await membershipApi.getMemberships();
      setMemberships(data);
    } catch (error) {
      console.error("Failed to fetch memberships:", error);
      toast.error("Failed to load membership plans.");
    } finally {
      setLoading(false);
    }
  };

  const openCreateModal = () => {
    setEditingMembership(null);
    setPlanModalOpen(true);
  };

  const handleEdit = (membership: Membership) => {
    setEditingMembership(membership);
    setPlanModalOpen(true);
  };

  const closePlanModal = () => {
    if (savingPlan) return;
    setPlanModalOpen(false);
    setEditingMembership(null);
  };

  const handlePlanSubmit = async (payload: CreateMembershipInput) => {
    setSavingPlan(true);
    try {
      if (editingMembership) {
        await membershipApi.updateMembership(editingMembership.id, payload);
        toast.success(`Plan "${payload.type}" updated successfully.`);
      } else {
        await membershipApi.createMembership(payload);
        toast.success(`Plan "${payload.type}" created successfully.`);
      }
      setPlanModalOpen(false);
      setEditingMembership(null);
      await fetchMemberships();
    } catch (error) {
      toast.error(editingMembership ? "Failed to update membership plan." : "Failed to create membership plan.");
      console.error("Error saving membership plan:", error);
    } finally {
      setSavingPlan(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await membershipApi.deleteMembership(target.id);
      toast.success(`Membership plan "${target.type}" deleted.`);
      await fetchMemberships();
    } catch (error) {
      toast.error("Failed to delete membership plan.");
      console.error("Error deleting membership plan:", error);
    }
  };

  const getDurationText = (duration: number) => {
    if (duration === 1) return "1 month";
    if (duration % 12 === 0) {
      const years = duration / 12;
      return years === 1 ? "1 year" : `${years} years`;
    }
    return `${duration} months`;
  };

  const getPlanDiscountPercentage = (membership: Membership) => {
    const orig = membership.originalPrice ?? membership.price;
    if (orig <= 0 || membership.price >= orig) return 0;
    return Math.round(((orig - membership.price) / orig) * 100);
  };

  return (
    <div className="container mx-auto space-y-6 px-4 py-8">
      <PageHeader
        title="Membership Management"
        description="Monitor active Kishan Parivar members, issue coupon batches, and configure subscription plans."
        actions={
          tab === "plans" && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 transition-colors cursor-pointer"
            >
              <FiPlus className="h-4 w-4" aria-hidden="true" />
              Add Plan
            </button>
          )
        }
      />

      {/* Section Tabs */}
      <div>
        <nav
          aria-label="Membership sections"
          className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-gray-200 bg-white p-1.5 shadow-sm"
        >
          {tabs.map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  setTab(id);
                  if (id === "coupons") setCouponsOpened(true);
                }}
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-all cursor-pointer ${
                  active
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{label}</span>
                {id === "plans" && plansLoaded.current && !loading && (
                  <span
                    className={`ml-0.5 rounded-full px-2 py-0.5 text-xs font-semibold ${
                      active ? "bg-blue-500/40 text-white" : "bg-gray-100 text-gray-600"
                    }`}
                  >
                    {memberships.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Members Tab */}
      {tab === "members" && <MembershipMembers />}

      {/* Coupons Tab (kept mounted once opened so in-memory Excel batch download persists) */}
      {couponsOpened && (
        <div hidden={tab !== "coupons"}>
          <MembershipCoupons plans={memberships} />
        </div>
      )}

      {/* Plans Tab */}
      {tab === "plans" && (
        <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-gray-200 bg-gray-50/50 px-6 py-4">
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold text-gray-800">
                <span>Membership Plans</span>
                {!loading && (
                  <span className="rounded-full bg-gray-200 px-2.5 py-0.5 text-xs font-semibold text-gray-700">
                    {memberships.length}
                  </span>
                )}
              </h2>
              <p className="mt-0.5 text-xs text-gray-500">
                Configure plan pricing tiers, billing durations, and storewide member discounts.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void fetchMemberships()}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 transition-colors cursor-pointer disabled:opacity-50"
            >
              <FiRefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
              Refresh
            </button>
          </div>

          {loading ? (
            <Loader text="Loading membership plans..." />
          ) : memberships.length === 0 ? (
            <div className="flex flex-col items-center justify-center p-12 text-center">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-blue-50 text-blue-600">
                <FiLayers className="h-6 w-6" aria-hidden="true" />
              </div>
              <h3 className="text-sm font-semibold text-gray-900">No membership plans found</h3>
              <p className="mt-1 max-w-sm text-xs text-gray-500">
                Create your first Kishan Parivar membership plan to start enrolling members and issuing coupon batches.
              </p>
              <button
                type="button"
                onClick={openCreateModal}
                className="mt-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 transition-colors cursor-pointer"
              >
                <FiPlus className="h-4 w-4" aria-hidden="true" />
                Create First Plan
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th scope="col" className="px-6 py-3 text-xs font-semibold uppercase tracking-wider text-gray-500">
                      Plan
                    </th>
                    <th scope="col" className="px-6 py-3 text-xs font-semibold uppercase tracking-wider text-gray-500">
                      Description
                    </th>
                    <th scope="col" className="px-6 py-3 text-xs font-semibold uppercase tracking-wider text-gray-500">
                      Price
                    </th>
                    <th scope="col" className="px-6 py-3 text-xs font-semibold uppercase tracking-wider text-gray-500">
                      Duration
                    </th>
                    <th scope="col" className="px-6 py-3 text-xs font-semibold uppercase tracking-wider text-gray-500">
                      Product Discount
                    </th>
                    <th scope="col" className="px-6 py-3 text-xs font-semibold uppercase tracking-wider text-gray-500">
                      Status
                    </th>
                    <th scope="col" className="px-6 py-3 text-right text-xs font-semibold uppercase tracking-wider text-gray-500">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 bg-white">
                  {memberships.map((membership) => {
                    const origPrice = membership.originalPrice ?? membership.price;
                    const discountPct = getPlanDiscountPercentage(membership);
                    const isActive = membership.isActive !== false;

                    return (
                      <tr key={membership.id} className="hover:bg-gray-50 transition-colors">
                        <td className="whitespace-nowrap px-6 py-4">
                          <span className="font-semibold text-gray-900">{membership.type}</span>
                        </td>
                        <td className="px-6 py-4">
                          <div
                            className="max-w-xs truncate text-gray-600"
                            title={membership.description || "No description"}
                          >
                            {membership.description || "No description"}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-6 py-4">
                          <div className="flex items-center gap-2">
                            {origPrice > membership.price && (
                              <span className="text-xs text-gray-400 line-through">
                                ₹{origPrice.toLocaleString("en-IN")}
                              </span>
                            )}
                            <span className="font-semibold text-gray-900">
                              ₹{membership.price.toLocaleString("en-IN")}
                            </span>
                            {discountPct > 0 && (
                              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 border border-emerald-200">
                                {discountPct}% off
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-gray-700">
                          {getDurationText(membership.duration)}
                        </td>
                        <td className="whitespace-nowrap px-6 py-4">
                          <span className="inline-flex items-center rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700 border border-blue-100">
                            {membership.discountPercentage}%
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-6 py-4">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold border ${
                              isActive
                                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : "bg-gray-100 text-gray-600 border-gray-200"
                            }`}
                          >
                            {isActive ? "Active" : "Inactive"}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-right">
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => handleEdit(membership)}
                              className="rounded-full bg-amber-50 p-2 text-amber-600 hover:bg-amber-100 hover:text-amber-700 transition-colors cursor-pointer"
                              title="Edit Plan"
                              aria-label={`Edit ${membership.type}`}
                            >
                              <FiEdit2 className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(membership)}
                              className="rounded-full bg-red-50 p-2 text-red-600 hover:bg-red-100 hover:text-red-700 transition-colors cursor-pointer"
                              title="Delete Plan"
                              aria-label={`Delete ${membership.type}`}
                            >
                              <FiTrash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Create / Edit Plan Modal */}
      <MembershipPlanModal
        isOpen={planModalOpen}
        editingPlan={editingMembership}
        saving={savingPlan}
        onClose={closePlanModal}
        onSubmit={handlePlanSubmit}
      />

      {/* Delete Plan Confirmation Modal */}
      <ConfirmationModal
        isOpen={deleteTarget !== null}
        title="Delete Membership Plan"
        message={`Are you sure you want to permanently delete "${deleteTarget?.type}"?\n\nExisting active members will keep their validity until expiration, but new purchases and coupon batches for this plan will stop.`}
        confirmText="Delete Plan"
        cancelText="Cancel"
        type="danger"
        onConfirm={() => void handleDeleteConfirm()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
};

export default MembershipPage;
