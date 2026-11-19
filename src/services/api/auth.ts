import { apiClient } from './client';

// Ported from RapidTool-ShadowBox — same backend, same endpoints. Only the
// endpoints Nest actually calls are kept here — register/login/refresh/
// change-password are Portal's job (see AuthGate, which redirects there
// for sign-in/sign-up; token refresh is handled entirely by client.ts's
// own interceptor, cookie-only).

export interface User {
  id: string;
  email: string;
  name?: string;
  role?: string;
  emailVerified: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface PasswordResetRequestData {
  email: string;
}

export interface PasswordResetData {
  token: string;
  password: string;
}

export interface VerifyEmailData {
  token: string;
}

export interface ResendVerificationData {
  email: string;
}

export const authAPI = {
  async logout(): Promise<void> {
    try {
      await apiClient.instance.post('/auth/logout');
    } finally {
      apiClient.clearTokens();
    }
  },

  async getCurrentUser(): Promise<User> {
    const response = await apiClient.instance.get<{ success: boolean; data: { user: User } }>('/auth/me');
    return response.data.data.user;
  },

  async requestPasswordReset(data: PasswordResetRequestData): Promise<{ message: string }> {
    const response = await apiClient.instance.post<{ success: boolean; message: string }>('/auth/request-reset', data);
    return { message: response.data.message };
  },

  async resetPassword(data: PasswordResetData): Promise<{ message: string }> {
    const response = await apiClient.instance.post<{ success: boolean; message: string }>('/auth/reset', data);
    return { message: response.data.message };
  },

  async verifyEmail(data: VerifyEmailData): Promise<{ message: string }> {
    const response = await apiClient.instance.get<{ success: boolean; message: string }>(`/auth/verify?token=${data.token}`);
    return { message: response.data.message };
  },

  async resendVerification(data: ResendVerificationData): Promise<{ message: string }> {
    const response = await apiClient.instance.post<{ success: boolean; message: string }>('/auth/resend-verification', data);
    return { message: response.data.message };
  },
};

export default authAPI;
