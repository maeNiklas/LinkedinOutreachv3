import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  inMemoryPersistence,
  setPersistence,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { formatEmailHtml, toPlainTextCrlf } from '../shared/emailFormat';

export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.send'];

// Google OAuth access tokens expire after ~60 min; treat as expired slightly early to avoid failed sends.
const ACCESS_TOKEN_TTL_MS = 55 * 60 * 1000;
const SESSION_KEY_PREFIX = 'mindwile_gmail_session_v1:';
const ACCOUNT_KEY_PREFIX = 'mindwile_gmail_account_v1:';

export interface GmailConnectionState {
  connected: boolean;
  email: string | null;
  needsReconnect?: boolean;
  expiresAt?: number | null;
}

interface StoredGmailSession {
  accessToken: string;
  email: string | null;
  expiresAt: number;
}

// In-memory cache synced with localStorage (survives reloads and new tabs until Google's ~55 min token expiry)
let cachedUid: string | null = null;
let cachedAccessToken: string | null = null;
let cachedSenderEmail: string | null = null;
let cachedExpiresAt: number | null = null;

export function getGmailSessionKey(uid: string): string {
  return `${SESSION_KEY_PREFIX}${uid}`;
}

function sessionKey(uid: string): string {
  return getGmailSessionKey(uid);
}

function accountKey(uid: string): string {
  return `${ACCOUNT_KEY_PREFIX}${uid}`;
}

function readStoredSession(uid: string): StoredGmailSession | null {
  try {
    const raw = window.localStorage.getItem(sessionKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredGmailSession>;
    if (
      typeof parsed.accessToken !== 'string' ||
      !parsed.accessToken ||
      typeof parsed.expiresAt !== 'number'
    ) {
      window.localStorage.removeItem(sessionKey(uid));
      return null;
    }
    if (Date.now() >= parsed.expiresAt) {
      window.localStorage.removeItem(sessionKey(uid));
      return null;
    }
    return {
      accessToken: parsed.accessToken,
      email: typeof parsed.email === 'string' && parsed.email ? parsed.email : null,
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

function writeStoredSession(uid: string, session: StoredGmailSession): void {
  try {
    window.localStorage.setItem(sessionKey(uid), JSON.stringify(session));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

function removeStoredSession(uid: string | null): void {
  try {
    if (uid) {
      window.localStorage.removeItem(sessionKey(uid));
      return;
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(SESSION_KEY_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage access errors
  }
}

function readRememberedEmail(uid: string): string | null {
  try {
    const raw = window.localStorage.getItem(accountKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { email?: unknown };
    return typeof parsed.email === 'string' && parsed.email ? parsed.email : null;
  } catch {
    return null;
  }
}

function writeRememberedEmail(uid: string, email: string | null): void {
  try {
    if (!email) {
      window.localStorage.removeItem(accountKey(uid));
      return;
    }
    window.localStorage.setItem(accountKey(uid), JSON.stringify({ email }));
  } catch {
    // Ignore storage access errors
  }
}

function getGmailAuth() {
  const appName = 'gmail-sender';
  const existing = getApps().find((a) => a.name === appName);
  const gmailApp = existing || initializeApp(firebaseConfig, appName);
  return getAuth(gmailApp);
}

export async function connectGmailAccount(
  uid: string,
  loginHint?: string
): Promise<GmailConnectionState> {
  const gmailAuth = getGmailAuth();
  await setPersistence(gmailAuth, inMemoryPersistence);

  const provider = new GoogleAuthProvider();
  const params: Record<string, string> = {};
  if (loginHint) {
    params.login_hint = loginHint;
  } else {
    params.prompt = 'select_account';
  }
  provider.setCustomParameters(params);
  for (const scope of GMAIL_SCOPES) {
    provider.addScope(scope);
  }

  const result = await signInWithPopup(gmailAuth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error('Kunde inte hämta behörighet från Google. Försök igen.');
  }

  const expiresAt = Date.now() + ACCESS_TOKEN_TTL_MS;
  const email = result.user.email || loginHint || null;

  cachedUid = uid;
  cachedAccessToken = credential.accessToken;
  cachedSenderEmail = email;
  cachedExpiresAt = expiresAt;

  writeStoredSession(uid, {
    accessToken: credential.accessToken,
    email,
    expiresAt,
  });
  writeRememberedEmail(uid, email);

  return {
    connected: true,
    email,
    needsReconnect: false,
    expiresAt,
  };
}

export async function disconnectGmailAccount(uid?: string): Promise<void> {
  const targetUid = uid || cachedUid;
  cachedAccessToken = null;
  cachedSenderEmail = null;
  cachedExpiresAt = null;
  cachedUid = null;

  removeStoredSession(targetUid);
  if (targetUid) {
    writeRememberedEmail(targetUid, null);
  }

  const existing = getApps().find((a) => a.name === 'gmail-sender');
  if (existing) {
    try {
      await signOut(getAuth(existing));
    } catch {
      // Ignore sign-out errors on secondary in-memory session
    }
  }
}

export function expireGmailToken(uid?: string): GmailConnectionState {
  const targetUid = uid || cachedUid;
  const rememberedEmail = cachedSenderEmail || (targetUid ? readRememberedEmail(targetUid) : null);

  cachedAccessToken = null;
  cachedExpiresAt = null;
  removeStoredSession(targetUid);

  return {
    connected: false,
    email: rememberedEmail,
    needsReconnect: Boolean(rememberedEmail),
    expiresAt: null,
  };
}

export function clearGmailTokenInMemory(): void {
  const prevUid = cachedUid;
  cachedAccessToken = null;
  cachedSenderEmail = null;
  cachedExpiresAt = null;
  cachedUid = null;
  removeStoredSession(prevUid || null);
}

export function getGmailConnectionState(uid?: string): GmailConnectionState {
  if (uid && cachedUid !== uid) {
    cachedUid = uid;
    cachedAccessToken = null;
    cachedSenderEmail = null;
    cachedExpiresAt = null;
  }

  if (cachedAccessToken && cachedExpiresAt && Date.now() < cachedExpiresAt) {
    return {
      connected: true,
      email: cachedSenderEmail,
      needsReconnect: false,
      expiresAt: cachedExpiresAt,
    };
  }

  const targetUid = uid || cachedUid;
  if (targetUid) {
    const restored = readStoredSession(targetUid);
    if (restored) {
      cachedUid = targetUid;
      cachedAccessToken = restored.accessToken;
      cachedSenderEmail = restored.email;
      cachedExpiresAt = restored.expiresAt;
      return {
        connected: true,
        email: restored.email,
        needsReconnect: false,
        expiresAt: restored.expiresAt,
      };
    }

    const remembered = readRememberedEmail(targetUid);
    if (remembered) {
      cachedSenderEmail = remembered;
      cachedAccessToken = null;
      cachedExpiresAt = null;
      return {
        connected: false,
        email: remembered,
        needsReconnect: true,
        expiresAt: null,
      };
    }
  }

  return {
    connected: false,
    email: null,
    needsReconnect: false,
    expiresAt: null,
  };
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function toBase64Url(text: string): string {
  return utf8ToBase64(text)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function wrapBase64(b64: string): string {
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

function generateBoundary(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/[^a-zA-Z0-9]/g, '')
      : `${Date.now()}${Math.random().toString(36).slice(2, 10)}`;
  return `mindwile_${rand}`;
}

export async function sendEmailViaGmail(params: {
  to: string;
  subject: string;
  body: string;
}): Promise<{ id: string | null; from: string | null }> {
  // Ensure any valid token from localStorage is restored before sending
  if (!cachedAccessToken || !cachedExpiresAt || Date.now() >= cachedExpiresAt) {
    getGmailConnectionState(cachedUid || undefined);
  }

  if (!cachedAccessToken) {
    expireGmailToken(cachedUid || undefined);
    throw new Error(
      'Åtkomsten till Google-kontot har löpt ut. Gå till fliken Kopplingar och återanslut ditt Google-konto.'
    );
  }

  const cleanTo = sanitizeHeaderValue(params.to);
  const cleanSubject = sanitizeHeaderValue(params.subject);
  const encodedSubject = `=?UTF-8?B?${utf8ToBase64(cleanSubject)}?=`;

  const plainText = toPlainTextCrlf(params.body);
  const htmlText = formatEmailHtml(params.body);
  const encodedPlain = wrapBase64(utf8ToBase64(plainText));
  const encodedHtml = wrapBase64(utf8ToBase64(htmlText));
  const boundary = generateBoundary();

  const headers: string[] = [];
  if (cachedSenderEmail) {
    headers.push(`From: ${sanitizeHeaderValue(cachedSenderEmail)}`);
  }
  headers.push(`To: ${cleanTo}`);
  headers.push(`Subject: ${encodedSubject}`);
  headers.push('MIME-Version: 1.0');
  headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);

  const mimeParts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    encodedPlain,
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    encodedHtml,
    `--${boundary}--`,
  ];

  const rawMessage = `${headers.join('\r\n')}\r\n\r\n${mimeParts.join('\r\n')}`;
  const rawBase64Url = toBase64Url(rawMessage);

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cachedAccessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw: rawBase64Url }),
  });

  if (res.status === 401 || res.status === 403) {
    expireGmailToken(cachedUid || undefined);
    throw new Error(
      'Åtkomsten till Google-kontot har löpt ut eller saknar behörighet. Anslut ditt Google-konto igen under Kopplingar.'
    );
  }

  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    error?: { message?: string };
  };

  if (!res.ok) {
    throw new Error(
      data.error?.message || `Gmail returnerade ett fel (${res.status}). Försök igen.`
    );
  }

  return { id: data.id || null, from: cachedSenderEmail };
}
