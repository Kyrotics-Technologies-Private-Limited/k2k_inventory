const { account, ownerId, profilesForOrders, verifiedPhones } = require('../services/customerIdentity');
const { createRequestDocumentReader } = require('../services/requestDocumentReader');
const admin = require('firebase-admin');
const { generateInvoicePdf, formatInvoiceNumber } = require('../services/invoicePdf');
const { availableOrderNumber } = require('../services/orderNumber');
const { processOrder, bookingPending, refreshTracking } = require('../services/processingShipment');
const { isShadowfaxManaged, isCarrierStage, carrierReturnConfirmed, carrierCancellationConfirmed, hasActiveShipment, SHADOWFAX_MANAGED_MESSAGE, serializeMilestones, serializeDate } = require('../services/orderMilestones');
const { bucket, auth } = require('../firebase/firebase-config');
const { v4: uuidv4 } = require('uuid');
const db = admin.firestore();
const ordersCollection = db.collection('orders');
const usersCollection = db.collection('users');
const distributorsCollection = db.collection('distributors');
const { deductOrderStock, restoreOrderStock } = require('../services/checkoutStockService');
const { StockError } = require('../services/warehouseStockService');
const { documentId, requestId } = require('../routes/vendorHelpers');

const OFFLINE_PAYMENT_METHODS = ['Cash', 'UPI', 'Bank Transfer', 'Cheque', 'Credit', 'Card', 'Other'];
const OFFLINE_PAYMENT_STATUSES = ['Paid', 'Pending', 'Partial'];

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

async function saveOrderInvoice(orderRef, updatedOrder) {
  const invoiceNumber = updatedOrder.invoiceNumber || formatInvoiceNumber(updatedOrder.id, updatedOrder.created_at || updatedOrder.createdAt);
  const pdfBuffer = await generateInvoicePdf(updatedOrder);
  const fileName = `invoices/${updatedOrder.id}-${Date.now()}.pdf`;
  const file = bucket.file(fileName);
  const uuid = uuidv4();
  await file.save(pdfBuffer, {
    contentType: 'application/pdf',
    metadata: {
      metadata: {
        firebaseStorageDownloadTokens: uuid,
      },
    },
  });
  const invoiceUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(fileName)}?alt=media&token=${uuid}`;
  await orderRef.update({
    invoiceUrl,
    invoiceNumber,
    invoiceDate: admin.firestore.FieldValue.serverTimestamp(),
  });
  return { invoiceUrl, invoiceNumber };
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
      if (hasActiveShipment(order) || (order.payment_id || order.transaction_id || String(order.payment_status || '').toLowerCase() === 'paid')) {
        throw new StockError('Contact support to cancel an active shipment.', 409);
      }
      if (!['placed', 'processing'].includes(status)) {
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
      payment_method = 'Cash',
      payment_status = 'Paid',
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

    if (!OFFLINE_PAYMENT_METHODS.includes(payment_method)) {
      return res.status(400).json({ message: 'Select a valid payment method.' });
    }
    if (!OFFLINE_PAYMENT_STATUSES.includes(payment_status)) {
      return res.status(400).json({ message: 'Select a valid payment status.' });
    }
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
          if (existingData.createdByAdminId !== adminUid) {
            throw new StockError('Submission already exists.', 409);
          }
          return { orderId: docRef.id, orderNumber: existingData.orderNumber || docRef.id, deduplicated: true };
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
        payment_method,
        payment_status,
        transaction_id: txId || null,
        notes: orderNotes || '',
        status: normalizedInitialStatus,
        placedDate: nowTs,
        ...(normalizedInitialStatus === 'Delivered' ? { deliveredDate: nowTs } : {}),
        createdAt: nowTs,
        updatedAt: nowTs,
      });

      return { orderId: docRef.id, orderNumber: number.id, deduplicated: false };
    });

    if (!outcome.deduplicated && normalizedInitialStatus === 'Delivered') {
      try {
        const updatedDoc = await docRef.get();
        await saveOrderInvoice(docRef, { id: updatedDoc.id, ...updatedDoc.data() });
      } catch (invoiceError) {
        console.error('Error generating offline order invoice:', invoiceError);
      }
    }

    res.status(201).json({
      message: 'Offline bulk order created successfully.',
      orderId: outcome.orderId,
      orderNumber: outcome.orderNumber,
    });
  } catch (error) {
    if (error instanceof StockError) return res.status(error.status).json({ message: error.message });
    res.status(500).json({ message: 'Failed to create offline bulk order.', error: error.message });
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
      if (snapshotData.orderChannel !== 'offline') {
        if (!['placed', 'processing'].includes(String(snapshotData.status || '').toLowerCase())) {
          throw new StockError('Only Placed or Processing orders can be booked.', 409);
        }
        return processOrder(req, res);
      }
    }
    const timestampField = nextStatus === 'out for delivery' ? 'outForDeliveryDate' : `${nextStatus}Date`;
    await db.runTransaction(async transaction => {
      const orderDoc = await transaction.get(orderRef);
      if (!orderDoc.exists) throw new StockError('Order not found', 404);
      const order = orderDoc.data();
      const previous = order.status?.toLowerCase();
      const isOffline = order.orderChannel === 'offline';
      const managed = !isOffline && isShadowfaxManaged(order);
      if (managed && isCarrierStage(nextStatus)) {
        throw new StockError(SHADOWFAX_MANAGED_MESSAGE, 409);
      }
      if (previous === nextStatus) return;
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

      const update = { status, updatedAt: getTimestamp(), [timestampField]: getTimestamp() };
      if (restock && !order.restocked && !finalStatuses.includes(previous)) {
        const review = await restoreOrderStock(transaction, orderRef, order, req.user.uid);
        update.restocked = true;
        update.restockedAt = getTimestamp();
        if (review) update.warehouseRestockReviewRequired = true;
      }
      transaction.update(orderRef, update);
    });

    // If delivered, generate invoice PDF, upload to Firebase Storage, and save URL
if (status.toLowerCase() === 'delivered') {
  try {
    console.log('Starting invoice generation...');
    const updatedDoc = await orderRef.get();
    await saveOrderInvoice(orderRef, { id: updatedDoc.id, ...updatedDoc.data() });
    console.log('Order updated with invoice information');
  } catch (invoiceError) {
    console.error('Error generating invoice:', invoiceError);
    // Don't throw the error, just log it so the status update still succeeds
  }
}


    res.status(200).json({ 
      message: "Order status updated successfully",
      statusUpdated: status,
      timestampField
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
    const [userSnap, phones] = isOffline
      ? [null, new Map()]
      : await Promise.all([
          userId ? usersCollection.doc(userId).get() : Promise.resolve(null),
          userId ? verifiedPhones(auth, [userId]) : Promise.resolve(new Map()),
        ]);
    const profile = userSnap?.data();
    const customer = isOffline ? resolveOfflineBuyer(orderData) : account(profile, phones.get(userId));

    // Enrich items with original product images and details if missing
    let items = Array.isArray(orderData.items) ? orderData.items : [];
    const productReader = createRequestDocumentReader(db.collection('products'), ['name', 'images', 'image', 'imageUrl']);
    await productReader.prime(
      items
        .filter(item => !(item.image || item.imageUrl) || !(item.name || item.productName))
        .map(item => item.productId || item.product_id),
    );
    items = await Promise.all(
      items.map(async (item) => {
        const productId = item.productId || item.product_id;
        let image = item.image || item.imageUrl;
        let name = item.name || item.productName;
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

    const order = {
      id: doc.id,
      ...orderData,
      userId,
      username: customer.name,
      customerName: customer.name,
      customerEmail: isOffline ? customer.email : (profile?.email || null),
      customerPhone: customer.phone,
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
    const status = String(orderData.status || '').toLowerCase();
    if (!['processing', 'shipped', 'out for delivery', 'delivered'].includes(status)) {
      return res.status(409).json({ message: 'Invoices are available from processing through delivery.' });
    }

    // Stream privately so early admin downloads never publish a customer URL.
    const pdf = await generateInvoicePdf({ id: orderId, ...orderData });
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="Invoice-' + (orderData.orderNumber || orderId).replace(/[^a-zA-Z0-9_-]/g, '_') + '.pdf"');
    return res.end(pdf);
  } catch (error) {
    console.error('Invoice generation failed:', error.message);
    return res.status(500).json({ message: 'Failed to generate invoice' });
  }
};
