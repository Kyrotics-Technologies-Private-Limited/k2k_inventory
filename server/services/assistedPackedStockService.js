const { createHash } = require('node:crypto');
const { isPackagedVariantBalanceId, resolvePackagedStockTarget } = require('./warehouseVariantMapping');

// Final packed stock: 4 pipeline keys (`bottles`, 2L/3L oil -> 1L) plus Stock Management packaged variants (`variant__*`, `units`).
const PIPELINE_PACKED_KEYS = new Set(['ghee100', 'ghee250', 'ghee500', 'mustardOil1L']);
const VERSION = 1;
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const isValidPackedStockKey = (stockItem) =>
  PIPELINE_PACKED_KEYS.has(stockItem) || isPackagedVariantBalanceId(stockItem);

const expectedUnitForKey = (stockItem) =>
  PIPELINE_PACKED_KEYS.has(stockItem) ? 'bottles' : 'units';

/** Error thrown for invalid packed-stock requirements, mappings, or snapshots. */
class AssistedStockError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AssistedStockError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new AssistedStockError(code, message);
}

function id(value) {
  if (typeof value !== 'string' || !value.length || value.length > 128 ||
      value.includes('/') || value === '.' || value === '..' || /^__.*__$/.test(value)) {
    fail('invalid_id', 'Invalid document identifier.');
  }
  return value;
}

function qty(value) {
  if (!Number.isSafeInteger(value) || value < 1) fail('invalid_quantity', 'Quantities must be positive safe integers.');
  return value;
}

function variantPath(productId, variantId) {
  return `products/${id(productId)}/variants/${id(variantId)}`;
}

function normalizeItems(items) {
  if (!Array.isArray(items) || !items.length) fail('invalid_items', 'An assisted order must have items.');
  return items.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('invalid_items', 'Invalid order item.');
    const quantity = qty(item.quantity);
    if (item.itemType !== undefined && item.itemType !== 'product' && item.itemType !== 'combo') {
      fail('invalid_items', 'Invalid item type.');
    }
    if (item.comboId !== undefined && item.combo_id !== undefined && item.comboId !== item.combo_id) {
      fail('invalid_items', 'Conflicting combo identifiers.');
    }
    if (item.productId !== undefined && item.product_id !== undefined && item.productId !== item.product_id) {
      fail('invalid_items', 'Conflicting product identifiers.');
    }
    if (item.variantId !== undefined && item.variant_id !== undefined && item.variantId !== item.variant_id) {
      fail('invalid_items', 'Conflicting variant identifiers.');
    }
    const explicitComboId = item.comboId ?? item.combo_id;
    if (item.itemType === 'product' && (explicitComboId !== undefined || item.isCombo === true)) {
      fail('invalid_items', 'Product item cannot specify combo metadata.');
    }
    if (item.itemType === 'combo' && item.isCombo === false) {
      fail('invalid_items', 'Conflicting combo item flags.');
    }
    const comboId = explicitComboId ?? (item.isCombo === true ? (item.productId ?? item.product_id) : undefined);
    if (comboId !== undefined || item.itemType === 'combo') return { itemType: 'combo', comboId: id(comboId), quantity };
    return { itemType: 'product', productId: id(item.productId ?? item.product_id), variantId: id(item.variantId ?? item.variant_id), quantity };
  });
}

function canonicalVariants(variants) {
  if (!Array.isArray(variants) || !variants.length) fail('invalid_snapshot', 'Packed variant requirements are missing.');
  const seen = new Set();
  return variants.map(({ productId, variantId, quantity, stockItem, bottlesPerVariant }) => {
    const path = variantPath(productId, variantId);
    if (seen.has(path) || !isValidPackedStockKey(stockItem)) fail('invalid_snapshot', 'Invalid or duplicate packed variant requirement.');
    seen.add(path);
    return { productId, variantId, quantity: qty(quantity), stockItem, bottlesPerVariant: qty(bottlesPerVariant) };
  }).sort((a, b) => compare(variantPath(a.productId, a.variantId), variantPath(b.productId, b.variantId)));
}

function aggregatePacked(variants) {
  const demand = {};
  for (const { quantity, stockItem, bottlesPerVariant } of variants) {
    demand[stockItem] = qty((demand[stockItem] ?? 0) + qty(quantity * bottlesPerVariant));
  }
  return Object.fromEntries(Object.entries(demand).sort(([a], [b]) => compare(a, b)));
}

function extractDemandMetadata(componentVariants) {
  const metadata = {};
  for (const entry of componentVariants || []) {
    if (!entry?.stockItem || PIPELINE_PACKED_KEYS.has(entry.stockItem)) continue;
    if (!metadata[entry.stockItem] && entry.productId && entry.variantId) {
      metadata[entry.stockItem] = { productId: entry.productId, variantId: entry.variantId };
    }
  }
  return metadata;
}

function equalDemand(left, right) {
  if (!left || typeof left !== 'object' || Array.isArray(left)) return false;
  return Object.keys(left).length === Object.keys(right).length &&
    Object.entries(right).every(([item, count]) => Object.hasOwn(left, item) && left[item] === count);
}

function makeSnapshot(items, variants) {
  const componentVariants = canonicalVariants(variants);
  const payload = { version: VERSION, items: normalizeItems(items), componentVariants, physicalDemand: aggregatePacked(componentVariants) };
  return { ...payload, compositionHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex') };
}

function validatedSnapshot(snapshot) {
  if (!snapshot || snapshot.version !== VERSION || !Array.isArray(snapshot.componentVariants) ||
      snapshot.componentVariants.some(value => !value || typeof value !== 'object')) {
    fail('invalid_snapshot', 'Missing or unsupported packed demand snapshot.');
  }
  const canonical = makeSnapshot(snapshot.items, snapshot.componentVariants);
  if (snapshot.compositionHash !== canonical.compositionHash || !equalDemand(snapshot.physicalDemand, canonical.physicalDemand)) {
    fail('invalid_snapshot', 'Packed demand snapshot does not match its composition.');
  }
  return canonical;
}

// Portable, server-only factory. The existing warehouse writer (`writeChanges`) is the sole
// stock writer across pipeline and packaged variant balances.
/**
 * Create the unified packed-stock service bound to the shared warehouse primitives.
 */
function createAssistedPackedStockService({ db, mappings, writeChanges, serverTimestamp }) {
  if (!db || !(mappings instanceof Map) || typeof writeChanges !== 'function' || typeof serverTimestamp !== 'function') {
    throw new TypeError('Packed stock service requires the existing warehouse dependencies.');
  }

  function assertReader(transaction, name) {
    if (!transaction || typeof transaction.getAll !== 'function') {
      throw new TypeError(`${name} requires a Firestore transaction or reader.`);
    }
  }

  function targetFor(productId, variantId) {
    let target;
    try {
      target = resolvePackagedStockTarget(productId, variantId, mappings);
    } catch {
      fail('missing_mapping', 'Selected variant has no valid final packed stock mapping.');
    }
    if (!target || !isValidPackedStockKey(target.item) || !Number.isSafeInteger(target.bottles) || target.bottles < 1) {
      fail('missing_mapping', 'Selected variant has no valid final packed stock mapping.');
    }
    return target;
  }

  /**
   * Expand product variants and virtual combos into an immutable, hashed
   * final packed-stock demand snapshot without modifying any stock documents.
   */
  async function resolveRequirements(transaction, items) {
    assertReader(transaction, 'resolveRequirements');
    const orderItems = normalizeItems(items);
    const combos = new Map();
    const comboIds = [...new Set(orderItems.filter(item => item.itemType === 'combo').map(item => item.comboId))];
    if (comboIds.length) {
      const docs = await transaction.getAll(...comboIds.map(comboId => db.doc(`combos/${comboId}`)));
      for (const [index, doc] of docs.entries()) {
        const combo = doc.exists ? doc.data() : null;
        if (!combo || (combo.status ?? 'active') !== 'active' || !Array.isArray(combo.items) || !combo.items.length) {
          fail('invalid_combo', 'Combo is unavailable or has no packaged components.');
        }
        combos.set(comboIds[index], combo.items);
      }
    }

    const variants = new Map();
    function add(productId, variantId, quantity) {
      const path = variantPath(productId, variantId);
      const target = targetFor(productId, variantId);
      const total = qty((variants.get(path)?.quantity ?? 0) + qty(quantity));
      variants.set(path, { productId, variantId, quantity: total, stockItem: target.item, bottlesPerVariant: target.bottles });
    }
    for (const item of orderItems) {
      if (item.itemType === 'product') add(item.productId, item.variantId, item.quantity);
      else for (const component of combos.get(item.comboId)) {
        if (!component || typeof component !== 'object' || Array.isArray(component)) fail('invalid_combo', 'Invalid combo component.');
        if (component.comboId !== undefined || component.combo_id !== undefined || component.isCombo === true) {
          fail('invalid_combo', 'Nested combos are not supported.');
        }
        add(component.productId, component.variantId, qty(qty(component.quantity) * item.quantity));
      }
    }
    const docs = await transaction.getAll(...[...variants.keys()].map(path => db.doc(path)));
    if (docs.some(doc => !doc.exists)) fail('missing_variant', 'A packed product variant no longer exists.');
    return makeSnapshot(orderItems, [...variants.values()]);
  }

  /**
   * Read-only availability check against final packed balances and projected
   * alias variants. Never creates reservations or falls back to legacy variant counters.
   */
  async function validateAvailability(transaction, snapshot) {
    assertReader(transaction, 'validateAvailability');
    const canonical = validatedSnapshot(snapshot);
    const shortages = [];
    for (const variant of canonical.componentVariants) {
      const path = variantPath(variant.productId, variant.variantId);
      let current;
      try {
        current = targetFor(variant.productId, variant.variantId);
      } catch {
        current = null;
      }
      if (!current || current.item !== variant.stockItem || current.bottles !== variant.bottlesPerVariant) {
        shortages.push({ item: variant.stockItem, required: canonical.physicalDemand[variant.stockItem], available: null, reason: 'mapping_changed', variantPath: path });
      }
    }
    if (shortages.length) return { ok: false, shortages };

    const metadata = extractDemandMetadata(canonical.componentVariants);
    const entries = Object.entries(canonical.physicalDemand);
    // Check all affected variant projections (mapped pipeline aliases + packaged variants).
    const projectionMap = new Map();
    for (const [path, mapping] of mappings) {
      if (Object.hasOwn(canonical.physicalDemand, mapping.item)) {
        projectionMap.set(path, mapping.item);
      }
    }
    for (const variant of canonical.componentVariants) {
      const path = variantPath(variant.productId, variant.variantId);
      if (!projectionMap.has(path)) projectionMap.set(path, variant.stockItem);
    }
    const projectionEntries = [...projectionMap.entries()];
    const docs = await transaction.getAll(
      ...entries.map(([item]) => db.doc(`stockBalances/${item}`)),
      ...projectionEntries.map(([path]) => db.doc(path))
    );
    const changes = [];
    for (const [index, [item, required]] of entries.entries()) {
      const doc = docs[index];
      const data = doc.exists ? doc.data() : null;
      const unit = expectedUnitForKey(item);
      const valid = data && data.unit === unit && Number.isSafeInteger(data.quantity) && data.quantity >= 0;
      const available = valid ? data.quantity : null;
      if (!valid || available < required) {
        shortages.push({ item, required, available, reason: !doc.exists ? 'missing_balance' : !valid ? 'invalid_balance' : 'insufficient_stock' });
      } else {
        const meta = metadata[item];
        changes.push({
          item,
          unit,
          delta: -required,
          before: available,
          after: available - required,
          ...(meta ? { productId: meta.productId, variantId: meta.variantId } : {}),
        });
      }
    }
    for (const [index, [path, item]] of projectionEntries.entries()) {
      if (!docs[entries.length + index].exists) {
        shortages.push({ item, required: canonical.physicalDemand[item], available: null, reason: 'missing_projection', variantPath: path });
      }
    }
    return shortages.length ? { ok: false, shortages } : { ok: true, shortages: [], changes };
  }

  /**
   * Atomically hold final packed stock for an Admin-Assisted order before payment.
   * Uses the shared `writeChanges` writer so all sales channels see reduced available
   * stock and cannot oversell while payment is pending.
   */
  async function reserveAssistedPackedStock(
    transaction,
    orderRef,
    snapshot,
    { actorId = 'admin-assisted-create', reason = 'assisted_order_created' } = {}
  ) {
    assertReader(transaction, 'reserveAssistedPackedStock');
    if (typeof transaction.create !== 'function') {
      throw new TypeError('reserveAssistedPackedStock requires a writable Firestore transaction.');
    }
    const orderId = id(orderRef?.id);
    if (orderRef.path !== `orders/${orderId}`) fail('invalid_order', 'Expected an orders document reference.');
    const canonical = validatedSnapshot(snapshot);
    const availability = await validateAvailability(transaction, canonical);
    if (!availability.ok) {
      return { ok: false, shortages: availability.shortages };
    }

    const timestamp = serverTimestamp();
    const reserveMovementRef = db.doc(`stockMovements/reserve-${orderId}`);
    const demandMetadata = extractDemandMetadata(canonical.componentVariants);
    writeChanges(transaction, availability.changes, timestamp);
    transaction.create(reserveMovementRef, {
      type: 'reserve',
      source: { orderId },
      details: { compositionHash: canonical.compositionHash, reason },
      changes: availability.changes,
      actorId,
      postedAt: timestamp,
    });
    return {
      ok: true,
      orderId,
      changes: availability.changes,
      stockReservation: {
        status: 'reserved',
        warehouse: canonical.physicalDemand,
        ...(Object.keys(demandMetadata).length > 0 ? { metadata: demandMetadata } : {}),
        compositionHash: canonical.compositionHash,
        reservedAt: timestamp,
      },
    };
  }

  /**
   * Atomically release an active packed-stock reservation for an unpaid assisted
   * order on cancellation or payment link expiry. Idempotent and safe against
   * concurrent payment capture.
   */
  async function releaseAssistedStockReservation(
    transaction,
    orderRef,
    {
      intentId = null,
      reason = 'cancelled',
      nextOrderStatus = null,
      paymentLinkState = null,
      actorId = 'admin-assisted-release',
    } = {}
  ) {
    assertReader(transaction, 'releaseAssistedStockReservation');
    if (typeof transaction.create !== 'function' || typeof transaction.update !== 'function') {
      throw new TypeError('releaseAssistedStockReservation requires a writable Firestore transaction.');
    }
    const orderId = id(orderRef?.id);
    if (orderRef.path !== `orders/${orderId}`) fail('invalid_order', 'Expected an orders document reference.');
    orderRef = db.doc(`orders/${orderId}`);

    const resolvedIntentId = intentId || null;
    const intentRef = resolvedIntentId ? db.doc(`paymentIntents/${id(resolvedIntentId)}`) : null;
    const reserveMovementRef = db.doc(`stockMovements/reserve-${orderId}`);
    const releaseMovementRef = db.doc(`stockMovements/release-${orderId}`);

    const reads = [orderRef, reserveMovementRef, releaseMovementRef];
    if (intentRef) reads.push(intentRef);
    const snaps = await transaction.getAll(...reads);
    const orderSnap = snaps[0];
    const reserveMovementSnap = snaps[1];
    const releaseMovementSnap = snaps[2];
    const intentSnap = intentRef ? snaps[3] : null;

    if (!orderSnap.exists) return { ok: false, code: 'order_not_found' };
    const order = orderSnap.data();
    const intent = intentSnap?.exists ? intentSnap.data() : null;

    if (order.orderSource !== 'admin_assisted' || order.orderChannel !== 'online') {
      return { ok: false, code: 'not_assisted_order' };
    }
    if (
      order.payment_status === 'Paid' ||
      order.razorpay_payment_id ||
      order.payment_id ||
      order.stockDeductionStatus === 'deducted' ||
      order.stockDeductionStatus === 'review' ||
      order.stockDeduction ||
      intent?.status === 'paid' ||
      intent?.razorpayPaymentId
    ) {
      return { ok: false, code: 'order_already_paid' };
    }
    if (order.stockReservation?.status === 'released' || releaseMovementSnap.exists) {
      return { ok: true, replayed: true, orderId };
    }
    if (order.stockDeductionStatus === 'pending' && !order.stockReservation) {
      return { ok: true, skipped: true, reason: 'no_reservation', orderId };
    }
    if (order.stockReservation?.status !== 'reserved' || !reserveMovementSnap.exists) {
      return { ok: false, code: 'reservation_state_conflict' };
    }

    const reservedWarehouse = order.stockReservation.warehouse;
    if (!reservedWarehouse || typeof reservedWarehouse !== 'object' || Array.isArray(reservedWarehouse)) {
      return { ok: false, code: 'reservation_state_conflict' };
    }
    const entries = Object.entries(reservedWarehouse).sort(([a], [b]) => compare(a, b));
    if (!entries.length || entries.some(([item, count]) => !isValidPackedStockKey(item) || !Number.isSafeInteger(count) || count < 1)) {
      return { ok: false, code: 'reservation_state_conflict' };
    }

    const metadata = order.stockReservation.metadata || {};
    const projectionMap = new Map();
    for (const [path, mapping] of mappings) {
      if (Object.hasOwn(reservedWarehouse, mapping.item)) {
        projectionMap.set(path, mapping.item);
      }
    }
    for (const [item, meta] of Object.entries(metadata)) {
      if (Object.hasOwn(reservedWarehouse, item) && meta?.productId && meta?.variantId) {
        const path = variantPath(meta.productId, meta.variantId);
        if (!projectionMap.has(path)) projectionMap.set(path, item);
      }
    }
    const balanceDocs = await transaction.getAll(
      ...entries.map(([item]) => db.doc(`stockBalances/${item}`)),
      ...[...projectionMap.keys()].map(path => db.doc(path))
    );

    const restoreChanges = [];
    for (const [index, [item, reservedQty]] of entries.entries()) {
      const doc = balanceDocs[index];
      const data = doc.exists ? doc.data() : null;
      const unit = expectedUnitForKey(item);
      const valid = data && data.unit === unit && Number.isSafeInteger(data.quantity) && data.quantity >= 0;
      if (!valid || !Number.isSafeInteger(data.quantity + reservedQty)) {
        return { ok: false, code: 'invalid_balance', item };
      }
      const meta = metadata[item];
      restoreChanges.push({
        item,
        unit,
        delta: reservedQty,
        before: data.quantity,
        after: data.quantity + reservedQty,
        ...(meta?.productId && meta?.variantId ? { productId: meta.productId, variantId: meta.variantId } : {}),
      });
    }

    const timestamp = serverTimestamp();
    const nextStockStatus = nextOrderStatus === 'Cancelled' ? 'cancelled' : 'released';
    writeChanges(transaction, restoreChanges, timestamp);
    transaction.create(releaseMovementRef, {
      type: 'reserveRelease',
      source: { orderId },
      details: { reason, compositionHash: order.stockReservation.compositionHash || null },
      changes: restoreChanges,
      actorId,
      postedAt: timestamp,
    });

    const orderUpdate = {
      stockDeductionStatus: nextStockStatus,
      stockReservation: {
        ...order.stockReservation,
        status: 'released',
        releasedAt: timestamp,
        releaseReason: reason,
      },
      updatedAt: timestamp,
      ...(nextOrderStatus === 'Cancelled' ? { status: 'Cancelled', cancelledDate: timestamp } : {}),
      ...(paymentLinkState && order.paymentLink
        ? {
            paymentLink: {
              ...order.paymentLink,
              state: paymentLinkState,
              generationStatus: paymentLinkState,
            },
          }
        : {}),
    };
    transaction.update(orderRef, orderUpdate);

    if (intentSnap?.exists) {
      transaction.update(intentRef, {
        stockDeductionStatus: nextStockStatus,
        ...(nextOrderStatus === 'Cancelled' ? { status: 'cancelled', cancelledAt: timestamp } : {}),
        ...(paymentLinkState ? { linkState: paymentLinkState } : {}),
        updatedAt: timestamp,
      });
    }

    return { ok: true, replayed: false, orderId, changes: restoreChanges };
  }

  /**
   * Atomically verify payment eligibility and either convert an existing active
   * packed-stock reservation into deducted stock or (for legacy `pending` orders)
   * deduct the frozen packed demand inside the caller's Firestore transaction.
   * Shortages/corrupted state after verified capture route to `Payment Review`.
   */
  async function deductAssistedPackedStock(transaction, orderRef, { intentId, providerLinkId, payment, captureVerified, actorId = 'razorpay-webhook' } = {}) {
    assertReader(transaction, 'deductAssistedPackedStock');
    if (typeof transaction.create !== 'function' || typeof transaction.update !== 'function') {
      throw new TypeError('deductAssistedPackedStock requires a writable Firestore transaction.');
    }
    if (captureVerified !== true || payment?.status !== 'captured' || payment.captured === false ||
        typeof payment.id !== 'string' || !/^pay_[A-Za-z0-9]+$/.test(payment.id) ||
        !Number.isSafeInteger(payment.amount) || payment.amount < 1 || payment.currency !== 'INR' ||
        (payment.amount_refunded !== undefined && payment.amount_refunded !== 0)) {
      return { ok: false, code: 'payment_not_verified' };
    }
    const orderId = id(orderRef?.id);
    if (orderRef.path !== `orders/${orderId}`) fail('invalid_order', 'Expected an orders document reference.');
    orderRef = db.doc(`orders/${orderId}`);
    const intentRef = db.doc(`paymentIntents/${id(intentId)}`);
    const indexRef = db.doc(`paymentIndex/${id(payment.id)}`);
    const movementRef = db.doc(`stockMovements/sale-${orderId}`);
    const reserveMovementRef = db.doc(`stockMovements/reserve-${orderId}`);
    const incidentRef = db.doc(`paymentIncidents/assisted-stock-${createHash('sha256').update(`${orderId}:${payment.id}`).digest('hex')}`);
    const [orderSnap, intentSnap, indexSnap, movementSnap, reserveMovementSnap, incidentSnap] = await transaction.getAll(
      orderRef, intentRef, indexRef, movementRef, reserveMovementRef, incidentRef
    );
    if (!orderSnap.exists || !intentSnap.exists) return { ok: false, code: 'order_or_intent_missing' };
    const order = orderSnap.data();
    const intent = intentSnap.data();
    if (order.orderSource !== 'admin_assisted' || order.orderChannel !== 'online' || intent.type !== 'order' ||
        intent.source !== 'admin_assisted' || intent.provider !== 'razorpay_payment_link' || intent.orderId !== orderId ||
        !order.userId || intent.userId !== order.userId || order.paymentLink?.intentId !== intentId ||
        typeof providerLinkId !== 'string' || !/^plink_[A-Za-z0-9]+$/.test(providerLinkId) || order.paymentLink.providerLinkId !== providerLinkId ||
        intent.providerLinkId !== providerLinkId || intent.amountPaise !== payment.amount || intent.currency !== payment.currency ||
        (order.currency !== undefined && order.currency !== payment.currency) ||
        typeof order.total_amount !== 'number' || !Number.isFinite(order.total_amount) || Math.round(order.total_amount * 100) !== payment.amount ||
        (order.pricingSnapshot?.totalPaise !== undefined && order.pricingSnapshot.totalPaise !== payment.amount) ||
        (intent.razorpayOrderId && intent.razorpayOrderId !== payment.order_id) ||
        (order.razorpay_order_id && order.razorpay_order_id !== payment.order_id)) {
      return { ok: false, code: 'payment_order_mismatch' };
    }
    const index = indexSnap.exists ? indexSnap.data() : null;
    if (index && (index.type !== 'order' || index.intentId !== intentId || index.orderId !== orderId || index.userId !== order.userId)) {
      return { ok: false, code: 'payment_already_associated' };
    }
    if ((intent.razorpayPaymentId && intent.razorpayPaymentId !== payment.id) ||
        (order.razorpay_payment_id && order.razorpay_payment_id !== payment.id) ||
        (order.payment_id && order.payment_id !== payment.id) || (order.payment?.transaction_id && order.payment.transaction_id !== payment.id)) {
      return { ok: false, code: 'conflicting_payment' };
    }

    let snapshot;
    let invalidSnapshot = null;
    try {
      snapshot = validatedSnapshot(order.packedDemandSnapshot);
      if (intent.packedDemandHash !== snapshot.compositionHash || JSON.stringify(normalizeItems(order.items)) !== JSON.stringify(snapshot.items)) {
        fail('invalid_snapshot', 'Order and intent do not match the frozen packed requirements.');
      }
    } catch (error) {
      if (!(error instanceof AssistedStockError)) throw error;
      invalidSnapshot = error.code;
    }

    if (order.stockDeductionStatus === 'deducted') {
      const movement = movementSnap.exists ? movementSnap.data() : null;
      const deltas = Array.isArray(movement?.changes) ? movement.changes : [];
      const matches = !invalidSnapshot && movement?.type === 'sale' && movement.source?.orderId === orderId &&
        movement.details?.paymentId === payment.id && movement.details?.compositionHash === snapshot.compositionHash &&
        deltas.length === Object.keys(snapshot.physicalDemand).length &&
        equalDemand(Object.fromEntries(deltas.map(change => [change.item, -change.delta])), snapshot.physicalDemand) &&
        equalDemand(order.stockDeduction?.warehouse, snapshot.physicalDemand) && index &&
        intent.razorpayPaymentId === payment.id && order.razorpay_payment_id === payment.id;
      return matches ? { ok: true, replayed: true, orderId } : { ok: false, code: 'deduction_state_conflict' };
    }
    if (order.stockDeductionStatus === 'review' && order.status === 'Payment Review') {
      const incident = incidentSnap.exists ? incidentSnap.data() : null;
      if (incident?.kind === 'assisted_packed_stock_review' && incident.reference === payment.id &&
          incident.details?.orderId === orderId && incident.details?.intentId === intentId && index &&
          intent.razorpayPaymentId === payment.id && order.razorpay_payment_id === payment.id && !movementSnap.exists && !order.stockDeduction) {
        return { ok: false, code: 'stock_review', reconciliationRequired: true, replayed: true, shortages: incident.details.shortages ?? [] };
      }
      return { ok: false, code: 'deduction_state_conflict' };
    }
    const isReserved = order.stockDeductionStatus === 'reserved';
    const isPending = order.stockDeductionStatus === 'pending';
    if (order.status !== 'Awaiting Payment' || (!isReserved && !isPending) ||
        !['created', 'pending', 'failed'].includes(intent.status) || order.payment_status !== 'Pending' ||
        ['cancelled', 'canceled', 'expired', 'closed', 'refunded'].includes(String(order.paymentLink.state || '').toLowerCase()) ||
        order.restocked || order.stockDeduction || index || movementSnap.exists || incidentSnap.exists) {
      return { ok: false, code: 'order_not_eligible' };
    }

    // All availability reads must happen before any stock/payment writes.
    let availability;
    let convertedFromReservation = false;
    if (isReserved) {
      const reserveMovement = reserveMovementSnap.exists ? reserveMovementSnap.data() : null;
      const reservationValid =
        !invalidSnapshot &&
        order.stockReservation?.status === 'reserved' &&
        order.stockReservation.compositionHash === snapshot.compositionHash &&
        equalDemand(order.stockReservation.warehouse, snapshot.physicalDemand) &&
        reserveMovement?.type === 'reserve' &&
        reserveMovement.source?.orderId === orderId &&
        Array.isArray(reserveMovement.changes) &&
        reserveMovement.changes.length === Object.keys(snapshot.physicalDemand).length &&
        equalDemand(Object.fromEntries(reserveMovement.changes.map(c => [c.item, -c.delta])), snapshot.physicalDemand);
      if (reservationValid) {
        availability = { ok: true, shortages: [], changes: reserveMovement.changes };
        convertedFromReservation = true;
      } else {
        availability = { ok: false, shortages: [{ reason: invalidSnapshot || 'reservation_mismatch' }] };
      }
    } else {
      availability = invalidSnapshot
        ? { ok: false, shortages: [{ reason: invalidSnapshot }] }
        : await validateAvailability(transaction, snapshot);
    }

    const timestamp = serverTimestamp();
    const paymentFields = {
      payment_status: 'Paid', payment_id: payment.id, razorpay_payment_id: payment.id,
      ...(payment.order_id && !order.razorpay_order_id ? { razorpay_order_id: payment.order_id } : {}),
      payment_method: 'online', payment: { ...(order.payment ?? {}), method: 'online', status: 'Paid', transaction_id: payment.id },
      capturedAt: timestamp, updatedAt: timestamp,
    };
    const state = availability.ok ? 'deducted' : 'review';
    transaction.create(indexRef, { type: 'order', intentId, orderId, userId: order.userId, createdAt: timestamp });
    transaction.update(intentRef, {
      status: 'paid', razorpayPaymentId: payment.id, stockDeductionStatus: state,
      ...(payment.order_id && !intent.razorpayOrderId ? { razorpayOrderId: payment.order_id } : {}),
      paidAt: timestamp, updatedAt: timestamp,
    });
    if (!availability.ok) {
      transaction.create(incidentRef, {
        kind: 'assisted_packed_stock_review', reference: payment.id, status: 'open', createdAt: timestamp,
        details: { orderId, intentId, shortages: availability.shortages },
      });
      transaction.update(orderRef, { ...paymentFields, status: 'Payment Review', stockDeductionStatus: 'review' });
      return { ok: false, code: 'stock_review', reconciliationRequired: true, shortages: availability.shortages };
    }

    // Legacy `pending` orders decrement stock now; `reserved` orders already held
    // physical stock on order creation, so we convert the reservation without
    // double-deducting `stockBalances`.
    if (!convertedFromReservation) {
      writeChanges(transaction, availability.changes, timestamp);
    }
    transaction.create(movementRef, {
      type: 'sale',
      source: { orderId },
      details: {
        paymentId: payment.id,
        compositionHash: snapshot.compositionHash,
        ...(convertedFromReservation ? { convertedFromReservation: true } : {}),
      },
      changes: availability.changes,
      actorId,
      postedAt: timestamp,
    });
    const demandMetadata = extractDemandMetadata(snapshot.componentVariants);
    transaction.update(orderRef, {
      ...paymentFields, status: 'Placed', stockDeductionStatus: 'deducted', placedDate: timestamp, paidAt: timestamp,
      ...(convertedFromReservation
        ? {
            stockReservation: {
              ...order.stockReservation,
              status: 'converted',
              convertedAt: timestamp,
              paymentId: payment.id,
            },
          }
        : {}),
      stockDeduction: {
        warehouse: snapshot.physicalDemand,
        ...(Object.keys(demandMetadata).length > 0 ? { metadata: demandMetadata } : {}),
        variants: [],
        ...(convertedFromReservation ? { fromReservation: true } : {}),
      },
    });
    return { ok: true, replayed: false, orderId, convertedFromReservation, changes: availability.changes };
  }

  return {
    resolveRequirements,
    validateAvailability,
    reserveAssistedPackedStock,
    releaseAssistedStockReservation,
    deductAssistedPackedStock,
  };
}

// Lazy Inventory binding: importing the portable factory never initializes Firebase.
function createInventoryAssistedPackedStockService() {
  const { db, FieldValue } = require('../firebase/firebase-config');
  const { mappings } = require('./warehouseVariantMapping');
  const { writeChanges } = require('./warehouseStockService');
  return createAssistedPackedStockService({ db, mappings, writeChanges, serverTimestamp: () => FieldValue.serverTimestamp() });
}

module.exports = { AssistedStockError, createAssistedPackedStockService, createInventoryAssistedPackedStockService };
