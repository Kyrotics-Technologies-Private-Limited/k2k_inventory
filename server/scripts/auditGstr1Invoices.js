// Read-only historical reconciliation. The Reports page reads directly from the
// orders collection, so importing or storing a second copy is unnecessary.
// Usage: set APP_ENV=testing (or production explicitly), then node scripts/auditGstr1Invoices.js
const { buildGstr1Report, loadIssuedInvoiceRecords } = require('../services/gstr1ReportService');

async function audit(collection, now = new Date()) {
  const invoices = await loadIssuedInvoiceRecords(collection);
  const all = buildGstr1Report(invoices);
  const day = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const prior = buildGstr1Report(invoices, day(new Date(now.getTime() - 30 * 86400000)), day(now));
  const reasons = {};
  for (const issue of all.issues) reasons[issue.reason] = (reasons[issue.reason] || 0) + 1;
  // Project only issuance/status metadata; no buyer details are printed.
  const snapshot = await collection.select('invoiceNumber', 'invoiceDate', 'invoiceStoragePath', 'invoiceUrl', 'invoiceStatus', 'status').get();
  let withoutReference = 0, numberedWithoutReference = 0, deliveredWithoutReference = 0, issuedStatusWithoutReference = 0;
  for (const doc of snapshot.docs) {
    const o = doc.data();
    if ([o.invoiceStoragePath, o.invoiceUrl].some(v => typeof v === 'string' && v.trim())) continue;
    withoutReference++;
    if (o.invoiceNumber) numberedWithoutReference++;
    if (String(o.status || '').toLowerCase() === 'delivered') deliveredWithoutReference++;
    if (String(o.invoiceStatus || '').toLowerCase() === 'issued') issuedStatusWithoutReference++;
  }
  return {
    totalOrders: snapshot.size,
    ordersWithInvoiceReference: invoices.length,
    withoutReference, numberedWithoutReference, deliveredWithoutReference, issuedStatusWithoutReference,
    allHistory: { ...all.summary, rateRows: all.rows.length },
    previousDefault30Days: { ...prior.summary, rateRows: prior.rows.length },
    reviewReasons: reasons,
  };
}

if (require.main === module) {
  if (!['testing', 'production'].includes(process.env.APP_ENV)) {
    console.error('Set APP_ENV explicitly to testing or production. This script is read-only.');
    process.exitCode = 1;
  } else {
    const { db } = require('../firebase/firebase-config');
    audit(db.collection('orders')).then(result => console.log(JSON.stringify(result, null, 2)))
      .catch(error => { console.error('GSTR-1 audit failed:', error.code || error.name); process.exitCode = 1; })
      .finally(() => db.terminate());
  }
}

module.exports = { audit };
