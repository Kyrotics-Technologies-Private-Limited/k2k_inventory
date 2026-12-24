const express = require('express');
const { db, FieldValue } = require('../firebase/firebase-config');
const {
  documentId,
  RequestError,
  route,
  field,
  option,
  attachment,
  getRecord,
  createRecord,
  sendAttachment,
  setPartyStatus,
} = require('./vendorHelpers');

const router = express.Router();
const distributors = () => db.collection('distributors');
const orders = () => db.collection('orders');

function distributorFields(body) {
  const normalizedCategory = body.category === 'Individual'
    ? 'Individual/Unregistered'
    : (body.category || 'Individual/Unregistered');
  const category = option(normalizedCategory, 'distributor category', ['Individual/Unregistered', 'Business']);
  const normalizedRole = body.role ? String(body.role).trim() : 'Distributor';
  const role = option(normalizedRole, 'role', ['Distributor', 'Retailer']);
  const gstRegistered = option(body.gstRegistered || 'Not provided', 'GST registration status', ['Yes', 'No', 'Not provided']);
  const addressLine = field(body.addressLine, 'street or landmark', { max: 240 });
  const village = field(body.village, 'Village or town', { required: true });
  const postOffice = field(body.postOffice, 'post office');
  const policeStation = field(body.policeStation, 'police station');
  const district = field(body.district, 'District', { required: true });
  const state = field(body.state, 'State', { required: true });
  const pincode = field(body.pincode, 'PIN code', { required: true, max: 6, pattern: /^\d{6}$/ });
  const address = [
    addressLine,
    village,
    postOffice && `P.O. ${postOffice}`,
    policeStation && `P.S. ${policeStation}`,
    district,
    [state, pincode].filter(Boolean).join(' - '),
  ].filter(Boolean).join(', ');
  return {
    category,
    name: field(body.name, 'Full name', { required: true }),
    proprietorName: '',
    businessType: '',
    registrationNumber: '',
    contactName: '',
    phone: field(body.phone, 'Phone number', { required: true, max: 24, pattern: /^(?=(?:\D*\d){7})[+\d() -]+$/ }),
    email: field(body.email, 'email address', { pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ }),
    address,
    addressLine,
    village,
    postOffice,
    policeStation,
    district,
    state,
    pincode,
    pan: field(typeof body.pan === 'string' ? body.pan.toUpperCase() : body.pan, 'PAN', { max: 10, pattern: /^[A-Z]{5}\d{4}[A-Z]$/ }),
    aadharNumber: field(body.aadharNumber, 'Aadhaar number', { max: 12, pattern: /^\d{12}$/ }),
    gstRegistered,
    gstin: gstRegistered === 'Yes'
      ? field(typeof body.gstin === 'string' ? body.gstin.toUpperCase() : body.gstin, 'GSTIN', { required: true, pattern: /^\d{2}[A-Z0-9]{13}$/ })
      : '',
    role,
    fssaiNumber: '',
    fssaiExpiry: '',
  };
}

function distributorRef(id) {
  if (!documentId.test(id)) throw new RequestError('Distributor not found.', 404);
  return distributors().doc(id);
}

async function setDistributorStatus(id, body, actorId) {
  return setPartyStatus(distributorRef, id, body, actorId, 'Distributor');
}

function toTimestampMs(value) {
  if (!value) return 0;
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  if (typeof value._seconds === 'number') return value._seconds * 1000;
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function toISO(value) {
  if (!value) return null;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (typeof value._seconds === 'number') return new Date(value._seconds * 1000).toISOString();
  if (typeof value.seconds === 'number') return new Date(value.seconds * 1000).toISOString();
  return value;
}

router.get('/', route(async (_req, res) => {
  const snapshot = await distributors()
    .orderBy('name')
    .select('name', 'businessType', 'category', 'phone', 'role', 'gstin', 'state', 'disabled')
    .get();
  const list = snapshot.docs.map(doc => {
    const data = doc.data();
    return { id: doc.id, ...data, disabled: Boolean(data.disabled) };
  });
  list.sort((a, b) => {
    if (a.disabled !== b.disabled) return a.disabled ? 1 : -1;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
  res.json(list);
}));

const distributorExportFields = [
  'name', 'businessType', 'category', 'phone', 'role', 'disabled', 'proprietorName',
  'registrationNumber', 'contactName', 'email', 'address', 'addressLine',
  'village', 'postOffice', 'policeStation', 'district', 'state', 'pincode',
  'pan', 'aadharNumber', 'gstRegistered', 'gstin', 'fssaiNumber', 'fssaiExpiry',
  'certificate.name',
];

router.get('/export', route(async (_req, res) => {
  const [distributorSnap, orderSnap] = await Promise.all([
    distributors().orderBy('name').select(...distributorExportFields).get(),
    orders().where('orderChannel', '==', 'offline').select('distributorId', 'total_amount', 'status').get(),
  ]);
  const statsByDistributor = new Map();
  for (const doc of orderSnap.docs) {
    const o = doc.data();
    if (!o.distributorId) continue;
    const status = String(o.status || '').toLowerCase();
    const cur = statsByDistributor.get(o.distributorId) || { count: 0, totalValue: 0 };
    cur.count += 1;
    if (!['cancelled', 'returned', 'lost'].includes(status)) {
      cur.totalValue = Math.round((cur.totalValue + Number(o.total_amount ?? 0)) * 100) / 100;
    }
    statsByDistributor.set(o.distributorId, cur);
  }
  const rows = distributorSnap.docs.map(doc => {
    const {
      certificate, createdBy, createdAt, updatedAt, updatedBy, disabledAt, disabledBy, ...fields
    } = doc.data();
    const stats = statsByDistributor.get(doc.id) || { count: 0, totalValue: 0 };
    return {
      ...fields,
      id: doc.id,
      disabled: Boolean(fields.disabled),
      certificateName: certificate?.name || '',
      orderCount: stats.count,
      totalOrderValue: stats.totalValue,
    };
  });
  rows.sort((a, b) => {
    if (a.disabled !== b.disabled) return a.disabled ? 1 : -1;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
  res.json(rows);
}));

router.post('/', route(async (req, res) => {
  const body = req.body || {};
  const fields = distributorFields(body);
  const id = await createRecord(distributors(), req, { ...fields, certificate: null });
  res.status(201).json({ id });
}));

router.get('/:id', route(async (req, res) => {
  const { certificate, createdBy, createdAt, ...fields } = await getRecord(distributorRef(req.params.id), 'Distributor not found.');
  res.json({
    ...fields,
    id: req.params.id,
    disabled: Boolean(fields.disabled),
    certificateName: certificate?.name || '',
  });
}));

router.patch('/:id/status', route(async (req, res) => {
  const result = await setDistributorStatus(req.params.id, req.body || {}, req.user.uid);
  res.json(result);
}));

router.put('/:id', route(async (req, res) => {
  const ref = distributorRef(req.params.id);
  const body = req.body || {};
  const fields = distributorFields(body);
  if (!fields.fssaiNumber || body.certificate === null) {
    fields.certificate = null;
  } else if (body.certificate !== undefined) {
    fields.certificate = attachment(body.certificate);
  }
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw new RequestError('Distributor not found.', 404);
    const updates = { ...fields, updatedAt: FieldValue.serverTimestamp(), updatedBy: req.user.uid };
    if (fields.certificate === undefined && snapshot.get('fssaiNumber') !== fields.fssaiNumber) {
      updates.certificate = null;
    }
    transaction.update(ref, updates);
  });
  res.status(204).end();
}));

router.get('/:id/certificate', route(async (req, res) => {
  const record = await getRecord(distributorRef(req.params.id), 'Distributor not found.');
  sendAttachment(res, record.certificate);
}));

router.get('/:id/orders', route(async (req, res) => {
  distributorRef(req.params.id);
  const snapshot = await orders().where('distributorId', '==', req.params.id).get();
  const list = snapshot.docs.map(doc => {
    const data = doc.data();
    const totalAmount = Number(data.total_amount ?? 0);
    const paidAmount = data.paidAmount != null
      ? Number(data.paidAmount)
      : (data.payment_status === 'Paid' ? totalAmount : 0);
    const balanceDue = data.balanceDue != null
      ? Number(data.balanceDue)
      : Math.max(0, Math.round((totalAmount - paidAmount) * 100) / 100);
    return {
      id: doc.id,
      orderNumber: data.orderNumber || doc.id,
      status: data.status ? String(data.status).toLowerCase() : 'placed',
      total_amount: totalAmount,
      payment_method: data.payment_method || '',
      payment_status: data.payment_status || '',
      paidAmount,
      balanceDue,
      payments: Array.isArray(data.payments) ? data.payments : [],
      transaction_id: data.transaction_id || '',
      created_at: toISO(data.createdAt ?? data.created_at),
      items: Array.isArray(data.items) ? data.items : [],
      _sortMs: toTimestampMs(data.createdAt ?? data.created_at),
    };
  });
  list.sort((a, b) => b._sortMs - a._sortMs);
  res.json(list.map(({ _sortMs, ...rest }) => rest));
}));

module.exports = router;
module.exports.setDistributorStatus = setDistributorStatus;
module.exports.distributorFields = distributorFields;
