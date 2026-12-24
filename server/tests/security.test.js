const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

// Set testing environment flags before requiring modules
process.env.APP_ENV = 'testing';
process.env.MEMBERSHIP_COUPON_ENCRYPTION_KEY = '01'.repeat(32);
process.env.FIREBASE_PROJECT_ID = 'univillage-testing-a640c';
process.env.FIREBASE_STORAGE_BUCKET = 'univillage-testing-a640c.firebasestorage.app';
process.env.PORT = '8089';

const {
  validateProjectIsolation,
  FORBIDDEN_PRODUCTION_ID,
  REQUIRED_TESTING_ID,
  admin,
  db,
} = require('../firebase/firebase-config');

// Mock Firestore collection calls so all unit tests run offline without network access
db.collection = (colName) => ({
  doc: (docId) => ({
    get: async () => {
      if (colName === 'admin' && docId === 'verified_firestore_admin') {
        return { exists: true, data: () => ({ role: 'admin', isAdmin: true }) };
      }
      if (colName === 'admin' && docId === 'inactive_admin') {
        return { exists: true, data: () => ({ role: 'customer', isAdmin: false }) };
      }
      if (colName === 'users' && docId === 'verified_firestore_admin') {
        return { exists: true, data: () => ({ role: 'admin', isAdmin: true }) };
      }
      if (colName === 'users' && ['canonical_member', 'legacy_member', 'expired_member', 'cust_normal_123'].includes(docId)) {
        return {
          exists: true,
          data: () => ({
            ...(docId === 'legacy_member' ? { isKpMember: true } : { isMember: true }),
            membershipType: 'quarterly',
            membershipStart: '2020-01-01T00:00:00.000Z',
            membershipEnd: { toDate: () => new Date(docId === 'expired_member' ? 0 : '2099-01-01') },
            discountPercentage: 12,
            uvm: 'test-uvm',
            membershipPaymentId: 'test-payment',
            membershipRefundReview: { status: 'needs_review', refundId: 'test-refund', paymentId: 'older-payment' },
            email: 'private@example.test',
          }),
        };
      }
      if (colName === 'products') {
        return { exists: true, data: () => ({ name: 'Test Product', status: 'active' }) };
      }
      return { exists: false, data: () => ({}) };
    },
    set: async () => {},
    update: async () => {},
    delete: async () => {},
    collection: () => ({
      get: async () => ({ docs: [] }),
      add: async () => ({ id: 'mock_sub_id' }),
      doc: (subDocId) => ({
        id: subDocId || 'var_test_123',
        get: async () => ({
          id: subDocId || 'var_test_123',
          exists: true,
          data: () => ({ units_in_stock: 10, price: 500 }),
        }),
        update: async () => {},
        delete: async () => {},
      }),
    }),
  }),
  get: async () => ({ docs: [] }),
  where: () => ({
    get: async () => ({ docs: [] }),
    select: () => ({ get: async () => ({ docs: [] }) }),
  }),
  orderBy: () => ({
    get: async () => ({ docs: [] }),
  }),
  add: async () => ({ id: 'mock_doc_id' }),
});

db.collectionGroup = (groupName) => ({
  get: async () => ({
    docs: [
      {
        id: 'var_test_123',
        ref: {
          parent: {
            parent: { id: 'prod_test_456' }
          }
        },
        data: () => ({ name: '500g Jar', weight: '500g', price: 450, units_in_stock: 25 })
      }
    ]
  })
});

const firebaseAuth = require('../middleware/firebaseAuth');
const requireAdmin = require('../middleware/requireAdmin');
const app = require('../index');

// Pure in-memory HTTP simulation function (zero TCP sockets / loopback required)
function dispatch(appInstance, options) {
  return new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = options.method || 'GET';
    req.url = options.url;
    req.headers = {};
    if (options.headers) {
      for (const [k, v] of Object.entries(options.headers)) {
        req.headers[k.toLowerCase()] = v;
      }
    }
    req.body = options.body || {};

    const res = new EventEmitter();
    res.statusCode = 200;
    res._headers = {};
    res.setHeader = (k, v) => {
      res._headers[k.toLowerCase()] = v;
    };
    res.getHeader = (k) => res._headers[k.toLowerCase()];
    res.status = (code) => {
      res.statusCode = code;
      return res;
    };
    res.send = (body) => {
      res.body = body;
      resolve({ status: res.statusCode, headers: res._headers, body });
    };
    res.json = (body) => {
      res.body = body;
      resolve({ status: res.statusCode, headers: res._headers, body });
    };
    res.end = (chunk) => {
      if (chunk) res.body = chunk;
      resolve({ status: res.statusCode, headers: res._headers, body: res.body });
    };

    appInstance.handle(req, res, (err) => {
      if (err) {
        resolve({ status: 500, headers: res._headers, error: err.message });
      } else {
        resolve({ status: 404, headers: res._headers, body: 'Not Found' });
      }
    });
  });
}

describe('PHASE 1B: Firebase Project Isolation Tests', () => {
  it('should reject missing project ID with a clear error', () => {
    assert.throws(
      () => validateProjectIsolation('', 'testing'),
      /FIREBASE_PROJECT_ID is required/
    );
    assert.throws(
      () => validateProjectIsolation(undefined, 'testing'),
      /FIREBASE_PROJECT_ID is required/
    );
  });

  it('should strictly reject production project ID in testing mode', () => {
    assert.throws(
      () => validateProjectIsolation(FORBIDDEN_PRODUCTION_ID, 'testing'),
      /Production project ID \(univillage-503009\) is strictly forbidden in testing mode/
    );
  });

  it('should reject unknown project ID in testing mode', () => {
    assert.throws(
      () => validateProjectIsolation('random-unknown-project', 'testing'),
      /Invalid Firebase project ID for testing: 'random-unknown-project'/
    );
  });

  it('should accept valid testing project ID in testing mode', () => {
    assert.doesNotThrow(() =>
      validateProjectIsolation(REQUIRED_TESTING_ID, 'testing')
    );
  });
});

describe('PHASE 1D: Firebase Authentication Middleware Tests', () => {
  function createMockRes() {
    return {
      statusCode: null,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        this.body = data;
        return this;
      },
    };
  }

  it('should return 401 when Authorization header is missing', async () => {
    const req = { headers: {} };
    const res = createMockRes();
    let nextCalled = false;

    await firebaseAuth(req, res, () => { nextCalled = true; });

    assert.equal(res.statusCode, 401);
    assert.match(res.body.error, /No token provided/);
    assert.equal(nextCalled, false);
  });

  it('should return 401 when Authorization header is malformed', async () => {
    const req = { headers: { authorization: 'Basic 123456' } };
    const res = createMockRes();
    let nextCalled = false;

    await firebaseAuth(req, res, () => { nextCalled = true; });

    assert.equal(res.statusCode, 401);
    assert.match(res.body.error, /No token provided/);
    assert.equal(nextCalled, false);
  });

  it('should return 401 when Bearer token is empty', async () => {
    const req = { headers: { authorization: 'Bearer   ' } };
    const res = createMockRes();
    let nextCalled = false;

    await firebaseAuth(req, res, () => { nextCalled = true; });

    assert.equal(res.statusCode, 401);
    assert.match(res.body.error, /Malformed authorization header/);
    assert.equal(nextCalled, false);
  });

  it('should return 401 when verifyIdToken rejects invalid token', async () => {
    const originalVerify = admin.auth().verifyIdToken;
    admin.auth().verifyIdToken = async () => {
      const err = new Error('Token is expired or invalid');
      err.code = 'auth/id-token-expired';
      throw err;
    };

    try {
      const req = { headers: { authorization: 'Bearer invalid.test.token' } };
      const res = createMockRes();
      let nextCalled = false;

      await firebaseAuth(req, res, () => { nextCalled = true; });

      assert.equal(res.statusCode, 401);
      assert.match(res.body.error, /Invalid or expired token/);
      assert.equal(nextCalled, false);
    } finally {
      admin.auth().verifyIdToken = originalVerify;
    }
  });

  it('should attach verified user and proceed to next() on valid token', async () => {
    const originalVerify = admin.auth().verifyIdToken;
    admin.auth().verifyIdToken = async (token) => {
      if (token === 'valid.customer.token') {
        return {
          uid: 'cust_123',
          email: 'customer@example.com',
          role: 'customer',
          isAdmin: false,
        };
      }
      throw new Error('Unexpected token');
    };

    try {
      const req = { headers: { authorization: 'Bearer valid.customer.token' } };
      const res = createMockRes();
      let nextCalled = false;

      await firebaseAuth(req, res, () => { nextCalled = true; });

      assert.equal(nextCalled, true);
      assert.equal(req.user.uid, 'cust_123');
      assert.equal(req.user.email, 'customer@example.com');
      assert.equal(req.user.isAdmin, false);
    } finally {
      admin.auth().verifyIdToken = originalVerify;
    }
  });
});

describe('PHASE 1E: Administrator Authorization Middleware Tests', () => {
  function createMockRes() {
    return {
      statusCode: null,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        this.body = data;
        return this;
      },
    };
  }

  it('should return 401 if req.user is absent', async () => {
    const req = {};
    const res = createMockRes();
    let nextCalled = false;

    await requireAdmin(req, res, () => { nextCalled = true; });

    assert.equal(res.statusCode, 401);
    assert.match(res.body.error, /Authentication required/);
    assert.equal(nextCalled, false);
  });

  it('should immediately authorize user with role: admin custom claim', async () => {
    const req = { user: { uid: 'admin_1', role: 'admin' } };
    const res = createMockRes();
    let nextCalled = false;

    await requireAdmin(req, res, () => { nextCalled = true; });

    assert.equal(nextCalled, true);
    assert.equal(req.user.isAdmin, true);
  });

  it('should immediately authorize user with isAdmin: true custom claim', async () => {
    const req = { user: { uid: 'admin_2', isAdmin: true } };
    const res = createMockRes();
    let nextCalled = false;

    await requireAdmin(req, res, () => { nextCalled = true; });

    assert.equal(nextCalled, true);
    assert.equal(req.user.isAdmin, true);
  });

  it('should authorize user with verified Firestore admin record fallback', async () => {
    const req = { user: { uid: 'verified_firestore_admin' } };
    const res = createMockRes();
    let nextCalled = false;

    await requireAdmin(req, res, () => { nextCalled = true; });

    assert.equal(nextCalled, true);
    assert.equal(req.user.isAdmin, true);
  });

  it('should return 403 Forbidden when user is a customer with no admin claims or docs', async () => {
    const req = { user: { uid: 'regular_cust', role: 'customer', isAdmin: false } };
    const res = createMockRes();
    let nextCalled = false;

    await requireAdmin(req, res, () => { nextCalled = true; });

    assert.equal(res.statusCode, 403);
    assert.match(res.body.error, /Administrator privileges required/);
    assert.equal(nextCalled, false);
  });
});

describe('PHASE 1F & 1H: Route Security and CORS Integration Tests', () => {
  it('GET /health should return 200 OK without authentication', async () => {
    const res = await dispatch(app, { url: '/health' });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'healthy');
  });

  it('POST /api/products/create should reject unauthenticated request with 401', async () => {
    const res = await dispatch(app, {
      method: 'POST',
      url: '/api/products/create',
      body: { name: 'Unauthorized Product' },
    });
    assert.equal(res.status, 401);
  });

  it('PUT /api/products/123 should reject unauthenticated request with 401', async () => {
    const res = await dispatch(app, {
      method: 'PUT',
      url: '/api/products/123',
      body: { name: 'Unauthorized Update' },
    });
    assert.equal(res.status, 401);
  });

  it('DELETE /api/products/123 should reject unauthenticated request with 401', async () => {
    const res = await dispatch(app, {
      method: 'DELETE',
      url: '/api/products/123',
    });
    assert.equal(res.status, 401);
  });

  it('PATCH /api/products/123/status should reject unauthenticated request with 401', async () => {
    const res = await dispatch(app, {
      method: 'PATCH',
      url: '/api/products/123/status',
      body: { status: 'hidden' },
    });
    assert.equal(res.status, 401);
  });

  it('POST /api/variants/prod123/createVariant should reject unauthenticated request with 401', async () => {
    const res = await dispatch(app, {
      method: 'POST',
      url: '/api/variants/prod123/createVariant',
      body: { price: 100 },
    });
    assert.equal(res.status, 401);
  });

  it('PUT /api/variants/prod123/updateVariant/var456 should reject unauthenticated request with 401', async () => {
    const res = await dispatch(app, {
      method: 'PUT',
      url: '/api/variants/prod123/updateVariant/var456',
      body: { units_in_stock: 0 },
    });
    assert.equal(res.status, 401);
  });

  it('DELETE /api/variants/prod123/deleteVariant/var456 should reject unauthenticated request with 401', async () => {
    const res = await dispatch(app, {
      method: 'DELETE',
      url: '/api/variants/prod123/deleteVariant/var456',
    });
    assert.equal(res.status, 401);
  });

  it('GET /api/dashboard/stats should reject unauthenticated request with 401', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/dashboard/stats',
    });
    assert.equal(res.status, 401);
  });

  it('GET /api/admin/users should reject unauthenticated request with 401', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/admin/users',
    });
    assert.equal(res.status, 401);
  });

  it('GET /api/admin/customers/cust123 should reject unauthenticated request with 401', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/admin/customers/cust123',
    });
    assert.equal(res.status, 401);
  });

  it('GET /api/admin/reports/invoices should reject unauthenticated request with 401', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/admin/reports/invoices',
    });
    assert.equal(res.status, 401);
  });

  it('POST /api/auth/admin/signup should reject unauthenticated self-registration with 401', async () => {
    const res = await dispatch(app, {
      method: 'POST',
      url: '/api/auth/admin/signup',
      body: { email: 'hacker@test.com', name: 'Hacker', uid: 'hack123' },
    });
    assert.equal(res.status, 401);
  });

  it('POST /api/membership should reject unauthenticated tier creation with 401', async () => {
    const res = await dispatch(app, {
      method: 'POST',
      url: '/api/membership',
      body: { type: 'Free VIP', price: 0 },
    });
    assert.equal(res.status, 401);
  });

  it('CORS should allow approved testing frontend origin', async () => {
    const res = await dispatch(app, {
      url: '/health',
      headers: { Origin: 'https://univillage-inventory-testing.web.app' },
    });
    assert.equal(res.status, 200);
    assert.equal(
      res.headers['access-control-allow-origin'],
      'https://univillage-inventory-testing.web.app'
    );
  });

  it('CORS should reject or omit header for unauthorized browser origin', async () => {
    const res = await dispatch(app, {
      url: '/health',
      headers: { Origin: 'https://unauthorized-origin.com' },
    });
    assert.notEqual(
      res.headers['access-control-allow-origin'],
      'https://unauthorized-origin.com'
    );
  });
});

describe('PHASE 1G & 1J: Input Validation and Storage Safety Tests', () => {
  const variantController = require('../controllers/VariantController');
  const imageUploadController = require('../controllers/imageUploadController');

  function createMockRes() {
    return {
      statusCode: null,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        this.body = data;
        return this;
      },
    };
  }

  it('should reject units_in_stock on variant creation with 400', async () => {
    const req = {
      params: { productId: 'prod_1' },
      body: { units_in_stock: 10, price: 500 },
    };
    const res = createMockRes();

    await variantController.createVariant(req, res);
    assert.equal(res.statusCode, 400);
    assert.match(res.body.error, /Stock Management/);
  });

  it('should reject negative price with 400', async () => {
    const req = {
      params: { productId: 'prod_1' },
      body: { price: -100 },
    };
    const res = createMockRes();

    await variantController.createVariant(req, res);
    assert.equal(res.statusCode, 400);
    assert.match(res.body.error, /price must be a non-negative number/);
  });

  it('should reject discount > 100 with 400', async () => {
    const req = {
      params: { productId: 'prod_1' },
      body: { discount: 150 },
    };
    const res = createMockRes();

    await variantController.createVariant(req, res);
    assert.equal(res.statusCode, 400);
    assert.match(res.body.error, /discount must be between 0 and 100/);
  });

  it('should return 503 when uploading images and storage bucket is unavailable', async () => {
    const req = {
      file: {
        originalname: 'test.jpg',
        buffer: Buffer.from('fake-image-bytes'),
        mimetype: 'image/jpeg',
      },
    };
    const res = createMockRes();

    await imageUploadController.uploadMainImageHandler(req, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, 'STORAGE_UNAVAILABLE');
    assert.match(res.body.error, /Firebase Storage is unprovisioned or unavailable/);
  });
});

describe('PHASE 2A: Advanced Authorization and Privilege Escalation Prevention Tests', () => {
  const originalVerify = admin.auth().verifyIdToken;

  before(() => {
    // Mock token verification with distinct roles
    admin.auth().verifyIdToken = async (token) => {
      if (token === 'valid.customer.token') {
        return {
          uid: 'cust_normal_123',
          email: 'customer@example.com',
          role: 'customer',
          isAdmin: false,
        };
      }
      if (token === 'valid.admin.token') {
        return {
          uid: 'admin_legit_456',
          email: 'admin@univillage.in',
          role: 'admin',
          isAdmin: true,
        };
      }
      if (token === 'attacker.token') {
        return {
          uid: 'attacker_789',
          email: 'attacker@evil.com',
          role: 'customer',
          isAdmin: false,
        };
      }
      const err = new Error('Invalid token');
      err.code = 'auth/invalid-token';
      throw err;
    };
  });

  after(() => {
    admin.auth().verifyIdToken = originalVerify;
  });

  it('valid customer token attempting product creation returns 403 Forbidden', async () => {
    const res = await dispatch(app, {
      method: 'POST',
      url: '/api/products/create',
      headers: { authorization: 'Bearer valid.customer.token' },
      body: { name: 'Customer Attempted Product' },
    });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /Administrator privileges required/);
  });

  it('valid customer token attempting stock modification returns 403 Forbidden', async () => {
    const res = await dispatch(app, {
      method: 'PUT',
      url: '/api/variants/prod123/updateVariant/var456',
      headers: { authorization: 'Bearer valid.customer.token' },
      body: { units_in_stock: 999 },
    });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /Administrator privileges required/);
  });

  it('valid customer token attempting dashboard stats access returns 403 Forbidden', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/dashboard/stats',
      headers: { authorization: 'Bearer valid.customer.token' },
    });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /Administrator privileges required/);
  });

  it('valid customer token attempting admin creation returns 403 Forbidden', async () => {
    const res = await dispatch(app, {
      method: 'POST',
      url: '/api/auth/admin/signup',
      headers: { authorization: 'Bearer valid.customer.token' },
      body: { email: 'newadmin@test.com', name: 'New Admin', uid: 'user999' },
    });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /Administrator privileges required/);
  });

  it('valid customer token attempting admin user listing returns 403 Forbidden', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/admin/users',
      headers: { authorization: 'Bearer valid.customer.token' },
    });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /Administrator privileges required/);
  });

  it('restricts shipment refresh to admins and forwards only their bearer token', async t => {
    const axios = require('axios');
    const get = t.mock.method(axios, 'get', async () => ({ data: { tracking_number: 'MOCK' } }));
    const request = headers => dispatch(app, {
      method: 'POST', url: '/api/orders/test-order/track/refresh', headers,
    });
    assert.equal((await request({})).status, 401);
    assert.equal((await request({ authorization: 'Bearer valid.customer.token' })).status, 403);
    assert.equal(get.mock.callCount(), 0);
    const authorization = 'Bearer valid.admin.token';
    const result = await request({ authorization, 'x-forwarded-host': 'example.invalid' });
    assert.equal(result.status, 200);
    assert.equal(result.body.tracking_number, 'MOCK');
    const [url, options] = get.mock.calls[0].arguments;
    assert.equal(new URL(url).pathname, '/api/logistics/orders/test-order/track');
    assert.ok(!url.includes('example.invalid'));
    assert.deepEqual(options.headers, { Authorization: authorization });
    assert.equal(options.maxRedirects, 0);
    get.mock.mockImplementation(async () => { throw { response: { status: 403 } }; });
    assert.equal((await request({ authorization })).status, 403);
  });

  const shippingLabel = {
    orderId: 'test-order', awb: 'SF12345', fileType: 'pdf',
    labelUrl: 'https://storage.googleapis.com/labels/example.pdf?signature=mock',
  };
  const labelAdmin = { authorization: 'Bearer valid.admin.token' };
  const requestLabel = (headers = labelAdmin, body = {}, orderId = 'test-order', query = '') => dispatch(app, {
    method: 'POST', url: `/api/orders/${orderId}/shipping-label${query}`, headers, body,
  });

  it('restricts shipping labels to administrators and rejects caller-supplied shipment data', async t => {
    const axios = require('axios');
    const post = t.mock.method(axios, 'post', async () => ({ data: shippingLabel }));
    for (const [headers, status] of [
      [{}, 401], [{ authorization: 'Bearer invalid.token' }, 401],
      [{ authorization: 'Bearer valid.customer.token' }, 403],
    ]) {
      const response = await requestLabel(headers);
      assert.equal(response.status, status);
      assert.equal(response.headers['cache-control'], 'private, no-store');
    }
    assert.equal((await requestLabel(labelAdmin, { awb: 'arbitrary' })).status, 400);
    assert.equal((await requestLabel(labelAdmin, { labelUrl: 'https://evil.invalid' })).status, 400);
    assert.equal((await requestLabel(labelAdmin, [])).status, 400);
    assert.equal((await requestLabel(labelAdmin, {}, '%2F')).status, 400);
    assert.equal((await requestLabel(labelAdmin, {}, '%2E%2E')).status, 400);
    assert.equal((await requestLabel(labelAdmin, {}, 'test-order', '?awb=arbitrary')).status, 400);
    assert.equal(post.mock.callCount(), 0);
  });

  it('delegates to the exact Storefront shipping-label endpoint and returns the documented flat response', async t => {
    const axios = require('axios');
    const post = t.mock.method(axios, 'post', async () => ({ data: { ...shippingLabel, private: 'redacted' } }));
    const result = await requestLabel({ ...labelAdmin, 'x-forwarded-host': 'evil.invalid' });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, shippingLabel);
    assert.equal(result.headers['cache-control'], 'private, no-store');
    assert.equal(post.mock.callCount(), 1);
    const [url, payload, config] = post.mock.calls[0].arguments;
    assert.equal(new URL(url).pathname, '/api/orders/test-order/shipping-label');
    assert.ok(!url.includes('evil.invalid'));
    assert.deepEqual(payload, {});
    assert.deepEqual(config.headers, { Authorization: labelAdmin.authorization, 'Content-Type': 'application/json' });
    assert.equal(config.maxRedirects, 0);
    assert.equal(config.timeout, 35000);
    assert.equal(config.maxContentLength, 16384);
  });

  it('rejects mismatched orders, malformed AWBs and unsafe label URLs from Storefront', async t => {
    const post = t.mock.method(require('axios'), 'post', async () => ({ data: shippingLabel }));
    for (const invalid of [
      null, { success: true, data: shippingLabel },
      { ...shippingLabel, orderId: 'other-order' }, { ...shippingLabel, awb: '' },
      { ...shippingLabel, awb: 'SF/123' }, { ...shippingLabel, fileType: 'prn' },
      { ...shippingLabel, labelUrl: 'https://evil.invalid/labels/a.pdf' },
      { ...shippingLabel, labelUrl: 'https://storage.googleapis.com.evil.invalid/labels/a.pdf' },
      { ...shippingLabel, labelUrl: 'http://storage.googleapis.com/labels/a.pdf' },
      { ...shippingLabel, labelUrl: 'https://user:pass@storage.googleapis.com/labels/a.pdf' },
      { ...shippingLabel, labelUrl: 'https://storage.googleapis.com/labels/a.pdf#fragment' },
      { ...shippingLabel, labelUrl: 'https://storage.googleapis.com/labels/' },
    ]) {
      post.mock.mockImplementation(async () => ({ data: invalid }));
      const response = await requestLabel();
      assert.equal(response.status, 502);
      assert.equal(response.headers['cache-control'], 'private, no-store');
      assert.equal(response.body.labelUrl, undefined);
    }
  });

  it('maps every documented Storefront status, redacts upstream errors and does not retry', async t => {
    const post = t.mock.method(require('axios'), 'post', async () => ({ data: shippingLabel }));
    for (const [status, code] of [[400, 'INVALID_ORDER'], [401, 'AUTH_REQUIRED'], [403, 'ADMIN_REQUIRED'],
      [404, 'ORDER_NOT_FOUND'], [409, 'NOT_ELIGIBLE'], [502, 'CARRIER_FAILURE'], [503, 'LABEL_UNAVAILABLE'], [504, 'CARRIER_TIMEOUT']]) {
      const before = post.mock.callCount();
      post.mock.mockImplementation(async () => { throw { response: { status, data: { message: 'private carrier details', labelUrl: shippingLabel.labelUrl } } }; });
      const response = await requestLabel();
      assert.equal(response.status, status);
      assert.equal(response.body.code, code);
      assert.equal(response.headers['cache-control'], 'private, no-store');
      assert.doesNotMatch(JSON.stringify(response.body), /private carrier details|signature=mock/);
      assert.equal(post.mock.callCount(), before + 1);
    }
    post.mock.mockImplementation(async () => { throw { response: { status: 404, data: 'route missing' } }; });
    assert.equal((await requestLabel()).status, 503);
    post.mock.mockImplementation(async () => { throw { response: { status: 302, headers: { location: 'https://evil.invalid' } } }; });
    assert.equal((await requestLabel()).status, 503);
    post.mock.mockImplementation(async () => { throw { code: 'ECONNABORTED' }; });
    assert.equal((await requestLabel()).status, 504);
    post.mock.mockImplementation(async () => { throw { code: 'ECONNREFUSED' }; });
    assert.equal((await requestLabel()).status, 503);
  });

  it('uses the existing environment-isolated Storefront origins for shipping labels', async t => {
    const post = t.mock.method(require('axios'), 'post', async () => ({ data: shippingLabel }));
    const previousAppEnv = process.env.APP_ENV;
    const previousService = process.env.K_SERVICE;
    try {
      for (const [env, service, origin] of [
        ['testing', undefined, 'http://127.0.0.1:5567'],
        ['testing', 'inventory-testing', 'https://k2k-storefront-api-42827689186.us-central1.run.app'],
        ['production', 'inventory-production', 'https://univillage-backend-hdnhw5l6lq-uc.a.run.app'],
      ]) {
        process.env.APP_ENV = env;
        if (service === undefined) delete process.env.K_SERVICE;
        else process.env.K_SERVICE = service;
        assert.equal((await requestLabel()).status, 200);
        assert.equal(new URL(post.mock.calls.at(-1).arguments[0]).origin, origin);
      }
    } finally {
      process.env.APP_ENV = previousAppEnv;
      if (previousService === undefined) delete process.env.K_SERVICE;
      else process.env.K_SERVICE = previousService;
    }
  });

  it('protects GSTR-1 report and validates dates before reading invoices', async () => {
    const url = '/api/admin/reports/gstr1';
    assert.equal((await dispatch(app, { url })).status, 401);
    const customer = await dispatch(app, { url, headers: { authorization: 'Bearer valid.customer.token' } });
    assert.equal(customer.status, 403);
    const admin = await dispatch(app, { url, headers: { authorization: 'Bearer valid.admin.token' } });
    assert.equal(admin.status, 400);
    const allUrl = url + '?scope=all';
    assert.equal((await dispatch(app, {url:allUrl})).status,401);
    assert.equal((await dispatch(app, {url:allUrl,headers:{authorization:'Bearer valid.customer.token'}})).status,403);
    assert.equal((await dispatch(app, {url:allUrl + '&startDate=2026-12-01',headers:{authorization:'Bearer valid.admin.token'}})).status,400);
    const all = await dispatch(app, {url:allUrl,headers:{authorization:'Bearer valid.admin.token'}});
    assert.equal(all.status,200);
    assert.deepEqual(all.body.rows,[]);
    const compatible = await dispatch(app, {url:allUrl + '&startDate=0001-01-01&endDate=9999-12-31',headers:{authorization:'Bearer valid.admin.token'}});
    assert.equal(compatible.status,200);
    assert.deepEqual(compatible.body,all.body);
    assert.equal((await dispatch(app, {url:allUrl + '&startDate=2026-12-01&endDate=2026-12-31',headers:{authorization:'Bearer valid.admin.token'}})).status,400);
  });
  it('serves Inventory combos only to admins', async () => {
    const url = '/api/admin/combos';
    assert.equal((await dispatch(app, { url })).status, 401);
    const customer = await dispatch(app, { url, headers: { authorization: 'Bearer valid.customer.token' } });
    assert.equal(customer.status, 403);
    const admin = await dispatch(app, { url, headers: { authorization: 'Bearer valid.admin.token' } });
    assert.equal(admin.status, 200);
    assert.ok(Array.isArray(admin.body));
  });

  it('denies coupon administration to signed-in customers', async () => {
    for (const [method, url] of [
      ['GET', '/api/membership/coupons'],
      ['POST', '/api/membership/coupons'],
      ['POST', '/api/membership/coupons/id/disable'],
      ['POST', '/api/membership/coupon-batches/id/disable'],
    ]) {
      const res = await dispatch(app, {
        method, url, headers: { authorization: 'Bearer valid.customer.token' },
      });
      assert.equal(res.status, 403);
    }
  });

  it('retired buy and cancel routes are unavailable even to admins', async () => {
    for (const action of ['buy', 'cancel']) {
      const res = await dispatch(app, {
        method: 'POST',
        url: '/api/membership/' + action,
        headers: { authorization: 'Bearer valid.admin.token' },
      });
      assert.equal(res.status, 404);
    }
  });

  it('blocks a customer from reading another user membership', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/membership/user/canonical_member',
      headers: { authorization: 'Bearer valid.customer.token' },
    });
    assert.equal(res.status, 403);
  });

  it('returns canonical and legacy records with current eligibility and membership fields', async () => {
    for (const id of ['canonical_member', 'legacy_member', 'expired_member']) {
      const res = await dispatch(app, {
        method: 'GET',
        url: '/api/membership/user/' + id,
        headers: { authorization: 'Bearer valid.admin.token' },
      });
      assert.equal(res.status, 200);
      const [membership] = res.body;
      assert.equal(membership.id, id);
      assert.equal(membership.active, id !== 'expired_member');
      assert.equal(membership.discountPercentage, id === 'expired_member' ? 0 : 12);
      assert.equal(membership.uvm, 'test-uvm');
      assert.equal(membership.membershipPaymentId, 'test-payment');
      assert.equal(membership.email, undefined);
    }
  });

  it('shows refund review to admins but hides it from the membership owner', async () => {
    const url = '/api/membership/user/cust_normal_123';
    const adminRes = await dispatch(app, {
      method: 'GET', url, headers: { authorization: 'Bearer valid.admin.token' },
    });
    assert.equal(adminRes.status, 200);
    assert.deepEqual(adminRes.body[0].refundReview, {
      refundId: 'test-refund', paymentId: 'older-payment', matchesCurrentPayment: false,
    });

    const customerRes = await dispatch(app, {
      method: 'GET', url, headers: { authorization: 'Bearer valid.customer.token' },
    });
    assert.equal(customerRes.status, 200);
    assert.equal(customerRes.body[0].refundReview, null);
  });

  it('user-controlled role or isAdmin body fields cannot cause privilege escalation', async () => {
    const res = await dispatch(app, {
      method: 'POST',
      url: '/api/products/create',
      headers: { authorization: 'Bearer attacker.token' },
      body: {
        name: 'Escalated Product',
        role: 'admin',
        isAdmin: true,
        claims: { role: 'admin', isAdmin: true },
      },
    });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /Administrator privileges required/);
  });

  it('user with unverified profile field in users collection cannot escalate to admin', async () => {
    function createMockRes() {
      return {
        statusCode: null,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.body = data; return this; },
      };
    }
    const req = {
      user: {
        uid: 'user_with_self_written_isAdmin_in_users_collection',
        role: 'customer',
        isAdmin: false,
      },
    };
    const res = createMockRes();
    let nextCalled = false;

    await requireAdmin(req, res, () => { nextCalled = true; });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
    assert.match(res.body.error, /Administrator privileges required/);
  });

  it('legitimate verified administrator can access authorized admin routes', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/admin/users',
      headers: { authorization: 'Bearer valid.admin.token' },
    });
    assert.equal(res.status, 200);
  });

  it('sensitive authentication failures never expose secrets or raw tokens', async () => {
    const res = await dispatch(app, {
      method: 'POST',
      url: '/api/products/create',
      headers: { authorization: 'Bearer super-secret-internal-key-12345' },
    });
    assert.equal(res.status, 401);
    assert.doesNotMatch(JSON.stringify(res.body), /super-secret-internal-key/);
  });
});

describe('PHASE 4: Variant Route and Schema Integration Tests', () => {
  it('GET /api/variants/:variantId should resolve variant by ID across subcollections', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/variants/var_test_123',
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.id, 'var_test_123');
    assert.equal(res.body.productId, 'prod_test_456');
    assert.equal(res.body.weight, '500g');
    assert.equal(res.body.price, 450);
  });

  it('GET /api/variants/:variantId should return 404 if variant does not exist', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/variants/non_existent_var',
    });
    assert.equal(res.status, 404);
    assert.match(res.body.error, /Variant not found/);
  });

  it('GET /api/variants/:productId/getVariant/:variantId should resolve subcollection variant', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/variants/prod_test_456/getVariant/var_test_123',
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.id, 'var_test_123');
  });
});

describe('PHASE 5: Order Lifecycle, Restocking Idempotency, and Commerce Security Tests', () => {
  const originalVerify = admin.auth().verifyIdToken;

  before(() => {
    admin.auth().verifyIdToken = async (token) => {
      if (token === 'valid.customer.token') {
        return {
          uid: 'cust_normal_123',
          email: 'customer@example.com',
          role: 'customer',
          isAdmin: false,
        };
      }
      if (token === 'valid.admin.token') {
        return {
          uid: 'admin_legit_456',
          email: 'admin@univillage.in',
          role: 'admin',
          isAdmin: true,
        };
      }
      const err = new Error('Invalid token');
      err.code = 'auth/invalid-token';
      throw err;
    };
  });

  after(() => {
    admin.auth().verifyIdToken = originalVerify;
  });

  it('GET /api/orders requires authentication and returns 401 when unauthenticated', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/orders',
    });
    assert.equal(res.status, 401);
  });

  it('PATCH /api/orders/:orderId/status requires authentication and returns 401 when unauthenticated', async () => {
    const res = await dispatch(app, {
      method: 'PATCH',
      url: '/api/orders/order_test_123/status',
      body: { status: 'Delivered' },
    });
    assert.equal(res.status, 401);
  });

  it('PATCH /api/orders/:orderId/status with customer token returns 403 Forbidden', async () => {
    const res = await dispatch(app, {
      method: 'PATCH',
      url: '/api/orders/order_test_123/status',
      headers: { authorization: 'Bearer valid.customer.token' },
      body: { status: 'Delivered' },
    });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /Administrator privileges required/i);
  });

  it('manual EDD requires authentication and administrator privileges', async () => {
    const request = { method: 'PATCH', url: '/api/orders/order_test_123/delivery-estimate', body: { date: '2026-12-28', awb: 'SF123' } };
    assert.equal((await dispatch(app, request)).status, 401);
    assert.equal((await dispatch(app, { ...request, headers: { authorization: 'Bearer valid.customer.token' } })).status, 403);
  });

  it('POST /api/orders/create requires authentication and returns 401 when unauthenticated', async () => {
    const res = await dispatch(app, {
      method: 'POST',
      url: '/api/orders/create',
      body: { items: [{ productId: 'p1', variantId: 'v1', quantity: 1 }] },
    });
    assert.equal(res.status, 401);
  });

  it('GET /api/catalog/manifest returns 200 with valid manifest schema', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/catalog/manifest',
    });
    assert.equal(res.status, 200);
    assert.ok(typeof res.body.version === 'number');
    assert.ok(Array.isArray(res.body.menuCategories));
  });
});

describe('PHASE 2: Admin Login Contract Tests', () => {
  const authController = require('../controllers/authController');

  function createMockRes() {
    return {
      statusCode: null,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      },
    };
  }

  async function withVerifyIdToken(implementation, testFn) {
    const originalVerifyIdToken = admin.auth().verifyIdToken;
    admin.auth().verifyIdToken = implementation;
    try {
      await testFn();
    } finally {
      admin.auth().verifyIdToken = originalVerifyIdToken;
    }
  }

  it('should return backend-confirmed admin data without a custom JWT', async () => {
    await withVerifyIdToken(async () => ({
      uid: 'verified_firestore_admin',
      email: 'admin@example.com',
    }), async () => {
      const res = createMockRes();
      await authController.adminLogin(
        { body: { idToken: 'valid.admin.id.token' } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(res.body.admin, true);
      assert.equal(res.body.uid, 'verified_firestore_admin');
      assert.equal(res.body.email, 'admin@example.com');
      assert.equal(res.body.name, 'Admin');
      assert.equal(res.body.token, undefined);
    });
  });

  it('should reject a missing ID token with 400', async () => {
    const res = createMockRes();
    await authController.adminLogin({ body: {} }, res);

    assert.equal(res.statusCode, 400);
    assert.match(res.body.error, /idToken is required/);
  });

  it('should authorize a Firebase custom-claim admin without a Firestore admin record', async () => {
    await withVerifyIdToken(async () => ({ uid: 'claim_admin', role: 'admin' }), async () => {
      const res = createMockRes();
      await authController.adminLogin({ body: { idToken: 'valid.claim.admin.token' } }, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.uid, 'claim_admin');
    });
  });

  it('should reject an admin record without an active admin role', async () => {
    await withVerifyIdToken(async () => ({ uid: 'inactive_admin' }), async () => {
      const res = createMockRes();
      await authController.adminLogin({ body: { idToken: 'valid.inactive.admin.token' } }, res);
      assert.equal(res.statusCode, 403);
    });
  });

  it('should reject an invalid Firebase ID token with 401', async () => {
    await withVerifyIdToken(async () => {
      const error = new Error('invalid token');
      error.code = 'auth/id-token-expired';
      throw error;
    }, async () => {
      const res = createMockRes();
      await authController.adminLogin(
        { body: { idToken: 'invalid.token' } },
        res
      );

      assert.equal(res.statusCode, 401);
      assert.match(res.body.error, /Invalid or expired ID token/);
    });
  });

  it('should reject a verified non-admin user with 403', async () => {
    await withVerifyIdToken(async () => ({
      uid: 'non_admin_user',
      email: 'customer@example.com',
    }), async () => {
      const res = createMockRes();
      await authController.adminLogin(
        { body: { idToken: 'valid.customer.id.token' } },
        res
      );

      assert.equal(res.statusCode, 403);
      assert.match(res.body.error, /Not authorized as admin/);
    });
  });
});


describe('Membership coupon administration', () => {
  const { issueCoupons, listCoupons, disableCoupon, disableBatch } = require('../services/membershipCouponService');
  const now = new Date('2026-12-09T10:00:00Z');

  function couponDb(plan = { type: 'yearly', duration: 12, discountPercentage: 10 }) {
    const records = new Map([['membership/plan', plan]]);
    let sequence = 0;
    const snapshot = (key) => ({
      id: key.split('/').at(-1), exists: records.has(key), data: () => records.get(key),
      ref: db.collection(key.slice(0, key.lastIndexOf('/'))).doc(key.split('/').at(-1)),
    });
    const db = {
      records,
      collection(name) {
        let after = null;
        let size;
        let filter;
        const query = {
          doc(id = 'id' + ++sequence) {
            const path = name + '/' + id;
            return { id, path, collection: name => db.collection(path + '/' + name), get: async () => snapshot(path) };
          },
          orderBy() { return this; },
          where(field, op, value) { filter = doc => doc.data()[field] === value; return this; },
          limit(limit) { size = limit; return this; },
          startAfter(cursor) { after = cursor.id; return this; },
          async get() {
            const all = [...records.keys()].filter(key => key.slice(0, key.lastIndexOf('/')) === name).map(snapshot).filter(filter ?? (() => true));
            return { docs: all.slice(after ? all.findIndex(doc => doc.id === after) + 1 : 0).slice(0, size) };
          },
        };
        return query;
      },
      async runTransaction(callback) {
        const writes = [];
        const result = await callback({
          get: ref => ref.get(),
          create: (ref, data) => writes.push(() => records.set(ref.path, data)),
          set: (ref, data) => writes.push(() => records.set(ref.path, data)),
          update: (ref, data) => writes.push(() => records.set(ref.path, { ...records.get(ref.path), ...data })),
        });
        writes.forEach(write => write());
        return result;
      },
    };
    return db;
  }

  it('restricts listing, issuance, and disabling to authenticated admins', async () => {
    for (const [method, path] of [
      ['GET', '/api/membership/coupons'],
      ['POST', '/api/membership/coupons'],
      ['POST', '/api/membership/coupons/id/disable'],
      ['POST', '/api/membership/coupon-batches/id/disable'],
    ]) {
      assert.equal((await dispatch(app, { method, url: path })).status, 401);
    }
  });

  it('issues codes once, stores only verification material, and lists numbered batches with pagination', async () => {
    const db = couponDb();
    const result = await issueCoupons(db, { planId: 'plan', quantity: 51 }, 'admin', now);
    assert.equal(result.batchNumber, '001');
    assert.equal(result.expiresAt.toISOString(), '2027-03-08T18:30:00.000Z');
    assert.equal(result.codes.length, 51);
    assert.ok(result.codes.every(code => /^[A-HJ-NP-Z2-9]{8}$/.test(code)));
    const batch = [...db.records].find(([key]) => key.startsWith('membershipCouponBatches/'))[1];
    assert.equal(batch.count, 51);
    assert.equal(batch.batchNumber, '001');
    const rows = [...db.records].filter(([key]) => key.includes('/membershipCoupons/'));
    assert.equal(rows.length, 51);
    assert.equal(new Set(rows.map(([, row]) => row.codeHash)).size, 51);
    for (const [key, row] of rows) {
      assert.match(row.codeHash, /^[a-f0-9]{64}$/);
      assert.match(row.codeLast4, /^[A-HJ-NP-Z2-9]{4}$/);
      assert.equal(row.singleUse, true);
      assert.deepEqual(row.planTerms, { type: 'yearly', discountPercentage: 10 });
      assert.equal(key.split('/').at(-1), row.codeHash);
      assert.ok(result.codes.every(code => !JSON.stringify(row).includes(code)));
    }
    const first = await listCoupons(db, undefined, now);
    assert.equal(first.items.length, 51);
    assert.equal(first.items[0].codeHash, undefined);
    assert.equal(first.items[0].encryptedCode, undefined);
    assert.equal(first.items[0].code, result.codes[0]);
    assert.equal(first.items[0].status, 'active');
    assert.equal(first.items[0].batchNumber, '001');
    assert.equal(first.nextCursor, null);
    assert.equal([...db.records.keys()].filter(key => key.startsWith('membershipCouponLookup/')).length, 51);
    assert.equal([...db.records.keys()].some(key => key.startsWith('users/')), false);
    const next = await issueCoupons(db, { planId: 'plan', quantity: 1 }, 'admin', now);
    assert.equal(next.batchNumber, '002');
    const dated = await issueCoupons(db, { planId: 'plan', quantity: 1, validThrough: '2026-12-12' }, 'admin', now);
    assert.equal(dated.expiresAt.toISOString(), '2026-12-12T18:30:00.000Z');
    assert.equal(dated.validThrough, '2026-12-12');
    const later = await issueCoupons(db, { planId: 'plan', quantity: 1, validThrough: '2027-03-09' }, 'admin', now);
    assert.equal(later.validThrough, '2027-03-09');
    assert.equal(later.expiresAt.toISOString(), '2027-03-09T18:30:00.000Z');
    await assert.rejects(issueCoupons(db, { planId: 'plan', quantity: 1, validThrough: '2026-01-01' }, 'admin', now), { status: 400 });
    await assert.rejects(issueCoupons(db, { planId: 'plan', quantity: 1, validThrough: '2027-02-30' }, 'admin', now), { status: 400 });
  });

  it('rejects invalid quantities and creates no records for inactive plans', async () => {
    const db = couponDb({ type: 'yearly', duration: 12, discountPercentage: 10, isActive: false });
    await assert.rejects(issueCoupons(db, { planId: 'plan', quantity: 101 }, 'admin', now), { status: 400 });
    await assert.rejects(issueCoupons(db, { planId: 'plan', quantity: 1 }, 'admin', now), { status: 404 });
    assert.equal(db.records.size, 1);
  });

  it('disables only active coupons and reports expiry and redemption', async () => {
    const db = couponDb();
    db.records.set('membershipCouponBatches/legacy', { createdAt: now });
    db.records.set('membershipCoupons/live', { batchId: 'legacy', status: 'active' });
    db.records.set('membershipCoupons/expired', { batchId: 'legacy', status: 'active', expiresAt: now });
    db.records.set('membershipCoupons/used', { batchId: 'legacy', status: 'redeemed', redeemedAt: now, redeemedByUid: 'member' });
    await disableCoupon(db, 'live', 'admin', now);
    await disableCoupon(db, 'live', 'admin', now);
    await assert.rejects(disableCoupon(db, 'expired', 'admin', now), { status: 409 });
    await assert.rejects(disableCoupon(db, 'used', 'admin', now), { status: 409 });
    const { items } = await listCoupons(db, undefined, now);
    assert.deepEqual(items.map(coupon => coupon.status), ['disabled', 'expired', 'redeemed']);
    assert.equal(items[2].redeemedByUid, 'member');
  });
  it('disables an entire batch without changing redeemed, expired, or unrelated coupons', async () => {
    const db = couponDb();
    const root = 'membershipCouponBatches/';
    db.records.set(root + 'one', { couponStorage: 'nested' });
    db.records.set(root + 'two', { couponStorage: 'nested' });
    const prefix = root + 'one/membershipCoupons/';
    db.records.set(prefix + 'active', { status: 'active' });
    db.records.set(prefix + 'redeemed', { status: 'redeemed' });
    db.records.set(prefix + 'expired', { status: 'active', expiresAt: now });
    const unrelated = root + 'two/membershipCoupons/active';
    db.records.set(unrelated, { status: 'active' });
    assert.equal(await disableBatch(db, 'one', 'admin', now), 1);
    assert.equal(await disableBatch(db, 'one', 'admin', now), 0);
    assert.equal(db.records.get(prefix + 'active').status, 'disabled');
    assert.equal(db.records.get(prefix + 'redeemed').status, 'redeemed');
    assert.equal(db.records.get(prefix + 'expired').status, 'active');
    assert.equal(db.records.get(unrelated).status, 'active');
  });

  it('migrates a legacy batch once and disables only its nested coupon', async () => {
    const { migrateBatch } = require('../scripts/nestMembershipCoupons');
    const db = couponDb();
    const hash = 'ab'.repeat(32);
    db.records.set('membershipCouponBatches/legacy', { createdAt: now, batchNumber: '001' });
    db.records.set('membershipCoupons/old-id', { batchId: 'legacy', codeHash: hash, status: 'active' });
    assert.equal(await migrateBatch(db, 'legacy'), 1);
    assert.equal(await migrateBatch(db, 'legacy'), 0);
    assert.equal(db.records.get('membershipCoupons/old-id').status, 'migrated');
    assert.deepEqual(db.records.get('membershipCouponLookup/' + hash), { batchId: 'legacy', couponId: 'old-id' });
    await disableCoupon(db, 'old-id', 'admin', now);
    const listed = await listCoupons(db, undefined, now);
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].status, 'disabled');
  });

  it('treats a coupon as expired when either validThrough or expiresAt (or its batch deadline) has passed', async () => {
    const db = couponDb();
    db.records.set('membershipCouponBatches/one', {
      createdAt: new Date('2026-12-01T00:00:00Z'),
      validThrough: '2026-12-31',
      expiresAt: new Date('2026-12-31T18:30:00Z'),
      couponStorage: 'nested',
    });
    // Case 1: validThrough shortened to Dec 08 while expiresAt stayed Dec 31
    db.records.set('membershipCouponBatches/one/membershipCoupons/byValidThrough', {
      batchId: 'one', status: 'active', validThrough: '2026-12-08', expiresAt: new Date('2026-12-31T18:30:00Z'),
    });
    // Case 2: expiresAt shortened to Dec 09 09:00Z while validThrough stayed Dec 31
    db.records.set('membershipCouponLookup/byExpiresAt', { batchId: 'one', couponId: 'byExpiresAt' });
    db.records.set('membershipCouponBatches/one/membershipCoupons/byExpiresAt', {
      batchId: 'one', status: 'active', validThrough: '2026-12-31', expiresAt: new Date('2026-12-09T09:00:00Z'),
    });
    // Case 3: parent batch expiresAt shortened earlier than nested coupon
    db.records.set('membershipCouponBatches/two', {
      createdAt: new Date('2026-12-01T00:00:00Z'),
      validThrough: '2026-12-31',
      expiresAt: new Date('2026-12-09T09:00:00Z'),
      couponStorage: 'nested',
    });
    db.records.set('membershipCouponBatches/two/membershipCoupons/byBatch', {
      batchId: 'two', status: 'active', validThrough: '2026-12-31', expiresAt: new Date('2026-12-31T18:30:00Z'),
    });

    const { items } = await listCoupons(db, undefined, now);
    const byId = Object.fromEntries(items.map(c => [c.id, c]));
    assert.equal(byId.byValidThrough.status, 'expired');
    assert.equal(byId.byExpiresAt.status, 'expired');
    assert.equal(byId.byBatch.status, 'expired');
    await assert.rejects(disableCoupon(db, 'byExpiresAt', 'admin', now), { status: 409 });
    assert.equal(await disableBatch(db, 'one', 'admin', now), 0);
  });

});
