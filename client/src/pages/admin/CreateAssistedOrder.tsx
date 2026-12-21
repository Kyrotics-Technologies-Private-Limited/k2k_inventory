import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "react-toastify";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Layers,
  Link2,
  MapPin,
  Package,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Truck,
  X,
} from "lucide-react";
import api from "../../services/api/api";
import { orderApi } from "../../services/api/orderApi";
import type {
  AssistedCatalogCombo,
  AssistedCatalogProduct,
  AssistedCatalogVariant,
  AssistedCustomerProfile,
  AssistedOrderSummary,
  AssistedPricingSnapshot,
  AssistedQuoteResponse,
  AssistedSpecialDiscount,
  CustomerAddress,
} from "../../types/order";
import { PaymentLinkSuccessModal } from "../../components/admin/assisted/PaymentLinkSuccessModal";
import {
  buildAssistedPricingPreview,
  buildInitialCustomerProfile,
  calculateDraftSpecialDiscountAmount,
  formatInr,
  formatSavedAddressOptionLabel,
  pickDefaultSavedAddress,
  resolveAssistedComboUnitPrice,
  resolveAssistedVariantUnitPrice,
  type RawCustomerListRecord,
} from "../../utils/assistedOrder";

interface SelectedLine {
  key: string;
  itemType: "product" | "combo";
  productId?: string;
  variantId?: string;
  comboId?: string;
  name: string;
  subtitle: string;
  composition?: string;
  image: string | null;
  catalogUnitPrice: number;
  originalPrice: number;
  memberPrice: number | null;
  gstPercentage: number;
  quantity: number;
  availableUnits: number | null;
  physicalDemandPerUnit: Record<string, number>;
  supported: boolean;
}

const INDIAN_STATES = [
  "West Bengal",
  "Andhra Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Delhi",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jammu and Kashmir",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Ladakh",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Puducherry",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
];

const inputClass =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 shadow-2xs transition placeholder:text-slate-400 hover:border-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15";

const readOnlyInputClass =
  "w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none";

function makeRequestId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `astreq_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
  }
  return `astreq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function extractApiError(err: unknown, fallback: string) {
  const anyErr = err as {
    response?: {
      status?: number;
      data?: {
        code?: string;
        message?: string;
        error?: string;
        orderId?: string;
        orderNumber?: string;
        recoverable?: boolean;
        shortages?: Array<{ item: string; required: number; available: number | null }>;
      };
    };
    message?: string;
  };
  const data = anyErr?.response?.data;
  const status = anyErr?.response?.status;
  return {
    message:
      data?.message ||
      data?.error ||
      (status === 404
        ? "Assisted order backend endpoint returned 404. Ensure local Inventory server (PORT 5568) is running the latest code."
        : anyErr?.message || fallback),
    code: data?.code || null,
    orderId: data?.orderId || null,
    orderNumber: data?.orderNumber || null,
    recoverable: Boolean(data?.recoverable),
    shortages: Array.isArray(data?.shortages) ? data.shortages : null,
  };
}

function SectionBadge({ num }: { num: number }) {
  return (
    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-600 text-[11px] font-bold text-white">
      {num}
    </span>
  );
}

function AssistedPricingSummary({
  loading,
  error,
  pricing,
  isEstimate = false,
  missingHint = "",
}: {
  loading: boolean;
  error: string;
  pricing: AssistedPricingSnapshot | null;
  isEstimate?: boolean;
  missingHint?: string;
}) {
  const hasMembershipDiscount = Boolean(pricing && (pricing.kpDiscountPercentage ?? 0) > 0 && pricing.kpDiscountAmount > 0);
  const membershipDiscountAmt = pricing
    ? (pricing.membershipDiscountAmount ?? (hasMembershipDiscount ? pricing.kpDiscountAmount : 0))
    : 0;
  const specialDiscountAmt = pricing?.specialDiscountAmount ?? 0;
  const totalDiscountAmt = Math.round((membershipDiscountAmt + specialDiscountAmt + Number.EPSILON) * 100) / 100;
  const preSpecial = pricing?.preSpecialSubtotal ?? (pricing ? pricing.subtotal + specialDiscountAmt : 0);
  const displayGrossSubtotal = pricing
    ? hasMembershipDiscount
      ? Math.round((preSpecial + membershipDiscountAmt + Number.EPSILON) * 100) / 100
      : preSpecial
    : 0;
  const totalGstAmt = pricing?.totalTaxAmount ?? 0;
  const taxableAmt = pricing?.totalTaxableAmount ?? (pricing ? Math.max(0, pricing.subtotal - totalGstAmt) : 0);

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/40 p-4 h-full flex flex-col justify-between">
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
            Section C · Pricing &amp; GST Summary
          </h3>
          <div className="flex items-center gap-2">
            {loading && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
                Verifying…
              </span>
            )}
            {!loading && isEstimate && pricing && (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                Estimated Preview
              </span>
            )}
            <span className="text-xs font-semibold text-blue-600">
              {pricing?.taxRegime === "inter_state"
                ? "Interstate (IGST)"
                : pricing?.taxRegime === "intra_state"
                  ? "Intrastate (CGST + SGST)"
                  : "Auto-calculated"}
            </span>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-800"
          >
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-600 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {!pricing ? (
          loading ? (
            <div className="flex items-center gap-2 rounded-lg bg-white border border-slate-200 p-4 text-xs text-slate-600">
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
              Calculating backend prices, discounts, GST, and delivery…
            </div>
          ) : !error ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-white p-5 text-center text-xs text-slate-500">
              Add a product or combo above to view automatic pricing, discounts &amp; GST totals.
            </div>
          ) : null
        ) : (
          <dl className="space-y-2 text-xs">
            <div className="flex justify-between gap-3 text-slate-600">
              <dt>Product Subtotal (Incl. GST)</dt>
              <dd className="font-semibold tabular-nums text-slate-900">{formatInr(displayGrossSubtotal)}</dd>
            </div>
            <div className="flex justify-between gap-3 text-emerald-700">
              <dt>
                Membership Discount
                {hasMembershipDiscount && pricing.kpDiscountPercentage ? ` (${pricing.kpDiscountPercentage}%)` : ""}
              </dt>
              <dd className="font-semibold tabular-nums">
                {membershipDiscountAmt > 0 ? `− ${formatInr(membershipDiscountAmt)}` : formatInr(0)}
              </dd>
            </div>
            <div className={`flex justify-between gap-3 ${specialDiscountAmt > 0 ? "text-amber-700" : "text-slate-600"}`}>
              <dt>
                Special Discount
                {specialDiscountAmt > 0
                  ? ` (${
                      pricing.specialDiscountType === "percentage"
                        ? `${pricing.specialDiscountValue}%`
                        : formatInr(pricing.specialDiscountValue ?? 0)
                    })`
                  : ""}
              </dt>
              <dd className="font-semibold tabular-nums">
                {specialDiscountAmt > 0 ? `− ${formatInr(specialDiscountAmt)}` : formatInr(0)}
              </dd>
            </div>
            {pricing.specialDiscountReason && (
              <div className="flex justify-between gap-3 text-[11px] text-slate-500">
                <dt>Discount Reason</dt>
                <dd className="max-w-[65%] text-right truncate" title={pricing.specialDiscountReason}>
                  {pricing.specialDiscountReason}
                </dd>
              </div>
            )}

            <div className="flex justify-between gap-3 border-t border-slate-200 pt-2 text-slate-700">
              <dt>Total Discount</dt>
              <dd className="font-semibold tabular-nums text-emerald-700">
                {totalDiscountAmt > 0 ? `− ${formatInr(totalDiscountAmt)}` : formatInr(0)}
              </dd>
            </div>
            <div className="flex justify-between gap-3 text-slate-700">
              <dt className="font-semibold">Subtotal After Discount</dt>
              <dd className="font-semibold tabular-nums text-slate-900">{formatInr(pricing.subtotal)}</dd>
            </div>

            <div className="border-t border-slate-200 pt-2 space-y-2">
              <div className="flex justify-between gap-3 text-slate-600">
                <dt>Taxable Amount (Excl. GST)</dt>
                <dd className="font-medium tabular-nums text-slate-900">{formatInr(taxableAmt)}</dd>
              </div>
              {pricing.taxRegime === "inter_state" ? (
                <div className="flex justify-between gap-3 text-slate-600">
                  <dt>IGST (Included)</dt>
                  <dd className="font-medium tabular-nums text-slate-900">
                    {formatInr(pricing.igstAmount ?? totalGstAmt)}
                  </dd>
                </div>
              ) : (
                <>
                  <div className="flex justify-between gap-3 text-slate-600">
                    <dt>CGST (Included)</dt>
                    <dd className="font-medium tabular-nums text-slate-900">
                      {formatInr(pricing.cgstAmount ?? totalGstAmt / 2)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3 text-slate-600">
                    <dt>SGST (Included)</dt>
                    <dd className="font-medium tabular-nums text-slate-900">
                      {formatInr(pricing.sgstAmount ?? totalGstAmt / 2)}
                    </dd>
                  </div>
                </>
              )}
              <div className="flex justify-between gap-3 font-medium text-slate-700">
                <dt>Total GST (Included in product prices)</dt>
                <dd className="tabular-nums text-slate-900">{formatInr(totalGstAmt)}</dd>
              </div>
              <div className="flex justify-between gap-3 text-slate-600">
                <dt>Delivery Charges</dt>
                <dd className="font-semibold text-emerald-700">
                  {pricing.shipping > 0 ? formatInr(pricing.shipping) : "₹0.00 (Free)"}
                </dd>
              </div>
            </div>
          </dl>
        )}
      </div>

      {pricing && (
        <div className="mt-3 border-t border-slate-300 pt-3 flex items-center justify-between gap-3">
          <div>
            <div className="text-sm font-bold text-slate-900">Final Payable Amount</div>
            <div className="text-[11px] text-slate-500">
              {isEstimate
                ? `GST-inclusive · ${missingHint || "Complete customer & address to verify with backend"}`
                : loading
                  ? "GST-inclusive · Verifying with backend…"
                  : "GST-inclusive · Backend validated"}
            </div>
          </div>
          <div className="text-2xl font-bold tabular-nums text-blue-700">{formatInr(pricing.total)}</div>
        </div>
      )}
    </div>
  );
}

export default function CreateAssistedOrder() {
  const navigate = useNavigate();

  const [initialLoading, setInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [customers, setCustomers] = useState<RawCustomerListRecord[]>([]);
  const [products, setProducts] = useState<AssistedCatalogProduct[]>([]);
  const [combos, setCombos] = useState<AssistedCatalogCombo[]>([]);
  const [stockBalances, setStockBalances] = useState<Record<string, number>>({});

  // Form 1 — Customer Information (searchable combobox + auto-filled fields)
  const [customerDropdownOpen, setCustomerDropdownOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState("");
  const [selectedCustomerId, setSelectedCustomerId] = useState("");
  const [customerProfile, setCustomerProfile] = useState<AssistedCustomerProfile | null>(null);
  const [customerLoading, setCustomerLoading] = useState(false);
  const customerBoxRef = useRef<HTMLDivElement | null>(null);
  const customerFetchSeqRef = useRef(0);

  // Form 2 — Delivery Address
  const [savedAddresses, setSavedAddresses] = useState<CustomerAddress[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState("");
  const [addingNewAddress, setAddingNewAddress] = useState(false);
  const [editingSavedAddress, setEditingSavedAddress] = useState(false);
  const isEditingOrAddingAddress = addingNewAddress || editingSavedAddress;
  const [newAddress, setNewAddress] = useState({
    name: "",
    phone: "",
    appartment: "",
    address: "",
    landmark: "",
    city: "",
    state: "West Bengal",
    country: "India",
    pincode: "",
  });
  const [savingAddress, setSavingAddress] = useState(false);
  const [serviceabilityState, setServiceabilityState] = useState<{
    loading: boolean;
    pincode: string;
    serviceable: boolean | null;
    error: string;
  }>({ loading: false, pincode: "", serviceable: null, error: "" });

  // Form 3 — Products & Combos (inline selectors)
  const [selectedLines, setSelectedLines] = useState<SelectedLine[]>([]);
  const [quickProductId, setQuickProductId] = useState("");
  const [quickVariantId, setQuickVariantId] = useState("");
  const [quickComboId, setQuickComboId] = useState("");

  // Form 4 — Special Discount & Authoritative Quote
  const [draftDiscountType, setDraftDiscountType] = useState<AssistedSpecialDiscount["type"]>("percentage");
  const [draftDiscountValue, setDraftDiscountValue] = useState("");
  const [draftDiscountReason, setDraftDiscountReason] = useState("");
  const [draftDiscountError, setDraftDiscountError] = useState("");
  const [appliedSpecialDiscount, setAppliedSpecialDiscount] = useState<AssistedSpecialDiscount | null>(null);

  const [quote, setQuote] = useState<AssistedQuoteResponse | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState("");
  const quoteSeqRef = useRef(0);
  const requestIdRef = useRef("");

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [recoverableOrder, setRecoverableOrder] = useState<{
    orderId: string;
    orderNumber?: string | null;
    message: string;
  } | null>(null);
  const [retryingLink, setRetryingLink] = useState(false);

  // Success Dialog
  const [createdSummary, setCreatedSummary] = useState<AssistedOrderSummary | null>(null);
  const [sendingSms, setSendingSms] = useState(false);
  const [smsSent, setSmsSent] = useState(false);

  const loadInitialData = useCallback(() => {
    setInitialLoading(true);
    setLoadError("");
    return Promise.all([
      api.get<RawCustomerListRecord[]>("/admin/users?view=customers", { skipRemoteFallback: true } as any),
      orderApi.getAssistedCatalog(),
    ])
      .then(([usersRes, catalogRes]) => {
        const rawUsers = Array.isArray(usersRes.data) ? usersRes.data : [];
        const eligible = rawUsers.filter(
          (u) =>
            !(u as RawCustomerListRecord & { authMissing?: boolean }).authMissing &&
            !u.disabled &&
            u.status !== "disabled" &&
            !u.adminArchivedUnder &&
            u.profileStatus !== "missing"
        );
        setCustomers(eligible);

        const prods = catalogRes.products || [];
        const cmbs = catalogRes.combos || [];
        setProducts(prods);
        setCombos(cmbs);
        setStockBalances(catalogRes.stockBalances || {});

        setQuickProductId((prev) => (prev && prods.some((p) => p.id === prev) ? prev : ""));
        setQuickComboId((prev) => (prev && cmbs.some((c) => c.id === prev) ? prev : ""));
      })
      .catch((err) => {
        setLoadError(extractApiError(err, "Failed to load customers and catalog.").message);
      })
      .finally(() => {
        setInitialLoading(false);
      });
  }, []);

  useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  // Keep quickVariantId synchronized when quickProductId or products change
  const quickSelectedProduct = useMemo(
    () => products.find((p) => p.id === quickProductId) || null,
    [products, quickProductId]
  );

  useEffect(() => {
    if (!quickSelectedProduct || quickSelectedProduct.variants.length === 0) {
      setQuickVariantId("");
      return;
    }
    setQuickVariantId((prev) =>
      prev && quickSelectedProduct.variants.some((v) => v.id === prev) ? prev : ""
    );
  }, [quickSelectedProduct]);

  const quickSelectedVariant = useMemo(
    () => quickSelectedProduct?.variants.find((v) => v.id === quickVariantId) || null,
    [quickSelectedProduct, quickVariantId]
  );

  const quickSelectedCombo = useMemo(
    () => combos.find((c) => c.id === quickComboId) || null,
    [combos, quickComboId]
  );

  // Close customer dropdown on click outside
  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      if (customerBoxRef.current && !customerBoxRef.current.contains(event.target as Node)) {
        setCustomerDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, []);

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    return customers
      .filter((c) => {
        if (!q) return true;
        const phoneStr = String(c.phone || "").toLowerCase();
        return (
          String(c.name || "").toLowerCase().includes(q) ||
          String(c.email || "").toLowerCase().includes(q) ||
          phoneStr.includes(q) ||
          (digits.length >= 3 && phoneStr.replace(/\D/g, "").includes(digits))
        );
      })
      .slice(0, 50);
  }, [customers, customerSearch]);

  const handleClearCustomer = () => {
    customerFetchSeqRef.current += 1;
    setSelectedCustomerId("");
    setCustomerSearch("");
    setCustomerDropdownOpen(false);
    setCustomerProfile(null);
    setSavedAddresses([]);
    setSelectedAddressId("");
    setAddingNewAddress(false);
    setEditingSavedAddress(false);
    setServiceabilityState({ loading: false, pincode: "", serviceable: null, error: "" });
    setQuote(null);
    setQuoteError("");
    setSubmitError("");
    setRecoverableOrder(null);
    requestIdRef.current = "";
  };

  const handleSelectCustomer = (customer: RawCustomerListRecord) => {
    const seq = ++customerFetchSeqRef.current;
    const optimisticProfile = buildInitialCustomerProfile(customer);

    setSelectedCustomerId(customer.id);
    setCustomerDropdownOpen(false);
    setCustomerSearch(customer.name || "Customer");
    setCustomerProfile(optimisticProfile);
    setSavedAddresses([]);
    setSelectedAddressId("");
    setAddingNewAddress(false);
    setEditingSavedAddress(false);
    setQuote(null);
    setQuoteError("");
    setSubmitError("");
    setRecoverableOrder(null);
    requestIdRef.current = "";

    setCustomerLoading(true);
    orderApi
      .getAssistedCustomerAddresses(customer.id)
      .then((data) => {
        if (seq !== customerFetchSeqRef.current) return;
        const hydratedCustomer: AssistedCustomerProfile = {
          ...data.customer,
          email: data.customer.email ?? optimisticProfile.email,
          membership: data.customer.membership ?? optimisticProfile.membership,
        };
        setCustomerProfile(hydratedCustomer);

        const addrs = Array.isArray(data.addresses) ? data.addresses : [];
        setSavedAddresses(addrs);
        const preferred = pickDefaultSavedAddress(addrs);
        if (preferred) {
          setSelectedAddressId(preferred.id);
          setAddingNewAddress(false);
        } else {
          setSelectedAddressId("");
          setAddingNewAddress(true);
          setNewAddress({
            name: hydratedCustomer.name || "",
            phone: hydratedCustomer.phone ? hydratedCustomer.phone.replace(/^\+?91/, "") : "",
            appartment: "",
            address: "",
            landmark: "",
            city: "",
            state: "West Bengal",
            country: "India",
            pincode: "",
          });
        }
      })
      .catch((err) => {
        if (seq !== customerFetchSeqRef.current) return;
        toast.error(extractApiError(err, "Failed to fetch customer details and saved addresses.").message);
        setSavedAddresses([]);
      })
      .finally(() => {
        if (seq === customerFetchSeqRef.current) setCustomerLoading(false);
      });
  };

  const activeAddressObject = useMemo(() => {
    if (!isEditingOrAddingAddress && selectedAddressId) {
      return savedAddresses.find((a) => a.id === selectedAddressId) || null;
    }
    return null;
  }, [isEditingOrAddingAddress, savedAddresses, selectedAddressId]);

  const activePincode = useMemo(() => {
    if (isEditingOrAddingAddress) return newAddress.pincode.trim();
    return String(activeAddressObject?.pincode || activeAddressObject?.postal_code || "").trim();
  }, [isEditingOrAddingAddress, newAddress.pincode, activeAddressObject]);

  // Verify delivery pincode serviceability whenever active pincode changes
  useEffect(() => {
    if (!/^[1-9]\d{5}$/.test(activePincode)) {
      setServiceabilityState({ loading: false, pincode: activePincode, serviceable: null, error: "" });
      return;
    }
    let active = true;
    setServiceabilityState({ loading: true, pincode: activePincode, serviceable: null, error: "" });
    const timer = window.setTimeout(() => {
      orderApi
        .checkAssistedServiceability(activePincode)
        .then((res) => {
          if (!active) return;
          setServiceabilityState({
            loading: false,
            pincode: res.pincode || activePincode,
            serviceable: res.serviceable,
            error: "",
          });
        })
        .catch((err) => {
          if (!active) return;
          setServiceabilityState({
            loading: false,
            pincode: activePincode,
            serviceable: null,
            error: extractApiError(err, "Unable to check pincode serviceability.").message,
          });
        });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [activePincode]);

  // Aggregate physical packed stock demand across all selected items & combos
  const aggregatedDemand = useMemo(() => {
    const map: Record<string, number> = {};
    for (const line of selectedLines) {
      for (const [stockKey, perUnit] of Object.entries(line.physicalDemandPerUnit)) {
        map[stockKey] = (map[stockKey] || 0) + perUnit * line.quantity;
      }
    }
    return map;
  }, [selectedLines]);

  const clientShortages = useMemo(() => {
    const issues: Array<{ item: string; required: number; available: number }> = [];
    for (const [stockKey, required] of Object.entries(aggregatedDemand)) {
      const available = stockBalances[stockKey] ?? 0;
      if (required > available) {
        issues.push({ item: stockKey, required, available });
      }
    }
    return issues;
  }, [aggregatedDemand, stockBalances]);

  const newAddressReadyForQuote =
    isEditingOrAddingAddress &&
    newAddress.name.trim().length >= 1 &&
    /^(?:\+?91|0)?[6-9]\d{9}$/.test(newAddress.phone.replace(/[\s()-]/g, "")) &&
    newAddress.address.trim().length >= 3 &&
    newAddress.city.trim().length >= 2 &&
    newAddress.state.trim().length >= 2 &&
    /^[1-9]\d{5}$/.test(newAddress.pincode.trim());

  const quotePayload = useMemo(() => {
    if (!selectedCustomerId || selectedLines.length === 0) return null;
    if (!isEditingOrAddingAddress && !selectedAddressId) return null;
    if (isEditingOrAddingAddress && !newAddressReadyForQuote) return null;
    return {
      customerId: selectedCustomerId,
      ...(isEditingOrAddingAddress
        ? {
            address: {
              name: newAddress.name.trim(),
              phone: newAddress.phone.trim(),
              appartment: newAddress.appartment.trim(),
              address: newAddress.address.trim(),
              landmark: newAddress.landmark.trim(),
              city: newAddress.city.trim(),
              state: newAddress.state.trim(),
              country: newAddress.country.trim() || "India",
              pincode: newAddress.pincode.trim(),
            },
          }
        : { addressId: selectedAddressId }),
      items: selectedLines.map((line) =>
        line.itemType === "combo"
          ? { itemType: "combo" as const, comboId: line.comboId!, quantity: line.quantity }
          : {
              itemType: "product" as const,
              productId: line.productId!,
              variantId: line.variantId!,
              quantity: line.quantity,
            }
      ),
      ...(appliedSpecialDiscount && appliedSpecialDiscount.value > 0
        ? { specialDiscount: appliedSpecialDiscount }
        : {}),
    };
  }, [
    selectedCustomerId,
    selectedLines,
    isEditingOrAddingAddress,
    selectedAddressId,
    newAddressReadyForQuote,
    newAddress,
    appliedSpecialDiscount,
  ]);

  // Reset idempotency key when order payload composition changes
  const payloadSignature = JSON.stringify(quotePayload);
  useEffect(() => {
    requestIdRef.current = "";
    setRecoverableOrder(null);
    setSubmitError("");
  }, [payloadSignature]);

  // Fetch authoritative backend pricing, GST split & packed-stock validation
  useEffect(() => {
    if (!quotePayload) {
      quoteSeqRef.current += 1;
      setQuote(null);
      setQuoteError("");
      setQuoteLoading(false);
      return;
    }
    const seq = ++quoteSeqRef.current;
    setQuote(null);
    setQuoteLoading(true);
    setQuoteError("");
    const timer = window.setTimeout(() => {
      orderApi
        .quoteAssistedOrder(quotePayload)
        .then((res) => {
          if (seq !== quoteSeqRef.current) return;
          setQuote(res);
          setQuoteError("");
        })
        .catch((err) => {
          if (seq !== quoteSeqRef.current) return;
          setQuote(null);
          setQuoteError(extractApiError(err, "Unable to calculate authoritative pricing quote.").message);
        })
        .finally(() => {
          if (seq === quoteSeqRef.current) setQuoteLoading(false);
        });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [quotePayload]);

  const handleSaveNewAddress = async () => {
    if (!selectedCustomerId) {
      toast.error("Select a customer first.");
      return;
    }
    if (!newAddressReadyForQuote) {
      toast.error("Complete recipient name, 10-digit phone, street address, city, state, and 6-digit PIN code.");
      return;
    }
    setSavingAddress(true);
    try {
      const saved = await orderApi.createAssistedCustomerAddress(selectedCustomerId, {
        name: newAddress.name.trim(),
        phone: newAddress.phone.trim(),
        appartment: newAddress.appartment.trim(),
        address: newAddress.address.trim(),
        landmark: newAddress.landmark.trim(),
        city: newAddress.city.trim(),
        state: newAddress.state.trim(),
        country: newAddress.country.trim() || "India",
        pincode: newAddress.pincode.trim(),
      });
      setSavedAddresses((prev) => [saved, ...prev]);
      setSelectedAddressId(saved.id);
      setAddingNewAddress(false);
      setEditingSavedAddress(false);
      toast.success("Delivery address saved to customer profile.");
    } catch (err) {
      toast.error(extractApiError(err, "Failed to save delivery address.").message);
    } finally {
      setSavingAddress(false);
    }
  };

  const membershipActive = Boolean(customerProfile?.membership?.active);
  const membershipDiscountPct = customerProfile?.membership?.discountPercentage ?? 0;
  const membershipPlanLabel = customerProfile?.membership?.membershipType || (membershipActive ? "UniVillage Gold" : "Standard (No Plan)");

  const handleAddProduct = (
    product: AssistedCatalogProduct,
    variant: AssistedCatalogVariant,
    quantity: number
  ) => {
    const key = `product:${product.id}:${variant.id}`;
    setSelectedLines((prev) => {
      const idx = prev.findIndex((l) => l.key === key);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: Math.min(1000, next[idx].quantity + quantity) };
        return next;
      }
      return [
        ...prev,
        {
          key,
          itemType: "product",
          productId: product.id,
          variantId: variant.id,
          name: product.name,
          subtitle: variant.weight,
          image: product.image,
          catalogUnitPrice: variant.price,
          originalPrice: variant.originalPrice,
          memberPrice: variant.memberPrice,
          gstPercentage: typeof variant.gstPercentage === "number" ? variant.gstPercentage : 5,
          quantity,
          availableUnits: variant.availableUnits,
          physicalDemandPerUnit: variant.physicalStockItem
            ? { [variant.physicalStockItem]: variant.bottlesPerVariant }
            : {},
          supported: variant.mapped,
        },
      ];
    });
    toast.success(`Added ${product.name} (${variant.weight})`);
  };

  const handleAddCombo = (combo: AssistedCatalogCombo, quantity: number) => {
    const key = `combo:${combo.id}`;
    const compDesc = combo.items
      .map((i) => `${i.quantity}× ${i.productName || i.productId} ${i.variantName || i.variantId}`)
      .join(" + ");

    setSelectedLines((prev) => {
      const idx = prev.findIndex((l) => l.key === key);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: Math.min(1000, next[idx].quantity + quantity) };
        return next;
      }
      return [
        ...prev,
        {
          key,
          itemType: "combo",
          comboId: combo.id,
          name: combo.name,
          subtitle: "Combo",
          composition: compDesc,
          image: combo.image,
          catalogUnitPrice: combo.comboPrice,
          originalPrice: combo.originalTotalPrice,
          memberPrice: combo.kpMemberPrice,
          gstPercentage: typeof combo.gstPercentage === "number" ? combo.gstPercentage : 5,
          quantity,
          availableUnits: combo.maxBuildableUnits,
          physicalDemandPerUnit: combo.physicalDemandPerUnit,
          supported: combo.supported,
        },
      ];
    });
    toast.success(`Added combo ${combo.name}`);
  };

  const updateLineQuantity = (key: string, nextQty: number) => {
    const clean = Math.max(1, Math.min(1000, Math.floor(nextQty) || 1));
    setSelectedLines((prev) => prev.map((l) => (l.key === key ? { ...l, quantity: clean } : l)));
  };

  const removeLine = (key: string) => {
    setSelectedLines((prev) => prev.filter((l) => l.key !== key));
  };

  const lineCustomerUnitPrice = useCallback(
    (line: SelectedLine) =>
      line.itemType === "combo"
        ? resolveAssistedComboUnitPrice(
            { comboPrice: line.catalogUnitPrice, kpMemberPrice: line.memberPrice },
            membershipActive,
            membershipDiscountPct
          )
        : resolveAssistedVariantUnitPrice(
            { price: line.catalogUnitPrice, originalPrice: line.originalPrice, memberPrice: line.memberPrice },
            membershipActive,
            membershipDiscountPct
          ),
    [membershipActive, membershipDiscountPct]
  );

  const estimatedCatalogSubtotal = useMemo(
    () => selectedLines.reduce((sum, line) => sum + line.catalogUnitPrice * line.quantity, 0),
    [selectedLines]
  );

  const estimatedCustomerSubtotal = useMemo(
    () =>
      Math.round(
        (selectedLines.reduce((sum, line) => sum + lineCustomerUnitPrice(line) * line.quantity, 0) + Number.EPSILON) *
          100
      ) / 100,
    [selectedLines, lineCustomerUnitPrice]
  );

  const activeDeliveryState = useMemo(() => {
    if (addingNewAddress) return newAddress.state;
    return activeAddressObject?.state || "West Bengal";
  }, [addingNewAddress, newAddress.state, activeAddressObject]);

  const previewPricing = useMemo(
    () =>
      buildAssistedPricingPreview(selectedLines, {
        membershipActive,
        kpDiscountPercentage: membershipDiscountPct,
        addressState: activeDeliveryState,
        specialDiscount: appliedSpecialDiscount,
      }),
    [selectedLines, membershipActive, membershipDiscountPct, activeDeliveryState, appliedSpecialDiscount]
  );

  const estimatedPreSpecialSubtotal = useMemo(() => {
    if (quote?.pricingSnapshot) {
      return (
        quote.pricingSnapshot.preSpecialSubtotal ??
        quote.pricingSnapshot.subtotal + (quote.pricingSnapshot.specialDiscountAmount ?? 0)
      );
    }
    return previewPricing?.preSpecialSubtotal ?? estimatedCustomerSubtotal;
  }, [quote, previewPricing, estimatedCustomerSubtotal]);

  const previewDiscountAmount = useMemo(
    () => calculateDraftSpecialDiscountAmount(draftDiscountType, draftDiscountValue, estimatedPreSpecialSubtotal),
    [draftDiscountType, draftDiscountValue, estimatedPreSpecialSubtotal]
  );

  const handleApplySpecialDiscount = () => {
    const num = Number(draftDiscountValue.trim());
    if (!Number.isFinite(num) || num <= 0) {
      setDraftDiscountError("Enter a positive discount value before applying.");
      return;
    }
    if (draftDiscountType === "percentage" && num >= 100) {
      setDraftDiscountError("Percentage discount must be less than 100% so payable amount remains positive.");
      return;
    }
    if (draftDiscountType === "fixed" && estimatedPreSpecialSubtotal > 0 && num >= estimatedPreSpecialSubtotal) {
      setDraftDiscountError("Fixed discount must be less than the post-membership subtotal.");
      return;
    }
    if (!draftDiscountReason.trim()) {
      setDraftDiscountError("Enter a reason for the special discount.");
      return;
    }
    setDraftDiscountError("");
    setAppliedSpecialDiscount({
      type: draftDiscountType,
      value: num,
      reason: draftDiscountReason.trim(),
    });
  };

  const handleRemoveSpecialDiscount = () => {
    setDraftDiscountValue("");
    setDraftDiscountReason("");
    setDraftDiscountError("");
    setAppliedSpecialDiscount(null);
  };

  const discountDraftDiffers =
    appliedSpecialDiscount !== null &&
    (appliedSpecialDiscount.type !== draftDiscountType ||
      Number(draftDiscountValue || 0) !== appliedSpecialDiscount.value ||
      draftDiscountReason.trim() !== (appliedSpecialDiscount.reason || "").trim());

  const hasShortage = clientShortages.length > 0 || quote?.availability?.ok === false;
  const canGenerateLink =
    Boolean(quote?.valid) &&
    Boolean(quotePayload) &&
    !hasShortage &&
    !quoteLoading &&
    !draftDiscountError &&
    serviceabilityState.serviceable !== false &&
    quote?.serviceability?.serviceable === true &&
    customerProfile?.profileStatus === "complete" &&
    !customerProfile?.disabled &&
    !submitting;

  const sendPaymentLinkSms = async (summary: AssistedOrderSummary) => {
    setSendingSms(true);
    setSmsSent(false);
    try {
      const res = await orderApi.sendAssistedPaymentLinkSms(summary.orderId);
      if (!res.sent) throw new Error("The SMS provider did not confirm sending the payment link.");
      if (res.order) setCreatedSummary(res.order);
      setSmsSent(true);
      toast.success(`Payment Link sent via SMS to ${summary.customer?.phone || "customer"}.`);
    } catch (err) {
      toast.error(
        `Order and Payment Link were created, but SMS failed: ${extractApiError(err, "Unable to send SMS.").message}`
      );
    } finally {
      setSendingSms(false);
    }
  };

  const handleSubmitOrder = async (e: FormEvent) => {
    e.preventDefault();
    if (!quotePayload) {
      setSubmitError("Select a customer, valid delivery address, and at least one product or combo.");
      return;
    }
    if (hasShortage) {
      setSubmitError("Resolve packed stock shortages before generating a Payment Link.");
      return;
    }
    setSubmitting(true);
    setSubmitError("");
    setRecoverableOrder(null);
    if (!requestIdRef.current) {
      requestIdRef.current = makeRequestId();
    }

    try {
      const summary = await orderApi.createAssistedOrder({
        requestId: requestIdRef.current,
        ...quotePayload,
      });
      setCreatedSummary(summary);
      setSmsSent(false);
      toast.success(`Order #${summary.orderNumber || summary.orderId} created with Payment Link.`);
      await sendPaymentLinkSms(summary);
    } catch (err) {
      const parsed = extractApiError(err, "Failed to create Admin-Assisted order.");
      setSubmitError(parsed.message);
      if (parsed.orderId && parsed.recoverable) {
        setRecoverableOrder({
          orderId: parsed.orderId,
          orderNumber: parsed.orderNumber,
          message: parsed.message,
        });
      }
      if (parsed.code === "pricing_changed" || parsed.code === "insufficient_packed_stock") {
        orderApi
          .getAssistedCatalog()
          .then((c) => {
            setProducts(c.products || []);
            setCombos(c.combos || []);
            setStockBalances(c.stockBalances || {});
          })
          .catch((refreshError) => {
            toast.error(extractApiError(refreshError, "Failed to refresh current prices and stock.").message);
          });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetryRecoverLink = async () => {
    if (!recoverableOrder) return;
    setRetryingLink(true);
    try {
      const summary = await orderApi.retryAssistedPaymentLink(recoverableOrder.orderId, {
        regenerateIfTerminal: false,
      });
      setRecoverableOrder(null);
      setSubmitError("");
      setCreatedSummary(summary);
      setSmsSent(false);
      toast.success("Payment Link recovered cleanly.");
      await sendPaymentLinkSms(summary);
    } catch (err) {
      toast.error(extractApiError(err, "Could not recover payment link yet.").message);
    } finally {
      setRetryingLink(false);
    }
  };

  const effectiveShortages = quote?.availability?.ok === false ? quote.availability.shortages : clientShortages;
  const pricing = quote?.pricingSnapshot || null;
  const displayPricing = pricing || previewPricing;
  const isPricingEstimated = Boolean(displayPricing && !pricing);
  const missingVerificationHint = useMemo(() => {
    if (!selectedCustomerId && (!selectedAddressId && !newAddressReadyForQuote)) {
      return "Select customer & delivery address to verify with backend";
    }
    if (!selectedCustomerId) {
      return "Select a customer to apply membership & verify with backend";
    }
    if ((!addingNewAddress && !selectedAddressId) || (addingNewAddress && !newAddressReadyForQuote)) {
      return "Complete delivery address to verify state GST & serviceability";
    }
    return "";
  }, [selectedCustomerId, addingNewAddress, selectedAddressId, newAddressReadyForQuote]);
  const totalItemCount = selectedLines.reduce((sum, line) => sum + line.quantity, 0);

  return (
    <div className="mx-auto max-w-7xl space-y-4 pb-8">
      {/* Header & Fulfillment Hub Pill */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <nav className="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
            <button
              type="button"
              onClick={() => navigate("/admin/orders?tab=assisted")}
              className="inline-flex items-center gap-1 font-medium text-blue-600 hover:text-blue-800 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back
            </button>
            <span>/</span>
            <button
              type="button"
              onClick={() => navigate("/admin/orders")}
              className="hover:text-slate-700 cursor-pointer"
            >
              Orders
            </button>
            <span>→</span>
            <button
              type="button"
              onClick={() => navigate("/admin/orders?tab=assisted")}
              className="hover:text-slate-700 cursor-pointer"
            >
              Assisted Orders
            </button>
            <span>→</span>
            <span className="font-medium text-slate-700">Create Order</span>
          </nav>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Create Assisted Order</h1>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs shadow-2xs">
          <span className="text-slate-500">Fulfillment Hub: </span>
          <strong className="font-semibold text-slate-800">KOL-FC-01 (West Bengal)</strong>
        </div>
      </header>

      {initialLoading && (
        <div className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
          <span>Loading customers, catalog variants, combos, and warehouse stock…</span>
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800"
        >
          <div className="flex items-center gap-2.5">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadInitialData()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      {!initialLoading && !loadError && (
        <form onSubmit={handleSubmitOrder} className="space-y-4">
          {/* Top 2-column row: Customer Information + Delivery Address */}
          <div className="grid items-stretch gap-4 lg:grid-cols-2">
            {/* CARD 1 — Customer Information */}
            <section className="rounded-xl border border-slate-200 bg-white shadow-2xs flex flex-col">
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2.5 rounded-t-xl">
                <div className="flex items-center gap-2">
                  <SectionBadge num={1} />
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">Customer Information</h2>
                </div>
                {selectedCustomerId && (
                  membershipActive ? (
                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                      Active Member
                    </span>
                  ) : (
                    <span className="rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
                      Standard Customer
                    </span>
                  )
                )}
              </div>

              <div className="p-4 space-y-3 flex-1">
                {/* Searchable Customer Selector Combobox */}
                <div ref={customerBoxRef} className="relative">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                    Select Customer
                  </label>
                  <div className="relative flex items-center">
                    <Search className="h-4 w-4 text-slate-400 absolute left-3 pointer-events-none" />
                    <input
                      type="text"
                      value={customerSearch}
                      onFocus={() => setCustomerDropdownOpen(true)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setCustomerDropdownOpen(false);
                      }}
                      onChange={(e) => {
                        setCustomerSearch(e.target.value);
                        setCustomerDropdownOpen(true);
                      }}
                      placeholder="Search existing customer by name, phone, or email..."
                      aria-label="Search and select customer"
                      className={`${inputClass} pl-9 pr-14`}
                    />
                    <div className="absolute right-2 flex items-center gap-1">
                      {(selectedCustomerId || customerSearch) && (
                        <button
                          type="button"
                          onClick={handleClearCustomer}
                          aria-label="Clear selected customer"
                          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setCustomerDropdownOpen((o) => !o)}
                        aria-label="Toggle customer list"
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                      >
                        <ChevronDown className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {customerDropdownOpen && (
                    <div
                      role="listbox"
                      aria-label="Registered customers"
                      className="absolute z-30 mt-1 w-full max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg divide-y divide-slate-100"
                    >
                      {filteredCustomers.length === 0 ? (
                        <div className="px-3 py-4 text-center text-xs text-slate-500">
                          No eligible registered customers match &ldquo;{customerSearch}&rdquo;.
                        </div>
                      ) : (
                        filteredCustomers.map((c) => {
                          const endMs = c.membershipEndISO ? new Date(c.membershipEndISO).getTime() : NaN;
                          const isMem = (c.isMember ?? c.isKpMember) === true && Number.isFinite(endMs) && endMs > Date.now();
                          const isSelected = c.id === selectedCustomerId;
                          return (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => handleSelectCustomer(c)}
                              className={`w-full flex items-center justify-between gap-3 px-3 py-2 text-left text-xs transition hover:bg-blue-50/70 cursor-pointer ${
                                isSelected ? "bg-blue-50/90" : ""
                              }`}
                            >
                              <div className="min-w-0 flex items-center gap-2">
                                <span className="font-semibold text-slate-900 truncate">{c.name || "Unnamed"}</span>
                                {isMem && (
                                  <span className="shrink-0 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                                    Member
                                  </span>
                                )}
                              </div>
                              <span className="shrink-0 font-mono text-slate-600">{c.phone || "No phone"}</span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>

                {/* 6 Auto-filled Read-Only Customer Info Fields */}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Customer Name</label>
                    <input
                      type="text"
                      readOnly
                      value={customerProfile?.name || ""}
                      placeholder="Auto-filled on customer selection"
                      className={readOnlyInputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Phone Number</label>
                    <div className="relative flex items-center">
                      <input
                        type="text"
                        readOnly
                        value={customerProfile?.phone || ""}
                        placeholder="Auto-filled"
                        className={`${readOnlyInputClass} font-mono pr-8`}
                      />
                      {customerProfile?.phone && customerProfile.profileStatus === "complete" && (
                        <CheckCircle2
                          aria-label="Verified phone"
                          className="h-4 w-4 text-emerald-600 absolute right-2.5 pointer-events-none"
                        />
                      )}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Email Address</label>
                    <input
                      type="text"
                      readOnly
                      value={customerProfile ? customerProfile.email || "—" : ""}
                      placeholder="Auto-filled"
                      className={readOnlyInputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Membership Status</label>
                    <input
                      type="text"
                      readOnly
                      value={customerProfile ? (membershipActive ? "Active Member" : "Not a Member") : ""}
                      placeholder="Auto-filled"
                      className={`${readOnlyInputClass} ${
                        customerProfile && membershipActive ? "font-semibold text-emerald-700" : ""
                      }`}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Membership Plan</label>
                    <input
                      type="text"
                      readOnly
                      value={customerProfile ? membershipPlanLabel : ""}
                      placeholder="Auto-filled"
                      className={readOnlyInputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Membership Benefit</label>
                    <input
                      type="text"
                      readOnly
                      value={
                        customerProfile
                          ? membershipActive
                            ? `${membershipDiscountPct}% Off + Free Delivery`
                            : "No active membership discount"
                          : ""
                      }
                      placeholder="Auto-filled"
                      className={readOnlyInputClass}
                    />
                  </div>
                </div>

                {customerProfile && customerProfile.profileStatus !== "complete" && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
                    Customer account profile is incomplete ({customerProfile.profileStatus}). A valid name and verified phone number are required.
                  </div>
                )}
              </div>
            </section>

            {/* CARD 2 — Delivery Address */}
            <section className="rounded-xl border border-slate-200 bg-white shadow-2xs flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2.5 rounded-t-xl">
                <div className="flex items-center gap-2">
                  <SectionBadge num={2} />
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">Delivery Address</h2>
                </div>
                {selectedCustomerId && (
                  <div className="flex items-center gap-2">
                    {!addingNewAddress && (activeAddressObject || editingSavedAddress) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (editingSavedAddress) {
                            setEditingSavedAddress(false);
                          } else if (activeAddressObject) {
                            setNewAddress({
                              name: activeAddressObject.name || customerProfile?.name || "",
                              phone: String(activeAddressObject.phone || customerProfile?.phone || "").replace(/^\+?91/, ""),
                              appartment: activeAddressObject.appartment || activeAddressObject.apartment || "",
                              address: activeAddressObject.address || activeAddressObject.street || "",
                              landmark: activeAddressObject.landmark || "",
                              city: activeAddressObject.city || "",
                              state: activeAddressObject.state || "West Bengal",
                              country: activeAddressObject.country || "India",
                              pincode: String(activeAddressObject.pincode || activeAddressObject.postal_code || ""),
                            });
                            setEditingSavedAddress(true);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        <Pencil className="h-3 w-3" />
                        {editingSavedAddress ? "Cancel Edit" : "Edit Address"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setEditingSavedAddress(false);
                        setAddingNewAddress((prev) => {
                          const next = !prev;
                          if (next && customerProfile && !newAddress.name) {
                            setNewAddress((p) => ({
                              ...p,
                              name: customerProfile.name || "",
                              phone: customerProfile.phone ? customerProfile.phone.replace(/^\+?91/, "") : "",
                            }));
                          }
                          return next;
                        });
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-xs font-semibold text-blue-600 hover:bg-blue-50 cursor-pointer"
                    >
                      {addingNewAddress && savedAddresses.length > 0 ? "Choose Saved Address" : "+ Add New Address"}
                    </button>
                  </div>
                )}
              </div>

              <div className="p-4 space-y-3 flex-1 flex flex-col justify-between">
                {customerLoading ? (
                  <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
                    Loading saved delivery addresses…
                  </div>
                ) : !isEditingOrAddingAddress ? (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                        Saved Address
                      </label>
                      <select
                        value={selectedAddressId}
                        disabled={!selectedCustomerId || savedAddresses.length === 0}
                        onChange={(e) => setSelectedAddressId(e.target.value)}
                        aria-label="Select saved delivery address"
                        className={`${inputClass} disabled:bg-slate-50 disabled:text-slate-400`}
                      >
                        {!selectedCustomerId ? (
                          <option value="">Select a customer to auto-load saved address…</option>
                        ) : savedAddresses.length === 0 ? (
                          <option value="">No saved addresses — click + Add New Address</option>
                        ) : (
                          savedAddresses.map((addr) => (
                            <option key={addr.id} value={addr.id}>
                              {formatSavedAddressOptionLabel(addr)}
                            </option>
                          ))
                        )}
                      </select>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">Recipient Name</label>
                        <input
                          readOnly
                          value={activeAddressObject?.name || ""}
                          placeholder="Auto-filled"
                          className={readOnlyInputClass}
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">Recipient Phone</label>
                        <input
                          readOnly
                          value={activeAddressObject?.phone || ""}
                          placeholder="Auto-filled"
                          className={`${readOnlyInputClass} font-mono`}
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">House / Flat No.</label>
                        <input
                          readOnly
                          value={activeAddressObject?.appartment || activeAddressObject?.apartment || ""}
                          placeholder="—"
                          className={readOnlyInputClass}
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">Street / Locality</label>
                        <input
                          readOnly
                          value={activeAddressObject?.address || activeAddressObject?.street || ""}
                          placeholder="Auto-filled"
                          className={readOnlyInputClass}
                        />
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-12">
                      <div className="sm:col-span-4">
                        <label className="block text-xs font-medium text-slate-600 mb-1">Landmark</label>
                        <input
                          readOnly
                          value={activeAddressObject?.landmark || ""}
                          placeholder="—"
                          className={readOnlyInputClass}
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="block text-xs font-medium text-slate-600 mb-1">City</label>
                        <input
                          readOnly
                          value={activeAddressObject?.city || ""}
                          placeholder="Auto-filled"
                          className={readOnlyInputClass}
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="block text-xs font-medium text-slate-600 mb-1">State</label>
                        <input
                          readOnly
                          value={activeAddressObject?.state || ""}
                          placeholder="Auto-filled"
                          className={readOnlyInputClass}
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium text-slate-600 mb-1">PIN Code</label>
                        <input
                          readOnly
                          value={activeAddressObject?.pincode || activeAddressObject?.postal_code || ""}
                          placeholder="6 digits"
                          className={`${readOnlyInputClass} font-mono`}
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-600">
                          Recipient Name <span className="text-rose-500">*</span>
                        </span>
                        <input
                          type="text"
                          className={inputClass}
                          value={newAddress.name}
                          onChange={(e) => setNewAddress((p) => ({ ...p, name: e.target.value }))}
                          placeholder="Recipient full name"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-600">
                          Recipient Phone <span className="text-rose-500">*</span>
                        </span>
                        <input
                          type="text"
                          className={`${inputClass} font-mono`}
                          value={newAddress.phone}
                          onChange={(e) => setNewAddress((p) => ({ ...p, phone: e.target.value }))}
                          placeholder="10-digit Indian mobile"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-600">House / Flat No.</span>
                        <input
                          type="text"
                          className={inputClass}
                          value={newAddress.appartment}
                          onChange={(e) => setNewAddress((p) => ({ ...p, appartment: e.target.value }))}
                          placeholder="Flat / House No."
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-600">
                          Street / Locality <span className="text-rose-500">*</span>
                        </span>
                        <input
                          type="text"
                          className={inputClass}
                          value={newAddress.address}
                          onChange={(e) => setNewAddress((p) => ({ ...p, address: e.target.value }))}
                          placeholder="Street address, area"
                        />
                      </label>
                    </div>
                    <div className="grid gap-2.5 sm:grid-cols-12">
                      <label className="block space-y-1 sm:col-span-4">
                        <span className="text-xs font-medium text-slate-600">Landmark</span>
                        <input
                          type="text"
                          className={inputClass}
                          value={newAddress.landmark}
                          onChange={(e) => setNewAddress((p) => ({ ...p, landmark: e.target.value }))}
                          placeholder="Near landmark"
                        />
                      </label>
                      <label className="block space-y-1 sm:col-span-3">
                        <span className="text-xs font-medium text-slate-600">
                          City <span className="text-rose-500">*</span>
                        </span>
                        <input
                          type="text"
                          list="assisted-city-options"
                          className={inputClass}
                          value={newAddress.city}
                          onChange={(e) => setNewAddress((p) => ({ ...p, city: e.target.value }))}
                          placeholder="Select or type city"
                        />
                        <datalist id="assisted-city-options">
                          {[
                            "Kolkata",
                            "Howrah",
                            "Birbhum",
                            "Bolpur",
                            "Suri",
                            "Rampurhat",
                            "Durgapur",
                            "Asansol",
                            "Siliguri",
                            "Kharagpur",
                            "Bardhaman",
                            "New Delhi",
                            "Mumbai",
                            "Bengaluru",
                            "Chennai",
                            "Hyderabad",
                            "Pune",
                            "Ahmedabad",
                            "Jaipur",
                            "Lucknow",
                            "Patna",
                            "Bhubaneswar",
                            "Guwahati",
                          ].map((cityOption) => (
                            <option key={cityOption} value={cityOption} />
                          ))}
                        </datalist>
                      </label>
                      <label className="block space-y-1 sm:col-span-3">
                        <span className="text-xs font-medium text-slate-600">
                          State <span className="text-rose-500">*</span>
                        </span>
                        <select
                          className={inputClass}
                          value={newAddress.state}
                          onChange={(e) => setNewAddress((p) => ({ ...p, state: e.target.value }))}
                        >
                          {INDIAN_STATES.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block space-y-1 sm:col-span-2">
                        <span className="text-xs font-medium text-slate-600">
                          PIN Code <span className="text-rose-500">*</span>
                        </span>
                        <input
                          type="text"
                          maxLength={6}
                          className={`${inputClass} font-mono`}
                          value={newAddress.pincode}
                          onChange={(e) => setNewAddress((p) => ({ ...p, pincode: e.target.value.replace(/\D/g, "") }))}
                          placeholder="6 digits"
                        />
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!newAddressReadyForQuote || savingAddress}
                        onClick={handleSaveNewAddress}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-900 disabled:opacity-50 cursor-pointer"
                      >
                        <MapPin className="h-3.5 w-3.5" />
                        {savingAddress ? "Saving Address…" : "Save Address to Customer"}
                      </button>
                      <span className="text-xs text-slate-500">Or submit directly for this order only.</span>
                    </div>
                  </div>
                )}

                {/* Delivery Serviceability Validation Banner */}
                {activePincode && (
                  <div className="pt-2">
                    {serviceabilityState.loading ? (
                      <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
                        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
                        Checking delivery serviceability for PIN {activePincode}…
                      </div>
                    ) : serviceabilityState.error ? (
                      <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                        <span>{serviceabilityState.error}</span>
                      </div>
                    ) : serviceabilityState.serviceable === true ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                        <div className="flex items-center gap-2 font-medium">
                          <Truck className="h-4 w-4 text-emerald-600 shrink-0" />
                          <span>Delivery available · Standard 2–3 business days</span>
                        </div>
                        <span className="font-mono font-semibold text-emerald-800">PIN: {serviceabilityState.pincode}</span>
                      </div>
                    ) : serviceabilityState.serviceable === false ? (
                      <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
                        <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                        <span>Delivery PIN {serviceabilityState.pincode} is not currently serviceable.</span>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* CARD 3 — Products & Combos */}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <SectionBadge num={3} />
                <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">Products &amp; Combos</h2>
                <span className="hidden md:inline text-xs text-slate-500">
                  · Combos remain single commercial order items; stock checks aggregate packed units
                </span>
              </div>
            </div>

            <div className="p-4 space-y-3">
              {/* Inline Quick-Add Controls matching design */}
              <div className="grid gap-3 lg:grid-cols-12 items-end">
                <div className="lg:col-span-3">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                    Product
                  </label>
                  <select
                    value={quickProductId}
                    onChange={(e) => setQuickProductId(e.target.value)}
                    aria-label="Quick select product"
                    className={inputClass}
                  >
                    {products.length === 0 ? (
                      <option value="">No active products</option>
                    ) : (
                      <>
                        <option value="">Select</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </>
                    )}
                  </select>
                </div>

                <div className="lg:col-span-4">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                    Variant / Pack Size
                  </label>
                  <div className="flex items-center gap-2">
                    <select
                      value={quickVariantId}
                      disabled={!quickSelectedProduct}
                      onChange={(e) => setQuickVariantId(e.target.value)}
                      aria-label="Quick select variant"
                      className={inputClass}
                    >
                      {!quickSelectedProduct ? (
                        <option value="">Select</option>
                      ) : quickSelectedProduct.variants.length === 0 ? (
                        <option value="">No variants</option>
                      ) : (
                        <>
                          <option value="">Select</option>
                          {quickSelectedProduct.variants.map((v) => {
                            const effPrice = resolveAssistedVariantUnitPrice(v, membershipActive, membershipDiscountPct);
                            return (
                              <option key={v.id} value={v.id}>
                                {v.weight} — {formatInr(effPrice)}
                                {membershipActive && effPrice < v.price ? " · Member" : ""} (
                                {v.mapped ? `${v.availableUnits ?? 0} in stock` : "Unmapped"})
                              </option>
                            );
                          })}
                        </>
                      )}
                    </select>
                    <button
                      type="button"
                      disabled={
                        !quickSelectedProduct ||
                        !quickSelectedVariant ||
                        !quickSelectedVariant.mapped ||
                        (quickSelectedVariant.availableUnits ?? 0) < 1
                      }
                      onClick={() => {
                        if (quickSelectedProduct && quickSelectedVariant) {
                          handleAddProduct(quickSelectedProduct, quickSelectedVariant, 1);
                        }
                      }}
                      className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-blue-600 bg-white px-3 py-1.5 text-xs font-semibold text-blue-600 hover:bg-blue-50 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      + Add
                    </button>
                  </div>
                </div>

                <div className="lg:col-span-5">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                    Combo Pack
                  </label>
                  <div className="flex items-center gap-2">
                    <select
                      value={quickComboId}
                      onChange={(e) => setQuickComboId(e.target.value)}
                      aria-label="Quick select combo"
                      className={inputClass}
                    >
                      {combos.length === 0 ? (
                        <option value="">No active combos</option>
                      ) : (
                        <>
                          <option value="">Select</option>
                          {combos.map((c) => {
                            const effPrice = resolveAssistedComboUnitPrice(c, membershipActive, membershipDiscountPct);
                            return (
                              <option key={c.id} value={c.id}>
                                {c.name} — {formatInr(effPrice)}
                                {membershipActive && effPrice < c.comboPrice ? " · Member" : ""} (
                                {c.supported ? `${c.maxBuildableUnits} avail.` : "Unsupported"})
                              </option>
                            );
                          })}
                        </>
                      )}
                    </select>
                    <button
                      type="button"
                      disabled={
                        !quickSelectedCombo ||
                        !quickSelectedCombo.supported ||
                        quickSelectedCombo.maxBuildableUnits < 1
                      }
                      onClick={() => {
                        if (quickSelectedCombo) handleAddCombo(quickSelectedCombo, 1);
                      }}
                      className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      + Add
                    </button>
                  </div>
                </div>
              </div>

              {effectiveShortages.length > 0 && (
                <div className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                  <div>
                    <div className="font-semibold">Packed Stock Shortage Detected</div>
                    <ul className="mt-1 list-disc pl-4 space-y-0.5">
                      {effectiveShortages.map((s) => (
                        <li key={s.item}>
                          <strong>{s.item}</strong>: requires {s.required} packed units, {s.available ?? 0} available.
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              {selectedLines.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50/70 px-4 py-7 text-center text-xs text-slate-500">
                  No products or combos selected yet. Choose a product and variant or a combo pack above and click{" "}
                  <strong>+ Add</strong>.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="min-w-full divide-y divide-slate-200 text-xs">
                    <thead>
                      <tr className="bg-slate-50 text-left font-semibold uppercase tracking-wide text-slate-500">
                        <th className="px-3.5 py-2.5">Product</th>
                        <th className="px-3.5 py-2.5">Variant</th>
                        <th className="px-3.5 py-2.5 text-right">Unit Price</th>
                        <th className="px-3.5 py-2.5 text-center">Available Stock</th>
                        <th className="px-3.5 py-2.5 text-center">Quantity</th>
                        <th className="px-3.5 py-2.5 text-right">Total</th>
                        <th className="px-3.5 py-2.5 text-center">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {selectedLines.map((line, idx) => {
                        const quotedItem = quote?.items?.[idx];
                        const regularUnit = Number(quotedItem?.unit_price ?? line.catalogUnitPrice);
                        const customerUnit = lineCustomerUnitPrice(line);
                        const isMemberPriceApplied = membershipActive && customerUnit < regularUnit;
                        const isCombo = line.itemType === "combo";
                        const hasLineShortage = Object.entries(line.physicalDemandPerUnit).some(
                          ([stockKey]) => (aggregatedDemand[stockKey] || 0) > (stockBalances[stockKey] ?? 0)
                        );
                        return (
                          <tr key={line.key} className={hasLineShortage ? "bg-amber-50/50" : ""}>
                            <td className="px-3.5 py-2.5">
                              <div className="flex items-center gap-2.5">
                                <div
                                  className={`h-8 w-8 rounded-lg border flex items-center justify-center shrink-0 overflow-hidden ${
                                    isCombo ? "border-emerald-200 bg-emerald-50" : "border-slate-200 bg-slate-50"
                                  }`}
                                >
                                  {line.image ? (
                                    <img src={line.image} alt={line.name} className="h-full w-full object-contain p-0.5" />
                                  ) : isCombo ? (
                                    <Layers className="h-4 w-4 text-emerald-600" />
                                  ) : (
                                    <Package className="h-4 w-4 text-slate-400" />
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <div className="text-sm font-semibold text-slate-900">{line.name}</div>
                                  {line.composition && (
                                    <div className="text-[11px] text-slate-500 truncate max-w-md">{line.composition}</div>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="px-3.5 py-2.5">
                              <span
                                className={`inline-block rounded px-2 py-0.5 text-[11px] font-medium ${
                                  isCombo
                                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                    : "bg-slate-100 text-slate-700"
                                }`}
                              >
                                {line.subtitle}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 text-right tabular-nums text-slate-700 font-medium">
                              <div>{formatInr(customerUnit)}</div>
                              {isMemberPriceApplied && (
                                <div className="text-[11px] font-medium text-emerald-700">
                                  <span className="line-through text-slate-400 mr-1">{formatInr(regularUnit)}</span>
                                  Member
                                </div>
                              )}
                            </td>
                            <td className="px-3.5 py-2.5 text-center tabular-nums">
                              <span className={hasLineShortage ? "font-semibold text-rose-700" : "text-slate-700"}>
                                {line.availableUnits ?? "—"}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 text-center">
                              <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white">
                                <button
                                  type="button"
                                  onClick={() => updateLineQuantity(line.key, line.quantity - 1)}
                                  className="px-2 py-1 text-slate-600 hover:bg-slate-50 cursor-pointer"
                                >
                                  −
                                </button>
                                <input
                                  type="number"
                                  min={1}
                                  max={1000}
                                  value={line.quantity}
                                  onChange={(e) => updateLineQuantity(line.key, Number.parseInt(e.target.value, 10))}
                                  aria-label={`Quantity for ${line.name}`}
                                  className="w-11 py-1 text-center text-xs font-semibold tabular-nums focus:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => updateLineQuantity(line.key, line.quantity + 1)}
                                  className="px-2 py-1 text-slate-600 hover:bg-slate-50 cursor-pointer"
                                >
                                  +
                                </button>
                              </div>
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                              {formatInr(customerUnit * line.quantity)}
                            </td>
                            <td className="px-3.5 py-2.5 text-center">
                              <button
                                type="button"
                                onClick={() => removeLine(line.key)}
                                title="Remove item"
                                aria-label={`Remove ${line.name}`}
                                className="inline-flex rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                <span className="text-slate-500">
                  Total items: <strong className="text-slate-800">{totalItemCount}</strong> units ({selectedLines.length} lines)
                </span>
                <span className="font-bold text-slate-800">
                  {membershipActive && estimatedCustomerSubtotal < (pricing?.catalogSubtotal ?? estimatedCatalogSubtotal) ? (
                    <>
                      MEMBER SUBTOTAL: {formatInr(estimatedCustomerSubtotal)}
                      <span className="ml-2 text-xs font-normal text-slate-400 line-through">
                        {formatInr(pricing?.catalogSubtotal ?? estimatedCatalogSubtotal)}
                      </span>
                    </>
                  ) : (
                    <>PRODUCT SUBTOTAL: {formatInr(pricing?.catalogSubtotal ?? estimatedCatalogSubtotal)}</>
                  )}
                </span>
              </div>
            </div>
          </section>

          {/* CARD 4 — Payment, Special Discount & GST Details */}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2.5">
              <div className="flex items-center gap-2">
                <SectionBadge num={4} />
                <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                  Payment, Special Discount &amp; GST Details
                </h2>
              </div>
              <span className="rounded-md bg-blue-50 border border-blue-200/70 px-2.5 py-0.5 text-[11px] font-medium text-blue-700">
                {isPricingEstimated
                  ? "Product prices are GST-inclusive · Auto-calculated preview"
                  : "Product prices are GST-inclusive · Validated by backend"}
              </span>
            </div>

            <div className="p-4 grid gap-4 lg:grid-cols-2 items-stretch">
              {/* Left Column: Section A + Section B + Section D */}
              <div className="space-y-3 flex flex-col justify-between">
                {/* SECTION A — Membership Discount */}
                <div className="rounded-xl border border-slate-200 bg-white p-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                      Section A · Membership Discount
                    </div>
                    <div className="mt-1 text-xs font-medium text-emerald-700">
                      {membershipActive
                        ? `${membershipPlanLabel} (${membershipDiscountPct}% auto-applied · Read-only)`
                        : "No active membership · Standard pricing"}
                    </div>
                  </div>
                  <span className="shrink-0 text-sm font-bold tabular-nums text-emerald-700">
                    − {formatInr(
                      displayPricing && (displayPricing.kpDiscountPercentage ?? 0) > 0
                        ? (displayPricing.membershipDiscountAmount ?? displayPricing.kpDiscountAmount)
                        : 0
                    )}
                  </span>
                </div>

                {/* SECTION B — Special Discount (Optional) */}
                <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                      Section B · Special Discount (Optional)
                    </span>
                    {appliedSpecialDiscount && !discountDraftDiffers && (
                      <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                        Applied
                      </span>
                    )}
                    {discountDraftDiffers && (
                      <span className="rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                        Click Apply Discount to update
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setDraftDiscountType("percentage");
                        setDraftDiscountError("");
                      }}
                      className={`rounded-md px-3 py-1.5 font-semibold transition cursor-pointer ${
                        draftDiscountType === "percentage" ? "bg-blue-600 text-white shadow-2xs" : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      Percentage (%)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDraftDiscountType("fixed");
                        setDraftDiscountError("");
                      }}
                      className={`rounded-md px-3 py-1.5 font-semibold transition cursor-pointer ${
                        draftDiscountType === "fixed" ? "bg-blue-600 text-white shadow-2xs" : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      Fixed Amount (₹)
                    </button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">Discount Value</label>
                      <div className="relative flex items-center">
                        <span className="absolute left-3 text-xs font-semibold text-slate-500 pointer-events-none">
                          {draftDiscountType === "percentage" ? "%" : "₹"}
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={draftDiscountType === "percentage" ? 99.99 : undefined}
                          step="0.01"
                          value={draftDiscountValue}
                          onChange={(e) => {
                            setDraftDiscountValue(e.target.value);
                            setDraftDiscountError("");
                          }}
                          placeholder="0"
                          className={`${inputClass} pl-7 font-mono`}
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">Calculated Discount</label>
                      <input
                        type="text"
                        readOnly
                        value={`-${formatInr(previewDiscountAmount)}`}
                        className={`${readOnlyInputClass} font-mono text-slate-700`}
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Discount Reason</label>
                    <input
                      type="text"
                      maxLength={200}
                      value={draftDiscountReason}
                      onChange={(e) => {
                        setDraftDiscountReason(e.target.value);
                        setDraftDiscountError("");
                      }}
                      placeholder="Enter reason for special discount"
                      className={inputClass}
                    />
                  </div>

                  {draftDiscountError && (
                    <p role="alert" className="text-xs font-medium text-rose-700">
                      {draftDiscountError}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={handleApplySpecialDiscount}
                      className="rounded-lg border border-blue-600 bg-white px-3 py-1.5 text-xs font-semibold text-blue-600 hover:bg-blue-50 cursor-pointer"
                    >
                      Apply Discount
                    </button>
                    <button
                      type="button"
                      onClick={handleRemoveSpecialDiscount}
                      disabled={!appliedSpecialDiscount && !draftDiscountValue && !draftDiscountReason}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-45 cursor-pointer"
                    >
                      Remove Discount
                    </button>
                  </div>
                </div>

                {/* SECTION D — Payment Method */}
                <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5">
                  <div className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                    Section D · Payment Method
                  </div>
                  <div className="rounded-lg border border-blue-200 bg-blue-50/50 px-3 py-2.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Link2 className="h-4 w-4 shrink-0 text-blue-600" />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900">Razorpay Payment Link</div>
                        <div className="text-[11px] text-slate-500">Secure online payment through Razorpay.</div>
                      </div>
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs flex items-center justify-between">
                    <span className="text-slate-600">Payment Link Recipient</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {customerProfile?.phone || "Select a customer"}
                    </span>
                  </div>

                  {submitError && (
                    <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-800 space-y-2">
                      <div className="flex items-start gap-2 font-medium">
                        <AlertCircle className="h-4 w-4 shrink-0 text-rose-600 mt-0.5" />
                        <span>{submitError}</span>
                      </div>
                      {recoverableOrder && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            type="button"
                            disabled={retryingLink}
                            onClick={handleRetryRecoverLink}
                            className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer"
                          >
                            <RefreshCw className={`h-3.5 w-3.5 ${retryingLink ? "animate-spin" : ""}`} />
                            {retryingLink ? "Recovering…" : `Retry Link (${recoverableOrder.orderNumber || recoverableOrder.orderId})`}
                          </button>
                          <button
                            type="button"
                            onClick={() => navigate(`/admin/orders/${recoverableOrder.orderId}`)}
                            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            Open Order Details
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Right Column: Section C — Pricing & GST Summary */}
              <AssistedPricingSummary
                loading={quoteLoading}
                error={quoteError}
                pricing={displayPricing}
                isEstimate={isPricingEstimated}
                missingHint={missingVerificationHint}
              />
            </div>
          </section>

          {/* Bottom Footer Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-2xs">
            <button
              type="button"
              onClick={() => navigate("/admin/orders?tab=assisted")}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <div className="flex flex-wrap items-center justify-end gap-3">
              <span className="text-xs text-slate-500">
                Stock deducts only after verified Razorpay payment capture.
              </span>
              <button
                type="submit"
                disabled={!canGenerateLink}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs transition hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                <Link2 className="h-4 w-4" />
                {submitting
                  ? "Creating Order & Payment Link…"
                  : pricing
                    ? `Generate Payment Link · ${formatInr(pricing.total)}`
                    : "Generate Payment Link"}
              </button>
            </div>
          </div>
        </form>
      )}

      <PaymentLinkSuccessModal
        open={Boolean(createdSummary)}
        summary={createdSummary}
        sendingSms={sendingSms}
        smsSent={smsSent}
        onSendSms={() => {
          if (createdSummary) void sendPaymentLinkSms(createdSummary);
        }}
        onViewOrderDetails={() => {
          if (createdSummary) navigate(`/admin/orders/${createdSummary.orderId}`);
        }}
        onClose={() => {
          setCreatedSummary(null);
          navigate("/admin/orders?tab=assisted");
        }}
      />
    </div>
  );
}
