const express = require('express');
const router = express.Router();
const membershipController = require('../controllers/membershipController');
const firebaseAuth = require('../middleware/firebaseAuth');
const requireAdmin = require('../middleware/requireAdmin');

const adminOnly = [firebaseAuth, requireAdmin];
const coupons = require('../controllers/membershipCouponController');

router.get('/coupons', adminOnly, coupons.list);
router.post('/coupons', adminOnly, coupons.issue);
router.post('/coupons/:couponId/disable', adminOnly, coupons.disable);
router.post('/coupon-batches/:batchId/disable', adminOnly, coupons.disableBatch);

// Public read routes
router.get('/', membershipController.getMemberships);
router.get('/:membershipId', membershipController.getMembership);

// Admin-only membership tier management
router.post('/', adminOnly, membershipController.createMembership);
router.put('/:membershipId', adminOnly, membershipController.updateMembership);
router.delete('/:membershipId', adminOnly, membershipController.deleteMembership);

// Authenticated user operations
router.get('/user/:userId', firebaseAuth, membershipController.getUserMemberships);

module.exports = router;
