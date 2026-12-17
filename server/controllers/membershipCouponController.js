const { db } = require('../firebase/firebase-config');
const { CouponError, issueCoupons, listCoupons, disableCoupon, disableBatch } = require('../services/membershipCouponService');

function handleError(res, error) {
  if (error instanceof CouponError) return res.status(error.status).json({ error: error.message });
  console.error('Membership coupon request failed', error.code);
  return res.status(500).json({ error: 'Unable to complete the membership coupon request.' });
}

exports.issue = async (req, res) => {
  try {
    const result = await issueCoupons(db, req.body ?? {}, req.user.uid);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(201).json(result);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.list = async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    return res.json(await listCoupons(db, req.query.cursor, new Date(), req.query.limit));
  } catch (error) {
    return handleError(res, error);
  }
};

exports.disable = async (req, res) => {
  try {
    await disableCoupon(db, req.params.couponId, req.user.uid);
    return res.status(204).end();
  } catch (error) {
    return handleError(res, error);
  }
};

exports.disableBatch = async (req, res) => {
  try {
    const disabledCount = await disableBatch(db, req.params.batchId, req.user.uid);
    return res.json({ disabledCount });
  } catch (error) {
    return handleError(res, error);
  }
};
