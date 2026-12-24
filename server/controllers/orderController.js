

const { account, ownerId, profilesForOrders, verifiedPhones } = require('../services/customerIdentity');
const { createRequestDocumentReader } = require('../services/requestDocumentReader');
const admin = require('firebase-admin');
const { generateInvoicePdf } = require('../services/invoicePdf');
const { ensureOrderInvoiceNumber } = require('../services/invoiceNumber');
const { issueInvoice, readIssuedInvoice, isDistributorInvoiceOrder, canIssueDistributorInvoice, canIssueOnlineInvoice, testingEarlyInvoicesEnabled } = require('../services/issuedInvoice');
const { availableOrderNumber } = require('../services/orderNumber');
const { processOrder, bookingPending, refreshTracking, cancelAssistedPaymentLink, checkPincodeServiceabilityOnStorefront } = require('../services/processingShipment');
const { isShadowfaxManaged, isCarrierStage, requiresShadowfaxForwardUpdates, carrierReturnConfirmed, carrierCancellationConfirmed, hasActiveShipment, SHADOWFAX_MANAGED_MESSAGE, serializeMilestones, serializeDate } = require('../services/orderMilestones');
const { bucket, auth } = require('../firebase/firebase-config');
const db = admin.firestore();
const ordersCollection = db.collection('orders');
const usersCollection = db.collection('users');
const distributorsCollection = db.collection('distributors');
const { deductOrderStock, restoreOrderStock } = require('../services/checkoutStockService');
const { StockError } = require('../services/warehouseStockService');
const {
  AssistedOrderError,
  createAssistedOrder,
  retryAssistedPaymentLink,
  getAssistedOrder,
  deductAssistedOrderOnVerifiedPayment,
  releaseAssistedOrderReservation,
  quoteAssistedOrderPreview,
  notifyAssistedPaymentLinkSms,
  checkAssistedPaymentStatus,
  getAssistedCatalog,
} = require('../services/assistedOrderService');
const { createInventoryAssistedPackedStockService } = require('../services/assistedPackedStockService');
const { documentId, requestId } = require('../routes/vendorHelpers');

const OFFLINE_PAYMENT_METHODS = ['', 'Online', 'Offline', 'Cash', 'UPI', 'Bank Transfer', 'Cheque', 'Credit', 'Card', 'Other'];
const OFFLINE_PAYMENT_STATUSES = ['Pending', 'Partial', 'Paid'];
const TERMINAL_PAYMENT_LINK_STATES = new Set(['cancelled', 'canceled', 'expired', 'closed']);

function isAssistedOrder(order) {
  return order?.orderSource === 'admin_assisted';
}

function isAssistedFulfillable(order) {
  return isAssistedOrder(order) &&
    order.stockDeductionStatus === 'deducted' &&
    String(order.payment_status || '').toLowerCase() === 'paid' &&
    Boolean(order.razorpay_payment_id || order.payment_id || order.payment?.transaction_id);
}

function parseIsoDate(value, label, required = false) {
  if (value != null && typeof value !== 'string') {
    throw new StockError(`Enter a valid ${label}.`, 400);
  }
  const result = (value || '').trim();
  if (required && !result) throw new StockError(`${label} is required.`, 400);
  if (!result) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) throw new StockError(`Enter a valid ${label}.`, 400);
  const parsed = new Date(result);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== result) {
    throw new StockError(`Enter a valid ${label}.`, 400);
  }
  return result;
}

function resolveOfflinePaymentsBaseline(data) {
  const totalAmount = round2(Number(data.total_amount ?? 0));
  if (!Number.isFinite(totalAmount) || totalAmount < 0) {
    throw new StockError('Payments can only be recorded for orders with a valid total amount.', 400);
  }
  if (Array.isArray(data.payments)) {
    const currentPaid = round2(data.payments.reduce((sum, entry) => sum + Number(entry.amount || 0), 0));
    const currentBalanceDue = round2(Math.max(0, totalAmount - currentPaid));
    return { totalAmount, payments: [...data.payments], currentPaid, currentBalanceDue };
  }
  const legacyPaid = data.paidAmount != null
    ? round2(Number(data.paidAmount))
    : (data.payment_status === 'Paid' ? totalAmount : 0);
  const fallbackDate = serializeDate(data.createdAt ?? data.created_at);
  const seeded = legacyPaid > 0 ? [{
    id: 'initial',
    paidDate: typeof fallbackDate === 'string' ? fallbackDate.slice(0, 10) : '',
    amount: legacyPaid,
    paymentMode: data.paymentMode || data.payment_method || '',
    transactionId: data.transaction_id || '',
    notes: data.notes || '',
    isInitial: true,
  }] : [];
  return {
    totalAmount,
    payments: seeded,
    currentPaid: legacyPaid,
    currentBalanceDue: round2(Math.max(0, totalAmount - legacyPaid)),
  };
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function resolveOfflineBuyer(data) {
  const snap = data.distributorSnapshot || {};
  const addr = data.address || {};
  const name = snap.name || data.customerName || addr.name || 'Distributor';
  return {
    name,
    email: snap.email || addr.email || null,
    phone: snap.phone || addr.phone || null,
    profileStatus: 'distributor',
  };
}

async function tryIssueOrderInvoice(orderId) {
  try {
    const invoice = await issueInvoice({ db, bucket, orderId, serverTimestamp: getTimestamp,
      allowEarlyOnlineIssue: testingEarlyInvoicesEnabled() });
    return { invoiceStatus: 'issued', invoiceNumber: invoice.invoiceNumber || null };
  } catch (error) {
    // The order transaction is already committed. Keep it intact and allow a safe retry.
    console.error('Invoice issuance failed for order', orderId, error.message);
    return { invoiceStatus: 'pending' };
  }
}

// Helper
const getTimestamp = () => admin.firestore.FieldValue.serverTimestamp();

// Helper to convert Firestore Timestamp to ISO string
function toISO(ts) {
  if (!ts) return null;
  if (typeof ts.toDate === 'function') return ts.toDate().toISOString();
  if (ts._seconds) return new Date(ts._seconds * 1000).toISOString();
  return ts;
}

// Create a new order
exports.createOrder = async (req, res) => {
  try {
    const userId = req.user.uid;
    const {
      address_id,
      total_amount,
      payment_id,
      items,
      shipping_method = 'standard',
      payment_method = 'COD'
    } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: 'No items in order.' });
    }

    const docRef = ordersCollection.doc();
    const placed = await db.runTransaction(async transaction => {
      const profile = (await transaction.get(usersCollection.doc(userId))).data();
      if (account(profile, req.user.claims?.phone_number).profileStatus !== 'complete') return false;
      const number = await availableOrderNumber(db, transaction);
      const inventory = await deductOrderStock(transaction, docRef, items, userId);
      transaction.set(number, { orderId: docRef.id });
      transaction.create(docRef, {
        orderNumber: number.id,
        userId,
        address_id: address_id ?? null,
        total_amount,
        payment_id: payment_id ?? null,
        ...inventory,
        shipping_method,
        payment_method,
        status: 'Placed',
        createdAt: getTimestamp(),
        updatedAt: getTimestamp(),
      });
      return number.id;
    });
    if (!placed) return res.status(400).json({
      code: 'profile_incomplete', message: 'Save your name and verify your account phone before continuing.',
    });
    res.status(201).json({ message: 'Order placed successfully.', orderId: docRef.id, orderNumber: placed });
  } catch (error) {
    if (error instanceof StockError) return res.status(error.status).json({ message: error.message });
    res.status(500).json({ message: 'Failed to place order.', error: error.message });
  }
};

// Get all orders of a user
exports.getAllOrders = async (req, res) => {
  try {
    const userId = req.user.uid;
    const snapshot = await ordersCollection.where('userId', '==', userId).get();

    const orders = snapshot.docs.map(doc => {
      const data = doc.data();
      return {
        id: doc.id,
        ...data,
        ...serializeMilestones(data),
        created_at: serializeDate(data.createdAt ?? data.created_at),
        updated_at: toISO(data.updatedAt),
        status: data.status ? data.status.toLowerCase() : undefined
      };
    });

    res.status(200).json(orders);
  } catch (error) {
    res.status(500).json({ message: 'Failed to get orders.', error: error.message });
  }
};


// Cancel order
exports.cancelOrder = async (req, res) => {
  try {
    const userId = req.user.uid;
    const { orderId } = req.params;

    const docRef = ordersCollection.doc(orderId);
    await db.runTransaction(async transaction => {
      const doc = await transaction.get(docRef);
      if (!doc.exists || doc.data().userId !== userId) {
        throw new StockError('Order not found or unauthorized.', 404);
      }
      const order = doc.data();
      const status = order.status?.toLowerCase();
      if (status === 'cancelled') return;
      if (isAssistedOrder(order) && (['awaiting payment', 'payment review'].includes(status) || order.stockDeductionStatus !== 'deducted')) {
        throw new StockError('Contact support to cancel an assisted or unpaid order.', 409);
      }
      if (['awaiting payment', 'payment review'].includes(status)) {
        throw new StockError('Unpaid or payment-review orders cannot be cancelled without support.', 409);
      }
      if (hasActiveShipment(order) || order.payment_id || order.razorpay_payment_id || order.transaction_id ||
          order.payment?.transaction_id || String(order.payment_status || '').toLowerCase() === 'paid' ||
          String(order.payment_method || '').toLowerCase() === 'online') {
        throw new StockError('Use the Storefront to cancel paid orders, or contact support for an active shipment.', 409);
      }
      if (status !== 'placed') {
        throw new StockError(`Order cannot be cancelled. Current status: ${order.status}`);
      }
      const review = !order.restocked && await restoreOrderStock(transaction, docRef, order, userId);
      transaction.update(docRef, {
        status: 'Cancelled',
        restocked: true,
        ...(!order.restocked ? { restockedAt: getTimestamp() } : {}),
        ...(review ? { warehouseRestockReviewRequired: true } : {}),
        updatedAt: getTimestamp(),
      });
    });
    res.status(200).json({ message: 'Order cancelled successfully.' });
  } catch (error) {
    if (error instanceof StockError) return res.status(error.status).json({ message: error.message });
    res.status(500).json({ message: 'Failed to cancel order.', error: error.message });
  }
};

// Update order (limited fields like address or payment_method)
exports.updateOrder = async (req, res) => {
  try {
    const userId = req.user.uid;
    const { orderId } = req.params;
    const { address_id, payment_method } = req.body;

    const docRef = ordersCollection.doc(orderId);
    await db.runTransaction(async transaction => {
      const doc = await transaction.get(docRef);
      if (!doc.exists || doc.data().userId !== userId) throw new StockError('Order not found or unauthorized.', 404);
      const order = doc.data();
      if (String(order.status || '').toLowerCase() !== 'placed' || hasActiveShipment(order) || order.payment_id || order.transaction_id || String(order.payment_status || '').toLowerCase() === 'paid') {
        throw new StockError('Order details cannot be changed after payment or shipment booking.', 409);
      }
      // This service does not own checkout address validation or payment selection.
      if (address_id !== undefined || payment_method !== undefined) throw new StockError('Contact support to change checkout details.', 409);
    });

    res.status(200).json({ message: 'Order updated successfully.' });
  } catch (error) {
    if (error instanceof StockError) return res.status(error.status).json({ message: error.message });
    res.status(500).json({ message: 'Failed to update order.', error: error.message });
  }
};

// Track order (get status)
exports.trackOrder = async (req, res) => {
  try {
    const userId = req.user.uid;
    const { orderId } = req.params;

    const doc = await ordersCollection.doc(orderId).get();

    if (!doc.exists || doc.data().userId !== userId) {
      return res.status(404).json({ message: 'Order not found or unauthorized.' });
    }

    return refreshTracking(req, res);
  } catch (error) {
    res.status(500).json({ message: 'Failed to track order.', error: error.message });
  }
};
// Admin - Get all orders
// server/controllers/orderController.js

// ... (other code in the file)

// Admin - Create an offline bulk sales order
exports.adminCreateOfflineOrder = async (req, res) => {
  try {
    const adminUid = req.user.uid;
    const body = req.body || {};
    const {
      requestId: rawRequestId,
      distributorId,
      items,
      shipping_fee = 0,
      payment_method = '',
      payment_status = 'Pending',
      paid_amount,
      payment_date,
      transaction_id = '',
      notes = '',
      initialStatus = 'Placed',
    } = body;

    if (rawRequestId !== undefined && rawRequestId !== null && rawRequestId !== '') {
      if (typeof rawRequestId !== 'string' || !requestId.test(rawRequestId)) {
        return res.status(400).json({ message: 'Invalid submission ID.' });
      }
    }
    if (typeof distributorId !== 'string' || !documentId.test(distributorId)) {
      return res.status(400).json({ message: 'Select a valid distributor.' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: 'Add at least one item to the offline order.' });
    }
    const shippingFeeNum = Number(shipping_fee ?? 0);
    if (!Number.isFinite(shippingFeeNum) || shippingFeeNum < 0 || shippingFeeNum > 1e9) {
      return res.status(400).json({ message: 'Enter a valid shipping fee.' });
    }
    const shippingFee = round2(shippingFeeNum);

    if (!OFFLINE_PAYMENT_STATUSES.includes(payment_status)) {
      return res.status(400).json({ message: 'Select a valid payment status.' });
    }
    const normalizedPaymentMethod = typeof payment_method === 'string' ? payment_method.trim() : '';
    if (!OFFLINE_PAYMENT_METHODS.includes(normalizedPaymentMethod)) {
      return res.status(400).json({ message: 'Select a valid payment mode.' });
    }
    if (payment_status !== 'Pending' && !normalizedPaymentMethod) {
      return res.status(400).json({ message: 'Select a payment mode.' });
    }
    const paymentDate = payment_date
      ? parseIsoDate(payment_date, 'Payment date', true)
      : new Date().toISOString().slice(0, 10);
    const normalizedInitialStatus = String(initialStatus || 'Placed').toLowerCase() === 'delivered' ? 'Delivered' : 'Placed';
    const txId = typeof transaction_id === 'string' ? transaction_id.trim().slice(0, 160) : '';
    const orderNotes = typeof notes === 'string' ? notes.trim().slice(0, 1000) : '';

    const docRef = rawRequestId ? ordersCollection.doc(rawRequestId) : ordersCollection.doc();
    const distributorRef = distributorsCollection.doc(distributorId);

    const outcome = await db.runTransaction(async transaction => {
      if (rawRequestId) {
        const existing = await transaction.get(docRef);
        if (existing.exists) {
          const existingData = existing.data();
          if (existingData.createdByAdminId !== adminUid || !isDistributorInvoiceOrder(existingData) || existingData.distributorId !== distributorId) {
            throw new StockError('Submission already exists.', 409);
          }
          return { orderId: docRef.id, orderNumber: existingData.orderNumber || docRef.id, invoiceEligible: canIssueDistributorInvoice(existingData), deduplicated: true };
        }
      }

      const distributorSnap = await transaction.get(distributorRef);
      if (!distributorSnap.exists) {
        throw new StockError('Distributor not found.', 404);
      }
      const distributor = distributorSnap.data();
      if (distributor.disabled) {
        throw new StockError('Cannot create an offline order for a disabled distributor.', 409);
      }

      const number = await availableOrderNumber(db, transaction);
      const inventory = await deductOrderStock(transaction, docRef, items, adminUid, { allowCustomPrice: true });

      const subtotal = round2(
        inventory.items.reduce((sum, line) => sum + Number(line.unit_price ?? line.price ?? 0) * Number(line.quantity || 1), 0),
      );
      const totalAmount = round2(subtotal + shippingFee);

      let paidAmount = 0;
      if (payment_status === 'Paid') {
        paidAmount = totalAmount;
      } else if (payment_status === 'Partial') {
        const enteredPaid = Number(paid_amount);
        if (paid_amount === '' || paid_amount === null || paid_amount === undefined || !Number.isFinite(enteredPaid)) {
          throw new StockError('Enter a valid paid amount.', 400);
        }
        paidAmount = round2(enteredPaid);
        if (totalAmount === 0 ? paidAmount !== 0 : (paidAmount <= 0 || paidAmount >= totalAmount)) {
          throw new StockError('Enter a paid amount greater than 0 and less than the total order amount.', 400);
        }
      }
      const balanceDue = round2(Math.max(0, totalAmount - paidAmount));
      const initialPayments = paidAmount > 0 ? [{
        id: 'initial',
        paidDate: paymentDate,
        amount: paidAmount,
        paymentMode: normalizedPaymentMethod,
        transactionId: txId,
        notes: orderNotes,
        recordedBy: adminUid,
        recordedAt: new Date().toISOString(),
        isInitial: true,
      }] : [];

      const street = [
        distributor.addressLine,
        distributor.village,
        distributor.postOffice && `P.O. ${distributor.postOffice}`,
        distributor.policeStation && `P.S. ${distributor.policeStation}`,
      ].filter(Boolean).join(', ');

      const distributorSnapshot = {
        id: distributorId,
        name: distributor.name || '',
        category: distributor.category || '',
        phone: distributor.phone || '',
        email: distributor.email || '',
        gstin: distributor.gstin || '',
        state: distributor.state || '',
        address: distributor.address || '',
      };

      const orderAddress = {
        name: distributor.name || '',
        street: street || distributor.address || '',
        address: distributor.address || '',
        city: distributor.district || distributor.village || '',
        state: distributor.state || '',
        pincode: distributor.pincode || '',
        postal_code: distributor.pincode || '',
        country: 'India',
        phone: distributor.phone || '',
        email: distributor.email || '',
        gstin: distributor.gstin || '',
      };

      const nowTs = getTimestamp();
      transaction.set(number, { orderId: docRef.id });
      transaction.create(docRef, {
        orderNumber: number.id,
        orderChannel: 'offline',
        pricingMode: 'custom_admin',
        userId: null,
        createdByAdminId: adminUid,
        distributorId,
        distributorSnapshot,
        customerName: distributor.name || 'Distributor',
        username: distributor.name || 'Distributor',
        address_id: null,
        address: orderAddress,
        subtotal,
        shipping_fee: shippingFee,
        total_amount: totalAmount,
        ...inventory,
        shipping_method: 'offline_bulk',
        payment_method: normalizedPaymentMethod,
        paymentMode: normalizedPaymentMethod,
        payment_status,
        paidAmount,
        balanceDue,
        payments: initialPayments,
        transaction_id: txId || null,
        notes: orderNotes || '',
        status: normalizedInitialStatus,
        placedDate: nowTs,
        ...(normalizedInitialStatus === 'Delivered' ? { deliveredDate: nowTs } : {}),
        createdAt: nowTs,
        updatedAt: nowTs,
      });

      return { orderId: docRef.id, orderNumber: number.id, invoiceEligible: true, deduplicated: false };
    });

    // Distributor orders are direct sales: issue after the stock/order
    // transaction commits, independent of delivery or payment status.
    // The existing invoice service safely retries without another deduction.
    const invoice = outcome.invoiceEligible
      ? await tryIssueOrderInvoice(outcome.orderId)
      : { invoiceStatus: 'not_due' };

    res.status(201).json({
      message: 'Offline bulk order created successfully.',
      orderId: outcome.orderId,
      orderNumber: outcome.orderNumber,
      ...invoice,
    });
  } catch (error) {
    if (error instanceof StockError) return res.status(error.status).json({ message: error.message });
    res.status(500).json({ message: 'Failed to create offline bulk order.', error: error.message });
  }
};

// Admin - Record a payment received from distributor for an offline bulk order
exports.adminRecordOfflineOrderPayment = async (req, res) => {
  try {
    const adminUid = req.user.uid;
    const { orderId } = req.params;
    if (typeof orderId !== 'string' || !orderId.trim()) {
      return res.status(400).json({ message: 'Order ID is required.' });
    }
    const body = req.body || {};
    const paymentId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
    if (!requestId.test(paymentId)) {
      return res.status(400).json({ message: 'Invalid submission ID.' });
    }
    const paidDate = parseIsoDate(body.paidDate, 'Payment date', true);
    const rawAmount = Number(body.amount);
    if (body.amount === '' || body.amount === null || body.amount === undefined || !Number.isFinite(rawAmount) || rawAmount < 0.01 || rawAmount > 1e9) {
      return res.status(400).json({ message: 'Enter a valid payment amount.' });
    }
    const amount = round2(rawAmount);
    const paymentMode = typeof body.paymentMode === 'string' ? body.paymentMode.trim() : '';
    if (!['Online', 'Offline'].includes(paymentMode)) {
      return res.status(400).json({ message: 'Select a valid payment mode.' });
    }
    if (body.transactionId != null && typeof body.transactionId !== 'string') {
      return res.status(400).json({ message: 'Enter a valid transaction ID.' });
    }
    const transactionId = typeof body.transactionId === 'string' ? body.transactionId.trim().slice(0, 160) : '';
    if (body.notes != null && typeof body.notes !== 'string') {
      return res.status(400).json({ message: 'Enter valid notes.' });
    }
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';

    const docRef = ordersCollection.doc(orderId.trim());
    const result = await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(docRef);
      if (!snapshot.exists) throw new StockError('Order not found.', 404);
      const data = snapshot.data();

      if (isAssistedOrder(data) || (data.orderChannel !== 'offline' && !data.distributorId)) {
        throw new StockError('Manual payments can only be recorded for offline bulk orders.', 400);
      }
      const orderStatus = String(data.status || '').toLowerCase();
      if (['cancelled', 'returned'].includes(orderStatus)) {
        throw new StockError('Cannot record payments on a cancelled or returned order.', 409);
      }

      if (Array.isArray(data.payments)) {
        const existing = data.payments.find(entry => entry.id === paymentId);
        if (existing) {
          return {
            id: paymentId,
            replayed: true,
            payment_status: data.payment_status,
            paidAmount: data.paidAmount,
            balanceDue: data.balanceDue,
            payment_method: data.payment_method,
            transaction_id: data.transaction_id || '',
            payments: data.payments,
          };
        }
      }

      const { totalAmount, payments: baselinePayments, currentPaid, currentBalanceDue } = resolveOfflinePaymentsBaseline(data);
      if (currentBalanceDue <= 0 || data.payment_status === 'Paid') {
        throw new StockError('This order is already fully paid.', 400);
      }
      if (amount > currentBalanceDue) {
        throw new StockError(`Payment amount cannot exceed the remaining balance due (₹${currentBalanceDue}).`, 400);
      }

      const newPaidAmount = round2(currentPaid + amount);
      const newBalanceDue = round2(Math.max(0, totalAmount - newPaidAmount));
      const newPaymentStatus = newBalanceDue === 0 ? 'Paid' : 'Partial';
      const entry = {
        id: paymentId,
        paidDate,
        amount,
        paymentMode,
        transactionId,
        notes,
        recordedBy: adminUid,
        recordedAt: new Date().toISOString(),
      };
      const nextPayments = [...baselinePayments, entry];

      transaction.update(docRef, {
        payments: nextPayments,
        paidAmount: newPaidAmount,
        balanceDue: newBalanceDue,
        payment_status: newPaymentStatus,
        paymentMode,
        payment_method: paymentMode,
        transaction_id: transactionId || data.transaction_id || null,
        updatedBy: adminUid,
        updatedAt: getTimestamp(),
      });

      return {
        id: paymentId,
        replayed: false,
        payment_status: newPaymentStatus,
        paidAmount: newPaidAmount,
        balanceDue: newBalanceDue,
        payment_method: paymentMode,
        transaction_id: transactionId,
        payments: nextPayments,
      };
    });

    res.status(200).json(result);
  } catch (error) {
    if (error instanceof StockError) return res.status(error.status).json({ message: error.message });
    res.status(500).json({ message: 'Failed to record payment.', error: error.message });
  }
};

// Admin - Get all orders
exports.getAllOrdersForAdmin = async (req, res) => {
  try {
    const snapshot = await ordersCollection.orderBy('createdAt', 'desc').get();

    const rows = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
    const profiles = await profilesForOrders(db, rows);
    const orders = rows.map(data => {
      const userId = ownerId(data);
      const isOffline = data.orderChannel === 'offline' || Boolean(data.distributorId);
      const customerName = isOffline ? resolveOfflineBuyer(data).name : account(profiles.get(userId)).name;
      return {
        ...data,
        userId,
        username: customerName,
        customerName,
        ...(isAssistedOrder(data) ? { customerPhone: data.customerPhone || data.address?.phone || null } : {}),
        ...serializeMilestones(data),
        created_at: serializeDate(data.createdAt ?? data.created_at),
        updated_at: toISO(data.updatedAt),
        status: data.status ? data.status.toLowerCase() : undefined
      };
    });

    res.status(200).json(orders);
  } catch (error) {
    console.error('Error fetching all orders for admin:', error);
    res.status(500).json({ message: 'Failed to fetch all orders.', error: error.message });
  }
};

// ... (rest of the file)

exports.adminUpdateOrderStatus = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { status } = req.body;

    const orderRef = ordersCollection.doc(orderId);
    if (typeof status !== 'string' || !['placed', 'processing', 'shipped', 'out for delivery', 'delivered', 'cancelled', 'returned'].includes(status.toLowerCase())) {
      throw new StockError('Invalid order status.');
    }
    const nextStatus = status.toLowerCase();
    if (nextStatus === 'processing') {
      const snapshot = await orderRef.get();
      if (!snapshot.exists) throw new StockError('Order not found', 404);
      const snapshotData = snapshot.data();
      if (isAssistedOrder(snapshotData) && !isAssistedFulfillable(snapshotData)) {
        throw new StockError('Only paid assisted orders with deducted stock can enter fulfillment.', 409);
      }
      if (!isDistributorInvoiceOrder(snapshotData)) {
        if (!['placed', 'processing'].includes(String(snapshotData.status || '').toLowerCase())) {
          throw new StockError('Only Placed or Processing orders can be booked.', 409);
        }
        const bookingResult = await processOrder(req, res, {
          allowTestingFallback: process.env.APP_ENV === 'testing',
          ...(testingEarlyInvoicesEnabled() ? { onProcessed: () => tryIssueOrderInvoice(orderId) } : {}),
        });
        if (bookingResult?.handled !== false) return;
      }
    }
    let linkCancellation = null;
    if (nextStatus === 'cancelled') {
      const preSnap = await orderRef.get();
      if (!preSnap.exists) throw new StockError('Order not found', 404);
      const preOrder = preSnap.data();
      const preStatus = String(preOrder.status || '').toLowerCase();
      if (preStatus === 'cancelled') {
        return res.status(200).json({
          message: 'Order status updated successfully',
          statusUpdated: status,
          timestampField: 'cancelledDate',
        });
      }
      if (isAssistedOrder(preOrder) && preStatus === 'awaiting payment') {
        if (!['pending', 'reserved', 'released'].includes(preOrder.stockDeductionStatus) ||
            String(preOrder.payment_status || '').toLowerCase() === 'paid' ||
            preOrder.razorpay_payment_id || preOrder.payment_id) {
          throw new StockError('Order payment state changed; refresh before cancelling.', 409);
        }
        const providerLinkId = preOrder.paymentLink?.providerLinkId;
        const linkState = String(preOrder.paymentLink?.state || '').toLowerCase();
        const genStatus = String(preOrder.paymentLink?.generationStatus || '').toLowerCase();
        if (!providerLinkId && ['ambiguous', 'pending_persistence', 'generating'].includes(genStatus)) {
          throw new StockError('Confirm or recover the pending Razorpay payment link before cancelling this order.', 409);
        }
        if (providerLinkId && !TERMINAL_PAYMENT_LINK_STATES.has(linkState)) {
          linkCancellation = await cancelAssistedPaymentLink(orderId, providerLinkId, req.headers?.authorization);
        } else if (linkState) {
          linkCancellation = { cancelled: true, state: linkState };
        }
      }
    }
    const timestampField = nextStatus === 'out for delivery' ? 'outForDeliveryDate' : `${nextStatus}Date`;
    const issueOnDelivery = await db.runTransaction(async transaction => {
      const orderDoc = await transaction.get(orderRef);
      if (!orderDoc.exists) throw new StockError('Order not found', 404);
      const order = orderDoc.data();
      const previous = order.status?.toLowerCase();
      const assisted = isAssistedOrder(order);
      const intentId = assisted && nextStatus === 'cancelled' && previous === 'awaiting payment'
        ? order.paymentLink?.intentId
        : null;
      const intentRef = intentId ? db.collection('paymentIntents').doc(intentId) : null;
      const intentSnap = intentRef ? await transaction.get(intentRef) : null;
      const isOffline = isDistributorInvoiceOrder(order);
      const managed = !isOffline && isShadowfaxManaged(order);
      if (!isOffline && requiresShadowfaxForwardUpdates(order) && isCarrierStage(nextStatus)) {
        throw new StockError(SHADOWFAX_MANAGED_MESSAGE, 409);
      }
      if (previous === nextStatus) return !isOffline;
      if (!isOffline && bookingPending(order)) {
        throw new StockError('Check the pending booking in Shadowfax 360 before changing status.', 409);
      }
      if (managed && nextStatus === 'placed') throw new StockError('A managed shipment cannot be moved back to Placed.', 409);
      if (managed && nextStatus === 'cancelled' && hasActiveShipment(order) && !carrierCancellationConfirmed(order)) {
        throw new StockError('Cancel the shipment in Shadowfax first.', 409);
      }
      if (managed && nextStatus === 'returned' && !carrierReturnConfirmed(order)) {
        throw new StockError('Wait for the carrier to confirm the goods have been returned before restoring stock.', 409);
      }
      const finalStatuses = ['cancelled', 'returned'];
      const restock = finalStatuses.includes(nextStatus);
      if (finalStatuses.includes(previous) || previous === 'lost') {
        throw new StockError('A cancelled or returned order cannot be reopened.', 409);
      }

      if (['awaiting payment', 'payment review'].includes(previous) && nextStatus !== 'cancelled') {
        throw new StockError('Unpaid or Payment Review orders cannot enter fulfillment.', 409);
      }
      if (assisted) {
        if (nextStatus !== 'cancelled') {
          if (!isAssistedFulfillable(order)) {
            throw new StockError('Only paid assisted orders with deducted stock can enter fulfillment.', 409);
          }
        } else if (previous === 'awaiting payment') {
          if (!['pending', 'reserved', 'released'].includes(order.stockDeductionStatus) ||
              String(order.payment_status || '').toLowerCase() === 'paid' ||
              order.razorpay_payment_id || order.payment_id ||
              order.restocked || order.stockDeduction) {
            throw new StockError('Order payment state changed; refresh before cancelling.', 409);
          }
          const activeLinkId = order.paymentLink?.providerLinkId;
          const activeLinkState = String(order.paymentLink?.state || '').toLowerCase();
          const activeGenStatus = String(order.paymentLink?.generationStatus || '').toLowerCase();
          if (!activeLinkId && ['ambiguous', 'pending_persistence', 'generating'].includes(activeGenStatus)) {
            throw new StockError('Confirm or recover the pending Razorpay payment link before cancelling this order.', 409);
          }
          if (activeLinkId && !TERMINAL_PAYMENT_LINK_STATES.has(activeLinkState) && !linkCancellation?.cancelled) {
            throw new StockError('Order payment link state changed; retry cancellation.', 409);
          }
          if (intentSnap?.exists) {
            const intent = intentSnap.data();
            if (intent.status === 'paid' || intent.razorpayPaymentId) {
              throw new StockError('Payment was captured for this order; refresh before cancelling.', 409);
            }
          }
          if (order.stockDeductionStatus === 'reserved') {
            const stockSvc = createInventoryAssistedPackedStockService();
            const released = await stockSvc.releaseAssistedStockReservation(transaction, orderRef, {
              intentId: intentId || null,
              reason: 'admin_cancelled',
              nextOrderStatus: 'Cancelled',
              paymentLinkState: linkCancellation?.state || 'cancelled',
              actorId: req.user?.uid || 'admin-cancel',
            });
            if (!released.ok) {
              throw new StockError('Unable to release reserved packed stock for this order; refresh before cancelling.', 409);
            }
            return;
          }
          if (intentSnap?.exists) {
            transaction.update(intentRef, { status: 'cancelled', cancelledAt: getTimestamp(), updatedAt: getTimestamp() });
          }
          transaction.update(orderRef, {
            status: 'Cancelled',
            stockDeductionStatus: 'cancelled',
            cancelledDate: getTimestamp(),
            updatedAt: getTimestamp(),
            ...(order.paymentLink ? { paymentLink: { ...order.paymentLink, state: linkCancellation?.state || 'cancelled' } } : {}),
          });
          return;
        } else if (previous === 'payment review') {
          if (order.restocked || order.stockDeduction) {
            throw new StockError('Payment review order has unexpected stock deduction metadata.', 409);
          }
          transaction.update(orderRef, {
            status: 'Cancelled',
            cancelledDate: getTimestamp(),
            updatedAt: getTimestamp(),
          });
          return;
        } else if (order.stockDeductionStatus !== 'deducted') {
          throw new StockError('Order cannot restore stock because packed stock was never deducted.', 409);
        }
      }

      const update = { status, updatedAt: getTimestamp(), [timestampField]: getTimestamp() };
      if (restock && !order.restocked && !finalStatuses.includes(previous)) {
        const review = await restoreOrderStock(transaction, orderRef, order, req.user.uid);
        update.restocked = true;
        update.restockedAt = getTimestamp();
        if (review) update.warehouseRestockReviewRequired = true;
      }
      transaction.update(orderRef, update);
      return !isOffline;
    });

    const invoice = issueOnDelivery && canIssueOnlineInvoice({ status: nextStatus }, testingEarlyInvoicesEnabled())
      ? await tryIssueOrderInvoice(orderId) : {};

    res.status(200).json({ 
      message: "Order status updated successfully",
      statusUpdated: status,
      timestampField,
      ...invoice,
    });
  } catch (error) {
    if (error instanceof StockError) return res.status(error.status).json({ message: error.message });
    res.status(500).json({ message: "Failed to update order status", error: error.message });
  }
};

// Get order by ID (Admin)
exports.adminGetOrderById = async (req, res) => {
  try {
    const { orderId } = req.params;
    const doc = await ordersCollection.doc(orderId).get();
    if (!doc.exists) {
      return res.status(404).json({ message: 'Order not found.' });
    }
    const orderData = doc.data();

    const userId = ownerId(orderData);
    const isOffline = orderData.orderChannel === 'offline' || Boolean(orderData.distributorId);
    const assisted = isAssistedOrder(orderData);
    const intentId = assisted ? orderData.paymentLink?.intentId : null;
    const [userSnap, phones, intentSnap] = isOffline
      ? [null, new Map(), null]
      : await Promise.all([
          userId ? usersCollection.doc(userId).get() : Promise.resolve(null),
          userId ? verifiedPhones(auth, [userId]) : Promise.resolve(new Map()),
          intentId ? db.collection('paymentIntents').doc(intentId).get() : Promise.resolve(null),
        ]);
    const profile = userSnap?.data();
    const customer = isOffline ? resolveOfflineBuyer(orderData) : account(profile, phones.get(userId));
    const intentData = intentSnap?.exists ? intentSnap.data() : null;

    // Enrich items with original product images and details if missing
    let items = Array.isArray(orderData.items) ? orderData.items : [];
    const productReader = createRequestDocumentReader(db.collection('products'), ['name', 'images', 'image', 'imageUrl']);
    await productReader.prime(
      items
        .filter(item => !(item.image || item.imageUrl) || !(item.name || item.productName || item.comboName))
        .map(item => item.productId || item.product_id)
        .filter(Boolean),
    );
    items = await Promise.all(
      items.map(async (item) => {
        const productId = item.productId || item.product_id;
        let image = item.image || item.imageUrl;
        let name = item.name || item.productName || item.comboName;
        let variantName = item.variant_name || item.variantName || item.weight;

        if (productId && (!image || !name)) {
          try {
            const productDoc = await productReader.get(productId);
            if (productDoc.exists) {
              const pData = productDoc.data();
              if (!name) name = pData.name;
              if (!image) {
                image =
                  pData.images?.main ||
                  (Array.isArray(pData.images?.gallery) && pData.images.gallery[0]) ||
                  (Array.isArray(pData.images) && pData.images[0]) ||
                  pData.image ||
                  pData.imageUrl;
              }
            }
          } catch (pErr) {
            console.warn('Error resolving product image for ' + productId + ':', pErr.message);
          }
        }

        return {
          ...item,
          productId,
          product_id: productId,
          name: name || 'Product Item',
          image: image || null,
          variant_name: variantName,
        };
      })
    );

    const isPaidAssisted = assisted && (
      String(orderData.payment_status || '').toLowerCase() === 'paid' ||
      Boolean(orderData.razorpay_payment_id || orderData.payment_id || intentData?.razorpayPaymentId)
    );
    const assistedPaymentFields = assisted ? {
      razorpay_payment_id: orderData.razorpay_payment_id || orderData.payment_id || intentData?.razorpayPaymentId || null,
      paymentCompletedAt: isPaidAssisted
        ? toISO(orderData.paidAt || intentData?.paidAt || orderData.placedDate || orderData.updatedAt)
        : null,
      paymentLink: {
        ...(orderData.paymentLink || {}),
        intentId: orderData.paymentLink?.intentId || intentSnap?.id || null,
        referenceId: orderData.paymentLink?.referenceId || intentData?.referenceId || null,
        providerLinkId: orderData.paymentLink?.providerLinkId || intentData?.providerLinkId || null,
        shortUrl: orderData.paymentLink?.shortUrl || intentData?.shortUrl || null,
        expireBy: orderData.paymentLink?.expireBy ?? intentData?.expireBy ?? null,
        state: orderData.paymentLink?.state || intentData?.linkState || 'pending_generation',
        generationStatus: orderData.paymentLink?.generationStatus || intentData?.linkGeneration?.status || 'pending',
        attemptCount: orderData.paymentLink?.attemptCount ?? intentData?.linkGeneration?.attemptCount ?? 0,
        lastError: orderData.paymentLink?.lastError || intentData?.linkGeneration?.lastError || null,
      },
      paymentReconciliation: orderData.paymentReconciliation || null,
    } : {};

    const order = {
      id: doc.id,
      ...orderData,
      ...assistedPaymentFields,
      userId,
      username: customer.name,
      customerName: customer.name,
      customerEmail: isOffline ? customer.email : (profile?.email || null),
      customerPhone: customer.phone || orderData.customerPhone || null,
      profileStatus: customer.profileStatus,
      items,
      ...serializeMilestones(orderData),
      created_at: serializeDate(orderData.createdAt ?? orderData.created_at),
      updated_at: toISO(orderData.updatedAt),
      placedDate: toISO(orderData.placedDate || orderData.createdAt),
      cancelledDate: toISO(orderData.cancelledDate),
      returnedDate: toISO(orderData.returnedDate),
      invoiceDate: toISO(orderData.invoiceDate),
      status: orderData.status ? orderData.status.toLowerCase() : undefined
    };
    res.status(200).json(order);
  } catch (error) {
    console.error('Error getting order:', error);
    res.status(500).json({ message: 'Failed to get order.', error: error.message });
  }
};


exports.getOrGenerateInvoice = async (req, res) => {
  try {
    const { orderId } = req.params;
    const orderDoc = await ordersCollection.doc(orderId).get();
    if (!orderDoc.exists) {
      return res.status(404).json({ message: 'Order not found' });
    }

    const orderData = orderDoc.data();
    if (
      isAssistedOrder(orderData) &&
      (orderData.stockDeductionStatus !== 'deducted' ||
        String(orderData.payment_status || '').trim().toLowerCase() !== 'paid')
    ) {
      return res.status(409).json({ message: 'Invoices are unavailable until assisted payment and stock deduction are completed.' });
    }
    const status = String(orderData.status || '').toLowerCase();
    const distributor = isDistributorInvoiceOrder(orderData);
    if (distributor && !canIssueDistributorInvoice(orderData)) {
      return res.status(409).json({ message: 'This distributor order has no eligible sales invoice.' });
    }
    if (!distributor && !['processing', 'shipped', 'out for delivery', 'delivered'].includes(status)) {
      return res.status(409).json({ message: 'Invoices are available from processing through delivery.' });
    }

    // Testing downloads retry and read the same final PDF from Processing onward.
    // Production retains its pre-delivery preview behaviour.
    if (distributor || canIssueOnlineInvoice(orderData, testingEarlyInvoicesEnabled())) {
      await issueInvoice({ db, bucket, orderId, serverTimestamp: getTimestamp,
        allowEarlyOnlineIssue: testingEarlyInvoicesEnabled() });
      const fresh = await ordersCollection.doc(orderId).get();
      const pdf = await readIssuedInvoice(fresh.data(), bucket);
      if (!pdf) return res.status(503).json({ message: 'Invoice is not available yet.' });
      const safeFilename = String(fresh.data().invoiceNumber || orderId).replace(/[^a-zA-Z0-9_-]/g, '_');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="Invoice-' + safeFilename + '.pdf"');
      return res.end(pdf);
    }
    // Processing and shipping downloads remain private previews until delivery.
    const ensured = await ensureOrderInvoiceNumber(db, orderId, {
      serverTimestamp: getTimestamp,
    });

    // Stream privately so early admin downloads never publish a customer URL.
    const pdf = await generateInvoicePdf(ensured.orderData);
    const safeFilename = String(ensured.invoiceNumber || orderData.orderNumber || orderId).replace(/[^a-zA-Z0-9_-]/g, '_');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="Invoice-' + safeFilename + '.pdf"');
    return res.end(pdf);
  } catch (error) {
    console.error('Invoice generation failed:', error.message);
    return res.status(500).json({ message: 'Failed to generate invoice' });
  }
};

function sendAssistedOrderError(res, error, fallbackMessage) {
  if (error instanceof AssistedOrderError) {
    return res.status(error.status).json({
      code: error.code,
      message: error.message,
      ...(error.shortages ? { shortages: error.shortages } : {}),
      ...(error.orderId ? { orderId: error.orderId } : {}),
      ...(error.orderNumber ? { orderNumber: error.orderNumber } : {}),
      ...(error.intentId ? { intentId: error.intentId } : {}),
      ...(error.orderId ? { orderStatus: error.orderStatus || 'Awaiting Payment' } : {}),
      ...(error.paymentLink ? { paymentLink: error.paymentLink } : {}),
      ...(error.recoverable !== undefined ? { recoverable: error.recoverable } : {}),
    });
  }
  if (error instanceof StockError) {
    return res.status(error.status).json({ message: error.message });
  }
  console.error('[assistedOrder] error:', error.code || error.message);
  return res.status(500).json({ message: fallbackMessage });
}

exports.adminCreateAssistedOrder = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const result = await createAssistedOrder({
      adminUid: req.user?.uid,
      authorization: req.headers?.authorization,
      body: req.body || {},
    });
    return res.status(result.deduplicated ? 200 : 201).json(result);
  } catch (error) {
    return sendAssistedOrderError(res, error, 'Failed to create Admin-Assisted order.');
  }
};

exports.adminRetryAssistedPaymentLink = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const result = await retryAssistedPaymentLink({
      orderId: req.params.orderId,
      adminUid: req.user?.uid,
      authorization: req.headers?.authorization,
      body: req.body || {},
    });
    return res.status(200).json(result);
  } catch (error) {
    return sendAssistedOrderError(res, error, 'Failed to generate or recover payment link.');
  }
};

exports.adminGetAssistedOrderById = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const result = await getAssistedOrder({ orderId: req.params.orderId });
    return res.status(200).json(result);
  } catch (error) {
    return sendAssistedOrderError(res, error, 'Failed to fetch Admin-Assisted order details.');
  }
};

exports.adminGetAssistedCatalog = async (_req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const result = await getAssistedCatalog();
    return res.status(200).json(result);
  } catch (error) {
    return sendAssistedOrderError(res, error, 'Failed to load catalog packed-stock availability.');
  }
};

exports.adminCheckAssistedServiceability = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const result = await checkPincodeServiceabilityOnStorefront(req.query?.pincode);
    return res.status(200).json(result);
  } catch (error) {
    return sendAssistedOrderError(res, error, 'Failed to check delivery pincode serviceability.');
  }
};

exports.adminQuoteAssistedOrder = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const result = await quoteAssistedOrderPreview({
      authorization: req.headers?.authorization,
      body: req.body || {},
    });
    return res.status(200).json(result);
  } catch (error) {
    return sendAssistedOrderError(res, error, 'Failed to calculate assisted order quote.');
  }
};

exports.adminNotifyAssistedPaymentLinkSms = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const result = await notifyAssistedPaymentLinkSms({
      orderId: req.params.orderId,
      authorization: req.headers?.authorization,
    });
    return res.status(200).json(result);
  } catch (error) {
    return sendAssistedOrderError(res, error, 'Failed to send payment link via SMS.');
  }
};

exports.adminCheckAssistedPaymentStatus = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const result = await checkAssistedPaymentStatus({
      orderId: req.params.orderId,
      authorization: req.headers?.authorization,
    });
    return res.status(200).json(result);
  } catch (error) {
    return sendAssistedOrderError(res, error, 'Failed to check payment link status.');
  }
};

exports.internalDeductAssistedPayment = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await deductAssistedOrderOnVerifiedPayment({
      orderId: req.params.orderId,
      intentId: body.intentId,
      providerLinkId: body.providerLinkId,
      payment: body.payment,
      captureVerified: body.captureVerified === true,
      actorId: body.actorId || 'storefront-webhook',
    });
    if (result.code === 'payment_not_verified') {
      return res.status(422).json(result);
    }
    return res.status(200).json(result);
  } catch (error) {
    return sendAssistedOrderError(res, error, 'Failed to deduct packed stock for assisted order.');
  }
};

exports.internalReleaseAssistedReservation = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await releaseAssistedOrderReservation({
      orderId: req.params.orderId,
      intentId: body.intentId || null,
      reason: body.reason || 'payment_link_expired',
      paymentLinkState: body.paymentLinkState || null,
      actorId: body.actorId || 'storefront-webhook',
    });
    return res.status(result.ok ? 200 : 409).json(result);
  } catch (error) {
    return sendAssistedOrderError(res, error, 'Failed to release reserved packed stock for assisted order.');
  }
};
