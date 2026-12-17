const { randomInt } = require('node:crypto');

// Read before any transaction writes. Saving this reference in the same
// transaction as the order makes Firestore retry concurrent reservations.
async function availableOrderNumber(db, tx, generate = randomInt) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const number = 'UV' + generate(100000000, 1000000000);
    const ref = db.collection('orderNumbers').doc(number);
    if (!(await tx.get(ref)).exists) return ref;
  }
  throw new Error('Unable to reserve a unique order number');
}

module.exports = { availableOrderNumber };
