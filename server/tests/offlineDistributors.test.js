const { beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');

process.env.APP_ENV = 'testing';
process.env.FIREBASE_PROJECT_ID = 'univillage-testing-a640c';

const { db, bucket } = require('../firebase/firebase-config');

const records = new Map();
let sequence = 0;
let tail = Promise.resolve();

function ref(path) {
  return {
    path,
    id: path.split('/').at(-1),
    get: async () => read(ref(path)),
    update: async data => {
      assert.ok(records.has(path), `${path} must exist`);
      records.set(path, { ...records.get(path), ...data });
    },
  };
}

function read(reference) {
  return { ref: reference, id: reference.id, exists: records.has(reference.path), data: () => records.get(reference.path) };
}

db.doc = ref;
db.getAll = async (...refs) => refs.map(read);
db.collection = name => {
  const queryDocs = () =>
    [...records.keys()]
      .filter(path => path.startsWith(`${name}/`) && !path.slice(name.length + 1).includes('/'))
      .map(path => ({ id: path.split('/').at(-1), data: () => records.get(path) }));

  return {
    doc: (id = `generated-${++sequence}`) => ref(`${name}/${id}`),
    orderBy: () => ({
      get: async () => ({ docs: queryDocs() }),
    }),
    where: (field, _op, value) => ({
      get: async () => ({
        docs: queryDocs().filter(d => d.data()?.[field] === value),
      }),
    }),
    get: async () => ({ docs: queryDocs() }),
  };
};

function materializeTimestamps(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(materializeTimestamps);
  if (value.constructor?.name === 'ServerTimestampTransform' || String(value._methodName || '').includes('serverTimestamp')) {
    return new Date();
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = materializeTimestamps(v);
  }
  return out;
}

db.runTransaction = callback => {
  const result = tail.then(async () => {
    const writes = new Map();
    const response = await callback({
      get: async reference => read(reference),
      getAll: db.getAll,
      set: (reference, data) => writes.set(reference.path, materializeTimestamps(data)),
      update: (reference, data) => {
        assert.ok(records.has(reference.path), `${reference.path} must exist`);
        writes.set(reference.path, { ...records.get(reference.path), ...materializeTimestamps(data) });
      },
      create: (reference, data) => {
        assert.ok(!records.has(reference.path), `${reference.path} must be unique`);
        writes.set(reference.path, materializeTimestamps(data));
      },
    });
    for (const [path, data] of writes) records.set(path, data);
    return response;
  });
  tail = result.catch(() => {});
  return result;
};

const { distributorFields, setDistributorStatus } = require('../routes/distributorRoutes');
const {
  adminCreateOfflineOrder,
  adminRecordOfflineOrderPayment,
  adminUpdateOrderStatus,
  getAllOrdersForAdmin,
  adminGetOrderById,
  getOrGenerateInvoice,
} = require('../controllers/orderController');
const { deductOrderStock } = require('../services/checkoutStockService');
const { recordedRevenueLines, generateInvoicePdf } = require('../services/invoicePdf');

function makeRes() {
  return {
    statusCode: 200,
    payload: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.payload = data;
      return this;
    },
  };
}

const distributorId = 'dist0000000000000001';

beforeEach(t => {
  mockInvoiceBucket(t);
  records.clear();
  sequence = 0;
  records.set(`distributors/${distributorId}`, {
    category: 'Business',
    name: 'Bengal Wholesale Agro LLP',
    proprietorName: 'Arun Roy',
    businessType: 'LLP',
    contactName: 'Arun Roy',
    phone: '+91 9876543210',
    email: 'orders@bengalwholesale.in',
    addressLine: 'Plot 12, Salt Lake',
    village: 'Kolkata',
    district: 'North 24 Parganas',
    state: 'West Bengal',
    pincode: '700091',
    address: 'Plot 12, Salt Lake, Kolkata, North 24 Parganas, West Bengal - 700091',
    pan: 'ABCDE1234F',
    aadharNumber: '123456789012',
    gstRegistered: 'Yes',
    gstin: '19ABCDE1234F1Z5',
    disabled: false,
  });
  records.set('products/prod-honey', {
    name: 'Raw Sundarban Honey',
    category: 'Honey',
    categoryIds: ['cat-honey'],
  });
  records.set('products/prod-honey/variants/var-500g', {
    weight: '500g',
    price: 220,
    originalPrice: 260,
    gstPercentage: 5,
    inStock: true,
    stockStatus: 'in_stock',
  });
  records.set('stockBalances/variant__prod-honey__var-500g', {
    kind: 'packaged_variant',
    productId: 'prod-honey',
    variantId: 'var-500g',
    unit: 'units',
    quantity: 50,
  });
});

function mockInvoiceBucket(t, failFirst = false) {
  const objects = new Map();
  let saves = 0;
  t.mock.method(bucket, 'file', path => ({
    exists: async () => [objects.has(path)],
    save: async (bytes, options) => {
      saves++;
      if (failFirst && saves === 1) throw new Error('Simulated invoice upload failure');
      assert.equal(options.preconditionOpts.ifGenerationMatch, 0);
      assert.equal(bytes.subarray(0,4).toString(), '%PDF');
      objects.set(path, bytes);
    },
    download: async () => [objects.get(path)],
  }));
  return { objects, get saves() { return saves; } };
}

function distributorOrderRequest(status = 'Placed') {
  return { user: { uid: 'admin-1' }, body: {
    requestId: '99999999-9999-9999-9999-999999999999', distributorId,
    items: [{ productId: 'prod-honey', variantId: 'var-500g', quantity: 2, unit_price: 210 }],
    payment_status: 'Pending', initialStatus: status,
  }};
}

test('distributor order created Placed issues private invoice using the existing OF series and GSTR-1 data', async t => {
  const storage = mockInvoiceBucket(t);
  const req = distributorOrderRequest();
  const res = makeRes();
  await adminCreateOfflineOrder(req, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.payload.invoiceStatus, 'issued');
  const id = res.payload.orderId;
  const order = records.get('orders/' + id);
  assert.match(order.invoiceNumber, /^UV\/OF\/\d{4}\/\d{5}$/);
  assert.equal(res.payload.invoiceNumber, order.invoiceNumber);
  assert.equal(order.invoiceStatus, 'issued');
  assert.equal(order.status, 'Placed');
  assert.ok(order.invoiceDate instanceof Date);
  assert.equal(order.invoiceStoragePath, 'invoices/issued/' + id + '.pdf');
  assert.equal(order.invoiceUrl, undefined);
  assert.equal(order.total_amount, 420);
  assert.equal(storage.saves, 1);
  const report = require('../services/gstr1ReportService').buildGstr1Report([{...order,id}], '2020-01-01', '2099-12-31');
  assert.equal(report.rows.length,1);
  assert.equal(report.rows[0].invoiceNo, order.invoiceNumber);
  assert.equal(report.rows[0].invoiceValue,420);
  assert.equal(report.rows[0].buyerGstin,'19ABCDE1234F1Z5');
  const retry = makeRes();
  await adminCreateOfflineOrder(req, retry);
  assert.equal(retry.payload.invoiceStatus, 'issued');
  assert.equal(retry.payload.invoiceNumber, order.invoiceNumber);
  assert.equal(storage.saves,1);
  assert.equal(records.get('stockBalances/variant__prod-honey__var-500g').quantity,48);
});

test('failed invoice upload is retryable without re-creating distributor order, changing invoice number or deducting stock twice', async t => {
  const storage = mockInvoiceBucket(t,true);
  const req = distributorOrderRequest();
  const first = makeRes();
  await adminCreateOfflineOrder(req, first);
  assert.equal(first.statusCode,201);
  assert.equal(first.payload.invoiceStatus,'pending');
  const id = first.payload.orderId;
  const reserved = records.get('orders/' + id).invoiceNumber;
  assert.ok(reserved);
  assert.equal(records.get('orders/' + id).invoiceStoragePath,undefined);
  const retry = makeRes();
  await adminCreateOfflineOrder({...req,body:{...req.body,initialStatus:'Placed'}},retry);
  assert.equal(retry.payload.invoiceStatus,'issued');
  assert.equal(retry.payload.invoiceNumber,reserved);
  assert.equal(storage.saves,2);
  assert.equal(records.get('stockBalances/variant__prod-honey__var-500g').quantity,48);
});

test('Placed distributor order issues immediately; legacy status updates and download reuse the same PDF', async t => {
  const storage = mockInvoiceBucket(t);
  const req = distributorOrderRequest('Placed');
  const first = makeRes();
  await adminCreateOfflineOrder(req,first);
  assert.equal(first.payload.invoiceStatus,'issued');
  const id = first.payload.orderId;
  const retry = makeRes();
  await adminCreateOfflineOrder({...req,body:{...req.body,initialStatus:'Delivered'}},retry);
  assert.equal(retry.payload.invoiceStatus,'issued');
  assert.equal(storage.saves,1);
  const delivered = makeRes();
  await adminUpdateOrderStatus({params:{orderId:id},body:{status:'delivered'},user:req.user},delivered);
  assert.equal(delivered.statusCode,200);
  assert.equal(delivered.payload.invoiceStatus,undefined);
  const invoice = records.get('orders/' + id);
  assert.equal(storage.saves,1);
  const headers = {};
  const download = {...makeRes(), setHeader: (name,value) => {headers[name]=value;}, end(pdf) {this.payload=pdf;}};
  await getOrGenerateInvoice({params:{orderId:id}},download);
  assert.equal(download.statusCode,200);
  assert.equal(headers['Content-Type'],'application/pdf');
  assert.deepEqual(download.payload,storage.objects.get(invoice.invoiceStoragePath));
  assert.equal(storage.saves,1);
});
test('distributorFields validates unified distributor fields with optional PAN/Aadhaar and GST fields, and setDistributorStatus toggles status', async () => {
  const withGst = distributorFields({
    name: 'Eastern Agro Trade',
    phone: '+91 9876543210',
    village: 'Howrah',
    district: 'Howrah',
    state: 'West Bengal',
    pincode: '711101',
    pan: 'abcde1234f',
    aadharNumber: '123456789012',
    gstRegistered: 'Yes',
    gstin: '19abcde1234f1z5',
  });
  assert.equal(withGst.pan, 'ABCDE1234F');
  assert.equal(withGst.gstRegistered, 'Yes');
  assert.equal(withGst.gstin, '19ABCDE1234F1Z5');
  assert.equal(withGst.role, 'Distributor');

  const withoutPanAadhaar = distributorFields({
    name: 'Ramesh Das',
    role: 'Retailer',
    phone: '+91 9876543210',
    village: 'Hooghly',
    district: 'Hooghly',
    state: 'West Bengal',
    pincode: '712101',
  });
  assert.equal(withoutPanAadhaar.role, 'Retailer');
  assert.equal(withoutPanAadhaar.pan, '');
  assert.equal(withoutPanAadhaar.aadharNumber, '');
  assert.equal(withoutPanAadhaar.gstRegistered, 'Not provided');
  assert.equal(withoutPanAadhaar.gstin, '');

  assert.throws(
    () =>
      distributorFields({
        name: 'Missing GSTIN',
        phone: '+91 9876543210',
        village: 'Hooghly',
        district: 'Hooghly',
        state: 'West Bengal',
        pincode: '712101',
        gstRegistered: 'Yes',
      }),
    { status: 400 },
  );

  assert.throws(
    () =>
      distributorFields({
        name: 'Bad PAN',
        phone: '+91 9876543210',
        village: 'Hooghly',
        district: 'Hooghly',
        state: 'West Bengal',
        pincode: '712101',
        pan: 'INVALID',
      }),
    { status: 400 },
  );

  await assert.rejects(setDistributorStatus(distributorId, { disabled: 'no' }, 'admin-1'), { status: 400 });
  const off = await setDistributorStatus(distributorId, { disabled: true }, 'admin-1');
  assert.deepEqual(off, { id: distributorId, disabled: true });
  assert.equal(records.get(`distributors/${distributorId}`).disabled, true);
  const on = await setDistributorStatus(distributorId, { disabled: false }, 'admin-1');
  assert.deepEqual(on, { id: distributorId, disabled: false });
});

test('offline bulk orders use custom per-order admin prices, share stock, and support local status/restock', async () => {
  // Order 1 at custom negotiated price ₹180 for 20 units
  const req1 = {
    user: { uid: 'admin-1' },
    body: {
      requestId: '11111111-1111-1111-1111-111111111111',
      distributorId,
      items: [{ productId: 'prod-honey', variantId: 'var-500g', quantity: 20, unit_price: 180 }],
      shipping_fee: 100,
      payment_method: 'Bank Transfer',
      payment_status: 'Paid',
      transaction_id: 'UTR-1001',
      notes: 'Bulk order batch A',
      initialStatus: 'Placed',
    },
  };
  const res1 = makeRes();
  await adminCreateOfflineOrder(req1, res1);
  assert.equal(res1.statusCode, 201);
  const order1Id = res1.payload.orderId;
  const order1 = records.get(`orders/${order1Id}`);
  assert.equal(order1.orderChannel, 'offline');
  assert.equal(order1.pricingMode, 'custom_admin');
  assert.equal(order1.total_amount, 3700);
  assert.equal(order1.items[0].unit_price, 180);
  assert.equal(order1.items[0].catalog_price, 220);
  assert.equal(records.get('stockBalances/variant__prod-honey__var-500g').quantity, 30);
  assert.equal(records.get('products/prod-honey/variants/var-500g').units_in_stock, undefined);

  // Idempotent retry returns same order without double-deducting stock
  const retryRes = makeRes();
  await adminCreateOfflineOrder(req1, retryRes);
  assert.equal(retryRes.statusCode, 201);
  assert.equal(retryRes.payload.orderId, order1Id);
  assert.equal(records.get('stockBalances/variant__prod-honey__var-500g').quantity, 30);

  // Order 2 at a DIFFERENT custom price ₹165 for 15 units
  const req2 = {
    user: { uid: 'admin-1' },
    body: {
      requestId: '22222222-2222-2222-2222-222222222222',
      distributorId,
      items: [{ productId: 'prod-honey', variantId: 'var-500g', quantity: 15, unit_price: 165 }],
      payment_method: '',
      payment_status: 'Pending',
    },
  };
  const res2 = makeRes();
  await adminCreateOfflineOrder(req2, res2);
  assert.equal(res2.statusCode, 201);
  const order2 = records.get(`orders/${res2.payload.orderId}`);
  assert.equal(order2.payment_method, '');
  assert.equal(order2.payment_status, 'Pending');
  assert.equal(order2.paidAmount, 0);
  assert.equal(order2.balanceDue, 2475);
  assert.deepEqual(order2.payments, []);
  assert.equal(order2.total_amount, 2475);
  assert.equal(order2.items[0].unit_price, 165);
  assert.equal(records.get('stockBalances/variant__prod-honey__var-500g').quantity, 15);

  // Overselling beyond remaining shared stock (15) fails with 409 and changes nothing
  const reqOver = {
    user: { uid: 'admin-1' },
    body: {
      requestId: '33333333-3333-3333-3333-333333333333',
      distributorId,
      items: [{ productId: 'prod-honey', variantId: 'var-500g', quantity: 16, unit_price: 160 }],
      payment_method: 'Cash',
      payment_status: 'Paid',
    },
  };
  const resOver = makeRes();
  await adminCreateOfflineOrder(reqOver, resOver);
  assert.equal(resOver.statusCode, 409);
  assert.equal(records.get('stockBalances/variant__prod-honey__var-500g').quantity, 15);

  // Revenue lines & invoice PDF honor custom unit prices and distributor GSTIN
  assert.deepEqual(recordedRevenueLines(order1), [3600]);
  assert.deepEqual(recordedRevenueLines(order2), [2475]);
  const pdfBuf = await generateInvoicePdf({ id: order1Id, ...order1 });
  assert.ok(Buffer.isBuffer(pdfBuf) && pdfBuf.subarray(0, 4).toString() === '%PDF');

  // Admin list and detail resolve distributor identity instead of "Profile missing"
  const listRes = makeRes();
  await getAllOrdersForAdmin({ user: { uid: 'admin-1' } }, listRes);
  assert.equal(listRes.statusCode, 200);
  const listedOrder1 = listRes.payload.find(o => o.id === order1Id);
  assert.equal(listedOrder1.customerName, 'Bengal Wholesale Agro LLP');

  const detailRes = makeRes();
  await adminGetOrderById({ params: { orderId: order1Id }, user: { uid: 'admin-1' } }, detailRes);
  assert.equal(detailRes.statusCode, 200);
  assert.equal(detailRes.payload.customerName, 'Bengal Wholesale Agro LLP');
  assert.equal(detailRes.payload.distributorId, distributorId);

  // Updating offline order to Processing stays local (no Shadowfax call) and cancelling restores stock
  const procRes = makeRes();
  await adminUpdateOrderStatus({ params: { orderId: order1Id }, body: { status: 'processing' }, user: { uid: 'admin-1' } }, procRes);
  assert.equal(procRes.statusCode, 200);
  assert.equal(records.get(`orders/${order1Id}`).status, 'processing');

  const cancelRes = makeRes();
  await adminUpdateOrderStatus({ params: { orderId: order1Id }, body: { status: 'cancelled' }, user: { uid: 'admin-1' } }, cancelRes);
  assert.equal(cancelRes.statusCode, 200);
  assert.equal(records.get('stockBalances/variant__prod-honey__var-500g').quantity, 35);
});

test('public deductOrderStock without allowCustomPrice still enforces catalog variant price', async () => {
  await db.runTransaction(async tx => {
    const inv = await deductOrderStock(
      tx,
      db.doc('orders/online-1'),
      [{ productId: 'prod-honey', variantId: 'var-500g', quantity: 2, unit_price: 1 }],
      'customer-1',
    );
    assert.equal(inv.items[0].unit_price, 220);
    assert.equal(inv.items[0].price, 220);
  });
});

test('adminCreateOfflineOrder blocks disabled distributors', async () => {
  await setDistributorStatus(distributorId, { disabled: true }, 'admin-1');
  const res = makeRes();
  await adminCreateOfflineOrder(
    {
      user: { uid: 'admin-1' },
      body: {
        requestId: '44444444-4444-4444-4444-444444444444',
        distributorId,
        items: [{ productId: 'prod-honey', variantId: 'var-500g', quantity: 1, unit_price: 200 }],
        payment_method: 'Cash',
        payment_status: 'Paid',
      },
    },
    res,
  );
  assert.equal(res.statusCode, 409);
});

test('offline bulk orders track manual Pending -> Partial -> Paid payments with transaction IDs for Offline and Online', async () => {
  const createRes = makeRes();
  await adminCreateOfflineOrder(
    {
      user: { uid: 'admin-1' },
      body: {
        requestId: '55555555-5555-5555-5555-555555555555',
        distributorId,
        items: [{ productId: 'prod-honey', variantId: 'var-500g', quantity: 10, unit_price: 200 }],
        payment_status: 'Partial',
        payment_method: 'Offline',
        paid_amount: 500,
        payment_date: '2026-12-17',
        transaction_id: 'CHQ-9001',
      },
    },
    createRes,
  );
  assert.equal(createRes.statusCode, 201);
  const orderId = createRes.payload.orderId;
  const created = records.get(`orders/${orderId}`);
  assert.equal(created.total_amount, 2000);
  assert.equal(created.payment_status, 'Partial');
  assert.equal(created.paidAmount, 500);
  assert.equal(created.balanceDue, 1500);
  assert.equal(created.payments.length, 1);
  assert.equal(created.payments[0].paymentMode, 'Offline');
  assert.equal(created.payments[0].transactionId, 'CHQ-9001');

  // Overpayment is rejected
  const overRes = makeRes();
  await adminRecordOfflineOrderPayment(
    {
      params: { orderId },
      user: { uid: 'admin-1' },
      body: {
        requestId: '66666666-6666-6666-6666-666666666666',
        paidDate: '2026-12-18',
        amount: 1600,
        paymentMode: 'Offline',
      },
    },
    overRes,
  );
  assert.equal(overRes.statusCode, 400);

  // Record second partial payment (Offline with transactionId)
  const part2Req = {
    params: { orderId },
    user: { uid: 'admin-1' },
    body: {
      requestId: '66666666-6666-6666-6666-666666666666',
      paidDate: '2026-12-18',
      amount: 700,
      paymentMode: 'Offline',
      transactionId: 'OFF-REF-2',
      notes: 'Second installment',
    },
  };
  const part2Res = makeRes();
  await adminRecordOfflineOrderPayment(part2Req, part2Res);
  assert.equal(part2Res.statusCode, 200);
  assert.equal(part2Res.payload.replayed, false);
  assert.equal(part2Res.payload.payment_status, 'Partial');
  assert.equal(part2Res.payload.paidAmount, 1200);
  assert.equal(part2Res.payload.balanceDue, 800);
  assert.equal(part2Res.payload.payments[1].transactionId, 'OFF-REF-2');

  // Idempotent retry
  const retryRes = makeRes();
  await adminRecordOfflineOrderPayment(part2Req, retryRes);
  assert.equal(retryRes.statusCode, 200);
  assert.equal(retryRes.payload.replayed, true);
  assert.equal(records.get(`orders/${orderId}`).payments.length, 2);

  // Final Online settlement
  const finalRes = makeRes();
  await adminRecordOfflineOrderPayment(
    {
      params: { orderId },
      user: { uid: 'admin-2' },
      body: {
        requestId: '77777777-7777-7777-7777-777777777777',
        paidDate: '2026-12-19',
        amount: 800,
        paymentMode: 'Online',
        transactionId: 'UTR-FINAL',
      },
    },
    finalRes,
  );
  assert.equal(finalRes.statusCode, 200);
  assert.equal(finalRes.payload.payment_status, 'Paid');
  assert.equal(finalRes.payload.paidAmount, 2000);
  assert.equal(finalRes.payload.balanceDue, 0);
  assert.equal(finalRes.payload.payments.length, 3);

  // Further payment after Paid is rejected
  const extraRes = makeRes();
  await adminRecordOfflineOrderPayment(
    {
      params: { orderId },
      user: { uid: 'admin-2' },
      body: {
        requestId: '88888888-8888-8888-8888-888888888888',
        paidDate: '2026-12-20',
        amount: 10,
        paymentMode: 'Offline',
      },
    },
    extraRes,
  );
  assert.equal(extraRes.statusCode, 400);
});
