// Request-scoped reads: reuse in-flight document lookups across duplicate order
// lines and batch prime() via Firestore db.getAll() when available.
// Never cache Firestore data between users, requests or mutations.
function createRequestDocumentReader(collection, fieldMask) {
  const reads = new Map();
  const maskOption = Array.isArray(fieldMask) && fieldMask.length > 0 ? { fieldMask } : undefined;
  const get = id => {
    if (!reads.has(id)) {
      reads.set(id, Promise.resolve().then(() => collection.doc(id).get()));
    }
    return reads.get(id);
  };
  const prime = async ids => {
    const unique = [...new Set(ids.filter(id => id && !reads.has(id)))];
    if (unique.length === 0) return;
    if (typeof collection?.firestore?.getAll === 'function' && typeof collection.doc === 'function') {
      for (let i = 0; i < unique.length; i += 100) {
        const batchIds = unique.slice(i, i + 100);
        try {
          const refs = batchIds.map(id => collection.doc(id));
          const docs = maskOption
            ? await collection.firestore.getAll(...refs, maskOption)
            : await collection.firestore.getAll(...refs);
          docs.forEach((snap, idx) => {
            const key = snap?.id || batchIds[idx];
            reads.set(key, Promise.resolve(snap));
          });
        } catch {
          for (let j = 0; j < batchIds.length; j += 20) {
            await Promise.allSettled(batchIds.slice(j, j + 20).map(get));
          }
        }
      }
      return;
    }
    for (let i = 0; i < unique.length; i += 20) {
      await Promise.allSettled(unique.slice(i, i + 20).map(get));
    }
  };
  return { get, prime };
}

module.exports = { createRequestDocumentReader };
