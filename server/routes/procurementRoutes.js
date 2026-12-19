const express = require('express');
const { db, FieldValue } = require('../firebase/firebase-config');
const { automaticReceiptMaterial, postMovement, StockError } = require('../services/warehouseStockService');
const {
  documentId,
  requestId,
  RequestError,
  route,
  field,
  option,
  date,
  money,
  attachment,
  getRecord,
  createRecord,
  sendAttachment,
} = require('./vendorHelpers');

const router = express.Router();
const procurementsCol = () => db.collection('procurements');
const vendorsCol = () => db.collection('vendors');

const selectFields = [
  'vendorId', 'vendorName', 'vendorCategory', 'receivedDate', 'reference', 'transactionId', 'items', 'notes', 'attachmentName',
  'product', 'productId', 'quantity', 'unit', 'ratePerUnit',
  'transportationCost', 'gstMode', 'taxableAmount', 'cgstAmount', 'sgstAmount', 'gstAmount',
  'purchaseAmount', 'totalCost', 'paymentStatus', 'paymentMode', 'paidAmount', 'balanceDue', 'payments',
];

function round2(value) {
  return Math.round(value * 100) / 100;
}

function procurementFields(body) {
  const receivedDate = date(body.receivedDate, 'Procurement date', true);
  const product = field(body.product, 'Product / Item', { required: true });
  const productId = field(body.productId, 'product ID', { max: 160 });
  const quantity = Number(body.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1e9) {
    throw new RequestError('Enter a positive quantity.');
  }
  const unit = option(body.unit, 'unit', ['kg', 'g', 'litres', 'ml', 'pieces', 'packs', 'cases']);
  if (/\bmust[au]rd[\s-]+(?:seeds?[\s-]+)?oil\b/i.test(product)) {
    throw new RequestError('Select Mustard Seed for procurement. Record mustard oil through production.');
  }
  if (unit !== 'kg' && automaticReceiptMaterial({ product, unit: 'kg' }) === 'mustardSeed') {
    throw new RequestError('Record mustard seed procurement in kg.');
  }
  const ratePerUnit = money(body.ratePerUnit, 'Rate per unit');
  const transportationCost = money(body.transportationCost === '' || body.transportationCost == null ? 0 : body.transportationCost, 'Transportation cost');
  const gstMode = option(body.gstMode, 'GST option', ['Including GST', 'Excluding GST', 'GST Not Applicable']);
  const paymentStatus = option(body.paymentStatus, 'payment status', ['Pending', 'Partial', 'Paid']);
  const paymentMode = option(body.paymentMode ?? '', 'payment mode', ['', 'Online', 'Offline']);
  const enteredAmount = Math.round(quantity * ratePerUnit * 100) / 100;
  let taxableAmount = enteredAmount;
  let gstAmount = 0;
  let purchaseAmount = enteredAmount;
  if (gstMode === 'Including GST') {
    taxableAmount = Math.round((enteredAmount / 1.05) * 100) / 100;
    gstAmount = Math.round((enteredAmount - taxableAmount) * 100) / 100;
    purchaseAmount = enteredAmount;
  } else if (gstMode === 'Excluding GST') {
    gstAmount = Math.round(taxableAmount * 0.05 * 100) / 100;
    purchaseAmount = Math.round((taxableAmount + gstAmount) * 100) / 100;
  }
  const cgstAmount = Math.round((gstAmount / 2) * 100) / 100;
  const sgstAmount = Math.round((gstAmount - cgstAmount) * 100) / 100;
  const totalCost = Math.round((purchaseAmount + transportationCost) * 100) / 100;
  let paidAmount = 0;
  if (paymentStatus === 'Paid') {
    paidAmount = totalCost;
  } else if (paymentStatus === 'Partial') {
    paidAmount = money(body.paidAmount, 'Paid amount');
    if (totalCost === 0 ? paidAmount !== 0 : (paidAmount <= 0 || paidAmount >= totalCost)) {
      throw new RequestError('Enter a paid amount greater than 0 and less than the total procurement cost.');
    }
  }
  const balanceDue = Math.round(Math.max(0, totalCost - paidAmount) * 100) / 100;

  return {
    receivedDate,
    reference: field(body.reference, 'reference'),
    transactionId: paymentMode === 'Online' ? field(body.transactionId, 'transaction ID') : '',
    notes: field(body.notes, 'notes', { max: 1000 }),
    product,
    productId,
    quantity,
    unit,
    ratePerUnit,
    transportationCost,
    gstMode,
    taxableAmount,
    cgstAmount,
    sgstAmount,
    gstAmount,
    purchaseAmount,
    totalCost,
    paymentStatus,
    paymentMode,
    paidAmount,
    balanceDue,
    items: [{ product, productId, quantity, unit, ratePerUnit }],
  };
}

function initialPayments(fields, attachmentName, actorId) {
  if (!(fields.paidAmount > 0)) return [];
  return [{
    id: 'initial',
    paidDate: fields.receivedDate,
    amount: fields.paidAmount,
    paymentMode: fields.paymentMode || '',
    transactionId: fields.transactionId || '',
    notes: fields.notes || '',
    attachmentName: attachmentName || '',
    recordedBy: actorId,
    recordedAt: new Date().toISOString(),
    isInitial: true,
  }];
}

function resolvePaymentsBaseline(data) {
  const totalCost = Number(data.totalCost);
  if (data.totalCost == null || !Number.isFinite(totalCost)) {
    throw new RequestError('Payments can only be recorded for procurements with a cost breakdown.', 400);
  }
  if (Array.isArray(data.payments)) {
    const currentPaid = round2(data.payments.reduce((sum, entry) => sum + Number(entry.amount || 0), 0));
    const currentBalanceDue = round2(Math.max(0, totalCost - currentPaid));
    return { totalCost: round2(totalCost), payments: [...data.payments], currentPaid, currentBalanceDue };
  }
  const legacyPaid = data.paidAmount != null
    ? round2(Number(data.paidAmount))
    : (data.paymentStatus === 'Paid' ? round2(totalCost) : 0);
  const seeded = legacyPaid > 0 ? [{
    id: 'initial',
    paidDate: data.receivedDate || '',
    amount: legacyPaid,
    paymentMode: data.paymentMode || '',
    transactionId: data.transactionId || '',
    notes: data.notes || '',
    attachmentName: data.attachmentName || '',
    isInitial: true,
  }] : [];
  return {
    totalCost: round2(totalCost),
    payments: seeded,
    currentPaid: legacyPaid,
    currentBalanceDue: round2(Math.max(0, totalCost - legacyPaid)),
  };
}

async function createForVendor(vendorId, req) {
  if (!documentId.test(vendorId)) throw new RequestError('Vendor not found.', 404);
  const body = req.body || {};
  const fields = procurementFields(body);
  const file = attachment(body.attachment);
  const vendor = await getRecord(vendorsCol().doc(vendorId), 'Vendor not found.');
  if (vendor.disabled) {
    throw new RequestError('This vendor is disabled. Enable the vendor before recording a procurement.', 400);
  }
  const attachmentName = file?.name || '';
  const record = {
    ...fields,
    payments: initialPayments(fields, attachmentName, req.user.uid),
    vendorId,
    vendorName: vendor.name || '',
    vendorCategory: vendor.category || '',
    attachment: file,
    attachmentName,
  };
  const material = automaticReceiptMaterial(record.items[0]);
  const postReceipt = material ? async (transaction, procurementId, actorId) => {
    try {
      await postMovement({ type: 'receipt', material, procurementId }, actorId, transaction, record);
    } catch (error) {
      if (error instanceof StockError) throw new RequestError(error.message, error.status);
      throw error;
    }
  } : undefined;
  return createRecord(procurementsCol(), req, record, postReceipt);
}

async function listForVendor(vendorId) {
  const snapshot = await procurementsCol().where('vendorId', '==', vendorId).select(...selectFields).get();
  return snapshot.docs
    .map(doc => ({ id: doc.id, ...doc.data() }))
    .sort((a, b) => String(b.receivedDate || '').localeCompare(String(a.receivedDate || '')));
}

async function getAttachmentForVendor(vendorId, procurementId) {
  if (!documentId.test(procurementId)) throw new RequestError('Procurement not found.', 404);
  const record = await getRecord(procurementsCol().doc(procurementId), 'Procurement not found.');
  if (vendorId && record.vendorId !== vendorId) throw new RequestError('Procurement not found.', 404);
  return record.attachment;
}

async function recordPayment(procurementId, body, actorId) {
  if (!documentId.test(procurementId)) throw new RequestError('Procurement not found.', 404);
  const paymentId = field(body.requestId, 'submission ID', { required: true, pattern: requestId });
  const paidDate = date(body.paidDate, 'Payment date', true);
  const amount = money(body.amount, 'Payment amount', { min: 0.01 });
  const paymentMode = option(body.paymentMode, 'payment mode', ['Online', 'Offline']);
  const transactionId = paymentMode === 'Online' ? field(body.transactionId, 'transaction ID') : '';
  const notes = field(body.notes, 'notes', { max: 500 });
  const file = attachment(body.attachment);

  return db.runTransaction(async transaction => {
    const docRef = procurementsCol().doc(procurementId);
    const snapshot = await transaction.get(docRef);
    if (!snapshot.exists) throw new RequestError('Procurement not found.', 404);
    const data = snapshot.data();

    if (Array.isArray(data.payments)) {
      const existing = data.payments.find(entry => entry.id === paymentId);
      if (existing) {
        return {
          id: paymentId,
          replayed: true,
          paymentStatus: data.paymentStatus,
          paidAmount: data.paidAmount,
          balanceDue: data.balanceDue,
          paymentMode: data.paymentMode,
          transactionId: data.transactionId,
          payments: data.payments,
        };
      }
    }

    const { totalCost, payments: baselinePayments, currentPaid, currentBalanceDue } = resolvePaymentsBaseline(data);
    if (currentBalanceDue <= 0 || data.paymentStatus === 'Paid') {
      throw new RequestError('This procurement is already fully paid.', 400);
    }
    if (amount > currentBalanceDue) {
      throw new RequestError(`Payment amount cannot exceed the remaining balance due (₹${currentBalanceDue}).`, 400);
    }

    const newPaidAmount = round2(currentPaid + amount);
    const newBalanceDue = round2(Math.max(0, totalCost - newPaidAmount));
    const newPaymentStatus = newBalanceDue === 0 ? 'Paid' : 'Partial';
    const entry = {
      id: paymentId,
      paidDate,
      amount,
      paymentMode,
      transactionId,
      notes,
      attachmentName: file?.name || '',
      recordedBy: actorId,
      recordedAt: new Date().toISOString(),
    };
    const nextPayments = [...baselinePayments, entry];

    transaction.update(docRef, {
      payments: nextPayments,
      paidAmount: newPaidAmount,
      balanceDue: newBalanceDue,
      paymentStatus: newPaymentStatus,
      paymentMode,
      transactionId,
      updatedBy: actorId,
      updatedAt: FieldValue.serverTimestamp(),
    });

    if (file) {
      const attachmentRef = docRef.collection('paymentAttachments').doc(paymentId);
      transaction.set(attachmentRef, {
        name: file.name,
        bytes: file.bytes,
        createdBy: actorId,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    return {
      id: paymentId,
      replayed: false,
      paymentStatus: newPaymentStatus,
      paidAmount: newPaidAmount,
      balanceDue: newBalanceDue,
      paymentMode,
      transactionId,
      payments: nextPayments,
    };
  });
}

async function getPaymentAttachment(procurementId, paymentId) {
  if (!documentId.test(procurementId)) throw new RequestError('Procurement not found.', 404);
  if (paymentId !== 'initial' && !requestId.test(paymentId)) {
    throw new RequestError('Attachment not found.', 404);
  }
  const docRef = procurementsCol().doc(procurementId);
  if (paymentId === 'initial') {
    const record = await getRecord(docRef, 'Procurement not found.');
    return record.attachment;
  }
  const snap = await docRef.collection('paymentAttachments').doc(paymentId).get();
  if (!snap.exists) throw new RequestError('Attachment not found.', 404);
  return snap.data();
}

router.get('/', route(async (_req, res) => {
  const [snapshot, vendorSnap] = await Promise.all([
    procurementsCol().orderBy('receivedDate', 'desc').select(...selectFields).get(),
    vendorsCol().select('name', 'category').get(),
  ]);
  const vendorMap = new Map(vendorSnap.docs.map(doc => [doc.id, doc.data()]));
  res.json(snapshot.docs.map(doc => {
    const data = doc.data();
    const vendor = data.vendorId ? vendorMap.get(data.vendorId) : undefined;
    return {
      id: doc.id,
      ...data,
      vendorName: vendor?.name || data.vendorName || '',
      vendorCategory: vendor?.category || data.vendorCategory || '',
    };
  }));
}));

const exportVendorFields = [
  'name', 'businessType', 'category', 'phone', 'role', 'disabled', 'proprietorName',
  'registrationNumber', 'contactName', 'email', 'address', 'addressLine',
  'village', 'postOffice', 'policeStation', 'district', 'state', 'pincode',
  'pan', 'aadharNumber', 'gstRegistered', 'gstin', 'fssaiNumber', 'fssaiExpiry',
  'certificate.name',
];

router.get('/export', route(async (_req, res) => {
  const [snapshot, vendorSnap] = await Promise.all([
    procurementsCol().orderBy('receivedDate', 'desc').select(...selectFields, 'attachment.name').get(),
    vendorsCol().select(...exportVendorFields).get(),
  ]);
  const vendorMap = new Map(vendorSnap.docs.map(doc => {
    const {
      certificate, createdBy, createdAt, updatedAt, updatedBy, disabledAt, disabledBy, ...fields
    } = doc.data();
    return [doc.id, { id: doc.id, ...fields, disabled: Boolean(fields.disabled), certificateName: certificate?.name || '' }];
  }));
  res.json(snapshot.docs.map(doc => {
    const { attachment: file, createdBy, createdAt, updatedAt, updatedBy, ...data } = doc.data();
    const attachmentName = data.attachmentName || file?.name || '';
    const payments = Array.isArray(data.payments)
      ? data.payments
      : (data.totalCost != null ? resolvePaymentsBaseline({ ...data, attachmentName }).payments : []);
    const vendor = data.vendorId ? vendorMap.get(data.vendorId) : undefined;
    return {
      id: doc.id,
      ...data,
      attachmentName,
      payments,
      vendorName: vendor?.name || data.vendorName || '',
      vendorCategory: vendor?.category || data.vendorCategory || '',
      vendorDetails: vendor || null,
    };
  }));
}));

router.post('/', route(async (req, res) => {
  const vendorId = field(req.body?.vendorId, 'Vendor', { required: true });
  const id = await createForVendor(vendorId, req);
  res.status(201).json({ id });
}));

router.get('/:procurementId', route(async (req, res) => {
  const { procurementId } = req.params;
  if (!documentId.test(procurementId)) throw new RequestError('Procurement not found.', 404);
  const data = await getRecord(procurementsCol().doc(procurementId), 'Procurement not found.');
  const { attachment: file, createdBy, createdAt, ...rest } = data;
  const attachmentName = rest.attachmentName || file?.name || '';
  const payments = Array.isArray(rest.payments)
    ? rest.payments
    : (rest.totalCost != null ? resolvePaymentsBaseline({ ...rest, attachmentName }).payments : []);
  let vendor = null;
  if (rest.vendorId && documentId.test(rest.vendorId)) {
    const vendorSnap = await vendorsCol().doc(rest.vendorId).get();
    if (vendorSnap.exists) vendor = vendorSnap.data();
  }
  res.json({
    id: procurementId,
    ...rest,
    attachmentName,
    payments,
    vendorName: vendor?.name || rest.vendorName || '',
    vendorCategory: vendor?.category || rest.vendorCategory || '',
  });
}));

router.get('/:procurementId/attachment', route(async (req, res) => {
  const file = await getAttachmentForVendor(null, req.params.procurementId);
  sendAttachment(res, file);
}));

router.post('/:procurementId/payments', route(async (req, res) => {
  const result = await recordPayment(req.params.procurementId, req.body || {}, req.user.uid);
  res.status(result.replayed ? 200 : 201).json(result);
}));

router.get('/:procurementId/payments/:paymentId/attachment', route(async (req, res) => {
  const file = await getPaymentAttachment(req.params.procurementId, req.params.paymentId);
  sendAttachment(res, file);
}));

module.exports = router;
module.exports.createForVendor = createForVendor;
module.exports.listForVendor = listForVendor;
module.exports.getAttachmentForVendor = getAttachmentForVendor;
module.exports.recordPayment = recordPayment;
module.exports.getPaymentAttachment = getPaymentAttachment;
