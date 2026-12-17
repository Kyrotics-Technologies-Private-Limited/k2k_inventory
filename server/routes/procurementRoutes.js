const express = require('express');
const { db } = require('../firebase/firebase-config');
const { automaticReceiptMaterial, postMovement, StockError } = require('../services/warehouseStockService');
const {
  documentId,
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
const procurements = db.collection('procurements');
const vendors = db.collection('vendors');

const selectFields = [
  'vendorId', 'vendorName', 'vendorCategory', 'receivedDate', 'reference', 'items', 'notes', 'attachmentName',
  'product', 'productId', 'quantity', 'unit', 'ratePerUnit',
  'transportationCost', 'gstMode', 'taxableAmount', 'cgstAmount', 'sgstAmount', 'gstAmount',
  'purchaseAmount', 'totalCost', 'paymentStatus', 'paidAmount', 'balanceDue',
];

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
    paidAmount,
    balanceDue,
    items: [{ product, productId, quantity, unit, ratePerUnit }],
  };
}

async function createForVendor(vendorId, req) {
  if (!documentId.test(vendorId)) throw new RequestError('Vendor not found.', 404);
  const body = req.body || {};
  const fields = procurementFields(body);
  const file = attachment(body.attachment);
  const vendor = await getRecord(vendors.doc(vendorId), 'Vendor not found.');
  const record = {
    ...fields,
    vendorId,
    vendorName: vendor.name || '',
    vendorCategory: vendor.category || '',
    attachment: file,
    attachmentName: file?.name || '',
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
  return createRecord(procurements, req, record, postReceipt);
}

async function listForVendor(vendorId) {
  const snapshot = await procurements.where('vendorId', '==', vendorId).select(...selectFields).get();
  return snapshot.docs
    .map(doc => ({ id: doc.id, ...doc.data() }))
    .sort((a, b) => String(b.receivedDate || '').localeCompare(String(a.receivedDate || '')));
}

async function getAttachmentForVendor(vendorId, procurementId) {
  if (!documentId.test(procurementId)) throw new RequestError('Procurement not found.', 404);
  const record = await getRecord(procurements.doc(procurementId), 'Procurement not found.');
  if (vendorId && record.vendorId !== vendorId) throw new RequestError('Procurement not found.', 404);
  return record.attachment;
}

router.get('/', route(async (_req, res) => {
  const [snapshot, vendorSnap] = await Promise.all([
    procurements.orderBy('receivedDate', 'desc').select(...selectFields).get(),
    vendors.select('name', 'category').get(),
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
  'name', 'businessType', 'category', 'phone', 'role', 'proprietorName',
  'registrationNumber', 'contactName', 'email', 'address', 'addressLine',
  'village', 'postOffice', 'policeStation', 'district', 'state', 'pincode',
  'pan', 'aadharNumber', 'gstRegistered', 'gstin', 'fssaiNumber', 'fssaiExpiry',
  'certificate.name',
];

router.get('/export', route(async (_req, res) => {
  const [snapshot, vendorSnap] = await Promise.all([
    procurements.orderBy('receivedDate', 'desc').select(...selectFields, 'attachment.name').get(),
    vendors.select(...exportVendorFields).get(),
  ]);
  const vendorMap = new Map(vendorSnap.docs.map(doc => {
    const { certificate, createdBy, createdAt, updatedAt, ...fields } = doc.data();
    return [doc.id, { id: doc.id, ...fields, certificateName: certificate?.name || '' }];
  }));
  res.json(snapshot.docs.map(doc => {
    const { attachment: file, createdBy, createdAt, ...data } = doc.data();
    const vendor = data.vendorId ? vendorMap.get(data.vendorId) : undefined;
    return {
      id: doc.id,
      ...data,
      attachmentName: data.attachmentName || file?.name || '',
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

router.get('/:procurementId/attachment', route(async (req, res) => {
  const file = await getAttachmentForVendor(null, req.params.procurementId);
  sendAttachment(res, file);
}));

module.exports = router;
module.exports.createForVendor = createForVendor;
module.exports.listForVendor = listForVendor;
module.exports.getAttachmentForVendor = getAttachmentForVendor;
