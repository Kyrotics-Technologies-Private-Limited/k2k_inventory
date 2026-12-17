const { db } = require('../firebase/firebase-config');

// Create a new membership type with pricing and duration
exports.createMembership = async (req, res) => {
  try {
    const { 
      type, 
      description, 
      originalPrice,
      price, 
      duration, 
      discountPercentage,
      isActive
    } = req.body;
    
    const newMembership = {
      type,
      description,
      originalPrice: Number(originalPrice ?? price),
      price: Number(price),
      duration: Number(duration), // in months
      discountPercentage: Number(discountPercentage),
      isActive: isActive !== false,
      createdAt: new Date(),
      updatedAt: new Date()
    };
    
    const docRef = await db.collection('membership').add(newMembership);
    const createdMembership = { id: docRef.id, ...newMembership };
    res.status(201).json(createdMembership);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Get all memberships
exports.getMemberships = async (req, res) => {
  try {
    const { all, admin, active } = req.query;
    const snapshot = await db.collection('membership').orderBy('duration', 'asc').get();
    let memberships = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

    // Admin panel requesting all memberships
    if (all === 'true' || admin === 'true') {
      return res.status(200).json(memberships);
    }

    // Explicit active=false filter
    if (active === 'false') {
      return res.status(200).json(memberships.filter(m => m.isActive === false));
    }

    // Default (Storefront): only return active memberships (excluding disabled)
    const activeMemberships = memberships.filter(m => m.isActive !== false);
    res.status(200).json(activeMemberships);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Get a single membership by ID
exports.getMembership = async (req, res) => {
  try {
    const { membershipId } = req.params;
    const doc = await db.collection('membership').doc(membershipId).get();
    
    if (!doc.exists) {
      return res.status(404).json({ error: 'Membership not found' });
    }
    
    res.status(200).json({ id: doc.id, ...doc.data() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Delete a membership type
exports.deleteMembership = async (req, res) => {
  try {
    const { membershipId } = req.params;
    await db.collection('membership').doc(membershipId).delete();
    res.status(200).json({ message: 'Membership deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Update a membership type
exports.updateMembership = async (req, res) => {
  try {
    const { membershipId } = req.params;
    const updates = {
      ...req.body,
      updatedAt: new Date()
    };
    
    // Convert numeric fields
    if (updates.originalPrice !== undefined) updates.originalPrice = Number(updates.originalPrice);
    if (updates.price !== undefined) updates.price = Number(updates.price);
    if (updates.duration !== undefined) updates.duration = Number(updates.duration);
    if (updates.discountPercentage !== undefined) updates.discountPercentage = Number(updates.discountPercentage);
    if (updates.isActive !== undefined) updates.isActive = Boolean(updates.isActive);
    
    await db.collection('membership').doc(membershipId).update(updates);
    res.status(200).json({ id: membershipId, ...updates });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

function membershipDate(value) {
  if (value && typeof value.toDate === 'function') value = value.toDate();
  if (typeof value === 'string') value = new Date(value);
  return value instanceof Date && Number.isFinite(value.getTime()) ? value : null;
}

function summarizeUserMembership(userId, user, isAdmin = false) {
  if (!user) return null;
  const isMember = (user.isMember ?? user.isKpMember) === true;
  const refundReview = isAdmin && user.membershipRefundReview?.status === 'needs_review'
    ? user.membershipRefundReview : null;
  if (!isMember && !user.membershipType && !refundReview) return null;

  const membershipStart = membershipDate(user.membershipStart);
  const membershipEnd = membershipDate(user.membershipEnd);
  const active = isMember && membershipEnd !== null && membershipEnd.getTime() > Date.now();
  const discount = user.discountPercentage;
  return {
    id: userId,
    isMember,
    active,
    membershipType: user.membershipType ?? null,
    membershipStart,
    membershipEnd,
    discountPercentage: active && Number.isFinite(discount) && discount >= 0 && discount <= 100 ? discount : 0,
    uvm: user.uvm ?? null,
    membershipSource: user.membershipSource ?? null,
    membershipPaymentId: user.membershipPaymentId ?? null,
    membershipRazorpayOrderId: user.membershipRazorpayOrderId ?? null,
    membershipLastActivatedAt: membershipDate(user.membershipLastActivatedAt),
    refundReview: refundReview ? {
      refundId: refundReview.refundId,
      paymentId: refundReview.paymentId,
      matchesCurrentPayment: refundReview.paymentId === user.membershipPaymentId,
    } : null,
  };
}

exports.summarizeUserMembership = summarizeUserMembership;

// Read membership state from the canonical user document.
exports.getUserMemberships = async (req, res) => {
  try {
    const { userId } = req.params;

    // Cross-user authorization check
    if (req.user && !req.user.isAdmin && userId !== req.user.uid) {
      return res.status(403).json({ error: 'Forbidden - Cannot access another user memberships' });
    }
    
    // Get the user document first
    const userDoc = await db.collection('users').doc(userId).get();
    
    if (!userDoc.exists) {
      return res.status(404).json({ error: 'User not found' });
    }
    
    const summary = summarizeUserMembership(userId, userDoc.data(), Boolean(req.user?.isAdmin));
    return res.status(200).json(summary ? [summary] : []);
  } catch (error) {
    console.error("Error in getUserMemberships:", error);
    res.status(500).json({ error: error.message });
  }
};
