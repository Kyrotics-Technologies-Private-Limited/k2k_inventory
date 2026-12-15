const { createHash } = require('node:crypto');
const { admin, db, FieldValue } = require('../firebase/firebase-config');
const { writeWarehouseAvailability } = require('./warehouseVariantMapping');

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
// Department of Consumer Affairs reference weights per litre, in grams.
const bulkDensity = { gheeBulk: 900, mustardOilBulk: 910 };

function standardConversion(item) {
  return { method: 'factor', millilitresPerKg: 1_000_000 / bulkDensity[item] };
}

function isGheeLine(item) {
  return item?.unit === 'kg' && /\bghee\s*$/i.test(item.product ?? '');
}

function automaticReceiptMaterial(item) {
  if (isGheeLine(item)) return 'ghee';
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
  const date = new Date(input.producedAt);
  if (typeof input.producedAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(input.producedAt) ||
      !Number.isFinite(date.getTime())) {
    throw new StockError('Provide an ISO production date and time with a time zone.');
  }
  const converted = conversion(oilGrams, input.conversion ?? standardConversion('mustardOilBulk'), oilGrams === 0 ? 0 : 1);
  if (oilGrams === 0 && converted.millilitres !== 0) {
    throw new StockError('Zero oil yield must convert to zero mL.');
  }
  return {
    ...(input.lotId ? { source: { lotId: input.lotId } } : {}),
    details: {
      producedAt: admin.firestore.Timestamp.fromDate(date),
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

async function movement(transaction, input, collection, newProcurement) {
  switch (input.type) {
    case 'receipt':
      return receipt(transaction, input, newProcurement);
    case 'production':
      return production(input);
    case 'packing':
      return packing(input);
    case 'adjustment':
      if (!Object.hasOwn(balances, input.item) || !Number.isSafeInteger(input.delta) || input.delta === 0) {
        throw new StockError('Provide a stock item and a nonzero whole quantity change.');
      }
      return { details: { reason: reason(input.reason) }, deltas: { [input.item]: input.delta } };
    case 'reversal': {
      const original = await transaction.get(collection.doc(input.movementId));
      if (!original.exists) throw new StockError('Movement not found.', 404);
      const data = original.data();
      if (['reversal', 'sale', 'saleReversal', 'opening'].includes(data.type)) {
        throw new StockError('Use the order workflow for sales and a stock adjustment for opening-count corrections.');
      }
      return {
        source: { movementId: original.id },
        details: { reason: reason(input.reason) },
        deltas: Object.fromEntries(data.changes.map(({ item, delta }) => [item, -delta])),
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

    const { source = null, details, deltas } = await movement(transaction, input, collection, newProcurement);
    const changes = await prepareChanges(transaction, deltas);
    const timestamp = FieldValue.serverTimestamp();
    writeChanges(transaction, changes, timestamp);
    transaction.create(movementRef, {
      type: input.type, source, details, changes, actorId, postedAt: timestamp, fingerprint,
    });
    return { id: movementRef.id, replayed: false, changes };
  };
  return transaction ? post(transaction) : db.runTransaction(post);
}

async function prepareChanges(transaction, deltas) {
  const entries = Object.entries(deltas).filter(([, delta]) => delta !== 0);
  if (!entries.length) return [];
  const collection = db.collection('stockBalances');
  const snapshots = await transaction.getAll(...entries.map(([item]) => collection.doc(item)));
  return entries.map(([item, delta], index) => {
    const before = snapshots[index].exists ? snapshots[index].data().quantity : 0;
    const after = before + delta;
    if (!Object.hasOwn(balances, item) || !Number.isSafeInteger(delta) || !Number.isSafeInteger(after) || after < 0) {
      throw new StockError(`Insufficient stock or quantity out of range for ${item}.`, 409);
    }
    return { item, unit: balances[item], delta, before, after };
  });
}

function writeChanges(transaction, changes, timestamp) {
  const collection = db.collection('stockBalances');
  for (const { item, unit, after } of changes) {
    transaction.set(collection.doc(item), { unit, quantity: after, updatedAt: timestamp });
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

async function getMovements(after, productionDate) {
  const collection = db.collection('stockMovements');
  let query = collection.orderBy('postedAt', 'desc');
  if (productionDate !== undefined) {
    if (typeof productionDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(productionDate)) {
      throw new StockError('Production date must be YYYY-MM-DD.');
    }
    const midnight = new Date(`${productionDate}T00:00:00Z`);
    if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== productionDate) {
      throw new StockError('Invalid production date.');
    }
    const start = new Date(`${productionDate}T00:00:00+05:30`);
    const end = new Date(start.getTime() + 86_400_000);
    query = collection
      .where('details.producedAt', '>=', start)
      .where('details.producedAt', '<', end)
      .orderBy('details.producedAt', 'desc');
  }
  if (after !== undefined) {
    const cursor = await collection.doc(identifier(after, 'history cursor')).get();
    if (!cursor.exists) throw new StockError('History cursor not found.', 404);
    query = query.startAfter(cursor);
  }
  const { docs } = await query.limit(pageSize + 1).get();
  const movements = docs.slice(0, pageSize).map(doc => {
    const { fingerprint, ...data } = doc.data();
    return { id: doc.id, ...data };
  });
  return { movements, nextCursor: docs.length > pageSize ? movements.at(-1).id : null };
}

module.exports = { automaticReceiptMaterial, StockError, balances, getBalances, getMovements, postMovement, prepareChanges, writeChanges };
