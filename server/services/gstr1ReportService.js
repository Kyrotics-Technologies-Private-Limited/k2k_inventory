const { prepareLineItems, computeInvoiceTotals, SELLER_CONFIG, STATE_GST_CODES } = require('./invoicePdf');

const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
const trim = value => typeof value === 'string' ? value.trim() : '';
const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const validAmount = value => finite(value) || (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim()) && finite(Number(value)));

function parseDate(value) {
  if (!value) return null;
  let date;
  if (typeof value.toDate === 'function') date = value.toDate();
  else if (typeof (value.seconds ?? value._seconds) === 'number') {
    date = new Date((value.seconds ?? value._seconds) * 1000 + (value.nanoseconds ?? value._nanoseconds ?? 0) / 1e6);
  } else if (value instanceof Date) date = value;
  else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) {
    const prefix = value.slice(0, 10);
    const day = new Date(prefix);
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== prefix) return null;
    // Date-only and timezone-free historical values represent an Indian invoice date.
    date = new Date(value.length === 10 ? value + 'T00:00:00+05:30'
      : /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + '+05:30');
  } else return null;
  return date instanceof Date && Number.isFinite(date.getTime()) ? date : null;
}
const dateFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
});
function dayKey(date) {
  const p = Object.fromEntries(dateFormatter.formatToParts(date).map(({type, value}) => [type, value]));
  return [p.year, p.month, p.day].join('-');
}
function dateRange(startDate, endDate) {
  const valid = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && parseDate(s);
  if (!valid(startDate) || !valid(endDate) || startDate > endDate) throw new Error('Invalid start or end date');
  return {
    start: parseDate(startDate),
    end: new Date(parseDate(endDate).getTime() + 86400000),
  };
}

// The issuance service uses a persisted PDF reference; a reserved invoice number
// alone (including admin previews and failed uploads) is not an issued invoice.
function isIssued(order) {
  const status = trim(order.invoiceStatus).toLowerCase();
  return Boolean(trim(order.invoiceStoragePath) || trim(order.invoiceUrl))
    && (!status || status === 'issued');
}

const reportFields = [
  'invoiceStoragePath', 'invoiceUrl', 'invoiceStatus', 'invoiceNumber', 'invoiceDate',
  'address', 'distributorSnapshot', 'customerName', 'user_name', 'userName',
  'items', 'total_amount', 'shipping_amount', 'shipping_fee', 'kp_discount_percentage',
];

// Query only existing invoice references. Two indexed reads support both current
// and historical records, including date strings and missing dates. Deduplicate
// documents returned from both queries; no order-date fallback or writes.
async function loadIssuedInvoiceRecords(collection) {
  const snapshots = await Promise.all(['invoiceStoragePath', 'invoiceUrl'].map(field =>
    collection.where(field, '>', '').select(...reportFields).get()
  ));
  const orders = new Map();
  for (const snapshot of snapshots) {
    for (const doc of snapshot.docs) orders.set(doc.id, { ...doc.data(), id: doc.id });
  }
  return [...orders.values()];
}

function invoiceReference(order) {
  if (trim(order.invoiceStoragePath)) return trim(order.invoiceStoragePath);
  try {
    const url = new URL(order.invoiceUrl);
    const object = url.pathname.match(/\/o\/(.+)$/)?.[1] ||
      (url.hostname === 'storage.googleapis.com' ? url.pathname.split('/').slice(2).join('/') : '');
    return object ? decodeURIComponent(object) : url.origin + url.pathname;
  } catch { return trim(order.invoiceUrl); }
}

// Shared validation for new testing issuance and existing report rows. Does
// not generate an invoice number/date or fall back to current product prices.
function validateInvoiceSnapshot(order) {
  const addr = order.address || {}, snap = order.distributorSnapshot || {};
  const state = trim(addr.state).toUpperCase();
  if (!Object.hasOwn(STATE_GST_CODES, state)) return { reason: 'Missing or unrecognized invoice place of supply' };
  const buyerGstin = trim(addr.gstin || snap.gstin).toUpperCase();
  if (buyerGstin && !/^\d{2}[A-Z0-9]{13}$/.test(buyerGstin)) return { reason: 'Invalid buyer GSTIN/UIN' };
  const partyName = trim(addr.name || snap.name || order.customerName || order.user_name || order.userName);
  if (!partyName) return { reason: 'Missing invoice buyer name' };
  if (!validAmount(order.total_amount) || !Array.isArray(order.items) || !order.items.length) return { reason: 'Missing or invalid finalized invoice total or invoice lines' };
  if (order.items.some(item => !item || !finite(item.gstPercentage ?? item.gst_percentage)
    || (item.gstPercentage ?? item.gst_percentage) > 100)) return { reason: 'Missing or invalid historical GST rate' };
  if (order.items.some(item => !finite(item.quantity) || item.quantity === 0
    || !finite(item.effective_unit_price ?? item.unit_price ?? item.price)
    || (item.effective_line_value != null && !finite(item.effective_line_value))
    || !finite(item.cessRate ?? 0) || (item.cessRate ?? 0) > 100)) return { reason: 'Missing or invalid historical price, quantity or cess rate' };
  const prepared = prepareLineItems(order);
  const totals = computeInvoiceTotals(order, prepared);
  if (prepared.lines.some((line, i) => {
    const item = order.items[i], rate = item.gstPercentage ?? item.gst_percentage;
    return !finite(line.lineTotal) || !finite(line.taxableValue) || !finite(line.taxAmount)
      || Math.abs(line.taxAmount - round(line.lineTotal - round(line.lineTotal / (1 + rate / 100)))) > 0.011
      || (Number(item.tax_snapshot_version) >= 2 &&
        (!finite(item.effective_taxable_line_value) || !finite(item.effective_tax_amount)
        || Math.abs(item.effective_taxable_line_value + item.effective_tax_amount - line.lineTotal) > 0.011));
  })) return { reason: 'Inconsistent finalized tax snapshot; verify original invoice' };
  return { state, buyerGstin, partyName, prepared, totals };
}

function buildGstr1Report(orders, startDate, endDate) {
  const range = startDate === undefined && endDate === undefined ? null : dateRange(startDate, endDate);
  const rows = [], issues = [];
  const numbers = new Map(), references = new Map();
  const candidates = orders.filter(isIssued);
  const count = (map, key) => { if (key) map.set(key, (map.get(key) || 0) + 1); };
  for (const order of candidates) {
    count(numbers, trim(order.invoiceNumber).toUpperCase());
    count(references, invoiceReference(order));
  }
  const summary = { invoiceCount: 0, invoiceValue: 0, taxableValue: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, reviewCount: 0, excludedCount: 0 };
  for (const order of candidates) {
    const invoiceNo = trim(order.invoiceNumber);
    const invoiceDate = parseDate(order.invoiceDate);
    if (range && invoiceDate && (invoiceDate < range.start || invoiceDate >= range.end)) continue;
    const issue = (reason, excluded = true) => {
      issues.push({ orderId: order.id, invoiceNo, invoiceDate: invoiceDate ? dayKey(invoiceDate) : '',
        invoiceValue: validAmount(order.total_amount) ? round(Number(order.total_amount)) : null, reason, excluded });
      summary.reviewCount++;
      if (excluded) summary.excludedCount++;
    };
    if (!invoiceDate) { issue('Issued invoice has no verified invoice date; period unknown'); continue; }
    if (!invoiceNo) { issue('Issued invoice has no stored invoice number'); continue; }
    if (numbers.get(invoiceNo.toUpperCase()) > 1 || references.get(invoiceReference(order)) > 1) {
      issue('Duplicate invoice number or PDF reference; verify before reporting'); continue;
    }
    const { state, buyerGstin, partyName, prepared, totals, reason } = validateInvoiceSnapshot(order);
    if (reason) { issue(reason); continue; }

    const groups = new Map();
    let mixedCess = false;
    for (const [index, line] of prepared.lines.entries()) {
      const item = order.items[index];
      const rate = item.gstPercentage ?? item.gst_percentage;
      const cessRate = item.cessRate ?? 0;
      if (!groups.has(rate)) groups.set(rate, {
        orderId: order.id, // UI-only metadata for downloading the issued PDF.
        buyerGstin, partyName, transactionType: 'Sale', invoiceNo,
        invoiceDate: dayKey(invoiceDate).split('-').reverse().join('/'),
        invoiceValue: totals.grandTotal, rate, cessRate, taxableValue: 0, reverseCharge: 'N',
        igst: 0, cgst: 0, sgst: 0, cess: 0, placeOfSupply: state.toLowerCase().replace(/\b(?!and\b|of\b)[a-z]/g, c => c.toUpperCase()),
      });
      const group = groups.get(rate);
      if (group.cessRate !== cessRate) mixedCess = true;
      group.taxableValue = round(group.taxableValue + line.taxableValue);
      group.igst = round(group.igst + Number(line.igstAmt));
      group.cgst = round(group.cgst + Number(line.cgstAmt));
      group.sgst = round(group.sgst + Number(line.sgstAmt));
      group.cess = round(group.cess + Number(line.cessAmt));
    }
    if (mixedCess) { issue('Different cess rates within one GST rate cannot be represented in one row'); continue; }
    const invoiceRows = [...groups.values()].sort((a,b) => a.rate - b.rate);
    const groupedTotal = round(invoiceRows.reduce((sum, row) => sum + row.taxableValue + row.igst + row.cgst + row.sgst + row.cess, 0));
    // Keep original invoice total even when shipping, round-off or adjustments
    // are not allocated to tax lines. Do not invent an allocation.
    if (Math.abs(groupedTotal - totals.grandTotal) > 0.011 || Math.abs(totals.legacyAdjustment) > 0.011) {
      issue('Invoice gross and GST rows differ; review handling charges, cess or adjustments before filing', false);
    }
    rows.push(...invoiceRows);
    summary.invoiceCount++;
    summary.invoiceValue = round(summary.invoiceValue + totals.grandTotal);
    for (const row of invoiceRows) for (const field of ['taxableValue', 'igst', 'cgst', 'sgst', 'cess']) {
      summary[field] = round(summary[field] + row[field]);
    }
  }
  rows.sort((a,b) => a.invoiceDate.split('/').reverse().join('-').localeCompare(b.invoiceDate.split('/').reverse().join('-')) || a.invoiceNo.localeCompare(b.invoiceNo) || a.rate-b.rate);
  return { seller: { name: SELLER_CONFIG.name, gstin: SELLER_CONFIG.gstin }, rows, issues, summary };
}
module.exports = { dateRange, buildGstr1Report, loadIssuedInvoiceRecords, validateInvoiceSnapshot, parseDate };
