// src/services/api.ts
import axios from 'axios';
import type { AxiosError, InternalAxiosRequestConfig, AxiosResponse } from 'axios';
import { auth } from '../firebase/firebase';
import type { User } from 'firebase/auth';

// Create axios instance
const remoteBaseUrl = import.meta.env.VITE_BACKEND_URL
  ? `${import.meta.env.VITE_BACKEND_URL}/api`
  : '/api';
const resolvedBaseUrl = import.meta.env.DEV ? '/api' : remoteBaseUrl;

const api = axios.create({
  baseURL: resolvedBaseUrl,
  headers: {
    'Content-Type': 'application/json'
  }
});

// Request interceptor to add auth token
api.interceptors.request.use(
  async (config: InternalAxiosRequestConfig) => {
    try {
      const user = auth.currentUser;
      if (user) {
        const token = await user.getIdToken();
        config.headers = config.headers || {};
        config.headers.Authorization = `Bearer ${token}`;
      }
      return config;
    } catch (error) {
      return Promise.reject(error);
    }
  },
  (error: AxiosError) => {
    return Promise.reject(error);
  }
);

// Response interceptor to handle errors
api.interceptors.response.use(
  (response: AxiosResponse) => {
    return response;
  },
  async (error: AxiosError) => {
    if (!error.config) {
      return Promise.reject(error);
    }

    const originalRequest = error.config as InternalAxiosRequestConfig & {
      _remoteFallback?: boolean;
      _retry?: boolean;
      skipRemoteFallback?: boolean;
    };

    if (
      import.meta.env.DEV &&
      !originalRequest.skipRemoteFallback &&
      !originalRequest._remoteFallback &&
      remoteBaseUrl !== '/api' &&
      error.response?.status === 502 &&
      error.response?.headers?.['x-vite-proxy-error'] === '1'
    ) {
      originalRequest._remoteFallback = true;
      originalRequest.baseURL = remoteBaseUrl;
      return api.request(originalRequest);
    }

    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;
      try {
        const user = auth.currentUser as User | null;
        if (user) {
          // Force token refresh
          const newToken = await user.getIdToken(true);
          originalRequest.headers = originalRequest.headers || {};
          originalRequest.headers.Authorization = `Bearer ${newToken}`;
          // Retry through the configured Axios instance (preserves baseURL/interceptors)
          return api.request(originalRequest);
        }
      } catch (refreshError) {
        console.error('Token refresh failed:', refreshError);
      }
    }
    return Promise.reject(error);
  }
);

export default api;
