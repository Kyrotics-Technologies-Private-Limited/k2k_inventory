const express = require('express');
const { db, FieldValue } = require('../firebase/firebase-config');
const {
  documentId,
  RequestError,
  route,
  attachment,
  getRecord,
  createRecord,
  sendAttachment,
  partyFields,
  setPartyStatus,
} = require('./vendorHelpers');
const {
  createForVendor,
  listForVendor,
  getAttachmentForVendor,
} = require('./procurementRoutes');

const router = express.Router();
const vendors = () => db.collection('vendors');
const procurements = () => db.collection('procurements');
const roles = ['Farmer', 'Aggregator', 'Local Supplier'];

function vendorFields(body) {
  return partyFields(body, { entityLabel: 'vendor', roleLabel: 'supplier role', roles });
}

function vendorRef(id) {
  if (!documentId.test(id)) throw new RequestError('Vendor not found.', 404);
  return vendors().doc(id);
}

async function setVendorStatus(id, body, actorId) {
  return setPartyStatus(vendorRef, id, body, actorId, 'Vendor');
}

router.get('/', route(async (_req, res) => {
  const snapshot = await vendors().orderBy('name').select('name', 'businessType', 'category', 'phone', 'role', 'disabled').get();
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

const vendorExportFields = [
  'name', 'businessType', 'category', 'phone', 'role', 'disabled', 'proprietorName',
  'registrationNumber', 'contactName', 'email', 'address', 'addressLine',
  'village', 'postOffice', 'policeStation', 'district', 'state', 'pincode',
  'pan', 'aadharNumber', 'gstRegistered', 'gstin', 'fssaiNumber', 'fssaiExpiry',
  'certificate.name',
];

router.get('/export', route(async (_req, res) => {
  const [vendorSnap, procurementSnap] = await Promise.all([
    vendors().orderBy('name').select(...vendorExportFields).get(),
    procurements().select('vendorId', 'totalCost', 'paidAmount', 'balanceDue', 'paymentStatus').get(),
  ]);
  const statsByVendor = new Map();
  for (const doc of procurementSnap.docs) {
    const p = doc.data();
    if (!p.vendorId) continue;
    const cur = statsByVendor.get(p.vendorId) || { count: 0, totalCost: 0, paidAmount: 0, balanceDue: 0 };
    cur.count += 1;
    cur.totalCost = Math.round((cur.totalCost + (p.totalCost ?? 0)) * 100) / 100;
    const paid = p.paidAmount != null ? p.paidAmount : (p.paymentStatus === 'Paid' ? (p.totalCost ?? 0) : 0);
    const due = p.balanceDue != null ? p.balanceDue : (p.paymentStatus === 'Pending' ? (p.totalCost ?? 0) : 0);
    cur.paidAmount = Math.round((cur.paidAmount + paid) * 100) / 100;
    cur.balanceDue = Math.round((cur.balanceDue + due) * 100) / 100;
    statsByVendor.set(p.vendorId, cur);
  }
  const rows = vendorSnap.docs.map(doc => {
    const {
      certificate, createdBy, createdAt, updatedAt, updatedBy, disabledAt, disabledBy, ...fields
    } = doc.data();
    const stats = statsByVendor.get(doc.id) || { count: 0, totalCost: 0, paidAmount: 0, balanceDue: 0 };
    return {
      ...fields,
      id: doc.id,
      disabled: Boolean(fields.disabled),
      certificateName: certificate?.name || '',
      procurementCount: stats.count,
      totalProcurementCost: stats.totalCost,
      totalPaidAmount: stats.paidAmount,
      totalBalanceDue: stats.balanceDue,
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
  const fields = vendorFields(body);
  const certificate = fields.category === 'Business' ? attachment(body.certificate) : null;
  const id = await createRecord(vendors(), req, { ...fields, certificate });
  res.status(201).json({ id });
}));

router.get('/:id', route(async (req, res) => {
  const { certificate, createdBy, createdAt, ...fields } = await getRecord(vendorRef(req.params.id), 'Vendor not found.');
  res.json({
    ...fields,
    id: req.params.id,
    disabled: Boolean(fields.disabled),
    certificateName: certificate?.name || '',
  });
}));

router.patch('/:id/status', route(async (req, res) => {
  const result = await setVendorStatus(req.params.id, req.body || {}, req.user.uid);
  res.json(result);
}));

router.put('/:id', route(async (req, res) => {
  const ref = vendorRef(req.params.id);
  const body = req.body || {};
  const fields = vendorFields(body);
  if (!fields.fssaiNumber || body.certificate === null) {
    fields.certificate = null;
  } else if (body.certificate !== undefined) {
    fields.certificate = attachment(body.certificate);
  }
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw new RequestError('Vendor not found.', 404);
    const updates = { ...fields, updatedAt: FieldValue.serverTimestamp() };
    if (fields.certificate === undefined && snapshot.get('fssaiNumber') !== fields.fssaiNumber) {
      updates.certificate = null;
    }
    transaction.update(ref, updates);
  });
  res.status(204).end();
}));

router.get('/:id/certificate', route(async (req, res) => {
  const record = await getRecord(vendorRef(req.params.id), 'Vendor not found.');
  sendAttachment(res, record.certificate);
}));

router.get(['/:id/procurements', '/:id/receipts'], route(async (req, res) => {
  vendorRef(req.params.id);
  res.json(await listForVendor(req.params.id));
}));

router.post(['/:id/procurements', '/:id/receipts'], route(async (req, res) => {
  const id = await createForVendor(req.params.id, req);
  res.status(201).json({ id });
}));

router.get(['/:id/procurements/:procurementId/attachment', '/:id/receipts/:procurementId/attachment'], route(async (req, res) => {
  vendorRef(req.params.id);
  const file = await getAttachmentForVendor(req.params.id, req.params.procurementId);
  sendAttachment(res, file);
}));

module.exports = router;
module.exports.setVendorStatus = setVendorStatus;
