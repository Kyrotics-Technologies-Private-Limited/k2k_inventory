const express = require('express');
const router = express.Router();
const catalogController = require('../controllers/catalogController');
const firebaseAuth = require('../middleware/firebaseAuth');
const requireAdmin = require('../middleware/requireAdmin');
const { db } = require('../firebase/firebase-config');
const { getComboAvailability } = require('../services/checkoutStockService');

router.get('/manifest', catalogController.getManifest);
router.get('/combo-availability', async (req, res) => {
  const { docs } = await db.collection('combos').select('items', 'status').get();
  const active = docs.filter(doc => (doc.data().status ?? 'active') === 'active');
  const counts = await getComboAvailability(active.map(doc => doc.data()));
  res.json({
    availability: active.map((doc, index) => ({
      id: doc.id,
      units: counts[index],
      inStock: counts[index] > 0,
    })),
  });
});
router.post('/manifest/rebuild', [firebaseAuth, requireAdmin], catalogController.rebuildManifest);

module.exports = router;
