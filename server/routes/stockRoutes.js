const router = require('express').Router();
const stock = require('../services/warehouseStockService');
const { db } = require('../firebase/firebase-config');
const { getComboAvailability } = require('../services/checkoutStockService');

router.get('/combo-availability', async (req, res) => {
  const { docs } = await db.collection('combos').select('items').get();
  const counts = await getComboAvailability(docs.map(doc => doc.data()));
  res.json({
    availability: docs.map((doc, index) => ({
      id: doc.id,
      units: counts[index],
      inStock: counts[index] > 0,
    })),
  });
});

router.get('/balances', async (req, res) => {
  res.json({ balances: await stock.getBalances() });
});

router.get('/movements', async (req, res) => {
  res.json(await stock.getMovements(req.query.after, req.query.productionDate, {
    startDate: req.query.startDate,
    endDate: req.query.endDate,
    limit: req.query.limit,
    pipeline: req.query.pipeline,
  }));
});

router.get('/oil-cake-sales', async (req, res) => {
  res.json(await stock.getOilCakeSales({
    after: req.query.after,
    startDate: req.query.startDate,
    endDate: req.query.endDate,
    limit: req.query.limit,
    exportAll: req.query.all === 'true',
  }));
});

router.put('/oil-cake-sales/:saleId', async (req, res) => {
  res.json(await stock.updateOilCakeSale(req.params.saleId, req.body, req.user.uid));
});

router.post('/movements', async (req, res) => {
  const result = await stock.postMovement(req.body, req.user.uid);
  res.status(result.replayed ? 200 : 201).json(result);
});

router.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof stock.StockError) {
    return res.status(error.status).json({ error: error.message });
  }
  console.error('Warehouse stock request failed:', error.message);
  return res.status(500).json({ error: 'Warehouse stock request failed.' });
});

module.exports = router;
