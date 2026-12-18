const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRequestDocumentReader } = require('../services/requestDocumentReader');

process.env.APP_ENV = 'testing';
process.env.FIREBASE_PROJECT_ID = 'univillage-testing-a640c';
const { db } = require('../firebase/firebase-config');
const { catalogWithStockAlerts } = require('../services/productStockService');

test('request-scoped duplicate reads are coalesced and fresh requests reread data', async () => {
  let reads = 0;
  const collection = { doc: id => ({ get: async () => ({ id, version: ++reads }) }) };
  const reader = createRequestDocumentReader(collection);
  const result = await Promise.all([reader.get('a'), reader.get('a'), reader.get('b')]);
  assert.equal(reads, 2);
  assert.equal(result[0], result[1]);
  await createRequestDocumentReader(collection).get('a');
  assert.equal(reads, 3);
});

test('prefetch is deduplicated, bounded and does not abort on a missing lookup', async () => {
  let active = 0; let peak = 0; let calls = 0;
  const collection = { doc: id => ({ get: async () => {
    calls++; active++; peak = Math.max(peak, active);
    await new Promise(resolve => setImmediate(resolve)); active--;
    if (id === 'bad') throw new Error('unavailable');
    return { id };
  } }) };
  const reader = createRequestDocumentReader(collection);
  const ids = Array.from({ length: 45 }, (_, i) => `id${i}`);
  await reader.prime([...ids, 'bad', ...ids]);
  assert.equal(calls, 46);
  assert.ok(peak <= 20);
  assert.equal((await reader.get('id0')).id, 'id0');
  await assert.rejects(reader.get('bad'));
  assert.equal(calls, 46);
});

test('catalog stock alerts reuse each variant read and retain disabled/draft/sample semantics', async t => {
  const counts = new Map();
  const variants = { a: [{ name: '100g' }, { name: '250g' }], b: [{}], c: [{}], d: [{ name: 'Sample 50g' }] };
  const stockDocs = [
    { id: 'variant__a__v0', data: () => ({ quantity: 0 }) },
    { id: 'variant__a__v1', data: () => ({ quantity: 4 }) },
  ];
  t.mock.method(db, 'collection', name => {
    if (name === 'stockBalances') {
      return { select: () => ({ get: async () => ({ docs: stockDocs }) }), get: async () => ({ docs: stockDocs }) };
    }
    assert.equal(name, 'products');
    return { doc: id => ({ collection: name => ({ get: async () => {
      assert.equal(name, 'variants'); counts.set(id, (counts.get(id) || 0) + 1);
      return { docs: variants[id].map((data, i) => ({ id: `v${i}`, data: () => data })) };
    } }) }) };
  });
  const result = await catalogWithStockAlerts([
    { id: 'a', name: 'Ghee', status: 'active', images: { main: 'image' } },
    { id: 'b', status: 'disabled' },
    { id: 'c', status: 'draft' },
    { id: 'd', name: 'Sample Ghee', status: 'active', isSample: true },
  ]);
  assert.deepEqual([...counts.values()], [1, 1, 1, 1]);
  assert.deepEqual(result.products.map(p => p.stockStatus), ['low_stock', 'out_of_stock', 'out_of_stock', 'out_of_stock']);
  assert.deepEqual(result.outOfStockVariants, [{ product: 'Ghee', variant: '100g', image: 'image' }]);
});

test('bulk variants use bounded concurrent reads without downloading product payloads', async t => {
  const { getAllVariants } = require('../controllers/VariantController');
  let active = 0; let peak = 0; let projected = false;
  const products = Array.from({ length: 23 }, (_, i) => ({ id: `p${i}`, ref: { collection: () => ({ get: async () => {
    active++; peak = Math.max(peak, active); await new Promise(resolve => setImmediate(resolve)); active--;
    return { docs: [{ id: `v${i}`, data: () => ({ weight: '100g' }) }] };
  } }) } }));
  const balanceDocs = Array.from({ length: 23 }, (_, i) => ({
    id: `variant__p${i}__v${i}`,
    data: () => ({ quantity: i }),
  }));
  t.mock.method(db, 'collection', name => {
    if (name === 'stockBalances') {
      return { select: () => ({ get: async () => ({ docs: balanceDocs }) }), get: async () => ({ docs: balanceDocs }) };
    }
    return { select: (...fields) => { projected = fields.length === 0; return { get: async () => ({ docs: products }) }; } };
  });
  let result; let status;
  await getAllVariants({}, { status(code) { status = code; return this; }, json(value) { result = value; return this; } });
  assert.equal(status, 200);
  assert.equal(projected, true);
  assert.equal(result.length, 23);
  assert.equal(result[22].productId, 'p22');
  assert.equal(result[22].packagedStock, 22);
  assert.equal(result[22].units_in_stock, undefined);
  assert.ok(peak > 1 && peak <= 10);
});

test('dashboard counts users without fetching user documents and preserves the revenue and stock response', async t => {
  const router = require('../routes/dashboard');
  const date = new Date();
  const dateStamp = { toDate: () => date };
  const snap = docs => ({ docs, size: docs.length, forEach: cb => docs.forEach(cb) });
  const product = { id: 'p', data: () => ({ name: 'Ghee', status: 'active', category: 'Food', images: { main: 'image' } }) };
  const variant = { id: 'v', data: () => ({ name: '250g', price: 125 }) };
  const order = { id: 'o', data: () => ({ createdAt: dateStamp, status: 'Out for Delivery', userId: 'u', items: [{ productId: 'p', variantId: 'v', quantity: 2, unit_price: 100 }] }) };
  const reads = [];
  t.mock.method(db, 'collection', name => {
    if (name === 'users') return { count: () => ({ get: async () => { reads.push('user-count'); return { data: () => ({ count: 5000 }) }; } }), get: () => { throw new Error('Unbounded users download'); } };
    if (name === 'orders') return { select: (...fields) => ({ get: async () => { reads.push(fields); return snap([order]); } }) };
    if (name === 'stockBalances') return { select: () => ({ get: async () => snap([{ id: 'variant__p__v', data: () => ({ quantity: 0 }) }]) }) };
    if (name === 'products') return {
      select: () => ({ get: async () => snap([product]) }),
      doc: () => ({ collection: () => ({ get: async () => snap([variant]) }) }),
    };
    throw new Error(`Unexpected collection: ${name}`);
  });
  const handler = router.stack.find(layer => layer.route?.path === '/stats').route.stack.at(-1).handle;
  let result; let status;
  await handler({ query: {} }, { status(code) { status = code; return this; }, json(value) { result = value; return this; } });
  assert.equal(status, 200);
  assert.ok(reads.includes('user-count'));
  assert.equal(result.totalCustomers, 5000);
  assert.equal(result.totalOrders, 1);
  assert.equal(result.totalRevenue, 200);
  assert.equal(result.orderStatusCounts['out for delivery'], 1);
  assert.deepEqual(result.outOfStockVariants, [{ product: 'Ghee', variant: '250g', image: 'image' }]);
});

test('createRequestDocumentReader.prime batches up to 100 refs via firestore.getAll with fieldMask', async () => {
  const { createRequestDocumentReader } = require('../services/requestDocumentReader');
  const getAllBatches = [];
  let singleDocReads = 0;

  const collection = {
    doc: id => ({
      id,
      get: async () => {
        singleDocReads += 1;
        return { id, exists: true, data: () => ({ name: id }) };
      },
    }),
    firestore: {
      getAll: async (...args) => {
        const last = args.at(-1);
        const hasMask = last && !last.id && Array.isArray(last.fieldMask);
        const refs = hasMask ? args.slice(0, -1) : args;
        getAllBatches.push({
          size: refs.length,
          fieldMask: hasMask ? last.fieldMask : null,
        });
        return refs.map(ref => ({
          id: ref.id,
          exists: true,
          data: () => ({ name: `Name-${ref.id}` }),
        }));
      },
    },
  };

  const ids = Array.from({ length: 205 }, (_, i) => `doc-${i + 1}`);
  const reader = createRequestDocumentReader(collection, ['name', 'email']);
  await reader.prime([...ids, 'doc-1', '', null, 'doc-205']);

  assert.deepEqual(
    getAllBatches.map(b => b.size),
    [100, 100, 5]
  );
  assert.ok(getAllBatches.every(b => JSON.stringify(b.fieldMask) === JSON.stringify(['name', 'email'])));

  const first = await reader.get('doc-1');
  const lastDoc = await reader.get('doc-205');
  assert.equal(first.data().name, 'Name-doc-1');
  assert.equal(lastDoc.data().name, 'Name-doc-205');
  assert.equal(singleDocReads, 0);
});

test('GET /api/dashboard/stats coalesces concurrent identical requests into one Firestore read pass', async () => {
  const { db } = require('../firebase/firebase-config');
  const dashRouter = require('../routes/dashboard');
  const origCollection = db.collection;
  const counts = { userCount: 0, orders: 0, products: 0, variants: 0 };

  try {
    const prodDoc = {
      id: 'prod-1',
      data: () => ({ name: 'Mustard Oil', status: 'active' }),
      ref: {
        collection: () => ({
          select() { return this; },
          get: async () => {
            counts.variants += 1;
            return { docs: [{ id: 'v1', data: () => ({ weight: '1L', price: 400 }) }] };
          },
        }),
      },
    };

    const now = new Date();
    const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`;
    const todayStr = now.toISOString().slice(0, 10);

    const orderDocs = [{
      id: 'ord-1',
      data: () => ({
        createdAt: { toDate: () => now },
        status: 'delivered',
        total_amount: 400,
        items: [{ productId: 'prod-1', product_id: 'prod-1', variantId: 'v1', variant_id: 'v1', weight: '1L', quantity: 1, price: 400 }],
      }),
    }];
    const orderSnap = {
      size: orderDocs.length,
      docs: orderDocs,
      forEach: fn => orderDocs.forEach(fn),
    };
    const variantDocs = [{ id: 'v1', data: () => ({ weight: '1L', price: 400 }) }];
    const variantSnap = {
      size: variantDocs.length,
      docs: variantDocs,
      forEach: fn => variantDocs.forEach(fn),
    };

    db.collection = name => {
      if (name === 'stockBalances') {
        return {
          select() { return this; },
          get: async () => ({
            docs: [{ id: 'variant__prod-1__v1', data: () => ({ quantity: 10 }) }],
          }),
        };
      }
      if (name === 'users') {
        return {
          count: () => ({
            get: async () => {
              counts.userCount += 1;
              return { data: () => ({ count: 120 }) };
            },
          }),
        };
      }
      if (name === 'orders') {
        return {
          where() { return this; },
          select() { return this; },
          get: async () => {
            counts.orders += 1;
            await new Promise(resolve => setTimeout(resolve, 25));
            return orderSnap;
          },
        };
      }
      if (name === 'products') {
        return {
          select() { return this; },
          get: async () => {
            counts.products += 1;
            return { docs: [prodDoc], size: 1, forEach: fn => [prodDoc].forEach(fn) };
          },
          doc: id => ({
            id,
            collection: sub => {
              assert.equal(sub, 'variants');
              return {
                select() { return this; },
                get: async () => {
                  counts.variants += 1;
                  return variantSnap;
                },
              };
            },
          }),
        };
      }
      throw new Error(`Unexpected collection: ${name}`);
    };

    const handler = dashRouter.stack.find(layer => layer.route?.path === '/stats').route.stack.at(-1).handle;
    const mkRes = () => ({
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(val) { this.body = val; return this; },
    });
    const res1 = mkRes();
    const res2 = mkRes();

    await Promise.all([
      handler({ query: { startDate: monthStart, endDate: todayStr } }, res1),
      handler({ query: { startDate: monthStart, endDate: todayStr } }, res2),
    ]);

    assert.deepEqual(counts, { userCount: 1, orders: 1, products: 1, variants: 1 });
    assert.equal(res1.statusCode, 200);
    assert.equal(res2.statusCode, 200);
    assert.deepEqual(res1.body, res2.body);
    assert.equal(res1.body.totalCustomers, 120);
    assert.equal(res1.body.totalOrders, 1);
    assert.equal(res1.body.orderStatusCounts.delivered, 1);
    assert.equal(res1.body.totalRevenue, 400);
  } finally {
    db.collection = origCollection;
  }
});

test('adminController.getAllUsers ?view=members pre-filters members before calling auth.getUsers', async () => {
  const { db, auth } = require('../firebase/firebase-config');
  const adminController = require('../controllers/adminController');
  const origCollection = db.collection;
  const origGetUsers = auth.getUsers;
  let selectedFields = null;
  let authRequestedUids = [];

  try {
    const userDocs = [
      { id: 'u-mem', data: () => ({ isMember: true, name: 'Active Member', phone: '9876543210' }) },
      { id: 'u-kp', data: () => ({ isKpMember: true, name: 'Legacy Member', phone: '9876500000' }) },
      { id: 'u-non', data: () => ({ isMember: false, isKpMember: false, name: 'Plain Customer', phone: '9000000000' }) },
    ];

    db.collection = name => {
      assert.equal(name, 'users');
      return {
        select(...fields) {
          selectedFields = fields;
          return this;
        },
        get: async () => ({ docs: userDocs }),
      };
    };

    auth.getUsers = async identifiers => {
      authRequestedUids = identifiers.map(item => item.uid);
      return {
        users: identifiers.map(item => ({
          uid: item.uid,
          phoneNumber: `+91${item.uid === 'u-mem' ? '9876543210' : '9876500000'}`,
        })),
      };
    };

    const res = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(val) { this.body = val; return this; },
    };

    await adminController.getAllUsers({ query: { view: 'members' } }, res);

    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(selectedFields) && selectedFields.includes('isMember') && selectedFields.includes('uvm'));
    assert.deepEqual(authRequestedUids, ['u-mem', 'u-kp']);
    assert.deepEqual(res.body.map(u => u.id), ['u-mem', 'u-kp']);
  } finally {
    db.collection = origCollection;
    auth.getUsers = origGetUsers;
  }
});

test('adminController.getCustomerWithOrders embeds membership without a second user read and batches products', async () => {
  const { db, auth } = require('../firebase/firebase-config');
  const adminController = require('../controllers/adminController');
  const origCollection = db.collection;
  const origGetUsers = auth.getUsers;
  let userDocReads = 0;
  let productDocGets = 0;
  const productGetAllBatches = [];

  try {
    const futureEnd = new Date(Date.now() + 86400_000 * 30).toISOString();
    const productsCollection = {
      doc: id => ({
        id,
        get: async () => {
          productDocGets += 1;
          return { exists: true, id, data: () => ({}) };
        },
      }),
      firestore: {
        getAll: async (...args) => {
          const last = args.at(-1);
          const hasMask = last && !last.id && Array.isArray(last.fieldMask);
          const refs = hasMask ? args.slice(0, -1) : args;
          productGetAllBatches.push({
            ids: refs.map(r => r.id),
            fieldMask: hasMask ? last.fieldMask : null,
          });
          return refs.map(r => ({
            id: r.id,
            exists: true,
            data: () => ({ name: 'A2 Ghee', images: { main: 'https://cdn.test/ghee.jpg' } }),
          }));
        },
      },
    };

    const orderDoc = {
      id: 'ord-101',
      data: () => ({
        userId: 'cust-1',
        status: 'delivered',
        total_amount: 950,
        createdAt: '2026-04-01T10:00:00Z',
        items: [
          { productId: 'p-ghee', variantName: '250ml', quantity: 1, price: 450 },
          { productId: 'p-ghee', variantName: '500ml', quantity: 1, price: 500 },
        ],
      }),
    };

    db.collection = name => {
      if (name === 'users') {
        return {
          doc: id => ({
            get: async () => {
              userDocReads += 1;
              return {
                id,
                exists: true,
                data: () => ({
                  name: 'Ananya',
                  email: 'ananya@example.com',
                  isMember: true,
                  membershipEnd: futureEnd,
                  uvm: 'UVM-999',
                  discountPercentage: 10,
                }),
              };
            },
          }),
        };
      }
      if (name === 'orders') {
        return {
          where: field => ({
            get: async () => ({ docs: field === 'userId' ? [orderDoc] : [] }),
          }),
        };
      }
      if (name === 'products') {
        return productsCollection;
      }
      throw new Error(`Unexpected collection: ${name}`);
    };

    auth.getUsers = async identifiers => ({
      users: identifiers.map(i => ({ uid: i.uid, phoneNumber: '+919988776655', email: 'ananya@example.com' })),
    });

    const res = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(val) { this.body = val; return this; },
    };

    await adminController.getCustomerWithOrders(
      { params: { customerId: 'cust-1' }, user: { isAdmin: true } },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(userDocReads, 1);
    assert.equal(productDocGets, 0);
    assert.deepEqual(productGetAllBatches, [
      { ids: ['p-ghee'], fieldMask: ['name', 'images', 'image', 'imageUrl'] },
    ]);
    assert.equal(res.body.membership?.active, true);
    assert.equal(res.body.membership?.uvm, 'UVM-999');
    assert.equal(res.body.orders.length, 1);
    assert.equal(res.body.orders[0].items[0].image, 'https://cdn.test/ghee.jpg');
    assert.equal(res.body.orders[0].items[1].image, 'https://cdn.test/ghee.jpg');
  } finally {
    db.collection = origCollection;
    auth.getUsers = origGetUsers;
  }
});

test('adminController combo CRUD routes preserve combo structure without client Firestore SDK', async t => {
  const { db } = require('../firebase/firebase-config');
  const adminController = require('../controllers/adminController');
  const origCollection = db.collection;
  const store = new Map();
  t.mock.method(db, 'doc', path => ({ path }));
  t.mock.method(db, 'getAll', async (...refs) => refs.map(() => ({ exists: true })));

  try {
    db.collection = name => {
      assert.equal(name, 'combos');
      return {
        add: async doc => {
          const id = `combo-${store.size + 1}`;
          store.set(id, { ...doc });
          return { id };
        },
        doc: rawId => {
          const id = rawId || `combo-${store.size + 1}`;
          return {
            id,
            get: async () => ({ id, exists: store.has(id), data: () => store.get(id) }),
            set: async doc => {
              store.set(id, { ...doc });
            },
            update: async patch => {
              store.set(id, { ...(store.get(id) || {}), ...patch });
            },
            delete: async () => {
              store.delete(id);
            },
            collection: sub => {
              assert.equal(sub, 'stockHistory');
              return {
                doc: () => ({ set: async () => {} }),
                add: async () => ({ id: 'hist-new' }),
                orderBy: () => ({
                  get: async () => ({
                    docs: [{
                      id: 'hist-1',
                      data: () => ({
                        changeType: 'manual_adjustment',
                        previousStock: 0,
                        changeQuantity: 5,
                        newStock: 5,
                        referenceId: 'init',
                        timestamp: '2026-04-01T10:00:00Z',
                      }),
                    }],
                  }),
                }),
              };
            },
          };
        },
      };
    };

    const mkRes = () => ({
      statusCode: 200,
      body: null,
      ended: false,
      status(code) { this.statusCode = code; return this; },
      json(val) { this.body = val; return this; },
      end() { this.ended = true; return this; },
    });

    const invalidRes = mkRes();
    await adminController.createCombo({ body: { name: 'Missing Slug' } }, invalidRes);
    assert.equal(invalidRes.statusCode, 400);
    const invalidPrice = mkRes();
    await adminController.createCombo({ body: { name: 'Invalid', slug: 'invalid', pricing: { comboPrice: -1 }, items: [] } }, invalidPrice);
    assert.equal(invalidPrice.statusCode, 400);

    const createRes = mkRes();
    await adminController.createCombo(
      {
        body: {
          name: 'Morning Wellness Pack',
          slug: 'morning-wellness-pack',
          items: [{ productId: 'p1', variantId: 'v1', quantity: 1 }],
          pricing: { comboPrice: 799, originalTotalPrice: 899, gstPercentage: 5 },
          status: 'active',
        },
      },
      createRes
    );
    assert.equal(createRes.statusCode, 201);
    assert.equal(store.get(createRes.body.id).name, 'Morning Wellness Pack');

    const updateRes = mkRes();
    await adminController.updateCombo(
      { params: { comboId: createRes.body.id }, body: { pricing: { comboPrice: 749 } } },
      updateRes
    );
    assert.equal(updateRes.statusCode, 200);
    assert.equal(updateRes.body.updated, true);
    const stockUpdate = mkRes();
    await adminController.updateCombo({ params: { comboId: createRes.body.id }, body: { units_in_stock: 999 } }, stockUpdate);
    assert.equal(stockUpdate.statusCode, 400);
    assert.equal(store.get(createRes.body.id).pricing.gstPercentage, 5);

    const histRes = mkRes();
    await adminController.getComboStockHistory({ params: { comboId: createRes.body.id } }, histRes);
    assert.equal(histRes.statusCode, 200);
    assert.equal(histRes.body.length, 1);
    assert.equal(histRes.body[0].changeQuantity, 5);

    const delRes = mkRes();
    await adminController.deleteCombo({ params: { comboId: createRes.body.id } }, delRes);
    assert.equal(delRes.statusCode, 204);
    assert.equal(delRes.ended, true);
    assert.equal(store.has(createRes.body.id), false);
  } finally {
    db.collection = origCollection;
  }
});
