const { db, FieldValue } = require('../firebase/firebase-config');

const attachmentLimit = 512 * 1024;
const documentId = /^[a-zA-Z0-9-]{20,36}$/;
const requestId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

class RequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function route(handler) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      await handler(req, res);
    } catch (error) {
      if (error instanceof RequestError) {
        return res.status(error.status).json({ error: error.message });
      }
      console.error('Vendor/Procurement request failed', { code: error.code });
      res.status(500).json({ error: 'The request could not be completed.' });
    }
  };
}

function field(value, label, { required = false, max = 160, pattern } = {}) {
  if (value != null && typeof value !== 'string') {
    throw new RequestError(`Enter a valid ${label}.`);
  }
  const result = value?.trim() || '';
  if (required && !result) throw new RequestError(`${label} is required.`);
  if (result.length > max || (result && pattern && !pattern.test(result))) {
    throw new RequestError(`Enter a valid ${label}.`);
  }
  return result;
}

function option(value, label, choices) {
  if (!choices.includes(value)) throw new RequestError(`Select a valid ${label}.`);
  return value;
}

function date(value, label, required = false) {
  const result = field(value, label, { required, pattern: /^\d{4}-\d{2}-\d{2}$/ });
  if (!result) return result;
  const parsed = new Date(result);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== result) {
    throw new RequestError(`Enter a valid ${label}.`);
  }
  return result;
}

function money(value, label, { min = 0, max = 1e9 } = {}) {
  const num = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(num) || num < min || num > max) {
    throw new RequestError(`Enter a valid ${label}.`);
  }
  return Math.round(num * 100) / 100;
}

function attachment(value) {
  if (!value) return null;
  const name = field(value.name, 'file name', { required: true, pattern: /^[^/\\\u0000-\u001f\u007f]+$/ });
  const encoded = value.base64;
  if (typeof encoded !== 'string' || encoded.length > Math.ceil(attachmentLimit / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new RequestError('Upload a PDF, PNG, or JPEG up to 512 KB.');
  }
  const bytes = Buffer.from(encoded, 'base64');
  const pdf = bytes.subarray(0, 5).toString() === '%PDF-';
  const png = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  const jpeg = bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (bytes.length > attachmentLimit || !(pdf || png || jpeg)) {
    throw new RequestError('Upload a PDF, PNG, or JPEG up to 512 KB.');
  }
  return { name, bytes };
}

async function getRecord(ref, errorMessage) {
  const snapshot = await ref.get();
  if (!snapshot.exists) throw new RequestError(errorMessage, 404);
  return snapshot.data();
}

async function createRecord(collection, req, fields, beforeCreate) {
  const id = field(req.body.requestId, 'submission ID', { required: true, pattern: requestId });
  const ref = collection.doc(id);
  const createdBy = req.user.uid;
  if (beforeCreate) {
    await db.runTransaction(async transaction => {
      const existing = await transaction.get(ref);
      if (existing.exists) {
        if (existing.data().createdBy !== createdBy) throw new RequestError('Submission already exists.', 409);
        return;
      }
      await beforeCreate(transaction, id, createdBy);
      transaction.create(ref, { ...fields, createdBy, createdAt: FieldValue.serverTimestamp() });
    });
    return id;
  }
  try {
    await ref.create({ ...fields, createdBy, createdAt: FieldValue.serverTimestamp() });
  } catch (error) {
    // Return the original ID when the same admin retries after losing the response.
    if (error.code !== 6) throw error;
    const existing = await ref.get();
    if (existing.data()?.createdBy !== createdBy) throw new RequestError('Submission already exists.', 409);
  }
  return id;
}

const businessTypes = [
  'Other',
  'Trust / Society',
  'Self Help Group (SHG)',
  'Farmer Producer Organisation (FPO)',
  'Cooperative Society',
  'Sole Proprietorship',
  'Partnership Firm',
  'LLP',
  'Public Limited Company',
  'Private Limited Company',
];

function partyFields(body, { entityLabel = 'vendor', roleLabel = 'supplier role', roles = [] } = {}) {
  const normalizedCategory = body.category === 'Individual' ? 'Individual/Unregistered' : body.category;
  const category = option(normalizedCategory, `${entityLabel} category`, ['Individual/Unregistered', 'Business']);
  const business = category === 'Business';
  const gstRegistered = business
    ? option(body.gstRegistered, 'GST registration status', ['Yes', 'No', 'Not provided'])
    : '';
  const fssaiNumber = business ? field(body.fssaiNumber, 'FSSAI number', { pattern: /^\d{14}$/ }) : '';
  if (business && !fssaiNumber && (body.fssaiExpiry || body.certificate)) {
    throw new RequestError('Enter the FSSAI number for the licence or registration details.');
  }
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
    name: field(body.name, business ? 'Legal business name' : 'Full name', { required: true }),
    proprietorName: business ? field(body.proprietorName, 'Proprietor name', { required: true }) : '',
    businessType: business ? option(body.businessType, 'business type', businessTypes) : '',
    registrationNumber: business ? field(body.registrationNumber, 'Registration No./ CIN', { max: 160 }) : '',
    contactName: business ? field(body.contactName, 'Contact person', { required: true }) : '',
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
    pan: field(typeof body.pan === 'string' ? body.pan.toUpperCase() : body.pan, 'PAN', { required: true, max: 10, pattern: /^[A-Z]{5}\d{4}[A-Z]$/ }),
    aadharNumber: field(body.aadharNumber, 'Aadhaar number', { required: true, max: 12, pattern: /^\d{12}$/ }),
    gstRegistered,
    gstin: business && gstRegistered === 'Yes'
      ? field(typeof body.gstin === 'string' ? body.gstin.toUpperCase() : body.gstin, 'GSTIN', { required: true, pattern: /^\d{2}[A-Z0-9]{13}$/ })
      : '',
    role: business ? '' : option(body.role, roleLabel, roles),
    fssaiNumber,
    fssaiExpiry: business ? date(body.fssaiExpiry, 'FSSAI validity date') : '',
  };
}

async function setPartyStatus(refFn, id, body, actorId, entityTitle = 'Vendor') {
  const ref = refFn(id);
  if (typeof body?.disabled !== 'boolean') {
    throw new RequestError(`Specify whether the ${entityTitle.toLowerCase()} is disabled.`, 400);
  }
  const disabled = body.disabled;
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw new RequestError(`${entityTitle} not found.`, 404);
    transaction.update(ref, {
      disabled,
      disabledAt: disabled ? FieldValue.serverTimestamp() : null,
      disabledBy: disabled ? actorId : null,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actorId,
    });
  });
  return { id, disabled };
}

function sendAttachment(res, file) {
  if (!file) throw new RequestError('Attachment not found.', 404);
  res.attachment(file.name);
  res.set('X-Content-Type-Options', 'nosniff');
  res.type('application/octet-stream').send(file.bytes);
}

module.exports = {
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
  businessTypes,
  partyFields,
  setPartyStatus,
};
