const { account, verifiedPhones, customerDirectory, indianPhone } = require('../services/customerIdentity');
const { createRequestDocumentReader } = require('../services/requestDocumentReader');
const { summarizeUserMembership } = require('./membershipController');
// server/controllers/adminController.js
const { auth, db, FieldValue } = require('../firebase/firebase-config');
const { documentId } = require('../services/warehouseVariantMapping');

const COMBO_FIELDS = new Set(['name', 'slug', 'description', 'shortDescription', 'images', 'pricing', 'items', 'status', 'categoryIds', 'isBestseller', 'isSample', 'origin', 'sku', 'warehouseName', 'rank', 'badges', 'healthBadges']);
const COMBO_PRICES = new Set(['comboPrice', 'kpMemberPrice', 'originalTotalPrice', 'savingsAmount', 'gstPercentage']);
function comboError(message, status = 400) { return Object.assign(new Error(message), { status }); }

async function validateCombo(input, creating = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !COMBO_FIELDS.has(k))) {
    throw comboError('Invalid or unsupported combo fields.');
  }
  for (const key of ['name', 'slug']) {
    if ((creating || Object.hasOwn(input, key)) && (typeof input[key] !== 'string' || !input[key].trim())) throw comboError('Combo name and slug are required.');
  }
  if (Object.hasOwn(input, 'status') && !['active', 'draft', 'hidden', 'disabled'].includes(input.status)) throw comboError('Invalid combo status.');
  if (creating || Object.hasOwn(input, 'pricing')) {
    const p = input.pricing;
    if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).some(k => !COMBO_PRICES.has(k))) throw comboError('Invalid combo pricing.');
    if (creating && !Object.hasOwn(p, 'comboPrice')) throw comboError('Combo price is required.');
    for (const [key, value] of Object.entries(p)) {
      if (key === 'kpMemberPrice' && value === null) continue;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (key === 'gstPercentage' && value > 100)) throw comboError('Prices and GST must be valid non-negative numbers.');
    }
  }
  if (creating || Object.hasOwn(input, 'items')) {
    if (!Array.isArray(input.items) || !input.items.length || input.items.length > 100) throw comboError('A combo must contain 1–100 valid components.');
    const paths = new Set();
    for (const item of input.items) {
      if (!item || !documentId(item.productId) || !documentId(item.variantId) || !Number.isSafeInteger(item.quantity) || item.quantity <= 0 ||
          (item.unitPriceSnapshot !== undefined && (typeof item.unitPriceSnapshot !== 'number' || !Number.isFinite(item.unitPriceSnapshot) || item.unitPriceSnapshot < 0))) throw comboError('Invalid combo component.');
      paths.add(`products/${item.productId}`);
      paths.add(`products/${item.productId}/variants/${item.variantId}`);
    }
    const docs = await db.getAll(...Array.from(paths, path => db.doc(path)));
    if (docs.some(doc => !doc.exists)) throw comboError('A combo component refers to a missing product or variant.');
  }
}

const USER_LIST_FIELDS = [
  'name', 'displayName', 'email', 'phone', 'phoneNumber',
  'createdAt', 'joinDate', 'status', 'location',
  'ordersCount', 'totalSpent', 'lastOrder', 'adminArchivedUnder',
  'isMember', 'isKpMember', 'membershipType', 'membershipStart', 'membershipEnd',
  'discountPercentage', 'uvm', 'membershipSource', 'membershipPaymentId', 'membershipRazorpayOrderId',
];

function serializeTimestamp(value) {
  if (!value) return '';
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value._seconds) return new Date(value._seconds * 1000).toISOString();
  return value instanceof Date ? value.toISOString() : String(value);
}

exports.getAllCombos = async (req, res) => {
  try {
    const snapshot = await db.collection('combos').get();
    return res.json(snapshot.docs.map(doc => {
      const data = doc.data();
      return {
        ...data,
        id: doc.id,
        createdAt: toISO(data.createdAt),
        updatedAt: toISO(data.updatedAt),
      };
    }));
  } catch (error) {
    console.error('Error fetching admin combos:', error.message);
    return res.status(500).json({ error: 'Could not load inventory combos.' });
  }
};

exports.createCombo = async (req, res) => {
  try {
    const input = req.body || {};
    await validateCombo(input, true);
    const pricing = input.pricing || {};
    const newComboRef = db.collection('combos').doc();
    const comboData = {
      title: input.name,
      name: input.name,
      slug: input.slug,
      description: input.description || '',
      shortDescription: input.shortDescription || '',
      images: input.images || { main: '', gallery: [] },
      comboPrice: Number(pricing.comboPrice) || 0,
      kpMemberPrice: pricing.kpMemberPrice ?? null,
      originalTotalPrice: Number(pricing.originalTotalPrice) || 0,
      pricing: {
        comboPrice: Number(pricing.comboPrice) || 0,
        kpMemberPrice: pricing.kpMemberPrice ?? null,
        originalTotalPrice: Number(pricing.originalTotalPrice) || 0,
        savingsAmount: Number(pricing.savingsAmount) || 0,
        gstPercentage: pricing.gstPercentage ?? 5,
      },
      items: Array.isArray(input.items) ? input.items : [],
      status: input.status || 'active',
      categoryIds: Array.isArray(input.categoryIds) ? input.categoryIds : ['combo-packs'],
      isBestseller: Boolean(input.isBestseller),
      isSample: Boolean(input.isSample),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (input.origin) comboData.origin = input.origin;
    if (input.sku) comboData.sku = input.sku;
    if (input.warehouseName) comboData.warehouseName = input.warehouseName;
    if (input.rank !== undefined && input.rank !== null) comboData.rank = input.rank;
    if (Array.isArray(input.badges) && input.badges.length > 0) comboData.badges = input.badges;
    if (Array.isArray(input.healthBadges) && input.healthBadges.length > 0) comboData.healthBadges = input.healthBadges;

    await newComboRef.set(comboData);
    return res.status(201).json({ id: newComboRef.id });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ error: error.message });
    console.error('Error creating combo:', error.message);
    return res.status(500).json({ error: 'Failed to create combo.' });
  }
};

exports.updateCombo = async (req, res) => {
  try {
    const { comboId } = req.params;
    const input = req.body || {};
    if (!documentId(comboId)) throw comboError('Invalid combo ID.');
    await validateCombo(input);
    const { pricing, ...editable } = input;
    const updates = {
      ...editable,
      ...Object.fromEntries(Object.entries(pricing || {}).map(([key, value]) => [`pricing.${key}`, value])),
      ...(input.name ? { title: input.name } : {}),
      ...(input.pricing?.comboPrice !== undefined ? { comboPrice: input.pricing.comboPrice } : {}),
      ...(input.pricing?.kpMemberPrice !== undefined ? { kpMemberPrice: input.pricing.kpMemberPrice } : {}),
      ...(input.pricing?.originalTotalPrice !== undefined ? { originalTotalPrice: input.pricing.originalTotalPrice } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    };
    await db.collection('combos').doc(comboId).update(updates);
    return res.json({ id: comboId, updated: true });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ error: error.message });
    console.error('Error updating combo:', error.message);
    return res.status(500).json({ error: 'Failed to update combo.' });
  }
};

exports.deleteCombo = async (req, res) => {
  try {
    await db.collection('combos').doc(req.params.comboId).delete();
    return res.status(204).end();
  } catch (error) {
    console.error('Error deleting combo:', error.message);
    return res.status(500).json({ error: 'Failed to delete combo.' });
  }
};

exports.getComboStockHistory = async (req, res) => {
  try {
    const { comboId } = req.params;
    const snapshot = await db
      .collection('combos')
      .doc(comboId)
      .collection('stockHistory')
      .orderBy('timestamp', 'desc')
      .get();
    return res.json(
      snapshot.docs.map(docSnap => {
        const d = docSnap.data();
        return {
          id: docSnap.id,
          changeType: d.changeType || 'manual_adjustment',
          previousStock: d.previousStock ?? 0,
          changeQuantity: d.changeQuantity ?? 0,
          newStock: d.newStock ?? 0,
          referenceId: d.referenceId || '',
          timestamp: d.timestamp ? serializeTimestamp(d.timestamp) : new Date().toISOString(),
        };
      }),
    );
  } catch (error) {
    console.error('Error fetching combo stock history:', error.message);
    return res.status(500).json({ error: 'Failed to load combo stock history.' });
  }
};

// Fetch all users from Firestore 'users' collection
function storedPhoneFallback(data) {
  const raw = data?.phone ?? data?.phoneNumber;
  if (raw === undefined || raw === null) return null;
  const normalized = indianPhone(raw);
  if (normalized) return normalized;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\+?[0-9\s()-]{7,20}$/.test(trimmed)) return trimmed;
  }
  return null;
}

exports.getAllUsers = async (req, res) => {
  try {
    const view = req.query?.view;
    const usersRef = db.collection('users');
    const usersSnapshot = await (typeof usersRef.select === 'function' ? usersRef.select(...USER_LIST_FIELDS) : usersRef).get();
    const docs = view === 'members'
      ? usersSnapshot.docs.filter(doc => {
          const d = doc.data();
          return (d.isMember ?? d.isKpMember) || d.membershipType || d.membershipEnd || d.uvm;
        })
      : usersSnapshot.docs;
    const phones = await verifiedPhones(auth, docs.map(doc => doc.id));
    const storedPhones = new Map();
    const users = docs.map(doc => {
      const data = doc.data();
      storedPhones.set(doc.id, data.phone);
      // Convert Firestore Timestamp to ISO string if present
      let joinDate = data.createdAt || data.joinDate || null;
      if (joinDate && typeof joinDate.toDate === 'function') {
        joinDate = joinDate.toDate().toISOString();
      } else if (typeof joinDate === 'string') {
        // already a string, do nothing
      } else if (joinDate instanceof Date) {
        joinDate = joinDate.toISOString();
      } else {
        joinDate = null;
      }
      const identity = account(data, phones.get(doc.id));
      return {
        ...data,
        id: doc.id,
        uid: doc.id,
        ...identity,
        contactPhone: identity.phone || storedPhoneFallback(data),
        membershipEndISO: toISO(data.membershipEnd),
        joinDate, // always a string or null
      };
    });
    res.json(view === 'customers' ? customerDirectory(users, storedPhones) : users);
  } catch (error) {
    console.error('Error fetching users from Firestore:', error);
    res.status(500).json({ error: 'Failed to fetch users', details: error.message });
  }
};

// Get customer details with order history

// Helper to convert Firestore Timestamp to ISO string
function toISO(ts) {
  if (!ts) return null;
  if (typeof ts.toDate === 'function') return ts.toDate().toISOString();
  if (ts._seconds) return new Date(ts._seconds * 1000).toISOString();
  if (ts instanceof Date) return ts.toISOString();
  if (typeof ts === 'string') return ts;
  return null;
}
// Get customer details with order history
exports.getCustomerWithOrders = async (req, res) => {
  const { customerId } = req.params;
  try {
    // Fetch customer data, phone verification, and orders concurrently
    const [userDoc, phones, ...snapshots] = await Promise.all([
      db.collection('users').doc(customerId).get(),
      verifiedPhones(auth, [customerId]),
      ...['userId', 'user_id'].map(field => db.collection('orders').where(field, '==', customerId).get()),
    ]);
    const userRaw = userDoc.data();
    const userData = { ...userRaw, ...account(userRaw, phones.get(customerId)) };
    let joinDate = toISO(userData.createdAt || userData.joinDate);
    const membership = userDoc.exists ? summarizeUserMembership(customerId, userRaw, Boolean(req.user?.isAdmin)) : null;

    // Include mixed legacy and current history, deduplicated by document ID.
    const documents = new Map();
    for (const snapshot of snapshots) {
      for (const doc of snapshot.docs) {
        const data = doc.data();
        if ((data.userId || data.user_id) === customerId) documents.set(doc.id, doc);
      }
    }

    const productReader = createRequestDocumentReader(db.collection('products'), ['name', 'images', 'image', 'imageUrl']);
    const missingProductIds = [];
    for (const doc of documents.values()) {
      const items = doc.data().items;
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const productId = item.productId || item.product_id;
        if (productId && (!(item.image || item.imageUrl) || !(item.name || item.productName))) {
          missingProductIds.push(productId);
        }
      }
    }
    await productReader.prime(missingProductIds);
    const orders = await Promise.all(
      [...documents.values()].map(async (doc) => {
        const orderData = doc.data();
        const createdAt = toISO(orderData.createdAt || orderData.created_at);
        const updatedAt = toISO(orderData.updatedAt || orderData.updated_at);
        const placedDate = toISO(orderData.placedDate || orderData.createdAt);
        const processingDate = toISO(orderData.processingDate);
        const shippedDate = toISO(orderData.shippedDate);
        const deliveredDate = toISO(orderData.deliveredDate);
        const cancelledDate = toISO(orderData.cancelledDate);
        const returnedDate = toISO(orderData.returnedDate);

        // Robustly determine total
        let total = undefined;
        if (typeof orderData.total_amount === 'number' && !isNaN(orderData.total_amount)) {
          total = orderData.total_amount;
        } else if (typeof orderData.grandTotal === 'number' && !isNaN(orderData.grandTotal)) {
          total = orderData.grandTotal;
        } else if (typeof orderData.total === 'number' && !isNaN(orderData.total)) {
          total = orderData.total;
        } else if (typeof orderData.amount === 'number' && !isNaN(orderData.amount)) {
          total = orderData.amount;
        } else if (typeof orderData.totalAmount === 'number' && !isNaN(orderData.totalAmount)) {
          total = orderData.totalAmount;
        } else if (Array.isArray(orderData.items)) {
          const sum = orderData.items.reduce((acc, item) => {
            if (typeof item.total === 'number' && !isNaN(item.total)) return acc + item.total;
            if (typeof item.price === 'number' && typeof item.quantity === 'number')
              return acc + item.price * item.quantity;
            if (typeof item.unit_price === 'number' && typeof item.quantity === 'number')
              return acc + item.unit_price * item.quantity;
            return acc;
          }, 0);
          if (sum > 0) total = sum;
        }

        // Enrich items with real product images from products catalog
        let items = Array.isArray(orderData.items) ? orderData.items : [];
        items = await Promise.all(
          items.map(async (item) => {
            const productId = item.productId || item.product_id;
            let image = item.image || item.imageUrl;
            let name = item.name || item.productName;
            let variantName = item.variant_name || item.variantName || item.weight;

            if (productId && (!image || !name)) {
              try {
                const productDoc = await productReader.get(productId);
                if (productDoc.exists) {
                  const pData = productDoc.data();
                  if (!name) name = pData.name;
                  if (!image) {
                    image =
                      pData.images?.main ||
                      (Array.isArray(pData.images?.gallery) && pData.images.gallery[0]) ||
                      (Array.isArray(pData.images) && pData.images[0]) ||
                      pData.image ||
                      pData.imageUrl;
                  }
                }
              } catch (pErr) {
                // ignore
              }
            }

            return {
              ...item,
              productId,
              product_id: productId,
              name: name || 'Product Item',
              image: image || null,
              variant_name: variantName,
            };
          })
        );

        return {
          id: doc.id,
          ...orderData,
          items,
          createdAt,
          created_at: createdAt,
          updatedAt,
          updated_at: updatedAt,
          placedDate,
          processingDate,
          shippedDate,
          deliveredDate,
          cancelledDate,
          returnedDate,
          total: total ?? orderData.total_amount ?? 0,
          total_amount: total ?? orderData.total_amount ?? 0,
          status: (orderData.status || 'placed').toLowerCase(),
        };
      })
    );

    // Sort newest orders first
    orders.sort((a, b) => {
      const dateA = new Date(a.createdAt || 0).getTime();
      const dateB = new Date(b.createdAt || 0).getTime();
      return dateB - dateA;
    });

    res.json({
      customer: { ...userData, id: customerId, uid: customerId, joinDate },
      membership,
      orders,
    });
  } catch (error) {
    console.error('Error fetching customer details:', error);
    res.status(500).json({ error: 'Failed to fetch customer details', details: error.message });
  }
};

function cleanAddressText(value, label, { required = true, min = 1, max = 160 } = {}) {
  if (value !== undefined && value !== null && typeof value !== 'string') {
    throw Object.assign(new Error(`Invalid delivery ${label}.`), { status: 400 });
  }
  const clean = typeof value === 'string' ? value.trim() : '';
  if (required && !clean) {
    throw Object.assign(new Error(`Delivery ${label} is required.`), { status: 400 });
  }
  if (clean && (clean.length < min || clean.length > max || /[\x00-\x1f\x7f]/.test(clean))) {
    throw Object.assign(new Error(`Enter a valid delivery ${label}.`), { status: 400 });
  }
  return clean;
}

exports.getCustomerAddresses = async (req, res) => {
  const { customerId } = req.params;
  if (!documentId(customerId)) {
    return res.status(400).json({ error: 'Invalid customer ID.' });
  }
  try {
    const [userDoc, phones, authUser, addrSnap] = await Promise.all([
      db.collection('users').doc(customerId).get(),
      verifiedPhones(auth, [customerId]),
      typeof auth.getUser === 'function' ? auth.getUser(customerId).catch(() => null) : Promise.resolve(null),
      db.collection('addresses').where('userId', '==', customerId).get(),
    ]);
    if (!userDoc.exists) {
      return res.status(404).json({ error: 'Customer profile not found.' });
    }
    const raw = userDoc.data() || {};
    const identity = account(raw, phones.get(customerId));
    const membership = summarizeUserMembership(customerId, raw, true);
    const addresses = (addrSnap.docs || []).map(doc => ({ id: doc.id, ...doc.data() }));
    return res.status(200).json({
      customer: {
        id: customerId,
        uid: customerId,
        name: identity.name,
        phone: identity.phone,
        email: authUser?.email || raw.email || null,
        profileStatus: identity.profileStatus,
        disabled: Boolean(authUser?.disabled || raw.disabled || raw.status === 'disabled' || raw.adminArchivedUnder),
        membership,
      },
      addresses,
    });
  } catch (error) {
    console.error('Error fetching customer addresses:', error);
    return res.status(500).json({ error: 'Failed to load customer addresses.' });
  }
};

exports.createCustomerAddress = async (req, res) => {
  const { customerId } = req.params;
  if (!documentId(customerId)) {
    return res.status(400).json({ error: 'Invalid customer ID.' });
  }
  try {
    const [userDoc, authUser] = await Promise.all([
      db.collection('users').doc(customerId).get(),
      typeof auth.getUser === 'function' ? auth.getUser(customerId).catch(() => null) : Promise.resolve(null),
    ]);
    if (!userDoc.exists) {
      return res.status(404).json({ error: 'Customer profile not found.' });
    }
    const rawUser = userDoc.data() || {};
    if (authUser?.disabled || rawUser.disabled || rawUser.status === 'disabled' || rawUser.adminArchivedUnder) {
      return res.status(409).json({ error: 'Customer account is disabled or archived.' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const name = cleanAddressText(body.name, 'recipient name', { max: 120 });
    const phone = indianPhone(body.phone ?? body.phoneNumber);
    if (!phone) {
      return res.status(400).json({ error: 'Enter a valid 10-digit Indian phone number for delivery.' });
    }
    const appartment = cleanAddressText(body.appartment ?? body.apartment ?? '', 'house/apartment details', {
      required: false,
      max: 120,
    });
    const addressLine = cleanAddressText(body.address ?? body.street, 'street address', { min: 3, max: 300 });
    const landmark = cleanAddressText(body.landmark ?? '', 'landmark', {
      required: false,
      max: 160,
    });
    const city = cleanAddressText(body.city, 'city', { min: 2, max: 100 });
    const state = cleanAddressText(body.state, 'state', { min: 2, max: 100 });
    const country = cleanAddressText(body.country || 'India', 'country', { min: 2, max: 100 });
    const rawPin = body.pincode ?? body.postal_code ?? body.postalCode;
    const pincode = typeof rawPin === 'string' || typeof rawPin === 'number' ? String(rawPin).trim() : '';
    if (!/^[1-9]\d{5}$/.test(pincode)) {
      return res.status(400).json({ error: 'Enter a valid 6-digit Indian PIN code.' });
    }

    const addressData = {
      userId: customerId,
      name,
      phone,
      appartment,
      address: addressLine,
      street: addressLine,
      landmark,
      city,
      state,
      country,
      pincode,
      postal_code: pincode,
      isDefault: false,
      createdAt: FieldValue.serverTimestamp(),
      createdByAdminId: req.user?.uid || null,
    };

    const ref = await db.collection('addresses').add(addressData);
    return res.status(201).json({
      id: ref.id,
      ...addressData,
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    if (error.status === 400) {
      return res.status(400).json({ error: error.message });
    }
    console.error('Error creating customer address:', error);
    return res.status(500).json({ error: 'Failed to save customer delivery address.' });
  }
};
