const { test } = require('node:test');
const assert = require('node:assert/strict');
const { issueInvoice, readIssuedInvoice, invoiceStoragePath } = require('../services/issuedInvoice');

function fixture() {
  const order = { status: 'Delivered', invoiceNumber: 'UV/ON/2627/00001', invoiceDate: '2026-12-24',
    address: {name:'Buyer',state:'West Bengal'}, total_amount:105, items:[{unit_price:105,quantity:1,gstPercentage:5}] };
  const objects = new Map();
  const ref = { get: async () => ({ exists: true, data: () => ({ ...order }) }),
    update: async patch => Object.assign(order, patch) };
  const db = { collection: () => ({ doc: () => ref }),
    runTransaction: async fn => fn({ get: async () => ({ exists: true, id: 'a', data: () => ({ ...order }) }),
      update: (_ref, patch) => Object.assign(order, patch) }) };
  const bucket = { name: 'test-bucket', file: path => ({
    exists: async () => [objects.has(path)],
    save: async (pdf, options) => {
      assert.equal(options.preconditionOpts.ifGenerationMatch, 0);
      if (objects.has(path)) throw Object.assign(new Error('exists'), { code: 412 });
      objects.set(path, pdf);
    },
    download: async () => { if (!objects.has(path)) throw new Error('missing'); return [objects.get(path)]; },
  }) };
  return { order, objects, db, bucket, orderId: 'a', serverTimestamp: () => 'now' };
}

test('Inventory issues once and reads the same private object on retries', async () => {
  const f = fixture();
  let renders = 0;
  const options = { ...f, generatePdf: async () => { renders++; return Buffer.from('%PDF-issued'); } };
  await issueInvoice(options);
  await issueInvoice(options);
  assert.equal(renders, 1);
  assert.equal(f.order.invoiceStatus, 'issued');
  assert.equal(f.order.invoiceUrl, undefined);
  assert.equal((await readIssuedInvoice(f.order, f.bucket)).toString(), '%PDF-issued');
});

test('retry recovers an uploaded object and failed uploads do not publish a reference', async () => {
  const f = fixture();
  await assert.rejects(issueInvoice({ ...f, generatePdf: async () => { throw new Error('render failed'); } }));
  assert.equal(f.order.invoiceStoragePath, undefined);
  f.objects.set('invoices/issued/a.pdf', Buffer.from('%PDF-recovered'));
  await issueInvoice({ ...f, generatePdf: async () => { throw new Error('must not render'); } });
  assert.equal((await readIssuedInvoice(f.order, f.bucket)).toString(), '%PDF-recovered');
});

test('reject foreign storage URLs and orders that are not ready', async () => {
  const f = fixture();
  assert.throws(() => invoiceStoragePath({ invoiceUrl: 'https://storage.googleapis.com/other/invoices/a.pdf' }, f.bucket.name));
  f.order.status = 'Processing';
  await assert.rejects(issueInvoice(f), /not delivered/);
  f.order.status = 'Delivered';
  f.order.orderSource = 'admin_assisted';
  await assert.rejects(issueInvoice(f), /not ready/);
});

test('offline invoice eligibility permits an active direct sale but never issues a new cancelled sale', async () => {
  const f = fixture();
  Object.assign(f.order, {orderChannel:'offline', distributorId:'d1', status:'Placed', invoiceNumber:'UV/OF/2627/00001'});
  await issueInvoice({...f,generatePdf:async()=>Buffer.from('%PDF-offline')});
  f.order.status='Cancelled';
  assert.equal((await issueInvoice(f)).invoiceNumber,'UV/OF/2627/00001');
  const other = fixture();
  Object.assign(other.order,{orderChannel:'offline',distributorId:'d2',status:'Cancelled'});
  await assert.rejects(issueInvoice(other),/not eligible/);
  assert.equal(other.objects.size,0);
});

test('testing processing issues once, appears in GSTR-1, and remains the same invoice on delivery', async t => {
  const previousEnv = process.env.APP_ENV, previousProject = process.env.FIREBASE_PROJECT_ID;
  t.after(() => {
    if (previousEnv === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = previousEnv;
    if (previousProject === undefined) delete process.env.FIREBASE_PROJECT_ID; else process.env.FIREBASE_PROJECT_ID = previousProject;
  });
  process.env.APP_ENV = 'testing'; process.env.FIREBASE_PROJECT_ID = 'univillage-testing-a640c';
  const f = fixture(); f.order.status = 'Processing';
  let renders = 0;
  const options={...f,allowEarlyOnlineIssue:true,generatePdf:async()=>{renders++;return Buffer.from('%PDF-early');}};
  await issueInvoice(options);
  const { buildGstr1Report } = require('../services/gstr1ReportService');
  assert.equal(buildGstr1Report([{...f.order,id:'a'}]).summary.invoiceValue,105);
  f.order.status='Delivered'; await issueInvoice(options);
  assert.equal(renders,1);
  const invalid=fixture(); invalid.order.status='Processing'; delete invalid.order.items[0].gstPercentage;
  await assert.rejects(issueInvoice({...invalid,allowEarlyOnlineIssue:true}),/GST rate/);
  assert.equal(invalid.objects.size,0);
  const unpaid=fixture(); Object.assign(unpaid.order,{status:'Processing',orderSource:'admin_assisted',payment_status:'Pending'});
  await assert.rejects(issueInvoice({...unpaid,allowEarlyOnlineIssue:true}),/not ready/);
  const placed=fixture(); placed.order.status='Placed'; await assert.rejects(issueInvoice({...placed,allowEarlyOnlineIssue:true}),/not delivered/);
  const reserved=fixture(); reserved.order.status='Processing'; delete reserved.order.invoiceDate;
  const reservedNo=reserved.order.invoiceNumber;
  await issueInvoice({...reserved,allowEarlyOnlineIssue:true,serverTimestamp:()=> '2026-12-24T10:30:00Z',generatePdf:async()=>Buffer.from('%PDF-reserved')});
  assert.equal(reserved.order.invoiceNumber,reservedNo);
  assert.equal(reserved.order.invoiceDate,'2026-12-24T10:30:00Z');
  const ambiguous=fixture(); Object.assign(ambiguous.order,{status:'Processing',invoiceStatus:'issued'});
  await assert.rejects(issueInvoice({...ambiguous,allowEarlyOnlineIssue:true}),/verified PDF reference/);
  assert.equal(ambiguous.objects.size,0);
  process.env.APP_ENV='production'; process.env.FIREBASE_PROJECT_ID='univillage-503009';
  const prod=fixture(); prod.order.status='Processing'; await assert.rejects(issueInvoice({...prod,allowEarlyOnlineIssue:true}),/not delivered/);
  assert.equal(prod.objects.size,0);
});
