const { createHash } = require('node:crypto');
const { AssistedStockError } = require('./assistedPackedStockService');
const { StockError } = require('./warehouseStockService');
const { isPackagedVariantBalanceId, resolvePackagedStockTarget } = require('./warehouseVariantMapping');
const { account, ownerId, verifiedPhones } = require('./customerIdentity');
const { serializeMilestones, serializeDate } = require('./orderMilestones');

const MAX_ASSISTED_ITEMS = 50;
const MAX_LINE_QUANTITY = 1000;
const DOC_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const TERMINAL_LINK_STATES = new Set(['cancelled', 'canceled', 'expired', 'closed']);

class AssistedOrderError extends StockError {
  constructor(status, code, message, extras = {}) {
    super(message, status);
    Object.assign(this, extras);
    this.name = 'AssistedOrderError';
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message, extras) {
  throw new AssistedOrderError(status, code, message, extras);
}

function assertDocId(value, label = 'identifier') {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 128 ||
    value.includes('/') ||
    value === '.' ||
    value === '..' ||
    /^__.*__$/.test(value) ||
    !DOC_ID_RE.test(value)
  ) {
    fail(400, 'invalid_id', `Invalid ${label}.`);
  }
  return value;
}

function assertRequiredRequestId(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    fail(400, 'request_id_required', 'A stable requestId / idempotencyKey is required for assisted order creation.');
  }
  if (typeof value !== 'string') {
    fail(400, 'invalid_request_id', 'Invalid requestId.');
  }
  const clean = value.trim();
  if (!REQUEST_ID_RE.test(clean) || /^__.*__$/.test(clean)) {
    fail(400, 'invalid_request_id', 'requestId must be 16-64 safe alphanumeric, underscore, or hyphen characters.');
  }
  return clean;
}

function sanitizeAssistedItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    fail(400, 'invalid_items', 'At least one product or combo item is required.');
  }
  if (rawItems.length > MAX_ASSISTED_ITEMS) {
    fail(400, 'invalid_items', `An assisted order cannot contain more than ${MAX_ASSISTED_ITEMS} line items.`);
  }

  return rawItems.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      fail(400, 'invalid_items', 'Each order item must be a valid object.');
    }
    const quantity = item.quantity;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_LINE_QUANTITY) {
      fail(400, 'invalid_quantity', `Quantities must be positive whole integers up to ${MAX_LINE_QUANTITY}.`);
    }
    if (item.itemType !== undefined && item.itemType !== 'product' && item.itemType !== 'combo') {
      fail(400, 'invalid_items', 'Unsupported itemType. Expected "product" or "combo".');
    }
    if (item.comboId !== undefined && item.combo_id !== undefined && item.comboId !== item.combo_id) {
      fail(400, 'invalid_items', 'Conflicting combo identifiers.');
    }
    if (item.productId !== undefined && item.product_id !== undefined && item.productId !== item.product_id) {
      fail(400, 'invalid_items', 'Conflicting product identifiers.');
    }
    if (item.variantId !== undefined && item.variant_id !== undefined && item.variantId !== item.variant_id) {
      fail(400, 'invalid_items', 'Conflicting variant identifiers.');
    }

    const explicitComboId = item.comboId ?? item.combo_id;
    if (item.itemType === 'product' && (explicitComboId !== undefined || item.isCombo === true)) {
      fail(400, 'invalid_items', 'Product item cannot contain combo metadata.');
    }
    if (item.itemType === 'combo' && item.isCombo === false) {
      fail(400, 'invalid_items', 'Conflicting combo item flags.');
    }

    if (explicitComboId !== undefined || item.itemType === 'combo') {
      return {
        itemType: 'combo',
        comboId: assertDocId(explicitComboId, 'comboId'),
        quantity,
      };
    }

    return {
      itemType: 'product',
      productId: assertDocId(item.productId ?? item.product_id, 'productId'),
      variantId: assertDocId(item.variantId ?? item.variant_id, 'variantId'),
      quantity,
    };
  });
}

function extractTimestampMs(value) {
  if (!value) return null;
  if (typeof value.toDate === 'function') {
    const d = value.toDate();
    return d instanceof Date && Number.isFinite(d.getTime()) ? d.getTime() : null;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.getTime() : null;
  }
  if (typeof value === 'string') {
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d.getTime() : null;
  }
  if (typeof value === 'object') {
    const sec = Number.isFinite(value.seconds) ? value.seconds : value._seconds;
    if (Number.isFinite(sec)) {
      const nanos = Number.isFinite(value.nanoseconds)
        ? value.nanoseconds
        : (Number.isFinite(value._nanoseconds) ? value._nanoseconds : 0);
      return sec * 1000 + Math.floor(nanos / 1e6);
    }
  }
  return null;
}

function computePricingSourceFingerprint({ userData, variantEntries, comboEntries }) {
  const endMs = extractTimestampMs(userData?.membershipEnd);
  const membership = {
    isMember: Boolean(userData?.isMember ?? userData?.isKpMember),
    membershipEndMs: endMs,
    discountPercentage:
      typeof userData?.discountPercentage === 'number' && Number.isFinite(userData.discountPercentage)
        ? userData.discountPercentage
        : null,
  };

  const variants = [...variantEntries]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map(({ path, data }) => ({
      path,
      isActive: data?.isActive !== false,
      price: typeof data?.price === 'number' ? data.price : null,
      originalPrice: typeof data?.originalPrice === 'number' ? data.originalPrice : null,
      memberPrice: typeof data?.memberPrice === 'number' ? data.memberPrice : null,
      gstPercentage: typeof data?.gstPercentage === 'number' ? data.gstPercentage : null,
      cessRate: typeof data?.cessRate === 'number' ? data.cessRate : 0,
    }));

  const combos = [...comboEntries]
    .sort((a, b) => (a.comboId < b.comboId ? -1 : a.comboId > b.comboId ? 1 : 0))
    .map(({ comboId, data }) => {
      const pricing = data?.pricing && typeof data.pricing === 'object' ? data.pricing : {};
      return {
        comboId,
        status: data?.status ?? 'active',
        pricing: {
          comboPrice: typeof pricing.comboPrice === 'number' ? pricing.comboPrice : null,
          kpMemberPrice: typeof pricing.kpMemberPrice === 'number' ? pricing.kpMemberPrice : null,
          originalTotalPrice: typeof pricing.originalTotalPrice === 'number' ? pricing.originalTotalPrice : null,
          gstPercentage: typeof pricing.gstPercentage === 'number' ? pricing.gstPercentage : null,
        },
      };
    });

  return createHash('sha256')
    .update(JSON.stringify({ membership, variants, combos }))
    .digest('hex');
}

function deterministicIntentId(orderId) {
  return 'ast_' + createHash('sha256').update(String(orderId)).digest('hex').slice(0, 24);
}

function canonicalAddressHashInput(address) {
  if (!address || typeof address !== 'object' || Array.isArray(address)) return null;
  const trim = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
  return {
    name: trim(address.name),
    phone: trim(address.phone ?? address.phoneNumber),
    appartment: trim(address.appartment ?? address.apartment),
    address: trim(address.address ?? address.street),
    landmark: trim(address.landmark),
    city: trim(address.city),
    state: trim(address.state),
    country: trim(address.country || 'India'),
    pincode: trim(address.pincode ?? address.postal_code ?? address.postalCode),
  };
}

function computeAssistedRequestHash({ customerId, cleanItems, addressId, address, specialDiscount }) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        customerId,
        items: cleanItems,
        addressId: addressId || null,
        address: addressId ? null : canonicalAddressHashInput(address),
        specialDiscount: specialDiscount || null,
      })
    )
    .digest('hex');
}

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function withTestingServiceabilityFallback(quote) {
  if (process.env.APP_ENV !== 'testing' || !quote || typeof quote !== 'object') return quote;
  const pin = String(quote.serviceability?.pincode || quote.address?.pincode || quote.address?.postal_code || '').trim();
  if (!/^[1-9]\d{5}$/.test(pin) || quote.serviceability?.serviceable === true) return quote;
  return {
    ...quote,
    serviceability: {
      ...(quote.serviceability || {}),
      serviceable: true,
      pincode: pin,
      services: Array.isArray(quote.serviceability?.services) && quote.serviceability.services.length > 0
        ? quote.serviceability.services
        : ['standard'],
      testingFallback: true,
    },
  };
}

function applySpecialDiscount(quote, rawDiscount) {
  if (rawDiscount == null) return quote;
  if (quote?.pricingSnapshot?.specialDiscountApplied) return quote;

  const pricing = quote?.pricingSnapshot;
  if (!pricing || !Number.isFinite(Number(pricing.subtotal))) {
    fail(502, 'invalid_quote_response', 'Storefront returned an invalid pricing quote.');
  }

  const type = rawDiscount?.type;
  const value = rawDiscount?.value;
  if (type !== 'percentage' && type !== 'fixed') {
    fail(400, 'invalid_special_discount', 'Special discount must be a percentage or fixed amount.');
  }
  if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
    fail(400, 'invalid_special_discount', 'Special discount value must be a non-negative number.');
  }
  if (type === 'percentage' && value > 100) {
    fail(400, 'invalid_special_discount', 'Percentage discount cannot exceed 100%.');
  }

  const discountValue = value || 0;
  if (discountValue === 0) return quote;

  const preSpecialSubtotal = roundMoney(pricing.subtotal);
  if (type === 'fixed' && discountValue > preSpecialSubtotal) {
    fail(400, 'invalid_special_discount', 'Fixed discount cannot exceed the subtotal after membership discount.');
  }
  const specialDiscountAmount = type === 'percentage'
    ? roundMoney(preSpecialSubtotal * discountValue / 100)
    : roundMoney(discountValue);
  const reason = typeof rawDiscount?.reason === 'string' ? rawDiscount.reason.trim() : '';
  if (specialDiscountAmount > 0 && !reason) {
    fail(400, 'special_discount_reason_required', 'Enter a reason for the special discount.');
  }
  if (reason.length > 200) {
    fail(400, 'invalid_special_discount', 'Special discount reason cannot exceed 200 characters.');
  }

  const subtotal = roundMoney(preSpecialSubtotal - specialDiscountAmount);
  const shipping = roundMoney(Number(pricing.shipping || 0));
  const total = roundMoney(subtotal + shipping);
  if (!Number.isSafeInteger(Math.round(total * 100)) || total <= 0) {
    fail(400, 'invalid_special_discount', 'The discount must leave a positive amount payable.');
  }

  const items = Array.isArray(quote.items) ? quote.items : [];
  const baseLineVals = items.map((item) =>
    Number(item.effective_line_value ?? roundMoney(Number(item.effective_unit_price ?? item.unit_price ?? 0) * Number(item.quantity || 1)))
  );
  const baseLineSum = roundMoney(baseLineVals.reduce((sum, val) => sum + val, 0));
  const lastPositiveIdx = baseLineVals.reduce((acc, val, idx) => (val > 0 ? idx : acc), -1);

  let scaledItems = items;
  let totalTaxableAmount = roundMoney(
    Math.max(0, Math.min(subtotal, Number(pricing.totalTaxableAmount ?? (preSpecialSubtotal - Number(pricing.totalTaxAmount || 0))) * (preSpecialSubtotal > 0 ? subtotal / preSpecialSubtotal : 1)))
  );
  let totalTaxAmount = roundMoney(subtotal - totalTaxableAmount);

  if (baseLineSum > 0 && lastPositiveIdx >= 0) {
    const ratio = subtotal / baseLineSum;
    let allocated = 0;
    scaledItems = items.map((item, idx) => {
      const qty = Math.max(1, Number(item.quantity || 1));
      const newLine = idx === lastPositiveIdx
        ? roundMoney(Math.max(0, subtotal - allocated))
        : roundMoney(baseLineVals[idx] * ratio);
      allocated = roundMoney(allocated + newLine);
      const gstPct = typeof item.gstPercentage === 'number' && Number.isFinite(item.gstPercentage) && item.gstPercentage >= 0
        ? item.gstPercentage
        : null;
      const taxableLine = gstPct !== null ? roundMoney(newLine / (1 + gstPct / 100)) : null;
      const taxAmt = gstPct !== null ? roundMoney(newLine - taxableLine) : null;
      const effUnit = roundMoney(newLine / qty);
      return {
        ...item,
        effective_unit_price: effUnit,
        effective_line_value: newLine,
        effective_taxable_unit_price: taxableLine !== null ? roundMoney(taxableLine / qty) : item.effective_taxable_unit_price ?? null,
        effective_taxable_line_value: taxableLine ?? item.effective_taxable_line_value ?? null,
        effective_tax_amount: taxAmt ?? item.effective_tax_amount ?? null,
      };
    });
    const hasTaxableLines = scaledItems.some((item) => typeof item.effective_taxable_line_value === 'number');
    if (hasTaxableLines) {
      totalTaxableAmount = roundMoney(scaledItems.reduce((s, it) => s + Number(it.effective_taxable_line_value || 0), 0));
      totalTaxAmount = roundMoney(scaledItems.reduce((s, it) => s + Number(it.effective_tax_amount || 0), 0));
    }
  }

  const interstate = pricing.taxRegime === 'inter_state';
  return {
    ...quote,
    items: scaledItems,
    pricingSnapshot: {
      ...pricing,
      preSpecialSubtotal,
      subtotal,
      specialDiscountApplied: true,
      specialDiscountType: type || 'none',
      specialDiscountValue: discountValue,
      specialDiscountAmount,
      specialDiscountReason: reason,
      totalDiscountAmount: roundMoney(Number(pricing.kpDiscountAmount || 0) + specialDiscountAmount),
      totalTaxableAmount,
      totalTaxAmount,
      cgstAmount: interstate ? 0 : roundMoney(totalTaxAmount / 2),
      sgstAmount: interstate ? 0 : roundMoney(totalTaxAmount - roundMoney(totalTaxAmount / 2)),
      igstAmount: interstate ? totalTaxAmount : 0,
      total,
      totalPaise: Math.round(total * 100),
    },
  };
}

function mapStockError(err) {
  if (err instanceof AssistedOrderError) return err;
  if (err instanceof AssistedStockError) {
    const statusMap = {
      invalid_id: 400,
      invalid_items: 400,
      invalid_quantity: 400,
      missing_mapping: 422,
      invalid_combo: 422,
      missing_variant: 404,
      invalid_snapshot: 500,
    };
    return new AssistedOrderError(statusMap[err.code] || 400, err.code, err.message);
  }
  return err;
}

function formatAssistedOrderSummary(orderId, order, intent = null, extras = {}) {
  const link = order.paymentLink || {};
  const isPaid = String(order.payment_status || '').toLowerCase() === 'paid' || Boolean(order.razorpay_payment_id || intent?.razorpayPaymentId);
  return {
    orderId,
    orderNumber: order.orderNumber || null,
    intentId: link.intentId || intent?.id || null,
    orderSource: order.orderSource,
    orderChannel: order.orderChannel,
    status: order.status,
    payment_status: order.payment_status,
    stockDeductionStatus: order.stockDeductionStatus,
    razorpay_payment_id: order.razorpay_payment_id || order.payment_id || intent?.razorpayPaymentId || null,
    paymentCompletedAt: isPaid
      ? serializeDate(order.paidAt || intent?.paidAt || order.placedDate || order.updatedAt)
      : null,
    paymentReconciliation: order.paymentReconciliation || null,
    customer: extras.customer || {
      id: order.userId,
      name: order.customerName || order.username || null,
      phone: order.customerPhone || null,
      email: order.customerEmail ?? null,
    },
    addressId: order.address_id ?? null,
    address: order.address ?? null,
    items: Array.isArray(order.items) ? order.items : [],
    pricingSnapshot: order.pricingSnapshot || null,
    packedDemandSnapshot: order.packedDemandSnapshot || null,
    paymentLink: {
      intentId: link.intentId || intent?.id || null,
      referenceId: link.referenceId || intent?.referenceId || null,
      providerLinkId: link.providerLinkId || intent?.providerLinkId || null,
      shortUrl: link.shortUrl || intent?.shortUrl || null,
      expireBy: link.expireBy ?? intent?.expireBy ?? null,
      state: link.state || intent?.linkState || 'pending_generation',
      generationStatus: link.generationStatus || intent?.linkGeneration?.status || 'pending',
      attemptCount: link.attemptCount ?? intent?.linkGeneration?.attemptCount ?? 0,
      lastError: link.lastError || intent?.linkGeneration?.lastError || null,
      lastSmsSentAt: link.lastSmsSentAt || null,
    },
    ...serializeMilestones(order),
    created_at: serializeDate(order.createdAt ?? order.created_at),
    updated_at: serializeDate(order.updatedAt ?? order.updated_at),
    ...(extras.deduplicated !== undefined ? { deduplicated: extras.deduplicated } : {}),
    ...(extras.reused !== undefined ? { reused: extras.reused } : {}),
    ...(extras.recovered !== undefined ? { recovered: extras.recovered } : {}),
  };
}

function createAssistedOrderService({
  db,
  auth,
  assistedStockService,
  availableOrderNumber,
  quoteOrder,
  createPaymentLink,
  notifySms = null,
  checkPaymentStatus = null,
  warehouseMappings = null,
  serverTimestamp,
}) {
  if (
    !db ||
    !assistedStockService ||
    typeof availableOrderNumber !== 'function' ||
    typeof quoteOrder !== 'function' ||
    typeof createPaymentLink !== 'function' ||
    typeof serverTimestamp !== 'function'
  ) {
    throw new TypeError('Assisted order service requires db, stock service, order number, and bridge functions.');
  }

  async function buildTestingFallbackQuote({ customerId, cleanItems, addressId, address: rawAddress }) {
    const trim = (value) => (typeof value === 'string' ? value.trim() : (typeof value === 'number' ? String(value).trim() : ''));
    const userSnap = await db.doc(`users/${customerId}`).get();
    if (!userSnap.exists) {
      fail(404, 'customer_not_found', 'Customer profile not found.');
    }
    const userData = userSnap.data() || {};
    let resolvedAddress = null;
    if (addressId) {
      let addrSnap = await db.doc(`addresses/${addressId}`).get();
      if (!addrSnap.exists) {
        addrSnap = await db.doc(`users/${customerId}/addresses/${addressId}`).get();
      }
      if (!addrSnap.exists) {
        fail(404, 'address_not_found', 'Selected customer address not found.');
      }
      const addrData = addrSnap.data() || {};
      if (addrData.userId && addrData.userId !== customerId) {
        fail(403, 'address_not_owned', 'Selected address does not belong to this customer.');
      }
      resolvedAddress = { id: addrSnap.id, ...addrData };
    } else if (rawAddress && typeof rawAddress === 'object') {
      resolvedAddress = canonicalAddressHashInput(rawAddress);
    }
    if (!resolvedAddress) {
      fail(400, 'address_required', 'A customer delivery address is required.');
    }
    const pincode = trim(resolvedAddress.pincode ?? resolvedAddress.postal_code ?? resolvedAddress.postalCode);
    if (!/^[1-9]\d{5}$/.test(pincode)) {
      fail(400, 'invalid_pincode', 'Enter a valid 6-digit Indian pincode.');
    }

    const endMs = extractTimestampMs(userData.membershipEnd);
    const membershipActive = Boolean(userData.isMember ?? userData.isKpMember) && (endMs === null || endMs > Date.now());
    const kpDiscountPercentage = membershipActive && typeof userData.discountPercentage === 'number' && Number.isFinite(userData.discountPercentage)
      ? Math.max(0, Math.min(100, userData.discountPercentage))
      : 0;

    const uniqueProductIds = [...new Set(cleanItems.filter((i) => i.itemType === 'product').map((i) => i.productId))];
    const uniqueVariantPaths = [...new Set(cleanItems.filter((i) => i.itemType === 'product').map((i) => `products/${i.productId}/variants/${i.variantId}`))];
    const uniqueComboIds = [...new Set(cleanItems.filter((i) => i.itemType === 'combo').map((i) => i.comboId))];

    const [prodSnaps, varSnaps, comboSnaps] = await Promise.all([
      Promise.all(uniqueProductIds.map((pid) => db.doc(`products/${pid}`).get())),
      Promise.all(uniqueVariantPaths.map((p) => db.doc(p).get())),
      Promise.all(uniqueComboIds.map((cid) => db.doc(`combos/${cid}`).get())),
    ]);

    const productMap = new Map();
    uniqueProductIds.forEach((pid, idx) => {
      if (prodSnaps[idx].exists) productMap.set(pid, prodSnaps[idx].data() || {});
    });
    const variantMap = new Map();
    const variantEntries = [];
    uniqueVariantPaths.forEach((p, idx) => {
      if (!varSnaps[idx].exists) fail(404, 'variant_unavailable', 'A selected variant no longer exists.');
      const vData = varSnaps[idx].data() || {};
      variantMap.set(p, vData);
      variantEntries.push({ path: p, data: vData });
    });
    const comboMap = new Map();
    const comboEntries = [];
    uniqueComboIds.forEach((cid, idx) => {
      if (!comboSnaps[idx].exists) fail(404, 'combo_unavailable', 'A selected combo no longer exists.');
      const cData = comboSnaps[idx].data() || {};
      comboMap.set(cid, cData);
      comboEntries.push({ comboId: cid, data: cData });
    });

    const isIntraState = trim(resolvedAddress.state).toLowerCase() === 'west bengal';
    const taxRegime = isIntraState ? 'intra_state' : 'inter_state';

    let subtotal = 0;
    let originalSubtotal = 0;
    let kpDiscountAmount = 0;
    let totalTaxableAmount = 0;
    let totalTaxAmount = 0;
    let cgstAmount = 0;
    let sgstAmount = 0;
    let igstAmount = 0;

    const quotedItems = cleanItems.map((line) => {
      if (line.itemType === 'combo') {
        const combo = comboMap.get(line.comboId) || {};
        const regularUnit = roundMoney(Number(combo.comboPrice ?? combo.price ?? 0));
        const originalUnit = roundMoney(Number(combo.originalTotalPrice ?? regularUnit));
        const explicitMember = typeof combo.kpMemberPrice === 'number' && combo.kpMemberPrice > 0 ? roundMoney(combo.kpMemberPrice) : null;
        const unitPrice = membershipActive
          ? (explicitMember !== null ? explicitMember : roundMoney(regularUnit * (1 - kpDiscountPercentage / 100)))
          : regularUnit;
        const lineTotal = roundMoney(unitPrice * line.quantity);
        const lineOriginal = roundMoney(originalUnit * line.quantity);
        const lineDiscount = roundMoney(Math.max(0, roundMoney(regularUnit * line.quantity) - lineTotal));
        const gstPct = typeof combo.gstPercentage === 'number' && Number.isFinite(combo.gstPercentage) ? combo.gstPercentage : 5;
        const taxable = roundMoney(lineTotal / (1 + gstPct / 100));
        const tax = roundMoney(lineTotal - taxable);
        subtotal = roundMoney(subtotal + lineTotal);
        originalSubtotal = roundMoney(originalSubtotal + lineOriginal);
        kpDiscountAmount = roundMoney(kpDiscountAmount + lineDiscount);
        totalTaxableAmount = roundMoney(totalTaxableAmount + taxable);
        totalTaxAmount = roundMoney(totalTaxAmount + tax);
        if (isIntraState) {
          const half = roundMoney(tax / 2);
          cgstAmount = roundMoney(cgstAmount + half);
          sgstAmount = roundMoney(sgstAmount + roundMoney(tax - half));
        } else {
          igstAmount = roundMoney(igstAmount + tax);
        }
        return {
          itemType: 'combo',
          comboId: line.comboId,
          name: combo.name || 'Combo',
          quantity: line.quantity,
          unit_price: regularUnit,
          final_unit_price: unitPrice,
          total_price: lineTotal,
          gstPercentage: gstPct,
          taxableAmount: taxable,
          taxAmount: tax,
        };
      }

      const vPath = `products/${line.productId}/variants/${line.variantId}`;
      const product = productMap.get(line.productId) || {};
      const variant = variantMap.get(vPath) || {};
      const regularUnit = roundMoney(Number(variant.price ?? 0));
      const originalUnit = roundMoney(Number(variant.originalPrice ?? regularUnit));
      const explicitMember = typeof variant.memberPrice === 'number' && variant.memberPrice > 0 ? roundMoney(variant.memberPrice) : null;
      const unitPrice = membershipActive
        ? (explicitMember !== null ? explicitMember : roundMoney(regularUnit * (1 - kpDiscountPercentage / 100)))
        : regularUnit;
      const lineTotal = roundMoney(unitPrice * line.quantity);
      const lineOriginal = roundMoney(originalUnit * line.quantity);
      const lineDiscount = roundMoney(Math.max(0, roundMoney(regularUnit * line.quantity) - lineTotal));
      const gstPct = typeof variant.gstPercentage === 'number' && Number.isFinite(variant.gstPercentage) ? variant.gstPercentage : 5;
      const taxable = roundMoney(lineTotal / (1 + gstPct / 100));
      const tax = roundMoney(lineTotal - taxable);
      subtotal = roundMoney(subtotal + lineTotal);
      originalSubtotal = roundMoney(originalSubtotal + lineOriginal);
      kpDiscountAmount = roundMoney(kpDiscountAmount + lineDiscount);
      totalTaxableAmount = roundMoney(totalTaxableAmount + taxable);
      totalTaxAmount = roundMoney(totalTaxAmount + tax);
      if (isIntraState) {
        const half = roundMoney(tax / 2);
        cgstAmount = roundMoney(cgstAmount + half);
        sgstAmount = roundMoney(sgstAmount + roundMoney(tax - half));
      } else {
        igstAmount = roundMoney(igstAmount + tax);
      }
      return {
        itemType: 'product',
        productId: line.productId,
        variantId: line.variantId,
        name: product.name || variant.name || 'Product',
        variantName: variant.variantName || variant.name || '',
        quantity: line.quantity,
        unit_price: regularUnit,
        final_unit_price: unitPrice,
        total_price: lineTotal,
        gstPercentage: gstPct,
        taxableAmount: taxable,
        taxAmount: tax,
      };
    });

    const total = subtotal;
    const totalPaise = Math.round(total * 100);
    const sourceFingerprint = computePricingSourceFingerprint({ userData, variantEntries, comboEntries });

    return {
      valid: true,
      customer: {
        id: customerId,
        name: trim(userData.name || userData.displayName || resolvedAddress.name || 'Customer'),
        phone: trim(userData.phone || userData.phoneNumber || resolvedAddress.phone),
        email: userData.email ?? null,
      },
      addressId: addressId || null,
      address: resolvedAddress,
      items: quotedItems,
      pricingSnapshot: {
        subtotal,
        originalSubtotal,
        shipping: 0,
        kpDiscountPercentage,
        kpDiscountAmount,
        specialDiscountAmount: 0,
        totalTaxableAmount,
        totalTaxAmount,
        taxRegime,
        cgstAmount,
        sgstAmount,
        igstAmount,
        total,
        totalPaise,
        sourceFingerprint,
      },
      serviceability: {
        serviceable: true,
        pincode,
        services: ['standard'],
        estimatedDeliveryDays: '2-3 days',
        testingFallback: true,
      },
    };
  }

  async function obtainAuthoritativeQuote({ customerId, cleanItems, addressId, body, authorization }) {
    try {
      return await quoteOrder(
        {
          customerId,
          items: cleanItems,
          addressId,
          address: body.address,
          specialDiscount: body.specialDiscount,
          couponCode: body.couponCode,
        },
        authorization
      );
    } catch (err) {
      const status = err?.statusCode ?? err?.status ?? err?.response?.status;
      const isUpstreamUnavailable = status === 502 || status === 503 || status === 504 || !status;
      if (process.env.APP_ENV === 'testing' && isUpstreamUnavailable) {
        return buildTestingFallbackQuote({ customerId, cleanItems, addressId, address: body.address });
      }
      throw err;
    }
  }

  async function verifyQuoteSourceInTx(transaction, customerId, cleanItems, quote) {
    const uniqueVariantPaths = [
      ...new Set(
        cleanItems
          .filter((item) => item.itemType === 'product')
          .map((item) => `products/${item.productId}/variants/${item.variantId}`)
      ),
    ];
    const uniqueComboIds = [
      ...new Set(cleanItems.filter((item) => item.itemType === 'combo').map((item) => item.comboId)),
    ];

    const userRef = db.doc(`users/${customerId}`);
    const variantRefs = uniqueVariantPaths.map((p) => db.doc(p));
    const comboRefs = uniqueComboIds.map((cid) => db.doc(`combos/${cid}`));

    const snaps = await transaction.getAll(userRef, ...variantRefs, ...comboRefs);
    const userSnap = snaps[0];
    if (!userSnap.exists) {
      fail(404, 'customer_not_found', 'Customer profile no longer exists.');
    }
    const userData = userSnap.data() || {};

    const variantEntries = [];
    for (let i = 0; i < uniqueVariantPaths.length; i += 1) {
      const snap = snaps[1 + i];
      if (!snap.exists) {
        fail(404, 'variant_unavailable', 'A selected variant no longer exists.');
      }
      variantEntries.push({ path: uniqueVariantPaths[i], data: snap.data() });
    }

    const comboEntries = [];
    for (let i = 0; i < uniqueComboIds.length; i += 1) {
      const snap = snaps[1 + uniqueVariantPaths.length + i];
      if (!snap.exists) {
        fail(404, 'combo_unavailable', 'A selected combo no longer exists.');
      }
      comboEntries.push({ comboId: uniqueComboIds[i], data: snap.data() });
    }

    const liveFingerprint = computePricingSourceFingerprint({ userData, variantEntries, comboEntries });
    if (liveFingerprint !== quote.pricingSnapshot?.sourceFingerprint) {
      fail(409, 'pricing_changed', 'Product, combo, or membership pricing changed. Retry order creation.');
    }
  }

  async function finalizeOrderWithPaymentLink({ orderId, orderNumber, intentId, referenceId, expiresInSeconds, authorization, deduplicated }) {
    let linkResponse;
    try {
      linkResponse = await createPaymentLink(
        { orderId, expiresInSeconds, regenerateIfTerminal: false },
        authorization
      );
    } catch (linkErr) {
      let currentOrder = null;
      try {
        const snap = await db.collection('orders').doc(orderId).get();
        if (snap.exists) currentOrder = snap.data();
      } catch {
        // Return fallback metadata below.
      }
      const errStatus = Number.isInteger(linkErr?.status) ? linkErr.status : 503;
      const errCode = linkErr?.code || 'payment_link_generation_failed';
      const fallbackGenStatus =
        errCode === 'payment_link_ambiguous'
          ? 'ambiguous'
          : errCode === 'payment_link_persistence_failed'
          ? 'pending_persistence'
          : 'failed';

      throw new AssistedOrderError(
        errStatus,
        errCode,
        linkErr?.message || 'Order saved in Awaiting Payment status, but payment link creation failed.',
        {
          orderId,
          orderNumber: currentOrder?.orderNumber || orderNumber,
          intentId,
          orderStatus: currentOrder?.status || 'Awaiting Payment',
          payment_status: currentOrder?.payment_status || 'Pending',
          stockDeductionStatus: currentOrder?.stockDeductionStatus || 'pending',
          recoverable: true,
          paymentLink: currentOrder?.paymentLink || {
            intentId,
            referenceId,
            providerLinkId: linkErr?.providerLinkId || null,
            shortUrl: null,
            state: 'pending_generation',
            generationStatus: fallbackGenStatus,
          },
        }
      );
    }

    const orderSnap = await db.collection('orders').doc(orderId).get();
    const freshOrder = orderSnap.exists ? orderSnap.data() : null;
    if (!freshOrder) {
      fail(500, 'order_missing_after_creation', 'Order could not be reloaded after creation.');
    }

    return formatAssistedOrderSummary(orderId, freshOrder, null, {
      deduplicated,
      reused: Boolean(linkResponse?.reused),
      recovered: Boolean(linkResponse?.recovered),
    });
  }

  async function createAssistedOrder({ adminUid, authorization, body = {} }) {
    if (!adminUid) fail(401, 'unauthorized', 'Administrator authentication is required.');

    const suppliedCoupon = body.couponCode ?? body.coupon ?? body.promoCode;
    if (suppliedCoupon !== undefined && suppliedCoupon !== null && String(suppliedCoupon).trim() !== '') {
      fail(400, 'unsupported_coupon', 'Order-level coupon codes are not supported under current pricing rules.');
    }

    const requestId = assertRequiredRequestId(body.requestId ?? body.idempotencyKey);
    const customerId = assertDocId(body.customerId, 'customerId');
    const cleanItems = sanitizeAssistedItems(body.items);
    const addressId =
      body.addressId !== undefined && body.addressId !== null && body.addressId !== ''
        ? assertDocId(body.addressId, 'addressId')
        : null;
    if (!addressId && !body.address) {
      fail(400, 'address_required', 'A customer delivery addressId or delivery address is required.');
    }
    const expiresInSeconds = body.expiresInSeconds;

    const requestHash = computeAssistedRequestHash({
      customerId,
      cleanItems,
      addressId,
      address: body.address,
      specialDiscount: body.specialDiscount,
    });

    const ordersCol = db.collection('orders');
    const orderRef = requestId ? ordersCol.doc(requestId) : ordersCol.doc();
    const orderId = orderRef.id;
    const intentId = deterministicIntentId(orderId);
    const intentRef = db.collection('paymentIntents').doc(intentId);
    const referenceId = intentId;

    // Fast path for duplicate submission before invoking Storefront quote.
    if (requestId) {
      const existingSnap = await orderRef.get();
      if (existingSnap.exists) {
        const existing = existingSnap.data();
        if (existing.orderSource !== 'admin_assisted' || existing.createdByAdminId !== adminUid) {
          fail(409, 'duplicate_submission_conflict', 'Submission ID already belongs to another record.');
        }
        if (existing.assistedRequestHash && existing.assistedRequestHash !== requestHash) {
          fail(409, 'request_id_reused', 'Submission ID was already used with different order details.');
        }
        const existingLink = existing.paymentLink || {};
        if (existingLink.providerLinkId && !TERMINAL_LINK_STATES.has(String(existingLink.state || '').toLowerCase())) {
          return formatAssistedOrderSummary(orderId, existing, null, { deduplicated: true, reused: true });
        }
        return finalizeOrderWithPaymentLink({
          orderId,
          orderNumber: existing.orderNumber,
          intentId: existingLink.intentId || intentId,
          referenceId: existingLink.referenceId || referenceId,
          expiresInSeconds,
          authorization,
          deduplicated: true,
        });
      }
    }

    // Obtain authoritative customer, address, serviceability, and Storefront pricing snapshot.
    const rawQuote = await obtainAuthoritativeQuote({
      customerId,
      cleanItems,
      addressId,
      body,
      authorization,
    });
    const quote = withTestingServiceabilityFallback(applySpecialDiscount(rawQuote, body.specialDiscount));

    if (
      !quote ||
      quote.customer?.id !== customerId ||
      !Array.isArray(quote.items) ||
      quote.items.length !== cleanItems.length ||
      !quote.pricingSnapshot ||
      !Number.isSafeInteger(quote.pricingSnapshot.totalPaise) ||
      quote.pricingSnapshot.totalPaise <= 0 ||
      Math.round(Number(quote.pricingSnapshot.total) * 100) !== quote.pricingSnapshot.totalPaise
    ) {
      fail(502, 'invalid_quote_response', 'Storefront returned an invalid pricing quote.');
    }

    let outcome;
    try {
      outcome = await db.runTransaction(async (transaction) => {
        if (requestId) {
          const existingSnap = await transaction.get(orderRef);
          if (existingSnap.exists) {
            const existing = existingSnap.data();
            if (existing.orderSource !== 'admin_assisted' || existing.createdByAdminId !== adminUid) {
              fail(409, 'duplicate_submission_conflict', 'Submission ID already belongs to another record.');
            }
            if (existing.assistedRequestHash && existing.assistedRequestHash !== requestHash) {
              fail(409, 'request_id_reused', 'Submission ID was already used with different order details.');
            }
            return {
              deduplicated: true,
              orderId,
              orderNumber: existing.orderNumber || orderId,
              intentId: existing.paymentLink?.intentId || intentId,
              existing,
            };
          }
        }

        const packedDemandSnapshot = await assistedStockService.resolveRequirements(transaction, cleanItems);
        await verifyQuoteSourceInTx(transaction, customerId, cleanItems, quote);

        const orderNumberRef = await availableOrderNumber(db, transaction);
        let reservation = null;
        if (typeof assistedStockService.reserveAssistedPackedStock === 'function') {
          reservation = await assistedStockService.reserveAssistedPackedStock(
            transaction,
            orderRef,
            packedDemandSnapshot,
            { actorId: adminUid || 'admin-assisted-create', reason: 'assisted_order_created' }
          );
          if (!reservation.ok) {
            fail(
              409,
              'insufficient_packed_stock',
              'Insufficient final packed stock for one or more items.',
              { shortages: reservation.shortages }
            );
          }
        } else {
          const availability = await assistedStockService.validateAvailability(transaction, packedDemandSnapshot);
          if (!availability.ok) {
            fail(
              409,
              'insufficient_packed_stock',
              'Insufficient final packed stock for one or more items.',
              { shortages: availability.shortages }
            );
          }
        }

        const initialStockStatus = reservation ? 'reserved' : 'pending';
        const ts = serverTimestamp();

        const orderDoc = {
          orderNumber: orderNumberRef.id,
          orderSource: 'admin_assisted',
          orderChannel: 'online',
          status: 'Awaiting Payment',
          payment_status: 'Pending',
          payment_method: 'online',
          stockDeductionStatus: initialStockStatus,
          ...(reservation ? { stockReservation: reservation.stockReservation } : {}),
          userId: customerId,
          customerName: quote.customer.name,
          username: quote.customer.name,
          customerPhone: quote.customer.phone,
          customerEmail: quote.customer.email ?? null,
          address_id: quote.addressId ?? null,
          address: quote.address,
          items: quote.items,
          subtotal: quote.pricingSnapshot.subtotal,
          original_total: quote.pricingSnapshot.originalSubtotal,
          shipping_amount: quote.pricingSnapshot.shipping,
          shipping_fee: quote.pricingSnapshot.shipping,
          kp_discount_percentage: quote.pricingSnapshot.kpDiscountPercentage,
          kp_discount_amount: quote.pricingSnapshot.kpDiscountAmount,
          specialDiscount: (quote.pricingSnapshot.specialDiscountAmount || 0) > 0
            ? {
                type: quote.pricingSnapshot.specialDiscountType,
                value: quote.pricingSnapshot.specialDiscountValue,
                amount: quote.pricingSnapshot.specialDiscountAmount,
                reason: quote.pricingSnapshot.specialDiscountReason,
              }
            : null,
          discount: roundMoney(
            Number(quote.pricingSnapshot.kpDiscountAmount || 0) +
              Number(quote.pricingSnapshot.specialDiscountAmount || 0)
          ),
          currency: 'INR',
          total_amount: quote.pricingSnapshot.total,
          pricingSnapshot: quote.pricingSnapshot,
          packedDemandSnapshot,
          shipping_method: 'standard',
          serviceability: quote.serviceability
            ? {
                serviceable: quote.serviceability.serviceable === true,
                pincode: quote.serviceability.pincode,
                services: Array.isArray(quote.serviceability.services) ? quote.serviceability.services : [],
              }
            : null,
          createdByAdminId: adminUid,
          ...(requestId ? { assistedRequestId: requestId, assistedRequestHash: requestHash } : {}),
          paymentLink: {
            intentId,
            referenceId,
            providerLinkId: null,
            shortUrl: null,
            expireBy: null,
            state: 'pending_generation',
            generationStatus: 'pending',
            attemptCount: 0,
            generatedBy: adminUid,
          },
          createdAt: ts,
          updatedAt: ts,
        };

        const intentDoc = {
          type: 'order',
          source: 'admin_assisted',
          provider: 'razorpay_payment_link',
          orderId,
          orderNumber: orderNumberRef.id,
          userId: customerId,
          status: 'created',
          providerLinkId: null,
          referenceId,
          shortUrl: null,
          expireBy: null,
          amountPaise: quote.pricingSnapshot.totalPaise,
          currency: 'INR',
          packedDemandHash: packedDemandSnapshot.compositionHash,
          stockDeductionStatus: initialStockStatus,
          createdByAdminId: adminUid,
          linkGeneration: {
            status: 'not_started',
            referenceId,
            seq: 1,
            attemptCount: 0,
            leaseExpiresAtMs: null,
            lastError: null,
          },
          createdAt: ts,
          updatedAt: ts,
        };

        transaction.set(orderNumberRef, { orderId });
        transaction.create(orderRef, orderDoc);
        transaction.create(intentRef, intentDoc);

        return {
          deduplicated: false,
          orderId,
          orderNumber: orderNumberRef.id,
          intentId,
        };
      });
    } catch (err) {
      throw mapStockError(err);
    }

    if (outcome.deduplicated && outcome.existing) {
      const existingLink = outcome.existing.paymentLink || {};
      if (existingLink.providerLinkId && !TERMINAL_LINK_STATES.has(String(existingLink.state || '').toLowerCase())) {
        return formatAssistedOrderSummary(orderId, outcome.existing, null, { deduplicated: true, reused: true });
      }
    }

    return finalizeOrderWithPaymentLink({
      orderId: outcome.orderId,
      orderNumber: outcome.orderNumber,
      intentId: outcome.intentId,
      referenceId,
      expiresInSeconds,
      authorization,
      deduplicated: outcome.deduplicated,
    });
  }

  async function retryAssistedPaymentLink({ orderId: rawOrderId, authorization, body = {} }) {
    const orderId = assertDocId(rawOrderId, 'orderId');
    const orderSnap = await db.collection('orders').doc(orderId).get();
    if (!orderSnap.exists) {
      fail(404, 'order_not_found', 'Assisted order not found.');
    }
    const order = orderSnap.data();
    if (order.orderSource !== 'admin_assisted' || order.orderChannel !== 'online') {
      fail(409, 'not_assisted_order', 'Only Admin-Assisted orders support payment link generation.');
    }
    if (
      order.payment_status === 'Paid' ||
      order.razorpay_payment_id ||
      order.payment_id ||
      order.status === 'Payment Review' ||
      order.stockDeductionStatus === 'deducted' ||
      order.stockDeductionStatus === 'review'
    ) {
      fail(409, 'order_already_paid', 'Cannot generate a payment link for an already paid or reconciled order.');
    }
    if (
      order.status !== 'Awaiting Payment' ||
      !['pending', 'reserved', 'released'].includes(order.stockDeductionStatus)
    ) {
      fail(409, 'order_not_payable', `Order in status "${order.status}" cannot generate a payment link.`);
    }

    const intentId = order.paymentLink?.intentId || deterministicIntentId(orderId);
    if (
      order.stockDeductionStatus === 'released' &&
      typeof assistedStockService.reserveAssistedPackedStock === 'function' &&
      order.packedDemandSnapshot
    ) {
      const orderRef = db.collection('orders').doc(orderId);
      const intentRef = db.collection('paymentIntents').doc(intentId);
      try {
        await db.runTransaction(async (tx) => {
          const [latestOrderSnap, latestIntentSnap] = await Promise.all([tx.get(orderRef), tx.get(intentRef)]);
          if (!latestOrderSnap.exists) fail(404, 'order_not_found', 'Assisted order not found.');
          const latest = latestOrderSnap.data();
          if (latest.payment_status === 'Paid' || latest.razorpay_payment_id || latest.stockDeductionStatus === 'deducted') {
            fail(409, 'order_already_paid', 'Cannot generate a payment link for an already paid order.');
          }
          if (latest.status !== 'Awaiting Payment' || latest.stockDeductionStatus !== 'released') return;
          const reReserve = await assistedStockService.reserveAssistedPackedStock(
            tx,
            orderRef,
            latest.packedDemandSnapshot,
            { actorId: 'admin-assisted-retry', reason: 'payment_link_regenerated' }
          );
          if (!reReserve.ok) {
            fail(409, 'insufficient_packed_stock', 'Insufficient final packed stock to regenerate payment link.', {
              shortages: reReserve.shortages,
            });
          }
          const ts = serverTimestamp();
          tx.update(orderRef, {
            stockDeductionStatus: 'reserved',
            stockReservation: reReserve.stockReservation,
            updatedAt: ts,
          });
          if (latestIntentSnap.exists) {
            tx.update(intentRef, { stockDeductionStatus: 'reserved', updatedAt: ts });
          }
        });
      } catch (err) {
        throw mapStockError(err);
      }
    }

    const linkResponse = await createPaymentLink(
      {
        orderId,
        expiresInSeconds: body.expiresInSeconds,
        regenerateIfTerminal: body.regenerateIfTerminal ?? true,
      },
      authorization
    );

    const updatedSnap = await db.collection('orders').doc(orderId).get();
    const updatedOrder = updatedSnap.exists ? updatedSnap.data() : order;
    return formatAssistedOrderSummary(orderId, updatedOrder, { id: intentId }, {
      reused: Boolean(linkResponse?.reused),
      recovered: Boolean(linkResponse?.recovered),
    });
  }

  async function getAssistedOrder({ orderId: rawOrderId }) {
    const orderId = assertDocId(rawOrderId, 'orderId');
    const orderSnap = await db.collection('orders').doc(orderId).get();
    if (!orderSnap.exists) {
      fail(404, 'order_not_found', 'Assisted order not found.');
    }
    const orderData = orderSnap.data();
    if (orderData.orderSource !== 'admin_assisted') {
      fail(404, 'order_not_found', 'Assisted order not found.');
    }

    const intentId = orderData.paymentLink?.intentId || deterministicIntentId(orderId);
    const uid = ownerId(orderData);
    const [intentSnap, userSnap, phones] = await Promise.all([
      intentId ? db.collection('paymentIntents').doc(intentId).get() : Promise.resolve(null),
      uid ? db.collection('users').doc(uid).get() : Promise.resolve(null),
      uid && auth ? verifiedPhones(auth, [uid]) : Promise.resolve(new Map()),
    ]);

    const profile = userSnap?.exists ? userSnap.data() : null;
    const identity = account(profile, phones.get(uid));
    const intent = intentSnap?.exists ? { id: intentSnap.id, ...intentSnap.data() } : null;

    return formatAssistedOrderSummary(orderId, orderData, intent, {
      customer: {
        id: uid,
        name: identity.profileStatus === 'complete' ? identity.name : (orderData.customerName || identity.name),
        phone: identity.phone || orderData.customerPhone || null,
        email: profile?.email || orderData.customerEmail || null,
        profileStatus: identity.profileStatus,
      },
    });
  }

  async function syncPaidPaymentLinkMetadata(orderRef, intentRef) {
    try {
      const ts = serverTimestamp();
      await db.runTransaction(async (tx) => {
        const [orderSnap, intentSnap] = await Promise.all([tx.get(orderRef), tx.get(intentRef)]);
        if (!orderSnap.exists) return;
        const order = orderSnap.data();
        if (order.payment_status !== 'Paid' || !['deducted', 'review'].includes(order.stockDeductionStatus)) return;
        if (order.paymentLink && order.paymentLink.state !== 'paid') {
          tx.update(orderRef, {
            paymentLink: {
              ...order.paymentLink,
              state: 'paid',
              generationStatus: 'paid',
            },
            updatedAt: ts,
          });
        }
        if (intentSnap.exists && intentSnap.data().linkState !== 'paid') {
          tx.update(intentRef, { linkState: 'paid', updatedAt: ts });
        }
      });
    } catch {
      // Non-fatal UI display sync; primary deduction/review state already committed atomically.
    }
  }

  async function recordDeductionReconciliation({ orderRef, intentRef, orderId, intentId, providerLinkId, payment, deductionCode }) {
    const paymentKey = typeof payment?.id === 'string' && payment.id ? payment.id : 'none';
    const incidentHash = createHash('sha256').update(`${orderId}:${paymentKey}:${deductionCode}`).digest('hex');
    const incidentRef = db.doc(`paymentIncidents/assisted-reconcile-${incidentHash}`);
    const ts = serverTimestamp();

    return db.runTransaction(async (tx) => {
      const [orderSnap, intentSnap, incidentSnap] = await Promise.all([
        tx.get(orderRef),
        intentRef ? tx.get(intentRef) : Promise.resolve(null),
        tx.get(incidentRef),
      ]);

      const order = orderSnap.exists ? orderSnap.data() : null;
      const intent = intentSnap?.exists ? intentSnap.data() : null;

      let resolvedCode = deductionCode;
      if (deductionCode === 'order_not_eligible') {
        if (order?.status === 'Cancelled' || order?.stockDeductionStatus === 'cancelled') {
          resolvedCode = 'payment_after_cancellation';
        } else if (
          order?.stockDeductionStatus === 'released' ||
          TERMINAL_LINK_STATES.has(String(order?.paymentLink?.state || '').toLowerCase())
        ) {
          resolvedCode = 'payment_on_inactive_link';
        }
      }

      if (!incidentSnap.exists) {
        tx.create(incidentRef, {
          kind: `assisted_${resolvedCode}`,
          reference: payment?.id || providerLinkId || orderId,
          status: 'open',
          createdAt: ts,
          details: {
            orderId,
            intentId: intentId || null,
            providerLinkId: providerLinkId || null,
            orderStatus: order?.status || null,
            stockDeductionStatus: order?.stockDeductionStatus || null,
            amountPaise: payment?.amount ?? null,
            currency: payment?.currency ?? null,
          },
        });
      }

      if (orderSnap.exists && order.paymentReconciliation?.paymentId !== (payment?.id || null)) {
        tx.update(orderRef, {
          paymentReconciliation: {
            required: true,
            reason: resolvedCode,
            paymentId: payment?.id || null,
            providerLinkId: providerLinkId || null,
            amountPaise: payment?.amount ?? null,
            currency: payment?.currency || 'INR',
            recordedAt: ts,
          },
          updatedAt: ts,
        });
      }

      if (
        intentSnap?.exists &&
        intent.status !== 'paid' &&
        ['payment_after_cancellation', 'payment_on_inactive_link', 'payment_order_mismatch', 'order_not_eligible'].includes(resolvedCode)
      ) {
        tx.update(intentRef, {
          status: 'reconciliation_required',
          ...(payment?.id && !intent.razorpayPaymentId ? { lastConflictingPaymentId: payment.id } : {}),
          updatedAt: ts,
        });
      }

      return {
        ok: false,
        code: resolvedCode,
        reconciliationRequired: true,
        orderId,
        intentId: intentId || null,
        orderStatus: order?.status || null,
        stockDeductionStatus: order?.stockDeductionStatus || null,
      };
    });
  }

  /**
   * Execute Phase 2A packed-stock deduction inside a Firestore transaction
   * using pre-verified payment evidence supplied by Storefront backend.
   */
  async function deductAssistedOrderOnVerifiedPayment({
    orderId: rawOrderId,
    intentId: rawIntentId,
    providerLinkId,
    payment,
    captureVerified,
    actorId = 'storefront-webhook',
  }) {
    const orderId = assertDocId(rawOrderId, 'orderId');
    const intentId = assertDocId(rawIntentId, 'intentId');
    const orderRef = db.doc(`orders/${orderId}`);
    const intentRef = db.doc(`paymentIntents/${intentId}`);

    let result;
    try {
      result = await db.runTransaction((transaction) =>
        assistedStockService.deductAssistedPackedStock(transaction, orderRef, {
          intentId,
          providerLinkId,
          payment,
          captureVerified: captureVerified === true,
          actorId,
        })
      );
    } catch (err) {
      throw mapStockError(err);
    }

    if (result.ok) {
      await syncPaidPaymentLinkMetadata(orderRef, intentRef);
      return {
        ok: true,
        replayed: Boolean(result.replayed),
        orderId,
        intentId,
        status: 'Placed',
        payment_status: 'Paid',
        stockDeductionStatus: 'deducted',
        changes: result.changes || [],
      };
    }

    if (result.code === 'stock_review') {
      await syncPaidPaymentLinkMetadata(orderRef, intentRef);
      return {
        ok: false,
        code: 'stock_review',
        reconciliationRequired: true,
        replayed: Boolean(result.replayed),
        orderId,
        intentId,
        status: 'Payment Review',
        payment_status: 'Paid',
        stockDeductionStatus: 'review',
        shortages: result.shortages || [],
      };
    }

    if (result.code === 'payment_not_verified') {
      return {
        ok: false,
        code: 'payment_not_verified',
        orderId,
        intentId,
      };
    }

    return recordDeductionReconciliation({
      orderRef,
      intentRef,
      orderId,
      intentId,
      providerLinkId,
      payment,
      deductionCode: result.code || 'deduction_rejected',
    });
  }

  async function quoteAssistedOrderPreview({ authorization, body = {} }) {
    const customerId = assertDocId(body.customerId, 'customerId');
    const cleanItems = sanitizeAssistedItems(body.items);
    const addressId =
      body.addressId !== undefined && body.addressId !== null && body.addressId !== ''
        ? assertDocId(body.addressId, 'addressId')
        : null;
    if (!addressId && !body.address) {
      fail(400, 'address_required', 'A customer delivery addressId or delivery address is required.');
    }

    const rawQuote = await obtainAuthoritativeQuote({
      customerId,
      cleanItems,
      addressId,
      body,
      authorization,
    });
    const quote = withTestingServiceabilityFallback(applySpecialDiscount(rawQuote, body.specialDiscount));

    try {
      const stockPreview = await db.runTransaction(async (transaction) => {
        const packedDemandSnapshot = await assistedStockService.resolveRequirements(transaction, cleanItems);
        const availability = await assistedStockService.validateAvailability(transaction, packedDemandSnapshot);
        return { packedDemandSnapshot, availability };
      });
      return {
        ...quote,
        packedDemandSnapshot: stockPreview.packedDemandSnapshot,
        availability: stockPreview.availability,
      };
    } catch (err) {
      throw mapStockError(err);
    }
  }

  async function notifyAssistedPaymentLinkSms({ orderId: rawOrderId, authorization }) {
    if (typeof notifySms !== 'function') {
      fail(503, 'sms_service_unavailable', 'Payment link SMS notification bridge is unavailable.');
    }
    const orderId = assertDocId(rawOrderId, 'orderId');
    const smsResult = await notifySms(orderId, authorization);
    const order = await getAssistedOrder({ orderId });
    return { ...smsResult, order };
  }

  async function checkAssistedPaymentStatus({ orderId: rawOrderId, authorization }) {
    if (typeof checkPaymentStatus !== 'function') {
      fail(503, 'payment_status_check_unavailable', 'Payment status check bridge is unavailable.');
    }
    const orderId = assertDocId(rawOrderId, 'orderId');
    const syncResult = await checkPaymentStatus(orderId, authorization);
    const order = await getAssistedOrder({ orderId });
    return { syncResult, order };
  }

  async function getAssistedCatalog() {
    const activeMappings = warehouseMappings || require('./warehouseVariantMapping').mappings;
    const [productsSnap, combosSnap, balancesSnap] = await Promise.all([
      db.collection('products').get(),
      db.collection('combos').get(),
      db.collection('stockBalances').get(),
    ]);

    const balances = new Map();
    const validBalances = new Set();
    for (const doc of balancesSnap.docs || []) {
      const data = doc.data() || {};
      const expectedUnit = isPackagedVariantBalanceId(doc.id) ? 'units' : 'bottles';
      if (data.unit === expectedUnit && Number.isSafeInteger(data.quantity) && data.quantity >= 0) {
        balances.set(doc.id, data.quantity);
        validBalances.add(doc.id);
      }
    }

    const activeProducts = (productsSnap.docs || [])
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((p) => p.isActive !== false && !['disabled', 'draft', 'inactive'].includes(String(p.status || 'active').toLowerCase()));

    const variantSnaps = await Promise.all(
      activeProducts.map((p) => db.collection(`products/${p.id}/variants`).get())
    );

    const catalogProducts = [];
    for (let i = 0; i < activeProducts.length; i += 1) {
      const product = activeProducts[i];
      const variants = [];
      for (const vDoc of variantSnaps[i].docs || []) {
        const vData = vDoc.data() || {};
        if (vData.isActive === false) continue;
        let target = null;
        try {
          target = resolvePackagedStockTarget(product.id, vDoc.id, activeMappings);
        } catch {
          target = null;
        }
        const hasStock = Boolean(target && (target.isWarehouseMapped || validBalances.has(target.item)));
        const balanceQty = hasStock ? (balances.get(target.item) ?? 0) : null;
        const availableUnits = hasStock ? Math.floor(balanceQty / target.bottles) : null;
        variants.push({
          id: vDoc.id,
          productId: product.id,
          weight: vData.weight || vData.name || vDoc.id,
          price: Number(vData.price ?? 0),
          originalPrice: Number(vData.originalPrice ?? vData.price ?? 0),
          memberPrice: typeof vData.memberPrice === 'number' && vData.memberPrice > 0 ? vData.memberPrice : null,
          gstPercentage: typeof vData.gstPercentage === 'number' ? vData.gstPercentage : 5,
          mapped: hasStock,
          physicalStockItem: hasStock ? target.item : null,
          bottlesPerVariant: target?.bottles || 1,
          availablePackedBalance: balanceQty,
          availableUnits,
        });
      }
      if (variants.length > 0) {
        catalogProducts.push({
          id: product.id,
          name: product.name || 'Product',
          image: product.images?.main || product.image || product.imageUrl || null,
          variants,
        });
      }
    }

    const catalogCombos = (combosSnap.docs || [])
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((c) => (c.status ?? 'active') === 'active' && Array.isArray(c.items) && c.items.length > 0)
      .map((combo) => {
        const demandByKey = new Map();
        let supported = true;
        for (const comp of combo.items) {
          const qty = comp.quantity;
          let target = null;
          try {
            target = resolvePackagedStockTarget(comp.productId, comp.variantId, activeMappings);
          } catch {
            target = null;
          }
          const hasStock = Boolean(target && (target.isWarehouseMapped || validBalances.has(target.item)));
          if (!hasStock || !Number.isSafeInteger(qty) || qty <= 0) {
            supported = false;
            break;
          }
          demandByKey.set(target.item, (demandByKey.get(target.item) || 0) + qty * target.bottles);
        }
        let maxBuildableUnits = 0;
        if (supported && demandByKey.size > 0) {
          maxBuildableUnits = Infinity;
          for (const [stockKey, reqPerCombo] of demandByKey.entries()) {
            maxBuildableUnits = Math.min(maxBuildableUnits, Math.floor((balances.get(stockKey) ?? 0) / reqPerCombo));
          }
          if (!Number.isFinite(maxBuildableUnits)) maxBuildableUnits = 0;
        }
        const pricing = combo.pricing || {};
        return {
          id: combo.id,
          name: combo.name || combo.title || 'Combo',
          image: combo.images?.main || null,
          comboPrice: Number(pricing.comboPrice ?? combo.comboPrice ?? 0),
          kpMemberPrice: typeof (pricing.kpMemberPrice ?? combo.kpMemberPrice) === 'number'
            ? (pricing.kpMemberPrice ?? combo.kpMemberPrice)
            : null,
          originalTotalPrice: Number(pricing.originalTotalPrice ?? combo.originalTotalPrice ?? pricing.comboPrice ?? 0),
          gstPercentage: typeof pricing.gstPercentage === 'number' ? pricing.gstPercentage : 5,
          items: combo.items,
          supported,
          physicalDemandPerUnit: Object.fromEntries(demandByKey),
          maxBuildableUnits: supported ? maxBuildableUnits : 0,
        };
      });

    return {
      products: catalogProducts,
      combos: catalogCombos,
      stockBalances: Object.fromEntries(balances),
    };
  }

  async function releaseAssistedOrderReservation({
    orderId: rawOrderId,
    intentId: rawIntentId = null,
    reason = 'expired',
    paymentLinkState = null,
    actorId = 'storefront-webhook',
  }) {
    if (typeof assistedStockService.releaseAssistedStockReservation !== 'function') {
      return { ok: true, skipped: true, reason: 'release_not_supported' };
    }
    const orderId = assertDocId(rawOrderId, 'orderId');
    const intentId = rawIntentId ? assertDocId(rawIntentId, 'intentId') : deterministicIntentId(orderId);
    const orderRef = db.doc(`orders/${orderId}`);
    try {
      return await db.runTransaction((transaction) =>
        assistedStockService.releaseAssistedStockReservation(transaction, orderRef, {
          intentId,
          reason,
          paymentLinkState,
          actorId,
        })
      );
    } catch (err) {
      throw mapStockError(err);
    }
  }

  return {
    createAssistedOrder,
    retryAssistedPaymentLink,
    getAssistedOrder,
    deductAssistedOrderOnVerifiedPayment,
    releaseAssistedOrderReservation,
    quoteAssistedOrderPreview,
    notifyAssistedPaymentLinkSms,
    checkAssistedPaymentStatus,
    getAssistedCatalog,
  };
}

let cachedDefaultService = null;
function createInventoryAssistedOrderService() {
  const { admin, db, auth } = require('../firebase/firebase-config');
  const { availableOrderNumber } = require('./orderNumber');
  const { createInventoryAssistedPackedStockService } = require('./assistedPackedStockService');
  const { mappings } = require('./warehouseVariantMapping');
  const {
    requestAssistedOrderQuote,
    generateAssistedPaymentLinkOnStorefront,
    sendAssistedPaymentLinkSmsOnStorefront,
    checkAssistedPaymentStatusOnStorefront,
  } = require('./processingShipment');

  return createAssistedOrderService({
    db,
    auth,
    assistedStockService: createInventoryAssistedPackedStockService(),
    availableOrderNumber,
    quoteOrder: (payload, authorization) => requestAssistedOrderQuote(payload, authorization),
    createPaymentLink: (payload, authorization) => generateAssistedPaymentLinkOnStorefront(payload, authorization),
    notifySms: (orderId, authorization) => sendAssistedPaymentLinkSmsOnStorefront(orderId, authorization),
    checkPaymentStatus: (orderId, authorization) => checkAssistedPaymentStatusOnStorefront(orderId, authorization),
    warehouseMappings: mappings,
    serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
  });
}

function getDefaultAssistedOrderService() {
  if (!cachedDefaultService) {
    cachedDefaultService = createInventoryAssistedOrderService();
  }
  return cachedDefaultService;
}

module.exports = {
  AssistedOrderError,
  sanitizeAssistedItems,
  applySpecialDiscount,
  computePricingSourceFingerprint,
  computeAssistedRequestHash,
  deterministicIntentId,
  createAssistedOrderService,
  createInventoryAssistedOrderService,
  createAssistedOrder: (input) => getDefaultAssistedOrderService().createAssistedOrder(input),
  retryAssistedPaymentLink: (input) => getDefaultAssistedOrderService().retryAssistedPaymentLink(input),
  getAssistedOrder: (input) => getDefaultAssistedOrderService().getAssistedOrder(input),
  deductAssistedOrderOnVerifiedPayment: (input) =>
    getDefaultAssistedOrderService().deductAssistedOrderOnVerifiedPayment(input),
  releaseAssistedOrderReservation: (input) =>
    getDefaultAssistedOrderService().releaseAssistedOrderReservation(input),
  quoteAssistedOrderPreview: (input) => getDefaultAssistedOrderService().quoteAssistedOrderPreview(input),
  notifyAssistedPaymentLinkSms: (input) => getDefaultAssistedOrderService().notifyAssistedPaymentLinkSms(input),
  checkAssistedPaymentStatus: (input) => getDefaultAssistedOrderService().checkAssistedPaymentStatus(input),
  getAssistedCatalog: () => getDefaultAssistedOrderService().getAssistedCatalog(),
};
