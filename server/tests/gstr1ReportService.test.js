const test = require('node:test');
const assert = require('node:assert/strict');
const { buildGstr1Report, dateRange } = require('../services/gstr1ReportService');
const order = (override={}) => ({ id:'a', invoiceNumber:'UV/OF/2627/00001', invoiceDate:new Date('2026-12-10T10:00:00Z'),
  invoiceStoragePath:'invoices/issued/a.pdf', invoiceStatus:'issued', status:'Delivered',
  address:{name:'Shop',state:'West Bengal'}, total_amount:5390,
  items:[{unit_price:2100,quantity:1,gstPercentage:5},{unit_price:1050,quantity:1,gstPercentage:5},{unit_price:2240,quantity:1,gstPercentage:12}], ...override });
const report = (...orders) => buildGstr1Report(orders,'2026-12-01','2026-12-31');
test('all-history listing includes old issued invoices and newly placed distributor invoices; export stays date-scoped', () => {
  const old = order({invoiceDate:'2025-06-01'});
  const recent = order({id:'b',invoiceNumber:'INV-B',invoiceStoragePath:'invoices/issued/b.pdf',status:'Placed',orderChannel:'offline'});
  const unissued = order({id:'c',invoiceNumber:'INV-C',invoiceStoragePath:null});
  const all = buildGstr1Report([old,recent,unissued]);
  assert.equal(all.summary.invoiceCount,2);
  assert.equal(all.summary.invoiceValue,10780);
  assert.deepEqual(buildGstr1Report([old,recent,unissued], '0001-01-01', '9999-12-31'), all);
  assert.equal(report(old,recent,unissued).summary.invoiceCount,1);
  assert.throws(() => buildGstr1Report([old], '2025-06-01'));
});
test('groups rates, repeats invoice value, uses local tax and reconciles', () => {
  const {rows, issues}=report(order());
  assert.equal(issues.length,0); assert.equal(rows.length,2);
  assert.equal(rows[0].placeOfSupply, "West Bengal");
  assert.deepEqual(rows.map(row => row.orderId), ['a', 'a']);
  assert.deepEqual(rows.map(r=>[r.rate,r.taxableValue,r.cgst,r.sgst,r.igst,r.invoiceValue]), [[5,3000,75,75,0,5390],[12,2000,120,120,0,5390]]);
});
test('interstate uses IGST only regardless of channel', () => {
  const {rows}=report(order({address:{name:'Retailer',state:'Bihar'},orderSource:'admin_assisted',orderChannel:'online'}));
  assert.deepEqual(rows.map(r=>[r.igst,r.cgst,r.sgst]),[[150,0,0],[240,0,0]]);
});
test('paid or credit sales included; no unissued documents', () => {
  assert.equal(report(order({payment_status:'Pending'})).rows.length,2);
  assert.equal(report(order({invoiceStoragePath:null})).rows.length,0);
});
test('keeps zero GST distinct from missing GST', () => {
  assert.equal(report(order({items:[{unit_price:100,quantity:1,gstPercentage:0}],total_amount:100})).rows[0].rate,0);
  const r=report(order({items:[{unit_price:100,quantity:1}],total_amount:100}));
  assert.equal(r.rows.length,0); assert.equal(r.issues.length,1);
});
test('uses effective invoice snapshot after discounts', () => {
  const r=report(order({total_amount:105,items:[{unit_price:210,quantity:1,gstPercentage:5,effective_unit_price:105,effective_line_value:105,tax_snapshot_version:2,effective_taxable_line_value:100,effective_tax_amount:5}]}));
  assert.equal(r.rows[0].taxableValue,100); assert.equal(r.rows[0].cgst,2.5); assert.equal(r.issues.length,0);
});
test('IST bounds include midnight and prevent creation date fallback', () => {
  assert.equal(report(order({invoiceDate:new Date('2026-11-30T18:30:00Z')})).rows.length,2);
  assert.equal(report(order({invoiceDate:new Date('2026-12-31T18:30:00Z')})).rows.length,0);
  assert.equal(report(order({invoiceDate:null})).issues.length,1);
  assert.throws(()=>dateRange('2026-02-30','2026-03-01'));
});
test('missing invoice number, unknown state and duplicate invoice number reviewed', () => {
  assert.equal(report(order({invoiceNumber:''})).rows.length,0);
  assert.equal(report(order({address:{name:'Shop',state:'Unknown'}})).rows.length,0);
  assert.equal(report(order(),order({id:'b'})).rows.length,0);
});
test('unallocated handling charge is reviewed rather than inventing tax', () => {
  const r=report(order({shipping_fee:50,total_amount:5440}));
  assert.equal(r.rows.length,2); assert.equal(r.issues.length,1);
});

test('unique totals count every invoice once, not each rate row', () => {
  const r = report(order(), order({id:'b', invoiceNumber:'UV/OF/2627/00002',
    invoiceStoragePath:'invoices/issued/b.pdf', items:[{unit_price:105,quantity:1,gstPercentage:5}], total_amount:105}));
  assert.equal(r.rows.length, 3);
  assert.equal(r.summary.invoiceCount, 2);
  assert.equal(r.summary.invoiceValue, 5495);
  assert.equal(r.summary.taxableValue, 5100);
  assert.equal(r.summary.cgst + r.summary.sgst, 395);
});

test('all sales parties use the issued order snapshot; no channel restriction', () => {
  const parties = [
    {orderChannel:'online', orderSource:'customer', address:{name:'Customer',state:'West Bengal'}},
    {orderChannel:'online', orderSource:'admin_assisted', address:{name:'Assisted',state:'West Bengal'}},
    {orderChannel:'offline', distributorId:'d1', distributorSnapshot:{name:'Distributor'}, address:{state:'West Bengal'}},
    {orderChannel:'offline', distributorId:'d2', distributorSnapshot:{name:'Retailer'}, address:{state:'West Bengal'}},
    {orderChannel:'offline', distributorId:'d3', distributorSnapshot:{name:'Vendor buyer'}, address:{state:'West Bengal'}},
  ];
  const r = report(...parties.map((party,i) => order({...party,id:String(i),
    invoiceNumber:'INV-'+i,invoiceStoragePath:'invoices/issued/'+i+'.pdf'})));
  assert.equal(r.summary.invoiceCount, 5);
  assert.deepEqual([...new Set(r.rows.map(row => row.partyName))], ['Customer','Assisted','Distributor','Retailer','Vendor buyer']);
  assert.equal(r.issues.length, 0);
});

test('legacy reference, serialized timestamp and ISO dates use invoice date only', () => {
  const legacy = order({invoiceStoragePath:null,invoiceStatus:null,invoiceUrl:'https://storage.googleapis.com/b/invoices/a.pdf',
    invoiceDate:'2026-12-01',createdAt:new Date('2025-01-01')});
  assert.equal(report(legacy).rows.length,2);
  assert.equal(report(order({invoiceDate:{seconds:Date.parse('2026-11-30T18:30Z')/1000}})).rows.length,2);
  assert.equal(report(order({invoiceDate:'2026-12-31T23:59:59+05:30'})).rows.length,2);
  assert.equal(report(order({invoiceDate:'2026-12-32',createdAt:new Date('2026-12-12')})).summary.excludedCount,1);
  assert.equal(report(order({invoiceDate:'2026-11-30',createdAt:new Date('2026-12-12')})).rows.length,0);
});

test('duplicate PDF references and cross-period invoice numbers are quarantined', () => {
  const a = order();
  assert.equal(report(a, order({id:'b',invoiceNumber:'DIFFERENT'})).rows.length,0);
  const r = report(a, order({id:'b',invoiceStoragePath:'invoices/issued/b.pdf',invoiceDate:'2026-11-01'}));
  assert.equal(r.rows.length,0);
  assert.equal(r.issues.length,1);
  assert.equal(r.summary.invoiceValue,0);
});
test('pending and preview invoice records are not issued', () => {
  assert.equal(report(order({invoiceStatus:'pending'})).rows.length,0);
  assert.equal(report(order({invoiceStatus:'preview'})).rows.length,0);
  assert.equal(report(order({invoiceStatus:'issued',invoiceStoragePath:null})).rows.length,0);
});
test('inconsistent historical snapshot is excluded; original amount retained in review', () => {
  const r = report(order({total_amount:105,items:[{unit_price:105,quantity:1,gstPercentage:5,
    tax_snapshot_version:2,effective_taxable_line_value:90,effective_tax_amount:15}]}));
  assert.equal(r.rows.length,0); assert.equal(r.issues[0].invoiceValue,105);
  assert.equal(r.issues[0].excluded,true);
});
test('mixed cess cannot be represented by a single GST-rate row', () => {
  const r = report(order({items:[{unit_price:105,quantity:1,gstPercentage:5,cessRate:0},
    {unit_price:105,quantity:1,gstPercentage:5,cessRate:1}],total_amount:211}));
  assert.equal(r.rows.length,0); assert.match(r.issues[0].reason,/cess rates/);
});
test('reference queries are read-only and deduplicate records with both legacy and current references', async () => {
  const {loadIssuedInvoiceRecords}=require('../services/gstr1ReportService');
  const calls=[];
  const a={id:'a',data:()=>order({id:'wrong'})}, b={id:'b',data:()=>order({id:'wrong'})};
  const collection={where(field,op,value){calls.push([field,op,value]); return {
    select(...fields){assert.ok(fields.includes('invoiceDate')); assert.ok(fields.includes('items')); return {
      get:async()=>({docs:field==='invoiceStoragePath'?[a]:[a,b]})
    }}
  }}};
  const result=await loadIssuedInvoiceRecords(collection);
  assert.deepEqual(calls,[['invoiceStoragePath','>',''],['invoiceUrl','>','']]);
  assert.deepEqual(result.map(d=>d.id),['a','b']);
});

test('historical audit identifies records hidden by the old period and unissued numbered orders without writing', async () => {
  const { audit } = require('../scripts/auditGstr1Invoices');
  const docs = [
    order({invoiceDate:'2025-06-01'}),
    order({id:'b',invoiceNumber:'INV-B',invoiceStoragePath:'invoices/issued/b.pdf',invoiceDate:'2026-12-10'}),
    order({id:'c',invoiceNumber:'INV-C',invoiceStoragePath:null,invoiceStatus:'issued'}),
    order({id:'d',invoiceNumber:'INV-D',invoiceStoragePath:'invoices/issued/d.pdf',invoiceDate:null}),
  ].map(o => ({id:o.id,data:()=>o}));
  const collection = {
    where(field) { return {select: () => ({get: async () => ({docs:docs.filter(doc=>doc.data()[field])})})}; },
    select() { return {get: async () => ({docs,size:docs.length})}; },
  };
  const result = await audit(collection, new Date('2026-12-24T10:00:00Z'));
  assert.equal(result.totalOrders,4);
  assert.equal(result.allHistory.invoiceCount,2);
  assert.equal(result.previousDefault30Days.invoiceCount,1);
  assert.equal(result.numberedWithoutReference,1);
  assert.equal(result.issuedStatusWithoutReference,1);
  assert.equal(result.allHistory.excludedCount,1);
});
