function indianPhone(value) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null;
  const local = String(value).replace(/[\s()-]/g, '').match(/^(?:\+?91|0)?([6-9]\d{9})$/)?.[1];
  return local ? '+91' + local : null;
}

function account(data, verifiedPhone) {
  const name = typeof data?.name === 'string' ? data.name.trim() : '';
  const valid = name && name.length <= 120 && !/[\x00-\x1f\x7f]/.test(name);
  const phone = typeof verifiedPhone === 'string' && /^\+[1-9]\d{6,14}$/.test(verifiedPhone)
    ? verifiedPhone : null;
  const matches = phone && (data?.phone === phone || indianPhone(data?.phone) === phone);
  return {
    name: valid ? name : data ? 'Profile incomplete' : 'Profile missing',
    authMissing: verifiedPhone === null,
    profileStatus: !data ? 'missing' : valid && matches ? 'complete' : 'incomplete',
    phone,
  };
}

function ownerId(order) {
  const uid = order.userId || order.user_id;
  return typeof uid === 'string' && uid.length <= 128 && !uid.includes('/') ? uid : '';
}

async function profilesForOrders(db, orders) {
  const ids = [...new Set(orders.map(ownerId).filter(Boolean))];
  const profiles = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const refs = ids.slice(i, i + 100).map(id => db.collection('users').doc(id));
    for (const doc of await db.getAll(...refs, { fieldMask: ['name'] })) {
      profiles.set(doc.id, doc.data());
    }
  }
  return profiles;
}

async function verifiedPhones(auth, ids) {
  const phones = new Map();
  const valid = [...new Set(ids.filter(id => id && id.length <= 128))];

  async function lookupChunk(chunk) {
    try {
      const result = await auth.getUsers(chunk.map(uid => ({ uid })));
      // null means Firebase explicitly reported a missing UID. An unavailable
      // lookup leaves the key absent so an outage cannot mark accounts as deleted.
      for (const missing of result.notFound || []) phones.set(missing.uid, null);
      for (const user of result.users || []) phones.set(user.uid, user.phoneNumber ?? undefined);
    } catch (error) {
      const isMalformedRecord =
        error?.code === 'auth/internal-error' ||
        String(error?.message || '').includes('Invalid user info');
      if (chunk.length > 1 && isMalformedRecord) {
        const mid = Math.ceil(chunk.length / 2);
        await lookupChunk(chunk.slice(0, mid));
        await lookupChunk(chunk.slice(mid));
        return;
      }
      console.warn('Account phone verification unavailable');
    }
  }

  for (let i = 0; i < valid.length; i += 100) {
    await lookupChunk(valid.slice(i, i + 100));
  }
  return phones;
}

// Group only for the admin directory. Never change ownership or expose stored phones.
function customerDirectory(users, storedPhones) {
  const current = new Map();
  const key = (name, phone) => name.trim().replace(/\s+/g, ' ').toLowerCase() + '|' + phone;
  for (const user of users) {
    if (user.profileStatus !== 'complete') continue;
    const id = key(user.name, user.phone);
    current.set(id, current.has(id) ? null : user);
  }
  const history = new Map();
  return users.filter(user => {
    if (!user.authMissing) return true;
    const phone = indianPhone(storedPhones.get(user.id));
    const match = phone && current.get(key(user.name, phone));
    if (!match) return true;
    if (!history.has(match.id)) history.set(match.id, []);
    history.get(match.id).push(user.id);
    return false;
  }).map(user => ({ ...user, historicalProfileIds: history.get(user.id) || [] }));
}

module.exports = { account, ownerId, profilesForOrders, verifiedPhones, customerDirectory, indianPhone };
