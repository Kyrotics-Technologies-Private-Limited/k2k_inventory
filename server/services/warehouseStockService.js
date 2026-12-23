const { createHash } = require('node:crypto');
const { admin, db, FieldValue } = require('../firebase/firebase-config');
const {
  documentId,
  getWarehouseMapping,
  isPackagedVariantBalanceId,
  resolvePackagedStockTarget,
  writeWarehouseAvailability,
} = require('./warehouseVariantMapping');

const balances = {
  gheeBulk: 'mL',
  ghee100: 'bottles',
  ghee250: 'bottles',
  ghee500: 'bottles',
  mustardSeed: 'g',
  mustardOilBulk: 'mL',
  mustardOil1L: 'bottles',
  mustardOilCake: 'g',
};
const gheeSizes = { ghee100: 100, ghee250: 250, ghee500: 500 };
const pageSize = 50;
// Standard conversion weights per litre, in grams.
const bulkDensity = { gheeBulk: 910, mustardOilBulk: 910 };

function standardConversion(item) {
  return { method: 'factor', millilitresPerKg: 1_000_000 / bulkDensity[item] };
}

function isGheeLine(item) {
  return item?.unit === 'kg' && /\bghee\s*$/i.test(item.product ?? '');
}

function automaticReceiptMaterial(item) {
  if (isGheeLine(item)) return 'ghee';
  // Black, yellow and historical untyped mustard seed receipts share one physical stock balance.
  if (item?.unit === 'kg' && /\bmustard[\s-]+seeds?\s*$/i.test(item.product ?? '')) return 'mustardSeed';
  return null;
}

class StockError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function identifier(value, label) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) {
    throw new StockError(`Invalid ${label}.`);
  }
  return value;
}

function quantity(value, label, minimum = 1) {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new StockError(`${label} must be a whole number of at least ${minimum}.`);
  }
  return value;
}

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function conversion(grams, input, minimum = 1) {
  if (input?.method === 'measured') {
    return { method: input.method, millilitres: quantity(input.millilitres, 'Measured mL', minimum) };
  }
  if (input?.method === 'factor' && Number.isFinite(input.millilitresPerKg) && input.millilitresPerKg > 0) {
    const { millilitresPerKg } = input;
    const millilitres = quantity(Math.round((grams / 1000) * millilitresPerKg), 'Converted mL', minimum);
    return { method: input.method, millilitresPerKg, millilitres };
  }
  throw new StockError('Provide measured mL or a positive mL-per-kg conversion factor.');
}

async function receipt(transaction, input, newProcurement) {
  const { procurementId, line, material } = input;
  let record = newProcurement;
  if (!record) {
    const procurement = await transaction.get(db.collection('procurements').doc(procurementId));
    if (!procurement.exists) throw new StockError('Procurement receipt not found.', 404);
    record = procurement.data();
  }
  const item = (Array.isArray(record.items) && record.items.length ? record.items : [record])[line];
  if (!item || item.unit !== 'kg' || !Number.isFinite(item.quantity)) {
    throw new StockError('Select a procurement line with a quantity in kg.');
  }
  const grams = quantity(Math.round(item.quantity * 1000), 'Received grams');
  const source = { procurementId, line, vendorId: record.vendorId ?? null };
  const details = { material, receivedKg: item.quantity, receivedGrams: grams };

  if (material === 'mustardSeed') {
    return { source, details, deltas: { mustardSeed: grams } };
  }
  if (!input.conversion && !isGheeLine(item)) throw new StockError('Select a ghee procurement line recorded in kg.');
  details.conversion = conversion(grams, input.conversion ?? standardConversion('gheeBulk'));
  return { source, details, deltas: { gheeBulk: details.conversion.millilitres } };
}

function production(input) {
  const seedGrams = quantity(input.seedGrams, 'Seed grams');
  const oilGrams = quantity(input.oilGrams, 'Oil grams', 0);
  const cakeGrams = quantity(input.cakeGrams, 'Oil cake grams', 0);
  let productionDate = input.productionDate ?? input.producedAt;
  // Older clients can still submit a timestamp during rollout. Keep only its IST calendar date.
  if (input.productionDate == null && typeof productionDate === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(productionDate)) {
    const legacyDate = new Date(productionDate);
    if (!Number.isFinite(legacyDate.getTime())) throw new StockError('Invalid production date.');
    productionDate = new Date(legacyDate.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  }
  const { start } = parseIstDay(productionDate, 'Production date');
  const converted = conversion(oilGrams, input.conversion ?? standardConversion('mustardOilBulk'), oilGrams === 0 ? 0 : 1);
  if (oilGrams === 0 && converted.millilitres !== 0) {
    throw new StockError('Zero oil yield must convert to zero mL.');
  }
  return {
    ...(input.lotId ? { source: { lotId: input.lotId } } : {}),
    details: {
      productionDate,
      // Midnight is a date-only query key; it is not an actual production time.
      producedAt: admin.firestore.Timestamp.fromDate(start),
      seedGrams,
      oilGrams,
      cakeGrams,
      conversion: converted,
    },
    deltas: { mustardSeed: -seedGrams, mustardOilBulk: converted.millilitres, mustardOilCake: cakeGrams },
  };
}

function packing(input) {
  const { counts } = input;
  if (!counts || typeof counts !== 'object' || Array.isArray(counts) || !Object.keys(counts).length) {
    throw new StockError('Provide filled bottle counts by stock item.');
  }
  const isOil = Object.hasOwn(counts, 'mustardOil1L');
  const sizes = isOil ? { mustardOil1L: 1000 } : gheeSizes;
  const deltas = {};
  let millilitres = 0;
  for (const [item, count] of Object.entries(counts)) {
    if (!Object.hasOwn(sizes, item)) throw new StockError('Invalid packaged stock item for this run.');
    deltas[item] = quantity(count, 'Bottle count', 0);
    millilitres += count * sizes[item];
  }
  deltas[isOil ? 'mustardOilBulk' : 'gheeBulk'] = -quantity(millilitres, 'Packed mL');
  return { details: { millilitres }, deltas };
}

function reason(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) {
    throw new StockError('Enter a reason of up to 500 characters.');
  }
  return value.trim();
}

function moneyAmount(value, label) {
  const num = Number(value);
  if (typeof value === 'boolean' || value === null || value === undefined || value === '' || !Number.isFinite(num) || num < 0 || num > 1e9) {
    throw new StockError(`${label} must be a non-negative number.`);
  }
  return Math.round(num * 100) / 100;
}

function oilCakeSale(input) {
  const cakeGrams = quantity(input.cakeGrams, 'Oil cake sold grams');
  parseIstDay(input.saleDate, 'Sale date');
  const pricePerKg = moneyAmount(input.pricePerKg, 'Price per kg');
  const computedTotal = Math.round((cakeGrams / 1000) * pricePerKg * 100) / 100;
  const totalPrice = input.totalPrice !== undefined && input.totalPrice !== null && input.totalPrice !== ''
    ? moneyAmount(input.totalPrice, 'Total price')
    : computedTotal;
  if (typeof input.buyerName !== 'string' || !input.buyerName.trim() || input.buyerName.length > 500) {
    throw new StockError('Enter a buyer name of up to 500 characters.');
  }
  let buyerPhone = null;
  if (input.buyerPhone !== undefined && input.buyerPhone !== null && String(input.buyerPhone).trim() !== '') {
    if (typeof input.buyerPhone !== 'string' || input.buyerPhone.trim().length > 30) {
      throw new StockError('Enter a valid buyer phone number of up to 30 characters.');
    }
    buyerPhone = input.buyerPhone.trim();
  }
  if (!['Paid', 'Non Paid'].includes(input.paymentStatus)) {
    throw new StockError('Select Paid or Non Paid for the payment status.');
  }
  return {
    details: {
      saleDate: input.saleDate,
      cakeGrams,
      pricePerKg,
      totalPrice,
      buyerName: input.buyerName.trim(),
      ...(buyerPhone ? { buyerPhone } : {}),
      paymentStatus: input.paymentStatus,
    },
    deltas: { mustardOilCake: -cakeGrams },
  };
}

async function updateOilCakeSale(saleId, input, actorId) {
  const id = identifier(saleId, 'oil cake sale ID');
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new StockError('Provide oil cake sale details.');
  }
  const { details: nextDetails } = oilCakeSale(input);
  const collection = db.collection('stockMovements');
  const movementRef = collection.doc(id);
  const reversalRef = collection.doc(hash(['reversal', id]));

  return db.runTransaction(async transaction => {
    const [existingSnap, reversalSnap] = await transaction.getAll(movementRef, reversalRef);
    if (!existingSnap.exists || existingSnap.data()?.type !== 'oilCakeSale') {
      throw new StockError('Oil cake sale not found.', 404);
    }
    if (reversalSnap.exists) {
      throw new StockError('Reversed oil cake sales cannot be edited.', 409);
    }

    const existing = existingSnap.data();
    const existingCakeChange = Array.isArray(existing.changes)
      ? existing.changes.find(change => change.item === 'mustardOilCake')
      : null;
    const oldCakeGrams = Number.isSafeInteger(existing.details?.cakeGrams)
      ? existing.details.cakeGrams
      : Math.abs(existingCakeChange?.delta ?? 0);
    const delta = oldCakeGrams - nextDetails.cakeGrams;
    const balanceChanges = delta !== 0
      ? await prepareChanges(transaction, { mustardOilCake: delta })
      : [];

    const timestamp = FieldValue.serverTimestamp();
    if (balanceChanges.length > 0) {
      writeChanges(transaction, balanceChanges, timestamp);
    }

    const mergedDetails = {
      ...nextDetails,
      ...(existing.details?.notes ? { notes: existing.details.notes } : {}),
    };
    const nextChanges = Array.isArray(existing.changes) && existing.changes.length > 0
      ? existing.changes.map(change => (change.item === 'mustardOilCake'
        ? {
            ...change,
            delta: -nextDetails.cakeGrams,
            after: change.before - nextDetails.cakeGrams,
          }
        : change))
      : [{
          item: 'mustardOilCake',
          unit: balances.mustardOilCake,
          delta: -nextDetails.cakeGrams,
          before: balanceChanges[0]?.before ?? 0,
          after: balanceChanges[0]?.after ?? 0,
        }];

    transaction.update(movementRef, {
      details: mergedDetails,
      changes: nextChanges,
      updatedAt: timestamp,
      updatedBy: actorId,
    });

    return { id, details: mergedDetails, changes: nextChanges };
  });
}

async function movement(transaction, input, collection, newProcurement) {
  switch (input.type) {
    case 'receipt':
      return receipt(transaction, input, newProcurement);
    case 'production':
      return production(input);
    case 'packing':
      return packing(input);
    case 'oilCakeSale':
      return oilCakeSale(input);
    case 'adjustment': {
      if (!Number.isSafeInteger(input.delta) || input.delta === 0) {
        throw new StockError('Provide a nonzero whole quantity change.');
      }
      if (input.productId !== undefined || input.variantId !== undefined) {
        if (!documentId(input.productId) || !documentId(input.variantId)) {
          throw new StockError('Select a valid product and variant.');
        }
        if (getWarehouseMapping(input.productId, input.variantId)) {
          throw new StockError('Use the Ghee or Mustard Oil pipeline stock item for this variant.');
        }
        const variantSnap = await transaction.get(
          db.doc(`products/${input.productId}/variants/${input.variantId}`),
        );
        if (!variantSnap.exists) {
          throw new StockError('Product variant not found.', 404);
        }
        const target = resolvePackagedStockTarget(input.productId, input.variantId);
        return {
          source: { productId: input.productId, variantId: input.variantId },
          details: { reason: reason(input.reason), productId: input.productId, variantId: input.variantId },
          deltas: { [target.item]: input.delta },
          metadata: { [target.item]: { productId: input.productId, variantId: input.variantId } },
        };
      }
      if (!Object.hasOwn(balances, input.item)) {
        throw new StockError('Provide a valid stock item and a nonzero whole quantity change.');
      }
      return { details: { reason: reason(input.reason) }, deltas: { [input.item]: input.delta } };
    }
    case 'reversal': {
      const original = await transaction.get(collection.doc(input.movementId));
      if (!original.exists) throw new StockError('Movement not found.', 404);
      const data = original.data();
      if (data.source?.procurementCorrection || ['reversal', 'sale', 'saleReversal', 'opening', 'reserve', 'reserveRelease'].includes(data.type)) {
        throw new StockError('Use the order workflow for sales and a stock adjustment for opening-count corrections.');
      }
      if (data.type === 'receipt' && data.source?.procurementId) {
        const procurement = await transaction.get(db.collection('procurements').doc(data.source.procurementId));
        if (procurement.data()?.receiptStockDeltas) throw new StockError('Correct this receipt from the procurement edit form.', 409);
      }
      const metadata = Object.fromEntries(
        data.changes
          .filter(c => c.productId && c.variantId)
          .map(c => [c.item, { productId: c.productId, variantId: c.variantId }]),
      );
      return {
        source: { movementId: original.id },
        details: { reason: reason(input.reason) },
        deltas: Object.fromEntries(data.changes.map(({ item, delta }) => [item, -delta])),
        metadata,
      };
    }
    default:
      throw new StockError('Invalid stock movement type.');
  }
}

function movementIdentity(input) {
  switch (input.type) {
    case 'receipt':
      identifier(input.procurementId, 'procurement ID');
      if (!['ghee', 'mustardSeed'].includes(input.material)) throw new StockError('Invalid receipt material.');
      return ['receipt', input.procurementId, quantity(input.line ?? 0, 'Receipt line', 0)];
    case 'production':
      return input.lotId !== undefined
        ? ['production', identifier(input.lotId, 'lot ID')]
        : ['operation', identifier(input.operationId, 'operation ID')];
    case 'reversal':
      return ['reversal', identifier(input.movementId, 'movement ID')];
    default:
      return ['operation', identifier(input.operationId, 'operation ID')];
  }
}

function sortedKeys(key, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(name => [name, value[name]]));
}

async function postMovement(input, actorId, transaction, newProcurement) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new StockError('Provide a movement.');
  input = input.type === 'receipt' ? { ...input, line: input.line ?? 0 } : input;
  const collection = db.collection('stockMovements');
  const movementRef = collection.doc(hash(movementIdentity(input)));
  const fingerprint = hash(JSON.stringify(input, sortedKeys));

  const post = async transaction => {
    const previous = await transaction.get(movementRef);
    if (previous.exists) {
      const alreadyReceived = input.type === 'receipt' && !input.conversion &&
        previous.data().details?.material === input.material;
      if (!alreadyReceived && previous.data().fingerprint !== fingerprint) {
        throw new StockError('This stock reference already has a different posting.', 409);
      }
      return { id: movementRef.id, replayed: true, changes: previous.data().changes };
    }

    const { source = null, details, deltas, metadata = {} } = await movement(transaction, input, collection, newProcurement);
    const changes = await prepareChanges(transaction, deltas, metadata);
    const timestamp = FieldValue.serverTimestamp();
    writeChanges(transaction, changes, timestamp);
    transaction.create(movementRef, {
      type: input.type, source, details, changes, actorId, postedAt: timestamp, fingerprint,
    });
    return { id: movementRef.id, replayed: false, changes };
  };
  return transaction ? post(transaction) : db.runTransaction(post);
}

// Keep original receipt movements immutable; post only the net correction in the same transaction.
async function correctProcurementReceipt(transaction, procurementId, previous, next, actorId, revision) {
  const oldItem = previous.items?.[0] || previous;
  const newItem = next.items[0];
  const oldMaterial = automaticReceiptMaterial(oldItem);
  const newMaterial = automaticReceiptMaterial(newItem);
  if (oldItem.product === newItem.product && oldItem.unit === newItem.unit && oldItem.quantity === newItem.quantity) return {};
  // Changing the seed variety label alone must not post another receipt or adjustment.
  if (oldMaterial === 'mustardSeed' && newMaterial === oldMaterial && oldItem.quantity === newItem.quantity) return {};

  const collection = db.collection('stockMovements');
  const originalRef = collection.doc(hash(['receipt', procurementId, 0]));
  const original = await transaction.get(originalRef);
  if (!original.exists) {
    if (oldMaterial) throw new StockError('Original stock receipt is missing. Reconcile warehouse stock before changing this quantity or material.', 409);
    if (newMaterial) await postMovement({ type: 'receipt', material: newMaterial, procurementId }, actorId, transaction, next);
    return {};
  }
  const reversed = await transaction.get(collection.doc(hash(['reversal', originalRef.id])));
  if (reversed.exists) throw new StockError('This stock receipt was reversed. Reconcile it before editing the quantity or material.', 409);
  const originalData = original.data();
  if (!oldMaterial && !previous.receiptStockDeltas) throw new StockError('This receipt has a manual stock posting. Reconcile it before changing the item or quantity.', 409);
  if (!previous.receiptStockDeltas && originalData.details?.conversion &&
      (originalData.details.conversion.method !== 'factor' || originalData.details.conversion.millilitresPerKg !== standardConversion('gheeBulk').millilitresPerKg)) {
    throw new StockError('This receipt used a custom conversion. Reconcile stock before changing quantity or material.', 409);
  }
  const before = previous.receiptStockDeltas || Object.fromEntries(originalData.changes.map(change => [change.item, change.delta]));
  const after = newMaterial ? (await receipt(transaction, { procurementId, line: 0, material: newMaterial }, next)).deltas : {};
  const deltas = Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])]
    .map(item => [item, (after[item] || 0) - (before[item] || 0)]));
  const changes = await prepareChanges(transaction, deltas);
  if (changes.length) {
    const timestamp = FieldValue.serverTimestamp();
    writeChanges(transaction, changes, timestamp);
    transaction.create(collection.doc(hash(['procurementCorrection', procurementId, revision])), {
      type: 'adjustment', source: { procurementId, procurementCorrection: true },
      details: { reason: 'Procurement receipt correction', before, after }, changes, actorId, postedAt: timestamp,
    });
  }
  return { receiptStockDeltas: after };
}

async function prepareChanges(transaction, deltas, metadata = {}) {
  const entries = Object.entries(deltas).filter(([, delta]) => delta !== 0);
  if (!entries.length) return [];
  const collection = db.collection('stockBalances');
  const snapshots = await transaction.getAll(...entries.map(([item]) => collection.doc(item)));
  return entries.map(([item, delta], index) => {
    const snapshot = snapshots[index];
    const snapData = snapshot.exists ? snapshot.data() : null;
    const before = snapData ? snapData.quantity : 0;
    const after = before + delta;
    const isPipelineItem = Object.hasOwn(balances, item);
    const meta = metadata[item] || (snapData?.productId && snapData?.variantId
      ? { productId: snapData.productId, variantId: snapData.variantId }
      : null);
    const isPackagedItem = isPackagedVariantBalanceId(item) && meta?.productId && meta?.variantId;
    const unit = isPipelineItem ? balances[item] : 'units';
    const validUnit = !snapData || snapData.unit === undefined || snapData.unit === unit;
    if ((!isPipelineItem && !isPackagedItem) || !validUnit || !Number.isSafeInteger(delta) || !Number.isSafeInteger(after) || after < 0) {
      throw new StockError(`Insufficient stock or quantity out of range for ${item}.`, 409);
    }
    return {
      item,
      unit,
      delta,
      before,
      after,
      ...(meta ? { productId: meta.productId, variantId: meta.variantId } : {}),
    };
  });
}

function writeChanges(transaction, changes, timestamp) {
  const collection = db.collection('stockBalances');
  for (const { item, unit, after, productId, variantId } of changes) {
    transaction.set(collection.doc(item), {
      unit,
      quantity: after,
      updatedAt: timestamp,
      ...(productId && variantId ? { kind: 'packaged_variant', productId, variantId } : {}),
    });
  }
  writeWarehouseAvailability(transaction, changes, timestamp);
}

async function getBalances() {
  const snapshot = await db.collection('stockBalances').get();
  const quantities = new Map(snapshot.docs.map(doc => [doc.id, doc.data().quantity]));
  return Object.entries(balances).map(([item, unit]) => ({
    item, unit, quantity: quantities.get(item) ?? 0,
    ...(bulkDensity[item] && { gramsPerLitre: bulkDensity[item] }),
  }));
}

const pipelineItems = {
  ghee: new Set(['gheeBulk', 'ghee100', 'ghee250', 'ghee500']),
  'mustard-oil': new Set(['mustardSeed', 'mustardOilBulk', 'mustardOil1L', 'mustardOilCake']),
};

function parseIstDay(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new StockError(`${label} must be YYYY-MM-DD.`);
  }
  const midnight = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== value) {
    throw new StockError(`Invalid ${label.toLowerCase()}.`);
  }
  const start = new Date(`${value}T00:00:00+05:30`);
  const end = new Date(start.getTime() + 86_400_000);
  return { start, end };
}

function matchesMovementPipeline(data, pipeline) {
  if (['sale', 'saleReversal', 'reserve', 'reserveRelease'].includes(data.type)) return false;
  const changes = Array.isArray(data.changes) ? data.changes : [];
  if (data.type === 'receipt') return false;
  const allowed = pipelineItems[pipeline];
  return Boolean(allowed && changes.some(change => allowed.has(change.item)));
}

async function getMovements(after, productionDate, options = {}) {
  const collection = db.collection('stockMovements');
  const startDate = options.startDate ? String(options.startDate).trim() : undefined;
  const endDate = options.endDate ? String(options.endDate).trim() : undefined;
  const pipeline = options.pipeline ? String(options.pipeline).trim() : undefined;
  const rawLimit = options.limit !== undefined && options.limit !== '' ? Number(options.limit) : pageSize;

  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > pageSize) {
    throw new StockError(`Page size must be a whole number between 1 and ${pageSize}.`);
  }
  if (pipeline !== undefined && !['ghee', 'mustard-oil'].includes(pipeline)) {
    throw new StockError('Invalid stock pipeline filter.');
  }
  if (productionDate !== undefined && (startDate !== undefined || endDate !== undefined)) {
    throw new StockError('Use either production date or a posted date range, not both.');
  }

  let baseQuery = collection;
  if (productionDate !== undefined) {
    const { start, end } = parseIstDay(productionDate, 'Production date');
    baseQuery = collection
      .where('details.producedAt', '>=', start)
      .where('details.producedAt', '<', end)
      .orderBy('details.producedAt', 'desc');
  } else {
    if (startDate !== undefined) {
      baseQuery = baseQuery.where('postedAt', '>=', parseIstDay(startDate, 'Start date').start);
    }
    if (endDate !== undefined) {
      baseQuery = baseQuery.where('postedAt', '<', parseIstDay(endDate, 'End date').end);
    }
    if (startDate !== undefined && endDate !== undefined && startDate > endDate) {
      throw new StockError('Start date cannot be after end date.');
    }
    baseQuery = baseQuery.orderBy('postedAt', 'desc');
  }

  let cursorDoc = null;
  if (after !== undefined && after !== '') {
    cursorDoc = await collection.doc(identifier(after, 'history cursor')).get();
    if (!cursorDoc.exists) throw new StockError('History cursor not found.', 404);
  }

  const formatDoc = doc => {
    const { fingerprint, ...data } = doc.data();
    return { id: doc.id, ...data };
  };

  if (!pipeline) {
    const query = cursorDoc ? baseQuery.startAfter(cursorDoc) : baseQuery;
    const { docs } = await query.limit(rawLimit + 1).get();
    const movements = docs.slice(0, rawLimit).map(formatDoc);
    return { movements, nextCursor: docs.length > rawLimit ? movements.at(-1).id : null };
  }

  const matched = [];
  let scanCursor = cursorDoc;
  let exhausted = false;
  for (let batch = 0; batch < 10 && matched.length <= rawLimit && !exhausted; batch += 1) {
    const query = scanCursor ? baseQuery.startAfter(scanCursor) : baseQuery;
    const { docs } = await query.limit(pageSize).get();
    if (!docs.length) break;
    for (const doc of docs) {
      const data = doc.data();
      if (matchesMovementPipeline(data, pipeline)) {
        matched.push(formatDoc(doc));
        if (matched.length > rawLimit) break;
      }
    }
    if (docs.length < pageSize) {
      exhausted = true;
    } else {
      scanCursor = docs.at(-1);
    }
  }

  const movements = matched.slice(0, rawLimit);
  return { movements, nextCursor: matched.length > rawLimit ? movements.at(-1).id : null };
}

async function getOilCakeSales(options = {}) {
  const collection = db.collection('stockMovements');
  const startDate = options.startDate ? String(options.startDate).trim() : undefined;
  const endDate = options.endDate ? String(options.endDate).trim() : undefined;
  const after = options.after ? String(options.after).trim() : undefined;
  const exportAll = Boolean(options.exportAll);
  const rawLimit = options.limit !== undefined && options.limit !== '' ? Number(options.limit) : 10;

  if (!exportAll && (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > pageSize)) {
    throw new StockError(`Page size must be a whole number between 1 and ${pageSize}.`);
  }
  if (startDate !== undefined) parseIstDay(startDate, 'Start date');
  if (endDate !== undefined) parseIstDay(endDate, 'End date');
  if (startDate !== undefined && endDate !== undefined && startDate > endDate) {
    throw new StockError('Start date cannot be after end date.');
  }

  let query = collection;
  if (startDate !== undefined) {
    query = query.where('details.saleDate', '>=', startDate);
  }
  if (endDate !== undefined) {
    query = query.where('details.saleDate', '<=', endDate);
  }
  query = query.orderBy('details.saleDate', 'desc');

  if (after && !exportAll) {
    const cursorDoc = await collection.doc(identifier(after, 'history cursor')).get();
    if (!cursorDoc.exists) throw new StockError('History cursor not found.', 404);
    query = query.startAfter(cursorDoc);
  }

  const formatDoc = doc => {
    const { fingerprint, ...data } = doc.data();
    return { id: doc.id, ...data };
  };

  if (exportAll) {
    const { docs } = await query.get();
    return {
      sales: docs.map(formatDoc).filter(item => item.type === 'oilCakeSale'),
      nextCursor: null,
    };
  }

  const { docs } = await query.limit(rawLimit + 1).get();
  const sales = docs.slice(0, rawLimit).map(formatDoc).filter(item => item.type === 'oilCakeSale');
  return { sales, nextCursor: docs.length > rawLimit ? sales.at(-1)?.id ?? null : null };
}

module.exports = {
  automaticReceiptMaterial,
  StockError,
  balances,
  getBalances,
  getMovements,
  getOilCakeSales,
  postMovement,
  updateOilCakeSale,
  correctProcurementReceipt,
  prepareChanges,
  writeChanges,
};
