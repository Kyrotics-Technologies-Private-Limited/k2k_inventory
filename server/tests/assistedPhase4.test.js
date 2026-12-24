const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const zlib = require('node:zlib');
const axios = require('axios');

process.env.APP_ENV = 'testing';
process.env.FIREBASE_PROJECT_ID = 'univillage-testing-a640c';
const VALID_MAPPING = {
  ghee100: { productId: 'ghee', variantId: '100' },
  ghee250: { productId: 'ghee', variantId: '250' },
  ghee500: { productId: 'ghee', variantId: '500' },
  mustardOil1L: { productId: 'oil', variantId: '1L' },
  mustardOil2L: { productId: 'oil', variantId: '2L' },
  mustardOil3L: { productId: 'oil', variantId: '3L' },
};
process.env.WAREHOUSE_VARIANTS = JSON.stringify(VALID_MAPPING);

const records = new Map();
const invoiceObjects = new Map();
let autoSeq = 0;
const clone = (v) => structuredClone(v);
const putRecord = (path, data) => records.set(path, clone(data));
const getRecord = (path) => clone(records.get(path));

function makeRef(path) {
  return {
    path,
    id: path.split('/').at(-1),
    get: async () => ({
      ref: makeRef(path),
      id: path.split('/').at(-1),
      exists: records.has(path),
      data: () => getRecord(path),
    }),
    update: async (patch) => {
      putRecord(path, { ...(getRecord(path) || {}), ...patch });
    },
  };
}

function makeQuery(prefix, filters = []) {
  return {
    where: (field, op, value) => makeQuery(prefix, [...filters, { field, op, value }]),
    orderBy: () => makeQuery(prefix, filters),
    get: async () => {
      const docs = [];
      for (const [p, v] of records.entries()) {
        if (!p.startsWith(`${prefix}/`) || p.slice(prefix.length + 1).includes('/')) continue;
        const ok = filters.every((f) => f.op === '==' && v && v[f.field] === f.value);
        if (ok) {
          docs.push({ id: p.split('/').at(-1), ref: makeRef(p), exists: true, data: () => clone(v) });
        }
      }
      return { docs };
    },
  };
}

const db = {
  doc: (path) => makeRef(path),
  collection: (name) => ({
    doc: (id) => makeRef(`${name}/${id || `auto_${++autoSeq}`}`),
    where: (field, op, value) => makeQuery(name, [{ field, op, value }]),
    orderBy: () => makeQuery(name),
    add: async (data) => {
      const id = `addr_auto_${++autoSeq}`;
      putRecord(`${name}/${id}`, data);
      return { id, path: `${name}/${id}` };
    },
    get: () => makeQuery(name).get(),
  }),
  getAll: async (...refs) =>
    Promise.all(refs.filter((r) => r && typeof r.get === 'function').map((r) => r.get())),
  async runTransaction(fn) {
    const writes = [];
    const tx = {
      get: async (r) => r.get(),
      getAll: async (...refs) =>
    Promise.all(refs.filter((r) => r && typeof r.get === 'function').map((r) => r.get())),
      set: (r, d) => writes.push(() => putRecord(r.path, d)),
      update: (r, d) => writes.push(() => putRecord(r.path, { ...(getRecord(r.path) || {}), ...d })),
      create: (r, d) => writes.push(() => putRecord(r.path, d)),
    };
    const res = await fn(tx);
    for (const w of writes) w();
    return res;
  },
};

const mockAuth = {
  getUsers: async (list) => ({
    users: list
      .map((u) => {
        const rec = getRecord(`users/${u.uid}`);
        return rec ? { uid: u.uid, phoneNumber: '+919876543210', email: rec.email || 'cust@example.com' } : null;
      })
      .filter(Boolean),
    notFound: [],
  }),
  getUser: async (uid) => ({ uid, phoneNumber: '+919876543210', email: 'cust@example.com', disabled: false }),
};

const adminPath = require.resolve('firebase-admin');
require.cache[adminPath] = {
  id: adminPath,
  filename: adminPath,
  loaded: true,
  exports: {
    firestore: Object.assign(() => db, { FieldValue: { serverTimestamp: () => '2026-12-19T11:00:00.000Z' } }),
    auth: () => mockAuth,
  },
};
const firebasePath = require.resolve('../firebase/firebase-config');
require.cache[firebasePath] = {
  id: firebasePath,
  filename: firebasePath,
  loaded: true,
  exports: {
    db,
    auth: mockAuth,
    bucket: {
      name: 'k2k-testing-bucket',
      file: path => ({ exists: async () => [invoiceObjects.has(path)],
        save: async pdf => { invoiceObjects.set(path, pdf); },
        download: async () => [invoiceObjects.get(path)] }),
    },
    admin: {
      firestore: Object.assign(() => db, { FieldValue: { serverTimestamp: () => '2026-12-19T11:00:00.000Z' } }),
      auth: () => mockAuth,
    },
    FieldValue: { serverTimestamp: () => '2026-12-19T11:00:00.000Z' },
  },
};

const { createInventoryAssistedPackedStockService } = require('../services/assistedPackedStockService');
const { mappings } = require('../services/warehouseVariantMapping');
const { availableOrderNumber } = require('../services/orderNumber');
const {
  computePricingSourceFingerprint,
  createAssistedOrderService,
  deterministicIntentId,
} = require('../services/assistedOrderService');
const {
  getAllOrdersForAdmin,
  adminUpdateOrderStatus,
  adminGetOrderById,
  getOrGenerateInvoice,
} = require('../controllers/orderController');
const {
  prepareLineItems,
  computeInvoiceTotals,
  generateInvoicePdf,
} = require('../services/invoicePdf');

function extractPdfText(pdfBuffer) {
  const raw = pdfBuffer.toString('latin1');
  const chunks = [raw];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;
  while ((match = streamRegex.exec(raw)) !== null) {
    try {
      const inflated = zlib.inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1');
      chunks.push(inflated);
      const btBlocks = [...inflated.matchAll(/BT([\s\S]*?)ET/g)].map((b) =>
        [...b[1].matchAll(/<([0-9a-fA-F]+)>/g)]
          .map((h) => (h[1].length % 2 === 0 ? Buffer.from(h[1], 'hex').toString('latin1') : ''))
          .join('')
      );
      chunks.push(...btBlocks);
    } catch {
      // ignore non-flate stream
    }
  }
  return chunks.join('\n');
}

function mockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    rawBuffer: null,
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    end(buf) {
      this.rawBuffer = buf;
      return this;
    },
  };
}

beforeEach(() => {
  records.clear();
  invoiceObjects.clear();
  autoSeq = 0;
  putRecord('users/cust-uid-101', {
    name: 'Debarati Chatterjee',
    phone: '+919876543210',
    email: 'debarati@example.com',
  });
  putRecord('addresses/addr_700045', {
    userId: 'cust-uid-101',
    name: 'Debarati Chatterjee',
    phone: '+919876543210',
    address: '18 Lake Gardens Road',
    city: 'Kolkata',
    state: 'West Bengal',
    country: 'India',
    pincode: '700045',
  });
  putRecord('products/ghee', { name: 'A2 Gir Cow Ghee', isActive: true });
  putRecord('products/oil', { name: 'Wood Pressed Mustard Oil', isActive: true });
  for (const [path, warehouseStock] of mappings) {
    const weights = { '100': '100 mL', '250': '250 mL', '500': '500 mL', '1L': '1 L', '2L': '2 L', '3L': '3 L' };
    const prices = { '100': 150, '250': 250, '500': 480, '1L': 320, '2L': 620, '3L': 900 };
    const vId = path.split('/').at(-1);
    putRecord(path, {
      warehouseStock,
      weight: weights[vId],
      price: prices[vId],
      originalPrice: prices[vId],
      gstPercentage: 5,
      units_in_stock: 99,
      isActive: true,
    });
  }
  putRecord('combos/combo_1', {
    name: 'Ghee + Mustard Oil Combo',
    status: 'active',
    isActive: true,
    units_in_stock: 99,
    items: [
      { productId: 'ghee', variantId: '250', productName: 'A2 Gir Cow Ghee', variantName: '250 mL', quantity: 1 },
      { productId: 'oil', variantId: '1L', productName: 'Wood Pressed Mustard Oil', variantName: '1 L', quantity: 1 },
    ],
    pricing: { comboPrice: 520, originalTotalPrice: 570, gstPercentage: 5 },
  });
  putRecord('stockBalances/ghee100', { unit: 'bottles', quantity: 10 });
  putRecord('stockBalances/ghee250', { unit: 'bottles', quantity: 10 });
  putRecord('stockBalances/ghee500', { unit: 'bottles', quantity: 10 });
  putRecord('stockBalances/mustardOil1L', { unit: 'bottles', quantity: 10 });
});

test('Phase 4 Inventory: Assisted Order binds to customer UID, blocks unpaid/review fulfillment, deduplicates Online Orders fulfillment, and enforces Shadowfax-only carrier stages', async (t) => {
  const packedStockService = createInventoryAssistedPackedStockService();
  const sourceFingerprint = computePricingSourceFingerprint({
    userData: getRecord('users/cust-uid-101'),
    variantEntries: [{ path: 'products/ghee/variants/250', data: getRecord('products/ghee/variants/250') }],
    comboEntries: [{ comboId: 'combo_1', data: getRecord('combos/combo_1') }],
  });
  const assistedSvc = createAssistedOrderService({
    db,
    auth: mockAuth,
    assistedStockService: packedStockService,
    availableOrderNumber,
    serverTimestamp: () => '2026-12-19T11:00:00.000Z',
    quoteOrder: async ({ customerId }) => ({
      valid: true,
      customer: { id: customerId, name: 'Debarati Chatterjee', phone: '+919876543210', email: 'debarati@example.com' },
      addressId: 'addr_700045',
      address: {
        id: 'addr_700045',
        name: 'Debarati Chatterjee',
        phone: '+919876543210',
        address: '18 Lake Gardens Road',
        city: 'Kolkata',
        state: 'West Bengal',
        country: 'India',
        pincode: '700045',
      },
      serviceability: { pincode: '700045', serviceable: true, services: ['customer_delivery'] },
      items: [
        {
          itemType: 'product',
          productId: 'ghee',
          variantId: '250',
          productName: 'A2 Gir Cow Ghee',
          name: 'A2 Gir Cow Ghee',
          weight: '250 mL',
          quantity: 2,
          unit_price: 250,
          original_price: 250,
          gstPercentage: 5,
          effective_unit_price: 250,
          effective_line_value: 500,
          effective_taxable_line_value: 476.19,
          effective_tax_amount: 23.81,
          tax_snapshot_version: 2,
        },
        {
          itemType: 'combo',
          comboId: 'combo_1',
          comboName: 'Ghee + Mustard Oil Combo',
          name: 'Ghee + Mustard Oil Combo',
          quantity: 1,
          unit_price: 520,
          original_price: 570,
          gstPercentage: 5,
          componentsSnapshot: [
            { productId: 'ghee', variantId: '250', productName: 'A2 Gir Cow Ghee', variantName: '250 mL', quantity: 1, hsnCode: '04059020' },
            { productId: 'oil', variantId: '1L', productName: 'Wood Pressed Mustard Oil', variantName: '1 L', quantity: 1, hsnCode: '15149120' },
          ],
          effective_unit_price: 520,
          effective_line_value: 520,
          effective_taxable_line_value: 495.24,
          effective_tax_amount: 24.76,
          tax_snapshot_version: 2,
        },
      ],
      pricingSnapshot: {
        version: 1,
        currency: 'INR',
        kpDiscountPercentage: 0,
        subtotal: 1020,
        originalSubtotal: 1070,
        kpDiscountAmount: 50,
        shipping: 0,
        gstIncluded: true,
        totalTaxableAmount: 971.43,
        totalTaxAmount: 48.57,
        taxRegime: 'intra_state',
        cgstAmount: 24.29,
        sgstAmount: 24.28,
        igstAmount: 0,
        total: 1020,
        totalPaise: 102000,
        sourceFingerprint,
      },
    }),
    createPaymentLink: async ({ orderId }) => {
      const intentId = deterministicIntentId(orderId);
      const ord = getRecord(`orders/${orderId}`);
      putRecord(`orders/${orderId}`, {
        ...ord,
        paymentLink: {
          ...ord.paymentLink,
          providerLinkId: 'plink_p4test1',
          shortUrl: 'https://rzp.io/i/p4link1',
          state: 'created',
          generationStatus: 'created',
        },
      });
      const intent = getRecord(`paymentIntents/${intentId}`);
      putRecord(`paymentIntents/${intentId}`, {
        ...intent,
        providerLinkId: 'plink_p4test1',
        shortUrl: 'https://rzp.io/i/p4link1',
        linkState: 'created',
      });
      return {
        orderId,
        intentId,
        providerLinkId: 'plink_p4test1',
        referenceId: intentId,
        shortUrl: 'https://rzp.io/i/p4link1',
        expireBy: Math.floor(Date.now() / 1000) + 3600,
        state: 'created',
        generationStatus: 'created',
      };
    },
  });

  // 1. Create Assisted Order with Special Discount (₹120 fixed -> payable ₹900.00 / 90000 paise)
  const created = await assistedSvc.createAssistedOrder({
    adminUid: 'admin-p4',
    authorization: 'Bearer admin-token',
    body: {
      requestId: 'astreq_phase4_test_0001',
      customerId: 'cust-uid-101',
      addressId: 'addr_700045',
      items: [
        { itemType: 'product', productId: 'ghee', variantId: '250', quantity: 2 },
        { itemType: 'combo', comboId: 'combo_1', quantity: 1 },
      ],
      specialDiscount: {
        type: 'fixed',
        value: 120,
        reason: 'INTERNAL_PHONE_DISCOUNT_REASON',
      },
    },
  });

  const orderId = created.orderId;
  const storedBeforePay = getRecord(`orders/${orderId}`);
  assert.equal(storedBeforePay.userId, 'cust-uid-101');
  assert.match(storedBeforePay.orderNumber, /^UV\d+/);
  assert.equal(storedBeforePay.status, 'Awaiting Payment');
  assert.equal(storedBeforePay.stockDeductionStatus, 'reserved');
  assert.equal(storedBeforePay.total_amount, 900);
  assert.deepEqual(storedBeforePay.serviceability, {
    serviceable: true,
    pincode: '700045',
    services: ['customer_delivery'],
  });
  // Reservation holds 3 ghee250 (2 direct + 1 in combo) and 1 mustardOil1L out of available sellable quantity (10 -> 7, 10 -> 9)
  assert.equal(getRecord('stockBalances/ghee250').quantity, 7);
  assert.equal(getRecord('stockBalances/mustardOil1L').quantity, 9);
  assert.equal(storedBeforePay.stockReservation.status, 'reserved');
  assert.deepEqual(storedBeforePay.packedDemandSnapshot.physicalDemand, { ghee250: 3, mustardOil1L: 1 });

  // 2. Unpaid order MUST be blocked from Processing and Invoice generation
  const unpaidProcRes = mockRes();
  await adminUpdateOrderStatus(
    { params: { orderId }, body: { status: 'processing' }, user: { uid: 'admin-p4' }, headers: { authorization: 'Bearer tok' } },
    unpaidProcRes
  );
  assert.equal(unpaidProcRes.statusCode, 409);

  const unpaidInvRes = mockRes();
  await getOrGenerateInvoice({ params: { orderId } }, unpaidInvRes);
  assert.equal(unpaidInvRes.statusCode, 409);

  // 3. Payment Review order MUST also be blocked from Processing and Invoice generation
  const reviewOrderId = 'ord_p4_review';
  putRecord(`orders/${reviewOrderId}`, {
    ...storedBeforePay,
    orderNumber: 'UV202699999',
    status: 'Payment Review',
    payment_status: 'Paid',
    razorpay_payment_id: 'pay_rev_1',
    stockDeductionStatus: 'review',
  });
  const reviewProcRes = mockRes();
  await adminUpdateOrderStatus(
    { params: { orderId: reviewOrderId }, body: { status: 'processing' }, user: { uid: 'admin-p4' }, headers: { authorization: 'Bearer tok' } },
    reviewProcRes
  );
  assert.equal(reviewProcRes.statusCode, 409);

  const reviewInvRes = mockRes();
  await getOrGenerateInvoice({ params: { orderId: reviewOrderId } }, reviewInvRes);
  assert.equal(reviewInvRes.statusCode, 409);

  // 4. Verified Razorpay capture converts reservation to single deduction & transitions to Placed
  const deductRes = await assistedSvc.deductAssistedOrderOnVerifiedPayment({
    orderId,
    intentId: created.intentId,
    providerLinkId: 'plink_p4test1',
    captureVerified: true,
    payment: {
      id: 'pay_Rzp900',
      amount: 90000,
      currency: 'INR',
      method: 'upi',
      status: 'captured',
      captured: true,
    },
  });
  assert.equal(deductRes.ok, true);
  assert.equal(getRecord(`orders/${orderId}`).status, 'Placed');
  assert.equal(getRecord(`orders/${orderId}`).payment_status, 'Paid');
  assert.equal(getRecord(`orders/${orderId}`).stockDeductionStatus, 'deducted');
  assert.equal(getRecord(`orders/${orderId}`).stockReservation.status, 'converted');
  assert.equal(getRecord('stockBalances/ghee250').quantity, 7);
  assert.equal(getRecord('stockBalances/mustardOil1L').quantity, 9);

  // Idempotent duplicate webhook does not deduct stock again
  const replayDeduct = await assistedSvc.deductAssistedOrderOnVerifiedPayment({
    orderId,
    intentId: created.intentId,
    providerLinkId: 'plink_p4test1',
    captureVerified: true,
    payment: {
      id: 'pay_Rzp900',
      amount: 90000,
      currency: 'INR',
      method: 'upi',
      status: 'captured',
      captured: true,
    },
  });
  assert.equal(replayDeduct.ok, true);
  assert.equal(replayDeduct.replayed, true);
  assert.equal(getRecord('stockBalances/ghee250').quantity, 7);

  // 5. Verify getAllOrdersForAdmin returns the single order document (no duplicate order records!)
  const allAdminRes = mockRes();
  await getAllOrdersForAdmin({ user: { uid: 'admin-p4' } }, allAdminRes);
  assert.equal(allAdminRes.statusCode, 200);
  const matchingDocs = allAdminRes.body.filter((o) => o.id === orderId);
  assert.equal(matchingDocs.length, 1, 'Must never create duplicate order documents');
  assert.equal(matchingDocs[0].status, 'placed');
  assert.equal(matchingDocs[0].stockDeductionStatus, 'deducted');

  // 6. Admin transitions Placed -> Processing (bridges to Storefront Shadowfax forward booking)
  const origPost = axios.post;
  let storefrontBookingCalls = 0;
  axios.post = async (url, payload) => {
    assert.ok(url.endsWith(`/api/logistics/orders/${encodeURIComponent(orderId)}/process-shipment`));
    storefrontBookingCalls += 1;
    // Storefront commits AWB + Processing status on the shared Firestore document
    putRecord(`orders/${orderId}`, {
      ...getRecord(`orders/${orderId}`),
      status: 'Processing',
      carrier: 'Shadowfax',
      tracking_number: 'SF900700045',
      processingDate: '2026-12-19T11:30:00.000Z',
      estimated_delivery_date: '2026-12-23',
      estimated_delivery_source: 'shadowfax_booking',
      shipmentBooking: { state: 'booked', bookedAt: '2026-12-19T11:30:00.000Z' },
      logistics: {
        carrier: 'Shadowfax',
        awb_number: 'SF900700045',
        shadowfax_order_id: 'sfx_p4_1',
        status: 'new',
      },
    });
    return { data: { awb: 'SF900700045', existing: false, statusUpdated: 'processing' } };
  };
  t.after(() => {
    axios.post = origPost;
  });

  const procRes = mockRes();
  await adminUpdateOrderStatus(
    {
      params: { orderId },
      body: { status: 'processing', deliveryCity: 'Kolkata' },
      user: { uid: 'admin-p4' },
      headers: { authorization: 'Bearer admin-token' },
    },
    procRes
  );
  assert.equal(procRes.statusCode, 200);
  assert.equal(procRes.body.awb, 'SF900700045');
  assert.equal(procRes.body.invoiceStatus, 'issued');
  assert.equal(getRecord(`orders/${orderId}`).invoiceStoragePath, `invoices/issued/${orderId}.pdf`);
  const { buildGstr1Report } = require('../services/gstr1ReportService');
  const gstr1 = buildGstr1Report([{id:orderId,...getRecord(`orders/${orderId}`)}]);
  assert.equal(gstr1.summary.invoiceCount,1);
  assert.equal(gstr1.summary.invoiceValue,900);
  assert.equal(storefrontBookingCalls, 1);
  // Stock must NEVER be deducted again during Processing / Shadowfax booking!
  assert.equal(getRecord('stockBalances/ghee250').quantity, 7);
  assert.equal(getRecord('stockBalances/mustardOil1L').quantity, 9);

  // 7. Admin cannot manually set Shipped, Out for Delivery, or Delivered on Shadowfax-managed order
  for (const carrierStage of ['shipped', 'out for delivery', 'delivered']) {
    const stageRes = mockRes();
    await adminUpdateOrderStatus(
      { params: { orderId }, body: { status: carrierStage }, user: { uid: 'admin-p4' }, headers: {} },
      stageRes
    );
    assert.equal(stageRes.statusCode, 409, `Admin manual override to ${carrierStage} must be blocked`);
  }

  // 8. AdminOrderDetails fetch works cleanly with combo + product items
  const adminDetailRes = mockRes();
  await adminGetOrderById({ params: { orderId } }, adminDetailRes);
  assert.equal(adminDetailRes.statusCode, 200);
  assert.equal(adminDetailRes.body.items.length, 2);
  assert.equal(adminDetailRes.body.items[1].name, 'Ghee + Mustard Oil Combo');

  // 9. Invoice generation matches exact Razorpay captured amount (₹900.00), preserves combo as commercial item, and omits discount reason
  const processingOrder = getRecord(`orders/${orderId}`);
  const prepared = prepareLineItems(processingOrder);
  const totals = computeInvoiceTotals(processingOrder, prepared);
  assert.equal(prepared.lines.length, 2);
  assert.equal(totals.grandTotal, 900);
  assert.equal(totals.roundOff, 0);
  assert.equal(totals.legacyAdjustment, 0);

  const invRes = mockRes();
  await getOrGenerateInvoice({ params: { orderId } }, invRes);
  assert.equal(invRes.statusCode, 200);
  assert.deepEqual(invRes.rawBuffer, invoiceObjects.get(`invoices/issued/${orderId}.pdf`));
  assert.equal(invRes.rawBuffer.subarray(0, 5).toString('ascii'), '%PDF-');
  const pdfText = extractPdfText(invRes.rawBuffer);
  assert.equal(pdfText.includes('INTERNAL_PHONE_DISCOUNT_REASON'), false);
  assert.ok(pdfText.includes('Ghee + Mustard Oil Combo'));
  assert.equal(getRecord('stockBalances/ghee250').quantity, 7, 'Invoice generation must not alter stock');
});
