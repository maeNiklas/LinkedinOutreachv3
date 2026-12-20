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

export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.send'];

export interface GmailConnectionState {
  connected: boolean;
  email: string | null;
}

// Keep Gmail OAuth access token strictly in memory (never in localStorage or sessionStorage)
let cachedAccessToken: string | null = null;
let cachedSenderEmail: string | null = null;

function getGmailAuth() {
  const appName = 'gmail-sender';
  const existing = getApps().find((a) => a.name === appName);
  const gmailApp = existing || initializeApp(firebaseConfig, appName);
  return getAuth(gmailApp);
}

export async function connectGmailAccount(): Promise<GmailConnectionState> {
  const gmailAuth = getGmailAuth();
  await setPersistence(gmailAuth, inMemoryPersistence);

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  for (const scope of GMAIL_SCOPES) {
    provider.addScope(scope);
  }

  const result = await signInWithPopup(gmailAuth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error('Kunde inte hämta behörighet från Google. Försök igen.');
  }

  cachedAccessToken = credential.accessToken;
  cachedSenderEmail = result.user.email || null;

  return {
    connected: true,
    email: cachedSenderEmail,
  };
}

export async function disconnectGmailAccount(): Promise<void> {
  cachedAccessToken = null;
  cachedSenderEmail = null;
  const existing = getApps().find((a) => a.name === 'gmail-sender');
  if (existing) {
    try {
      await signOut(getAuth(existing));
    } catch {
      // Ignore sign-out errors on secondary in-memory session
    }
  }
}

export function clearGmailTokenInMemory(): void {
  cachedAccessToken = null;
  cachedSenderEmail = null;
}

export function getGmailConnectionState(): GmailConnectionState {
  return {
    connected: Boolean(cachedAccessToken),
    email: cachedSenderEmail,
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

export async function sendEmailViaGmail(params: {
  to: string;
  subject: string;
  body: string;
}): Promise<{ id: string | null; from: string | null }> {
  if (!cachedAccessToken) {
    throw new Error(
      'Ditt Google-konto är inte anslutet. Gå till fliken Kopplingar och klicka på "Anslut Google-konto".'
    );
  }

  const cleanTo = sanitizeHeaderValue(params.to);
  const cleanSubject = sanitizeHeaderValue(params.subject);
  const encodedSubject = `=?UTF-8?B?${utf8ToBase64(cleanSubject)}?=`;
  const encodedBody = utf8ToBase64(params.body);

  const headers: string[] = [];
  if (cachedSenderEmail) {
    headers.push(`From: ${sanitizeHeaderValue(cachedSenderEmail)}`);
  }
  headers.push(`To: ${cleanTo}`);
  headers.push(`Subject: ${encodedSubject}`);
  headers.push('MIME-Version: 1.0');
  headers.push('Content-Type: text/plain; charset="UTF-8"');
  headers.push('Content-Transfer-Encoding: base64');

  const rawMessage = `${headers.join('\r\n')}\r\n\r\n${encodedBody}`;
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
    clearGmailTokenInMemory();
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
