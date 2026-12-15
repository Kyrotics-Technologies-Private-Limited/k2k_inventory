// Run with node scripts/archiveCustomerDuplicate.js "Full Name" +91XXXXXXXXXX [--apply]
process.env.APP_ENV = 'testing';
require('../env');
const { db, auth } = require('../firebase/firebase-config');
const { account, verifiedPhones } = require('../services/customerIdentity');
const assert = require('node:assert/strict');

async function main() {
  const [name, phone, mode] = process.argv.slice(2);
  assert(name?.trim() && /^\+91[6-9]\d{9}$/.test(phone), 'Supply a name and +91 phone number');
  assert(!mode || mode === '--apply');
  const query = db.collection('users').where('name', '==', name);
  const result = await db.runTransaction(async tx => {
    const docs = (await tx.get(query)).docs.filter(doc =>
      account(doc.data(), phone).profileStatus === 'complete');
    assert.equal(docs.length, 2, 'Expected exactly two matching profiles');
    const phones = await verifiedPhones(auth, docs.map(doc => doc.id));
    const current = docs.find(doc => phones.get(doc.id) === phone);
    const old = docs.find(doc => phones.get(doc.id) === null);
    assert(current && old && old.createTime.toMillis() < current.createTime.toMillis(),
      'Expected a verified account and an older unlinked profile');
    const data = old.data();
    assert(!data.isAdmin && data.role !== 'admin' && !data.isMember && !data.isKpMember);
    assert(!current.get('adminArchivedUnder'));
    if (data.adminArchivedUnder === current.id) return 'Already archived';
    assert(!data.adminArchivedUnder, 'Conflicting archive link');
    if (!mode) return 'Dry run passed. One older profile eligible';
    tx.update(old.ref, { adminArchivedUnder: current.id });
    return 'Archived one older profile';
  });
  console.log(result);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; })
  .finally(() => db.terminate());
