import { auth } from './firebase';
import type {
  IntegrationStatus,
  LinkupAccountSummary,
  OutreachChannel,
  TemplateTone,
} from '../shared/constants';
import type { SendSchedule } from '../shared/schedule';

const LINKUP_ACCOUNT_KEY_PREFIX = 'mindwile_linkup_account_v1:';
const LINKUP_DISCONNECTED_KEY_PREFIX = 'mindwile_linkup_disconnected_v1:';

function readLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string | null): void {
  try {
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage access errors
  }
}

function getSavedLinkupAccountId(uid: string): string | null {
  const val = readLocal(`${LINKUP_ACCOUNT_KEY_PREFIX}${uid}`);
  return val && val.length <= 200 ? val : null;
}

function setSavedLinkupAccountId(uid: string, accountId: string | null): void {
  writeLocal(`${LINKUP_ACCOUNT_KEY_PREFIX}${uid}`, accountId ? accountId.trim() : null);
}

function isLinkupMarkedDisconnected(uid: string): boolean {
  return readLocal(`${LINKUP_DISCONNECTED_KEY_PREFIX}${uid}`) === '1';
}

function setLinkupDisconnectedFlag(uid: string, disconnected: boolean): void {
  writeLocal(`${LINKUP_DISCONNECTED_KEY_PREFIX}${uid}`, disconnected ? '1' : null);
}

async function authHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Du måste vara inloggad för att utföra åtgärden.');
  }
  const token = await user.getIdToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
  const savedAccountId = getSavedLinkupAccountId(user.uid);
  if (savedAccountId) {
    headers['X-Linkup-Account-Id'] = savedAccountId;
  }
  if (isLinkupMarkedDisconnected(user.uid)) {
    headers['X-Linkup-Disconnected'] = '1';
  }
  return headers;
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
  const rawText = await res.text().catch(() => '');
  let data: Record<string, unknown> = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      data = {};
    }
  }
  if (!res.ok) {
    const snippet = rawText
      ? rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180)
      : '';
    const errMsg =
      typeof data.error === 'string' && data.error
        ? data.error
        : snippet
        ? `Serverfel (${res.status}): ${snippet}`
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
  const uid = auth.currentUser?.uid;
  if (uid) setLinkupDisconnectedFlag(uid, false);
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
  const res = await apiRequest<{
    ok: boolean;
    status: string;
    rawStatus?: string | null;
    hasPendingLink?: boolean;
    accountId: string | null;
    message?: string | null;
  }>('/api/linkup/connect-status', { method: 'GET' });
  const uid = auth.currentUser?.uid;
  if (uid && res.status === 'connected' && res.accountId) {
    setLinkupDisconnectedFlag(uid, false);
    setSavedLinkupAccountId(uid, res.accountId);
  }
  return res;
}

export async function listLinkupAccounts(): Promise<{
  ok: boolean;
  accounts: LinkupAccountSummary[];
  totalUpstreamAccounts?: number;
  hasPendingLink?: boolean;
  responseKeys?: string[];
  selectedAccountId: string | null;
}> {
  const uid = auth.currentUser?.uid;
  if (uid) setLinkupDisconnectedFlag(uid, false);
  const res = await apiRequest<{
    ok: boolean;
    accounts: LinkupAccountSummary[];
    totalUpstreamAccounts?: number;
    hasPendingLink?: boolean;
    responseKeys?: string[];
    selectedAccountId: string | null;
  }>('/api/linkup/accounts', { method: 'GET' });
  if (uid && res.selectedAccountId) {
    setSavedLinkupAccountId(uid, res.selectedAccountId);
  }
  return res;
}

export async function selectLinkupAccount(params: {
  accountId: string;
  label?: string;
}): Promise<{ ok: boolean }> {
  const uid = auth.currentUser?.uid;
  if (uid) {
    setLinkupDisconnectedFlag(uid, false);
    setSavedLinkupAccountId(uid, params.accountId);
  }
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
  const uid = auth.currentUser?.uid;
  if (uid) setLinkupDisconnectedFlag(uid, false);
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
  const uid = auth.currentUser?.uid;
  if (uid) setLinkupDisconnectedFlag(uid, false);
  return apiRequest('/api/linkup/verify', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function disconnectLinkupLinkedin(): Promise<{ ok: boolean }> {
  const uid = auth.currentUser?.uid;
  if (uid) {
    setSavedLinkupAccountId(uid, null);
    setLinkupDisconnectedFlag(uid, true);
  }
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
