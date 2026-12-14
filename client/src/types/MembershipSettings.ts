// models/membership.ts
export interface Membership {
  id: string;
  type: string;
  description: string;
  originalPrice?: number;
  price: number;
  duration: number; // in months
  discountPercentage: number;
  isActive?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateMembershipInput {
  type: string;
  description: string;
  originalPrice: number;
  price: number;
  duration: number;
  discountPercentage: number;
  isActive?: boolean;
}

export interface UpdateMembershipInput {
  type?: string;
  description?: string;
  originalPrice?: number;
  price?: number;
  duration?: number;
  discountPercentage?: number;
  isActive?: boolean;
}

export interface UserMembership {
  id: string;
  active: boolean;
  isMember: boolean;
  membershipStart: string | null;
  membershipEnd: string | null;
  membershipType: string | null;
  discountPercentage: number;
  uvm: string | null;
  membershipSource: string | null;
  membershipPaymentId: string | null;
  membershipRazorpayOrderId: string | null;
  membershipLastActivatedAt: string | null;
  refundReview: {
    refundId: string;
    paymentId: string;
    matchesCurrentPayment: boolean;
  } | null;
}
