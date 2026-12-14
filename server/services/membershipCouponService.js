const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');

const COUPON_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAGE_SIZE = 5;
const MAX_BATCH_SIZE = 100;
const COUPONS = 'membershipCoupons';
const BATCHES = 'membershipCouponBatches';
const LOOKUP = 'membershipCouponLookup';
const isDocId = (value) => typeof value === 'string' && /^[^/]{1,150}$/.test(value) && !['.', '..'].includes(value);

class CouponError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function asDate(value) {
  return value?.toDate?.() ?? value ?? null;
}

// Redemption must trim and uppercase the printed code before computing this hash.
function codeHash(code) {
  return createHash('sha256').update(code.trim().toUpperCase()).digest('hex');
}

function claimDeadline(createdAt) {
  const expiry = new Date(createdAt);
  const day = expiry.getUTCDate();
  expiry.setUTCMonth(expiry.getUTCMonth() + 3, 1);
  const lastDay = new Date(expiry);
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  expiry.setUTCDate(Math.min(day, lastDay.getUTCDate()));
  return expiry;
}

function storageKey() {
  const value = process.env.MEMBERSHIP_COUPON_ENCRYPTION_KEY;
  if (!/^[a-f0-9]{64}$/i.test(value ?? '')) throw new Error('Coupon encryption key is unavailable.');
  return Buffer.from(value, 'hex');
}

function encryptCouponCode(code, hash) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', storageKey(), iv);
  cipher.setAAD(Buffer.from(hash, 'hex'));
  const ciphertext = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map(value => value.toString('base64')).join('.');
}

function decryptCouponCode(encrypted, hash) {
  const [iv, tag, ciphertext] = encrypted.split('.').map(value => Buffer.from(value, 'base64'));
  const cipher = createDecipheriv('aes-256-gcm', storageKey(), iv);
  cipher.setAAD(Buffer.from(hash, 'hex'));
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(ciphertext), cipher.final()]).toString('utf8');
}

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

function dateOnlyExpiry(now, validThrough) {
  const anniversary = claimDeadline(new Date(now.getTime() + IST_OFFSET_MS));
  const limit = new Date(Math.floor(anniversary.getTime() / DAY_MS) * DAY_MS - IST_OFFSET_MS);
  if (validThrough == null || validThrough === '') return limit;
  const start = typeof validThrough === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(validThrough)
    ? new Date(validThrough + 'T00:00:00Z') : new Date(NaN);
  if (!Number.isFinite(start.getTime()) || start.toISOString().slice(0, 10) !== validThrough) {
    throw new CouponError(400, 'Choose a valid expiry date.');
  }
  const expiry = new Date(start.getTime() + DAY_MS - IST_OFFSET_MS);
  if (expiry <= now || expiry > limit) {
    throw new CouponError(400, 'Choose an expiry date between today and the three-month claim deadline.');
  }
  return expiry;
}

function couponExpiry(coupon) {
  const created = asDate(coupon.createdAt);
  const previous = asDate(coupon.expiresAt);
  if (coupon.validThrough) return previous;
  const deadline = created ? claimDeadline(created) : null;
  return previous && (!deadline || previous < deadline) ? previous : deadline;
}

function couponStatus(coupon, now) {
  const expiry = couponExpiry(coupon);
  return coupon.status === 'active' && expiry && expiry <= now ? 'expired' : coupon.status;
}

function generateCouponCodes(quantity) {
  const uniqueCodes = new Set();
  while (uniqueCodes.size < quantity) {
    const code = Array.from(randomBytes(8), (byte) => COUPON_ALPHABET[byte & 31]).join('');
    uniqueCodes.add(code);
  }
  return [...uniqueCodes];
}

async function issueCoupons(db, { planId, quantity, validThrough }, adminId, now = new Date()) {
  if (!isDocId(planId)) throw new CouponError(400, 'Choose a membership plan.');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_BATCH_SIZE) {
    throw new CouponError(400, 'Quantity must be between 1 and 100.');
  }
  const expiry = dateOnlyExpiry(now, validThrough);
  const lastClaimDate = new Date(expiry.getTime() + IST_OFFSET_MS - DAY_MS).toISOString().slice(0, 10);

  const batch = db.collection(BATCHES).doc();
  const plan = db.collection('membership').doc(planId);
  const coupons = batch.collection(COUPONS);
  const lookup = db.collection(LOOKUP);
  const codes = generateCouponCodes(quantity);

  const counterRef = db.collection('counters').doc('membershipCouponBatch');
  const batchNumber = await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(plan);
    if (!snapshot.exists || snapshot.data().isActive === false) {
      throw new CouponError(404, 'This membership plan is unavailable.');
    }
    const { type, duration, discountPercentage } = snapshot.data();
    if (duration !== 12 || !Number.isFinite(discountPercentage) ||
        discountPercentage < 0 || discountPercentage > 100) {
      throw new CouponError(409, 'Choose a 12-month membership plan with a valid member discount.');
    }
    const counter = await tx.get(counterRef);
    const nextValue = counter.exists ? counter.data().nextValue : 1;
    if (!Number.isSafeInteger(nextValue) || nextValue < 1 || nextValue >= Number.MAX_SAFE_INTEGER) {
      throw new CouponError(409, 'Coupon batch numbering is unavailable.');
    }
    const number = String(nextValue).padStart(3, '0');
    const planName = type || planId;
    const metadata = {
      planId, planName, batchNumber: number, expiresAt: expiry, validThrough: lastClaimDate, createdAt: now, createdBy: adminId,
    };
    const encryptedCodes = codes.map(code => {
      const hash = codeHash(code);
      return { code, hash, encryptedCode: encryptCouponCode(code, hash) };
    });
    const legacy = await Promise.all(encryptedCodes.map(({ hash }) => tx.get(db.collection(COUPONS).doc(hash))));
    if (legacy.some(doc => doc.exists)) throw new CouponError(409, 'A coupon code collided. Try generating the batch again.');
    tx.set(counterRef, { nextValue: nextValue + 1 }, { merge: true });
    tx.create(batch, { ...metadata, count: quantity, couponStorage: "nested" });
    for (const { code, hash, encryptedCode } of encryptedCodes) {
      tx.create(lookup.doc(hash), { batchId: batch.id, couponId: hash });
      tx.create(coupons.doc(hash), {
        ...metadata, batchId: batch.id, codeHash: hash, encryptedCode,
        planTerms: { type: planName, discountPercentage },
        codeLast4: code.slice(-4), status: 'active', singleUse: true,
      });
    }
    return number;
  });

  return { batchNumber, codes, expiresAt: expiry, validThrough: lastClaimDate };
}

async function listCoupons(db, cursor, now = new Date()) {
  const batches = db.collection(BATCHES);
  let query = batches.orderBy('createdAt', 'desc').limit(PAGE_SIZE + 1);
  if (cursor !== undefined) {
    if (!isDocId(cursor)) throw new CouponError(400, 'Invalid coupon page.');
    const snapshot = await batches.doc(cursor).get();
    if (!snapshot.exists) throw new CouponError(400, 'This coupon page no longer exists.');
    query = query.startAfter(snapshot);
  }
  const { docs } = await query.get();
  const page = docs.slice(0, PAGE_SIZE);
  const groups = await Promise.all(page.map(batch => batch.data().couponStorage === 'nested'
    ? batch.ref.collection(COUPONS).get()
    : db.collection(COUPONS).where('batchId', '==', batch.id).get()));
  const items = groups.flatMap(group => group.docs).map((doc) => {
    const coupon = doc.data();
    const status = couponStatus(coupon, now);
    return {
      id: doc.id,
      planName: coupon.planName,
      batchId: coupon.batchId ?? null,
      batchNumber: coupon.batchNumber ?? null,
      codeLast4: coupon.codeLast4,
      status,
      code: status === 'active' && coupon.encryptedCode ? decryptCouponCode(coupon.encryptedCode, coupon.codeHash) : null,
      expiresAt: couponExpiry(coupon),
      validThrough: coupon.validThrough ?? null,
      createdAt: asDate(coupon.createdAt),
      redeemedAt: asDate(coupon.redeemedAt),
      redeemedByUid: coupon.redeemedByUid ?? null,
    };
  });
  return { items, nextCursor: docs.length > PAGE_SIZE ? page.at(-1).id : null };
}

async function disableCoupon(db, id, adminId, now = new Date()) {
  if (!isDocId(id)) throw new CouponError(400, 'Invalid coupon.');
  const legacyRef = db.collection(COUPONS).doc(id);
  await db.runTransaction(async (tx) => {
    const [legacy, lookup] = await Promise.all([tx.get(legacyRef), tx.get(db.collection(LOOKUP).doc(id))]);
    const nested = lookup.data() ?? (legacy.data()?.status === 'migrated' ? { batchId: legacy.data().batchId, couponId: id } : null);
    const coupon = nested ? db.collection(BATCHES).doc(nested.batchId).collection(COUPONS).doc(nested.couponId) : legacyRef;
    const snapshot = nested ? await tx.get(coupon) : legacy;
    if (!snapshot.exists) throw new CouponError(404, 'Coupon not found.');
    const status = couponStatus(snapshot.data(), now);
    if (status === 'disabled') return;
    if (status !== 'active') throw new CouponError(409, 'Only active, unused coupons can be disabled.');
    tx.update(coupon, { status: 'disabled', disabledAt: now, disabledBy: adminId });
  });
}

async function disableBatch(db, id, adminId, now = new Date()) {
  if (!isDocId(id)) throw new CouponError(400, 'Invalid coupon batch.');
  const batch = db.collection(BATCHES).doc(id);
  return db.runTransaction(async tx => {
    const parent = await tx.get(batch);
    if (!parent.exists) throw new CouponError(404, 'Coupon batch not found.');
    const coupons = parent.data().couponStorage === 'nested'
      ? batch.collection(COUPONS)
      : db.collection(COUPONS).where('batchId', '==', id);
    const { docs } = await tx.get(coupons);
    const active = docs.filter(doc => couponStatus(doc.data(), now) === 'active');
    for (const doc of active) {
      tx.update(doc.ref, { status: 'disabled', disabledAt: now, disabledBy: adminId });
    }
    return active.length;
  });
}

module.exports = { disableBatch, CouponError, issueCoupons, listCoupons, disableCoupon, codeHash, generateCouponCodes, couponStatus, encryptCouponCode };
