import { auth } from './firebase';
import type {
  IntegrationStatus,
  LinkupAccountSummary,
  OutreachChannel,
  TemplateTone,
} from '../shared/constants';
import type { SendSchedule } from '../shared/schedule';

async function authHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Du måste vara inloggad för att utföra åtgärden.');
  }
  const token = await user.getIdToken();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = await authHeaders();
  const res = await fetch(path, {
    ...init,
    headers: {
      ...headers,
      ...(init.headers || {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const errMsg =
      typeof data.error === 'string' && data.error
        ? data.error
        : `Serverfel (${res.status}). Försök igen.`;
    throw new Error(errMsg);
  }
  return data as T;
}

export async function fetchIntegrationStatus(): Promise<IntegrationStatus> {
  return apiRequest<IntegrationStatus>('/api/integrations/status', { method: 'GET' });
}

export async function verifySmtpConnection(): Promise<{ ok: boolean; message: string }> {
  return apiRequest('/api/integrations/smtp/verify', { method: 'POST' });
}

export async function updateSmtpConfig(params: {
  host: string;
  port: number;
  user: string;
  pass?: string;
  fromEmail: string;
}): Promise<{ ok: boolean }> {
  return apiRequest('/api/integrations/smtp', {
    method: 'PUT',
    body: JSON.stringify(params),
  });
}

export async function syncSendSchedule(schedule: SendSchedule): Promise<{ ok: boolean }> {
  return apiRequest('/api/integrations/schedule', {
    method: 'PUT',
    body: JSON.stringify(schedule),
  });
}

export async function generateOutreachMessage(params: {
  contact: {
    name: string;
    email: string;
    linkedinUrl: string;
    company: string;
    role: string;
    notes: string;
  };
  template: {
    channel: OutreachChannel;
    subject: string;
    body: string;
    tone: TemplateTone;
    aiInstructions: string;
  };
  senderName: string;
  senderCompany?: string;
  senderEmail: string;
}): Promise<{ subject: string; body: string }> {
  return apiRequest('/api/generate', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function sendEmailMessage(params: {
  to: string;
  subject: string;
  body: string;
  replyTo?: string;
}): Promise<{ ok: boolean; messageId: string | null; from: string }> {
  return apiRequest('/api/email/send', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function createLinkupConnectLink(): Promise<{
  ok: boolean;
  url: string;
  linkId: string | null;
}> {
  return apiRequest('/api/linkup/connect-link', { method: 'POST' });
}

export async function checkLinkupConnectStatus(): Promise<{
  ok: boolean;
  status: string;
  rawStatus?: string | null;
  hasPendingLink?: boolean;
  accountId: string | null;
  message?: string | null;
}> {
  return apiRequest('/api/linkup/connect-status', { method: 'GET' });
}

export async function listLinkupAccounts(): Promise<{
  ok: boolean;
  accounts: LinkupAccountSummary[];
  totalUpstreamAccounts?: number;
  hasPendingLink?: boolean;
  responseKeys?: string[];
  selectedAccountId: string | null;
}> {
  return apiRequest('/api/linkup/accounts', { method: 'GET' });
}

export async function selectLinkupAccount(params: {
  accountId: string;
  label?: string;
}): Promise<{ ok: boolean }> {
  return apiRequest('/api/linkup/select-account', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function loginLinkupLinkedin(params: {
  email: string;
  password: string;
  country: string;
}): Promise<{
  ok: boolean;
  status: 'connected' | 'verification_required';
  message?: string;
  accountEmail?: string;
  country?: string;
}> {
  return apiRequest('/api/linkup/login', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function verifyLinkupCode(code: string): Promise<{
  ok: boolean;
  status: 'connected';
  accountEmail?: string;
  country?: string;
}> {
  return apiRequest('/api/linkup/verify', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function disconnectLinkupLinkedin(): Promise<{ ok: boolean }> {
  return apiRequest('/api/linkup/disconnect', { method: 'POST' });
}

export async function sendLinkupMessage(params: {
  linkedinUrl: string;
  channel: 'linkedin_message' | 'linkedin_invite';
  message: string;
}): Promise<{ ok: boolean; channel: string }> {
  return apiRequest('/api/linkup/send', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function checkLinkupConnectionStatus(linkedinUrl: string): Promise<{
  ok: boolean;
  connectionState: 'connected' | 'not_connected' | 'pending_invite' | 'unknown';
  message: string | null;
}> {
  return apiRequest('/api/linkup/connection-status', {
    method: 'POST',
    body: JSON.stringify({ linkedinUrl }),
  });
}
