import api from './api';
import { cachedGet, invalidateRequestCache } from './requestCache';
import type { Membership, CreateMembershipInput, UpdateMembershipInput, UserMembership } from '../../types/MembershipSettings';

const MEMBERSHIP_PLANS_TTL_MS = 30_000;

export const membershipApi = {
  // Create a new membership
  createMembership: async (membership: CreateMembershipInput): Promise<Membership> => {
    try {
      const response = await api.post('/membership', membership);
      invalidateRequestCache('membership:plans');
      return response.data;
    } catch (error) {
      console.error('Error creating membership:', error);
      throw error;
    }
  },

  // Get all memberships
  getMemberships: async (params?: { all?: boolean; admin?: boolean; active?: boolean }, signal?: AbortSignal): Promise<Membership[]> => {
    try {
      const resolvedParams = params || { all: true };
      const cacheKey = `membership:plans:${JSON.stringify(resolvedParams)}`;
      return await cachedGet<Membership[]>(cacheKey, '/membership', {
        config: { params: resolvedParams },
        ttlMs: MEMBERSHIP_PLANS_TTL_MS,
        signal,
      });
    } catch (error: any) {
      if (error?.name === 'AbortError' || error?.name === 'CanceledError') throw error;
      console.error('Error getting memberships:', error);
      return [];
    }
  },

  // Get a single membership by ID
  getMembership: async (membershipId: string): Promise<Membership | null> => {
    try {
      const response = await api.get(`/membership/${membershipId}`);
      return response.data;
    } catch (error) {
      console.error('Error getting membership:', error);
      return null;
    }
  },

  // Update a membership
  updateMembership: async (membershipId: string, updates: UpdateMembershipInput): Promise<Membership> => {
    try {
      const response = await api.put(`/membership/${membershipId}`, updates);
      invalidateRequestCache('membership:plans');
      return response.data;
    } catch (error) {
      console.error('Error updating membership:', error);
      throw error;
    }
  },

  // Delete a membership
  deleteMembership: async (membershipId: string): Promise<void> => {
    try {
      await api.delete(`/membership/${membershipId}`);
      invalidateRequestCache('membership:plans');
    } catch (error) {
      console.error('Error deleting membership:', error);
      throw error;
    }
  },

  // Get user's recorded membership state
  getUserMemberships: async (userId: string): Promise<UserMembership[]> => {
    try {
      const response = await api.get(`/membership/user/${userId}`);
      return response.data;
    } catch (error) {
      console.error('Error getting user memberships:', error);
      throw error;
    }
  },
};
