const IST_TIME_ZONE = 'Asia/Kolkata';
const MAX_INVOICE_NUMBER_LENGTH = 16;
const MAX_SEQUENCE = 99999;

/**
 * Parses a Firestore Timestamp, serialized timestamp object, Date, or ISO string.
 */
function parseIstDate(dateInput) {
  if (!dateInput) return new Date();
  let d;
  if (dateInput instanceof Date) {
    d = dateInput;
  } else if (typeof dateInput.toDate === 'function') {
    d = dateInput.toDate();
  } else if (typeof dateInput === 'object') {
    const rawSeconds = dateInput.seconds !== undefined ? dateInput.seconds : dateInput._seconds;
    if (Number.isFinite(rawSeconds)) {
      const rawNanos = dateInput.nanoseconds !== undefined ? dateInput.nanoseconds : dateInput._nanoseconds;
      const nanos = Number.isFinite(rawNanos) ? rawNanos : 0;
      d = new Date(rawSeconds * 1000 + Math.floor(nanos / 1e6));
    } else {
      d = new Date(NaN);
    }
  } else {
    d = new Date(dateInput);
  }
  return d && Number.isFinite(d.getTime()) ? d : new Date();
}

/**
 * Extracts day, month, and year in Asia/Kolkata (IST).
 */
function getIstDateParts(dateInput) {
  const d = parseIstDate(dateInput);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: IST_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    day: map.day,
    month: map.month,
    year: map.year,
    dayNum: Number(map.day),
    monthNum: Number(map.month),
    yearNum: Number(map.year),
  };
}

/**
 * Returns the 4-digit Indian financial year code (e.g. '2627' for Apr 2026 - Mar 2027)
 * using IST so counters automatically roll over on 1 April 00:00:00 IST.
 */
function getFinancialYearCode(dateInput) {
  const { monthNum, yearNum } = getIstDateParts(dateInput);
  const fyStart = monthNum >= 4 ? yearNum % 100 : (yearNum - 1) % 100;
  const fyEnd = (fyStart + 1) % 100;
  return `${String(fyStart).padStart(2, '0')}${String(fyEnd).padStart(2, '0')}`;
}

/**
 * Resolves the invoice channel code:
 * - 'OF' for offline / distributor bulk orders
 * - 'ON' for regular online and admin-assisted orders
 */
function resolveInvoiceChannel(order) {
  if (order?.orderChannel === 'offline' || Boolean(order?.distributorId)) {
    return 'OF';
  }
  return 'ON';
}

/**
 * Formats a sequential invoice number: UV/ON/2627/00001 or UV/OF/2627/00001 (16 chars).
 */
function formatSequentialInvoiceNumber(channel, fyCode, seq) {
  if (channel !== 'ON' && channel !== 'OF') {
    throw new Error(`Invalid invoice channel: ${channel}`);
  }
  if (!/^\d{4}$/.test(String(fyCode))) {
    throw new Error(`Invalid financial year code: ${fyCode}`);
  }
  if (!Number.isSafeInteger(seq) || seq < 1 || seq > MAX_SEQUENCE) {
    throw new Error(`Invoice sequence out of range (1-${MAX_SEQUENCE}): ${seq}`);
  }
  const invoiceNumber = `UV/${channel}/${fyCode}/${String(seq).padStart(5, '0')}`;
  if (invoiceNumber.length > MAX_INVOICE_NUMBER_LENGTH) {
    throw new Error(`Invoice number exceeds ${MAX_INVOICE_NUMBER_LENGTH} characters: ${invoiceNumber}`);
  }
  return invoiceNumber;
}

/**
 * Legacy fallback formatter preserved strictly for historical orders that already had
 * an invoice issued before sequential numbering was introduced.
 */
function formatLegacyInvoiceNumber(orderId, dateInput) {
  const { month, year } = getIstDateParts(dateInput);
  const yr = String(year).slice(-2);
  const cleanId = String(orderId || '000000').replace(/[^a-zA-Z0-9]/g, '').slice(-8).toUpperCase();
  return `${yr}${month}C${cleanId}`;
}

/**
 * Atomically assigns and persists a sequential financial-year invoice number on an order
 * inside a Firestore transaction, preventing duplicates under concurrency and never
 * modifying previously issued invoices.
 */
async function ensureOrderInvoiceNumber(db, orderId, options = {}) {
  if (!db || typeof db.runTransaction !== 'function') {
    throw new Error('A Firestore database instance with runTransaction is required.');
  }
  const cleanOrderId = String(orderId || '').trim();
  if (!cleanOrderId) {
    throw new Error('Order ID is required to assign an invoice number.');
  }

  const orderRef = db.collection('orders').doc(cleanOrderId);

  return db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) {
      const err = new Error('Order not found');
      err.status = 404;
      throw err;
    }

    const data = orderSnap.data() || {};

    // Never modify an order that already has a persisted invoice number.
    if (typeof data.invoiceNumber === 'string' && data.invoiceNumber.trim()) {
      // A previously reserved number with no date can receive the actual date
      // of new issuance, but never change a historical issued invoice.
      if (options.ensureInvoiceDate && !data.invoiceDate && !data.invoiceStoragePath && !data.invoiceUrl &&
          String(data.invoiceStatus || '').toLowerCase() !== 'issued') {
        const issueDate = options.now instanceof Date ? options.now : new Date();
        tx.update(orderRef, { invoiceDate: options.serverTimestamp ? options.serverTimestamp() : issueDate });
        data.invoiceDate = issueDate;
      }
      return {
        invoiceNumber: data.invoiceNumber.trim(),
        assigned: false,
        isHistorical: false,
        orderData: { id: orderSnap.id, ...data },
      };
    }

    // Preserve historical invoices that were already issued without a stored invoiceNumber.
    if (typeof data.invoiceUrl === 'string' && data.invoiceUrl.trim()) {
      return {
        invoiceNumber: formatLegacyInvoiceNumber(orderSnap.id, data.createdAt || data.created_at),
        assigned: false,
        isHistorical: true,
        orderData: { id: orderSnap.id, ...data },
      };
    }

    const issueDate = options.now instanceof Date ? options.now : new Date();
    const channel = resolveInvoiceChannel(data);
    const fy = getFinancialYearCode(issueDate);
    const counterRef = db.collection('invoiceCounters').doc(`${channel}_${fy}`);
    const counterSnap = await tx.get(counterRef);

    let nextSeq = (counterSnap.exists ? Number(counterSnap.data()?.seq || 0) : 0) + 1;
    let invoiceNumber = formatSequentialInvoiceNumber(channel, fy, nextSeq);
    let numberRef = db.collection('invoiceNumbers').doc(invoiceNumber.replace(/\//g, '_'));

    // Guard against manual counter edits by verifying the reservation doc does not exist.
    for (let attempt = 0; attempt < 5; attempt++) {
      const existingNum = await tx.get(numberRef);
      if (!existingNum.exists) break;
      nextSeq += 1;
      invoiceNumber = formatSequentialInvoiceNumber(channel, fy, nextSeq);
      numberRef = db.collection('invoiceNumbers').doc(invoiceNumber.replace(/\//g, '_'));
    }

    const serverTs =
      typeof options.serverTimestamp === 'function'
        ? options.serverTimestamp()
        : issueDate;
    const invoiceDateToPersist = data.invoiceDate || serverTs;

    tx.set(
      counterRef,
      {
        channel,
        fy,
        seq: nextSeq,
        lastInvoiceNumber: invoiceNumber,
        updatedAt: serverTs,
      },
      { merge: true }
    );

    tx.set(numberRef, {
      orderId: orderSnap.id,
      invoiceNumber,
      channel,
      fy,
      seq: nextSeq,
      createdAt: serverTs,
    });

    const orderUpdate = {
      invoiceNumber,
      invoiceChannel: channel,
      invoiceFy: fy,
    };
    if (!data.invoiceDate) {
      orderUpdate.invoiceDate = invoiceDateToPersist;
    }

    tx.update(orderRef, orderUpdate);

    return {
      invoiceNumber,
      assigned: true,
      isHistorical: false,
      orderData: {
        id: orderSnap.id,
        ...data,
        invoiceNumber,
        invoiceChannel: channel,
        invoiceFy: fy,
        invoiceDate: data.invoiceDate || issueDate,
      },
    };
  });
}

module.exports = {
  IST_TIME_ZONE,
  MAX_INVOICE_NUMBER_LENGTH,
  MAX_SEQUENCE,
  parseIstDate,
  getIstDateParts,
  getFinancialYearCode,
  resolveInvoiceChannel,
  formatSequentialInvoiceNumber,
  formatLegacyInvoiceNumber,
  ensureOrderInvoiceNumber,
};
