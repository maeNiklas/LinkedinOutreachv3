import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';
import { GoogleGenAI } from '@google/genai';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import {
  DEFAULT_SEND_SCHEDULE,
  evaluateSendSchedule,
  isValidTimezone,
  type SendSchedule,
} from './src/shared/schedule.ts';
import {
  formatEmailHtml,
  normalizeEmailBody,
  toPlainTextCrlf,
} from './src/shared/emailFormat.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load Firebase projectId from public web config file
interface FirebaseAppletConfig {
  projectId?: string;
}
let firebaseProjectId = process.env.FIREBASE_PROJECT_ID || '';
try {
  const candidatePaths = [
    path.join(__dirname, 'firebase-applet-config.json'),
    path.join(__dirname, '..', 'firebase-applet-config.json'),
    path.join(process.cwd(), 'firebase-applet-config.json'),
  ];
  for (const cfgPath of candidatePaths) {
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as FirebaseAppletConfig;
      if (parsed.projectId) {
        firebaseProjectId = parsed.projectId;
        break;
      }
    }
  }
} catch {
  // Handled at auth verification time if projectId is missing
}

const JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

const LINKUP_BASE_URL = 'https://api.linkupapi.com';
const DEFAULT_SENDER_EMAIL = 'niklas@mindwile.se';
const DEFAULT_SENDER_NAME = 'Niklas · Mindwile';

interface LinkupSession {
  loginToken: string;
  accountEmail: string;
  country: string;
  connectedAt: string;
}

interface PendingLinkupChallenge {
  email: string;
  country: string;
  verificationType?: string;
  data?: Record<string, unknown>;
  createdAt: number;
}

interface UserSmtpOverride {
  host?: string;
  port?: number;
  secure?: boolean;
  user?: string;
  pass?: string;
  fromEmail?: string;
  fromName?: string;
}

interface SelectedLinkupAccount {
  accountId: string;
  label: string;
  connectedAt: string;
}

interface PendingConnectLink {
  linkId: string;
  createdAt: number;
}

// Per-user server-side session memory (never persisted to client or Firestore)
const linkupSessions = new Map<string, LinkupSession>();
const selectedLinkupAccounts = new Map<string, SelectedLinkupAccount>();
const pendingConnectLinks = new Map<string, PendingConnectLink>();
const pendingChallenges = new Map<string, PendingLinkupChallenge>();
const userSmtpOverrides = new Map<string, UserSmtpOverride>();
const userSchedules = new Map<string, SendSchedule>();
const disconnectedLinkupUsers = new Set<string>();
const linkupAutoDiscoverCache = new Map<string, { checkedAt: number; inFlight?: Promise<void> }>();

function getEffectiveSchedule(uid: string): SendSchedule {
  return userSchedules.get(uid) || DEFAULT_SEND_SCHEDULE;
}

function isSafeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function getSafeAppUrl(): string | null {
  const raw = (process.env.APP_URL || '').trim();
  if (!raw || !isSafeHttpsUrl(raw)) return null;
  return raw.replace(/\/+$/, '');
}

function normalizeLinkupAccountList(raw: unknown): Array<{
  id: string;
  platform: string;
  name: string;
  email: string | null;
  status: string;
}> {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const dataObj =
    root.data && typeof root.data === 'object' && !Array.isArray(root.data)
      ? (root.data as Record<string, unknown>)
      : null;

  const listCandidate: unknown[] = Array.isArray(raw)
    ? raw
    : Array.isArray(root.data)
    ? root.data
    : Array.isArray(root.accounts)
    ? root.accounts
    : Array.isArray(root.items)
    ? root.items
    : Array.isArray(root.results)
    ? root.results
    : Array.isArray(root.connected_accounts)
    ? root.connected_accounts
    : Array.isArray(dataObj?.accounts)
    ? (dataObj!.accounts as unknown[])
    : Array.isArray(dataObj?.items)
    ? (dataObj!.items as unknown[])
    : Array.isArray(dataObj?.results)
    ? (dataObj!.results as unknown[])
    : Array.isArray(dataObj?.connected_accounts)
    ? (dataObj!.connected_accounts as unknown[])
    : dataObj && (typeof dataObj.account_id === 'string' || typeof dataObj.id === 'string' || typeof dataObj.id === 'number')
    ? [dataObj]
    : [];

  const result: Array<{ id: string; platform: string; name: string; email: string | null; status: string }> = [];
  for (const item of listCandidate) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const rawId = obj.account_id ?? obj.id ?? obj._id ?? '';
    const id = typeof rawId === 'string' ? rawId.trim() : typeof rawId === 'number' ? String(rawId) : '';
    if (!id || id.length > 200) continue;

    const platform = String(obj.platform ?? obj.provider ?? obj.type ?? 'linkedin')
      .toLowerCase()
      .slice(0, 40);

    const email =
      (typeof obj.email === 'string' && obj.email) ||
      (typeof obj.username === 'string' && obj.username.includes('@') ? obj.username : null);

    const name =
      (typeof obj.name === 'string' && obj.name) ||
      (typeof obj.display_name === 'string' && obj.display_name) ||
      (typeof obj.full_name === 'string' && obj.full_name) ||
      (typeof obj.linkedin_name === 'string' && obj.linkedin_name) ||
      email ||
      `LinkedIn-konto (${id.slice(0, 8)})`;

    const status = String(obj.status ?? obj.connection_status ?? obj.state ?? 'connected')
      .toLowerCase()
      .slice(0, 40);

    result.push({
      id,
      platform,
      name: name.slice(0, 120),
      email: email ? email.slice(0, 200) : null,
      status,
    });
  }
  return result;
}

function isSafeSmtpHost(raw: string): boolean {
  const host = raw.trim().toLowerCase();
  if (!host || host.length > 200) return false;
  if (host.includes('@') || host.includes('/') || host.includes(':') || /\s/.test(host)) {
    return false;
  }
  if (!/^[a-z0-9.-]+$/.test(host) || !host.includes('.')) return false;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === '0.0.0.0' ||
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return false;
  }
  return true;
}

const ALLOWED_SMTP_PORTS = new Set([25, 465, 587, 2525]);

// Shared Gemini client (server-side only)
function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY saknas på servern. Lägg till den som miljövariabel (AI Studio Secrets eller Vercel Environment Variables).');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function getSmtpConfig(uid?: string) {
  const override = uid ? userSmtpOverrides.get(uid) : undefined;
  const host = (override?.host ?? process.env.SMTP_HOST ?? '').trim();
  const envPortRaw = Number(process.env.SMTP_PORT || '587');
  const envPort = Number.isFinite(envPortRaw) && envPortRaw > 0 ? envPortRaw : 587;
  const port = override?.port ?? envPort;
  const secure = override?.secure ?? (process.env.SMTP_SECURE === 'true' || port === 465);
  const user = (override?.user ?? process.env.SMTP_USER ?? '').trim();
  const pass = override?.pass !== undefined ? override.pass : process.env.SMTP_PASS || '';
  const fromEmail = (override?.fromEmail ?? process.env.SMTP_FROM ?? DEFAULT_SENDER_EMAIL).trim();
  const fromName = (override?.fromName ?? process.env.SMTP_FROM_NAME ?? DEFAULT_SENDER_NAME).trim();

  const missingVars: string[] = [];
  if (!host) missingVars.push('SMTP_HOST');
  if (!user) missingVars.push('SMTP_USER');
  if (!pass) missingVars.push('SMTP_PASS');

  const hostLooksInvalid = Boolean(host && (host.includes('@') || /\s/.test(host) || !isSafeSmtpHost(host)));

  return {
    configured: missingVars.length === 0,
    host: host || null,
    port,
    secure,
    user: user || null,
    passConfigured: Boolean(pass),
    hostLooksInvalid,
    pass,
    fromEmail,
    fromName,
    missingVars,
  };
}

function createSmtpTransport(uid?: string) {
  const cfg = getSmtpConfig(uid);
  if (!cfg.configured || !cfg.host || !cfg.user) {
    throw new Error(
      `SMTP är inte konfigurerat ännu. Lägg till ${cfg.missingVars.join(', ')} i formuläret ovan eller som miljövariabel på servern.`
    );
  }
  if (cfg.hostLooksInvalid) {
    throw new Error(
      `SMTP_HOST är satt till "${cfg.host}", vilket inte är en giltig SMTP-server. Ange t.ex. smtp.gmail.com, smtp.office365.com, mailcluster.loopia.se, send.one.com eller mail.mindwile.se.`
    );
  }
  return {
    cfg,
    transporter: nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: {
        user: cfg.user,
        pass: cfg.pass,
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    }),
  };
}

function getLinkupStatusForUser(uid: string) {
  const apiKey = (process.env.LINKUP_API_KEY || '').trim();
  const envToken = (process.env.LINKUP_LOGIN_TOKEN || '').trim();
  const defaultCountry = (process.env.LINKUP_COUNTRY || 'SE').trim().toUpperCase().slice(0, 2) || 'SE';
  const v2Account = selectedLinkupAccounts.get(uid);
  const session = linkupSessions.get(uid);

  const missingVars: string[] = [];
  if (!apiKey) missingVars.push('LINKUP_API_KEY');

  const source: 'v2_account' | 'session' | 'env' | 'none' = v2Account
    ? 'v2_account'
    : session
    ? 'session'
    : envToken
    ? 'env'
    : 'none';

  return {
    apiKeyConfigured: Boolean(apiKey),
    connected: Boolean(apiKey && (v2Account?.accountId || session?.loginToken || envToken)),
    source,
    accountId: v2Account?.accountId || null,
    accountEmail:
      v2Account?.label ||
      session?.accountEmail ||
      (envToken ? 'Miljövariabel (LINKUP_LOGIN_TOKEN)' : null),
    country: session?.country || defaultCountry,
    missingVars,
    apiKey,
    loginToken: session?.loginToken || envToken || '',
  };
}

function getPreferredLinkupAccountId(req: Request): string | null {
  const raw = req.headers['x-linkup-account-id'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 200 ? trimmed : null;
}

function isLinkupDisconnectedByClient(req: Request): boolean {
  return req.headers['x-linkup-disconnected'] === '1';
}

async function ensureLinkupAccountResolved(
  uid: string,
  req: Request
): Promise<ReturnType<typeof getLinkupStatusForUser>> {
  const current = getLinkupStatusForUser(uid);
  if (!current.apiKeyConfigured || current.connected) {
    return current;
  }
  if (disconnectedLinkupUsers.has(uid) || isLinkupDisconnectedByClient(req)) {
    return current;
  }

  const preferredId = getPreferredLinkupAccountId(req);
  const cacheEntry = linkupAutoDiscoverCache.get(uid);
  if (cacheEntry?.inFlight) {
    await cacheEntry.inFlight;
    return getLinkupStatusForUser(uid);
  }
  if (cacheEntry && Date.now() - cacheEntry.checkedAt < 15_000) {
    return getLinkupStatusForUser(uid);
  }

  const task = (async () => {
    try {
      const upstream = await fetch(`${LINKUP_BASE_URL}/v2/accounts`, {
        method: 'GET',
        headers: { 'x-api-key': current.apiKey },
        signal: AbortSignal.timeout(5000),
      });
      if (!upstream.ok) return;
      const data = (await upstream.json().catch(() => ({}))) as unknown;
      const allAccounts = normalizeLinkupAccountList(data);
      const linkedinAccounts = allAccounts.filter(
        (acc) => !acc.platform || acc.platform.includes('linkedin')
      );
      const list = linkedinAccounts.length > 0 ? linkedinAccounts : allAccounts;
      if (list.length === 0) return;

      const preferred =
        (preferredId ? list.find((acc) => acc.id === preferredId) : undefined) ||
        list.find((acc) => ['connected', 'active', 'ok', 'ready'].includes(acc.status)) ||
        list[0];

      selectedLinkupAccounts.set(uid, {
        accountId: preferred.id,
        label: preferred.email || preferred.name,
        connectedAt: new Date().toISOString(),
      });
    } catch {
      // Keep status check fast and non-fatal if LinkupAPI is temporarily unreachable
    } finally {
      linkupAutoDiscoverCache.set(uid, { checkedAt: Date.now() });
    }
  })();

  linkupAutoDiscoverCache.set(uid, { checkedAt: Date.now(), inFlight: task });
  await task;
  return getLinkupStatusForUser(uid);
}

interface AuthenticatedRequest extends Request {
  user?: {
    uid: string;
    email: string;
  };
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    if (!firebaseProjectId) {
      res.status(500).json({ error: 'Firebase-projekt-ID saknas på servern.' });
      return;
    }
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Inloggning krävs. Logga in med Google och försök igen.' });
      return;
    }
    const token = header.slice('Bearer '.length).trim();
    if (!token || token.length > 4096) {
      res.status(401).json({ error: 'Ogiltig autentiseringstoken.' });
      return;
    }

    const { payload } = await jwtVerify(token, JWKS, {
      issuer: `https://securetoken.google.com/${firebaseProjectId}`,
      audience: firebaseProjectId,
    });

    const uid = typeof payload.sub === 'string' ? payload.sub : '';
    const email = typeof payload.email === 'string' ? payload.email : '';
    const emailVerified = payload.email_verified === true;

    if (!uid || !emailVerified) {
      res.status(403).json({ error: 'Verifierad e-postadress krävs.' });
      return;
    }

    req.user = { uid, email };
    next();
  } catch {
    res.status(401).json({ error: 'Sessionen har löpt ut eller är ogiltig. Ladda om sidan.' });
  }
}

function isSafeLinkedinUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'linkedin.com' || host === 'www.linkedin.com' || host.endsWith('.linkedin.com');
  } catch {
    return false;
  }
}

function interpolatePlaceholders(
  text: string,
  contact: { name: string; email: string; linkedinUrl: string; company: string; role: string }
): string {
  const firstName = contact.name.trim().split(/\s+/)[0] || contact.name.trim();
  return text
    .replace(/\{\{\s*namn\s*\}\}/gi, contact.name.trim())
    .replace(/\{\{\s*förnamn\s*\}\}/gi, firstName)
    .replace(/\{\{\s*fornamn\s*\}\}/gi, firstName)
    .replace(/\{\{\s*företag\s*\}\}/gi, contact.company.trim() || 'ert bolag')
    .replace(/\{\{\s*foretag\s*\}\}/gi, contact.company.trim() || 'ert bolag')
    .replace(/\{\{\s*roll\s*\}\}/gi, contact.role.trim() || 'din roll')
    .replace(/\{\{\s*epost\s*\}\}/gi, contact.email.trim())
    .replace(/\{\{\s*linkedin\s*\}\}/gi, contact.linkedinUrl.trim());
}

// Validation schemas
const generateSchema = z.object({
  contact: z.object({
    name: z.string().min(1).max(120),
    email: z.string().max(200).optional().default(''),
    linkedinUrl: z.string().max(300).optional().default(''),
    company: z.string().max(120).optional().default(''),
    role: z.string().max(120).optional().default(''),
    notes: z.string().max(1000).optional().default(''),
  }),
  template: z.object({
    channel: z.enum(['email', 'linkedin_message', 'linkedin_invite']),
    subject: z.string().max(200).optional().default(''),
    body: z.string().min(1).max(5000),
    tone: z.enum(['professionell', 'personlig', 'direkt', 'vanlig']).optional().default('professionell'),
    aiInstructions: z.string().max(1000).optional().default(''),
  }),
  senderName: z.string().max(120).optional().default('Niklas'),
  senderCompany: z.string().max(120).optional().default('Mindwile'),
  senderEmail: z.string().max(200).optional().default(DEFAULT_SENDER_EMAIL),
});

const sendEmailSchema = z.object({
  to: z.string().email().max(200),
  subject: z.string().min(1).max(250),
  body: z.string().min(1).max(8000),
  replyTo: z.string().email().max(200).optional(),
});

const linkupLoginSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(1).max(300),
  country: z.string().min(2).max(2).optional().default('SE'),
});

const linkupVerifySchema = z.object({
  code: z.string().min(1).max(32),
});

const linkupSendSchema = z.object({
  linkedinUrl: z.string().min(1).max(300).refine(isSafeLinkedinUrl, {
    message: 'Ogiltig LinkedIn-URL. Ange en länk till linkedin.com.',
  }),
  channel: z.enum(['linkedin_message', 'linkedin_invite']),
  message: z.string().min(1).max(8000),
});

function formatSmtpError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('Invalid login') || msg.includes('535')) {
    return 'SMTP-inloggningen nekades. Kontrollera SMTP_USER och SMTP_PASS (t.ex. applösenord).';
  }
  if (msg.includes('ECONNREFUSED') || msg.includes('ETIMEDOUT') || msg.includes('ENOTFOUND')) {
    return 'Kunde inte nå SMTP-servern. Kontrollera SMTP_HOST och SMTP_PORT.';
  }
  return msg.slice(0, 300);
}

export function createApiApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  // Public health check
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Integration status (no secrets returned!)
  app.get('/api/integrations/status', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const smtp = getSmtpConfig(uid);
    const linkup = await ensureLinkupAccountResolved(uid, req);

    res.json({
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      smtp: {
        configured: smtp.configured,
        host: smtp.host,
        port: smtp.port,
        user: smtp.user,
        passConfigured: smtp.passConfigured,
        hostLooksInvalid: smtp.hostLooksInvalid,
        fromEmail: smtp.fromEmail,
        fromName: smtp.fromName,
        missingVars: smtp.missingVars,
      },
      linkup: {
        apiKeyConfigured: linkup.apiKeyConfigured,
        connected: linkup.connected,
        source: linkup.source,
        accountId: linkup.accountId,
        accountEmail: linkup.accountEmail,
        country: linkup.country,
        missingVars: linkup.missingVars,
      },
    });
  });

  // Update per-user SMTP configuration in server memory (password never returned)
  const updateSmtpSchema = z.object({
    host: z.string().min(1).max(200),
    port: z.number().int(),
    user: z.string().email().max(200),
    pass: z.string().max(300).optional(),
    fromEmail: z.string().email().max(200),
    fromName: z.string().max(120).optional(),
  });

  app.put('/api/integrations/smtp', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const parsed = updateSmtpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Kontrollera att SMTP_USER och SMTP_FROM är giltiga e-postadresser.' });
      return;
    }

    const host = parsed.data.host.trim();
    if (!isSafeSmtpHost(host)) {
      res.status(400).json({
        error:
          'Ogiltig SMTP_HOST. Ange en publik serveradress (t.ex. smtp.gmail.com, smtp.office365.com, mailcluster.loopia.se, send.one.com eller mail.mindwile.se), inte en e-postadress.',
      });
      return;
    }

    if (!ALLOWED_SMTP_PORTS.has(parsed.data.port)) {
      res.status(400).json({
        error: 'Ogiltig SMTP_PORT. Använd en standardport: 587, 465, 25 eller 2525.',
      });
      return;
    }

    const current = userSmtpOverrides.get(uid);
    const nextPass =
      parsed.data.pass && parsed.data.pass.length > 0
        ? parsed.data.pass
        : current?.pass !== undefined
        ? current.pass
        : process.env.SMTP_PASS || '';

    userSmtpOverrides.set(uid, {
      host,
      port: parsed.data.port,
      secure: parsed.data.port === 465,
      user: parsed.data.user.trim(),
      pass: nextPass,
      fromEmail: parsed.data.fromEmail.trim(),
      fromName: parsed.data.fromName?.trim() || DEFAULT_SENDER_NAME,
    });

    res.json({ ok: true });
  });

  // Reset per-user SMTP override back to server environment defaults
  app.delete('/api/integrations/smtp', requireAuth, (req: AuthenticatedRequest, res) => {
    userSmtpOverrides.delete(req.user!.uid);
    res.json({ ok: true });
  });

  // Sync per-user sending schedule into server memory for backend enforcement
  const sendScheduleSchema = z
    .object({
      enabled: z.boolean(),
      timezone: z.string().min(1).max(64).refine(isValidTimezone, {
        message: 'Ogiltig tidszon.',
      }),
      startHour: z.number().int().min(0).max(23),
      endHour: z.number().int().min(1).max(24),
      applyEmail: z.boolean(),
      applyLinkedinMessage: z.boolean(),
      applyLinkedinActivity: z.boolean(),
      mon: z.boolean(),
      tue: z.boolean(),
      wed: z.boolean(),
      thu: z.boolean(),
      fri: z.boolean(),
      sat: z.boolean(),
      sun: z.boolean(),
    })
    .refine((data) => data.endHour > data.startHour, {
      message: 'Sluttiden måste vara efter starttiden.',
    });

  app.put('/api/integrations/schedule', requireAuth, (req: AuthenticatedRequest, res) => {
    const parsed = sendScheduleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Ogiltiga utskickstider.',
      });
      return;
    }
    userSchedules.set(req.user!.uid, parsed.data);
    res.json({ ok: true });
  });

  // Verify SMTP connection
  app.post('/api/integrations/smtp/verify', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { transporter, cfg } = createSmtpTransport(req.user!.uid);
      await transporter.verify();
      res.json({
        ok: true,
        message: `SMTP-anslutning verifierad för ${cfg.fromEmail} via ${cfg.host}:${cfg.port}.`,
      });
    } catch (err) {
      res.status(400).json({ error: formatSmtpError(err) });
    }
  });

  // Generate personalized email or LinkedIn message via Gemini Interactions API
  app.post('/api/generate', requireAuth, async (req, res) => {
    const parsed = generateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Ogiltig indata för meddelandegenerering.' });
      return;
    }

    const { contact, template, senderName, senderCompany, senderEmail } = parsed.data;
    const interpolatedSubject = interpolatePlaceholders(template.subject, contact);
    const interpolatedBody = interpolatePlaceholders(template.body, contact);

    const channelInstructions: Record<string, string> = {
      email:
        'Skriv ett koncist, naturligt svenskt B2B-e-postmeddelande med en tydlig, engagerande ämnesrad och en enkel uppmaning till samtal. Inga överdrivna säljfraser, inga emojis. VIKTIGT om formatering: använd tydliga radbrytningar och styckesindelningar — tom rad (\\n\\n) efter hälsningsfrasen, mellan korta stycken och före avslutningen, samt enkel radbrytning (\\n) i signaturen.',
      linkedin_message:
        'Skriv ett kort, mänskligt svenskt LinkedIn-direktmeddelande (max 600 tecken) med tydliga styckesindelningar vid behov. Returnera tom sträng för subject.',
      linkedin_invite:
        'Skriv en mycket kort svensk LinkedIn-kontaktförfrågan (STRIKT max 280 tecken totalt!). Returnera tom sträng för subject.',
    };

    const toneInstructions: Record<string, string> = {
      professionell: 'Saklig, förtroendeingivande och respektfull affärston.',
      personlig: 'Varm, genuin och individuellt anpassad till mottagarens roll och bolag.',
      direkt: 'Kortfattad, konkret och rakt på sak utan onödigt småprat.',
      vanlig: 'Avslappnad, kollegial och lättsam svensk ton.',
    };

    const prompt = [
      `Kanal: ${template.channel}`,
      `Ton: ${toneInstructions[template.tone]}`,
      `Avsändare: ${senderName} på ${senderCompany} (${senderEmail})`,
      `Mottagare:`,
      `- Namn: ${contact.name}`,
      contact.company ? `- Företag: ${contact.company}` : '',
      contact.role ? `- Roll: ${contact.role}` : '',
      contact.email ? `- E-post: ${contact.email}` : '',
      contact.linkedinUrl ? `- LinkedIn: ${contact.linkedinUrl}` : '',
      contact.notes ? `- Kontext/anteckningar: ${contact.notes}` : '',
      '',
      'Grundmall att utgå från (behåll kärnbudskapet men personalisera naturligt):',
      template.channel === 'email' ? `Ämne: ${interpolatedSubject}` : '',
      `Text:\n${interpolatedBody}`,
      template.aiInstructions ? `\nExtra instruktioner: ${template.aiInstructions}` : '',
      '',
      'Viktigt: Behåll korrekt svenska (å, ä, ö). Hitta inte på falska fakta om mottagaren.',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const ai = getGeminiClient();
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: prompt,
        system_instruction:
          'Du är en svensk B2B-kommunikationsexpert på Mindwile. ' +
          channelInstructions[template.channel] +
          ' Svara alltid strikt som JSON enligt angivet schema.',
        generation_config: {
          thinking_level: 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              subject: {
                type: 'string',
                description: 'Ämnesrad för e-post, eller tom sträng för LinkedIn.',
              },
              body: {
                type: 'string',
                description: 'Färdigt personaliserat meddelande på svenska.',
              },
            },
            required: ['subject', 'body'],
          },
        },
        store: false,
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.status(502).json({ error: 'Tomt svar från AI-tjänsten. Försök igen.' });
        return;
      }

      const result = JSON.parse(rawText) as { subject?: string; body?: string };
      let subject = typeof result.subject === 'string' ? result.subject.trim() : interpolatedSubject;
      let body = typeof result.body === 'string' ? normalizeEmailBody(result.body) : '';

      if (!body) {
        res.status(502).json({ error: 'Kunde inte generera meddelandetext.' });
        return;
      }

      if (template.channel !== 'email') {
        subject = '';
      }
      if (template.channel === 'linkedin_invite' && body.length > 295) {
        body = body.slice(0, 292).trimEnd() + '...';
      }

      res.json({
        subject: subject.slice(0, 250),
        body: body.slice(0, 8000),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED') || msg.includes('GEMINI_API_KEY')) {
        res.status(503).json({
          error: 'Kontrollera att GEMINI_API_KEY är korrekt inställd i serverns miljövariabler (AI Studio Secrets eller Vercel Environment Variables).',
        });
        return;
      }
      res.status(502).json({ error: `Kunde inte generera meddelande: ${msg.slice(0, 240)}` });
    }
  });

  // Send email via SMTP from niklas@mindwile.se (or configured SMTP_FROM)
  app.post('/api/email/send', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = sendEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Ogiltig e-postadress, ämnesrad eller meddelandetext.' });
      return;
    }

    const scheduleCheck = evaluateSendSchedule(getEffectiveSchedule(req.user!.uid), 'email');
    if (!scheduleCheck.allowed) {
      res.status(403).json({
        error: scheduleCheck.reason || 'E-postutskick är inte tillåtet just nu enligt ditt schema.',
      });
      return;
    }

    const { to, subject, body, replyTo } = parsed.data;
    try {
      const { transporter, cfg } = createSmtpTransport(req.user!.uid);
      const fromHeader = cfg.fromName
        ? `"${cfg.fromName.replace(/["\r\n]/g, '')}" <${cfg.fromEmail}>`
        : cfg.fromEmail;

      const info = await transporter.sendMail({
        from: fromHeader,
        to,
        replyTo: replyTo || cfg.fromEmail,
        subject,
        text: toPlainTextCrlf(body),
        html: formatEmailHtml(body),
      });

      res.json({
        ok: true,
        messageId: info.messageId || null,
        from: cfg.fromEmail,
      });
    } catch (err) {
      res.status(400).json({ error: formatSmtpError(err) });
    }
  });

  // LinkupAPI v2: Generate hosted one-click connection link for LinkedIn
  app.post('/api/linkup/connect-link', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    disconnectedLinkupUsers.delete(uid);
    linkupAutoDiscoverCache.delete(uid);
    const apiKey = (process.env.LINKUP_API_KEY || '').trim();
    if (!apiKey) {
      res.status(400).json({
        error: 'LINKUP_API_KEY saknas på servern. Lägg till din nyckel från linkupapi.com som miljövariabel (AI Studio Secrets eller Vercel Environment Variables).',
      });
      return;
    }

    const bodyPayload: Record<string, unknown> = {
      platforms: ['linkedin'],
      name: (req.user!.email || uid).slice(0, 120),
      brand_name: 'Mindwile Outreach',
    };
    const safeAppUrl = getSafeAppUrl();
    if (safeAppUrl) {
      bodyPayload.success_url = safeAppUrl;
    }

    try {
      const upstream = await fetch(`${LINKUP_BASE_URL}/v2/accounts/connect-link`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify(bodyPayload),
      });

      const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      if (!upstream.ok) {
        const message =
          (typeof data.message === 'string' && data.message) ||
          (typeof data.error === 'string' && data.error) ||
          `LinkupAPI returnerade status ${upstream.status}.`;
        res.status(400).json({ error: message.slice(0, 300) });
        return;
      }

      const nested =
        data.data && typeof data.data === 'object' ? (data.data as Record<string, unknown>) : undefined;
      const rawUrl =
        (typeof nested?.url === 'string' && nested.url) ||
        (typeof nested?.connect_url === 'string' && nested.connect_url) ||
        (typeof nested?.connect_link === 'string' && nested.connect_link) ||
        (typeof nested?.hosted_url === 'string' && nested.hosted_url) ||
        (typeof nested?.link === 'string' && nested.link) ||
        (typeof data.url === 'string' && data.url) ||
        (typeof data.connect_url === 'string' && data.connect_url) ||
        (typeof data.connect_link === 'string' && data.connect_link) ||
        (typeof data.hosted_url === 'string' && data.hosted_url) ||
        (typeof data.link === 'string' && data.link) ||
        '';

      if (!rawUrl || !isSafeHttpsUrl(rawUrl)) {
        const keys = Object.keys(nested || data).slice(0, 8).join(', ');
        res.status(502).json({
          error: `LinkupAPI returnerade ingen giltig säker kopplingslänk (https://).${keys ? ` (Svarsfält: ${keys})` : ''}`,
        });
        return;
      }

      const linkId =
        (typeof nested?.link_id === 'string' && nested.link_id) ||
        (typeof nested?.connect_link_id === 'string' && nested.connect_link_id) ||
        (typeof nested?.id === 'string' && nested.id) ||
        (typeof data.link_id === 'string' && data.link_id) ||
        (typeof data.connect_link_id === 'string' && data.connect_link_id) ||
        (typeof data.id === 'string' && data.id) ||
        '';

      if (linkId && linkId.length <= 200) {
        pendingConnectLinks.set(uid, { linkId, createdAt: Date.now() });
      }

      res.json({
        ok: true,
        url: rawUrl,
        linkId: linkId || null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(502).json({ error: `Kunde inte kontakta linkupapi.com: ${msg.slice(0, 240)}` });
    }
  });

  // LinkupAPI v2: Check status of the most recent hosted connection link
  app.get('/api/linkup/connect-status', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const apiKey = (process.env.LINKUP_API_KEY || '').trim();
    if (!apiKey) {
      res.status(400).json({ error: 'LINKUP_API_KEY saknas på servern.' });
      return;
    }

    const pending = pendingConnectLinks.get(uid);
    if (!pending) {
      res.json({
        ok: true,
        status: 'none',
        rawStatus: null,
        hasPendingLink: false,
        accountId: selectedLinkupAccounts.get(uid)?.accountId || null,
        message: null,
      });
      return;
    }

    try {
      const upstream = await fetch(
        `${LINKUP_BASE_URL}/v2/accounts/connect-link/${encodeURIComponent(pending.linkId)}`,
        {
          method: 'GET',
          headers: { 'x-api-key': apiKey },
        }
      );

      const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      if (!upstream.ok) {
        const errMsg =
          (typeof data.message === 'string' && data.message) ||
          (typeof data.error === 'string' && data.error) ||
          `Statuskontroll returnerade HTTP ${upstream.status}.`;
        if (upstream.status === 404 || upstream.status === 410) {
          pendingConnectLinks.delete(uid);
        }
        res.json({
          ok: false,
          status: upstream.status === 404 || upstream.status === 410 ? 'expired' : 'pending',
          rawStatus: `http_${upstream.status}`,
          hasPendingLink: upstream.status !== 404 && upstream.status !== 410,
          accountId: selectedLinkupAccounts.get(uid)?.accountId || null,
          message: errMsg.slice(0, 240),
        });
        return;
      }

      const nested =
        data.data && typeof data.data === 'object' ? (data.data as Record<string, unknown>) : data;
      const rawStatus = typeof nested.status === 'string' ? nested.status.toLowerCase().trim() : 'pending';
      const accountObj =
        nested.account && typeof nested.account === 'object'
          ? (nested.account as Record<string, unknown>)
          : null;
      const rawAccId =
        nested.account_id ?? accountObj?.account_id ?? accountObj?.id ?? data.account_id ?? '';
      const accountId =
        typeof rawAccId === 'string'
          ? rawAccId.trim()
          : typeof rawAccId === 'number'
          ? String(rawAccId)
          : '';

      if (
        (rawStatus === 'used' ||
          rawStatus === 'reconnected' ||
          rawStatus === 'connected' ||
          rawStatus === 'completed') &&
        accountId
      ) {
        selectedLinkupAccounts.set(uid, {
          accountId,
          label: `LinkedIn-konto (${accountId.slice(0, 12)})`,
          connectedAt: new Date().toISOString(),
        });
        pendingConnectLinks.delete(uid);
        res.json({
          ok: true,
          status: 'connected',
          rawStatus,
          hasPendingLink: false,
          accountId,
          message: null,
        });
        return;
      }

      if (rawStatus === 'expired') {
        pendingConnectLinks.delete(uid);
      }

      res.json({
        ok: true,
        status: rawStatus,
        rawStatus,
        hasPendingLink: rawStatus !== 'expired',
        accountId: accountId || null,
        message: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.json({
        ok: false,
        status: 'pending',
        rawStatus: null,
        hasPendingLink: true,
        accountId: selectedLinkupAccounts.get(uid)?.accountId || null,
        message: msg.slice(0, 200),
      });
    }
  });

  // LinkupAPI v2: List connected LinkedIn accounts (no secrets returned)
  app.get('/api/linkup/accounts', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    disconnectedLinkupUsers.delete(uid);
    const apiKey = (process.env.LINKUP_API_KEY || '').trim();
    if (!apiKey) {
      res.status(400).json({ error: 'LINKUP_API_KEY saknas på servern.' });
      return;
    }

    try {
      const upstream = await fetch(`${LINKUP_BASE_URL}/v2/accounts`, {
        method: 'GET',
        headers: { 'x-api-key': apiKey },
      });

      const data = (await upstream.json().catch(() => ({}))) as unknown;
      if (!upstream.ok) {
        const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
        const message =
          (typeof obj.message === 'string' && obj.message) ||
          (typeof obj.error === 'string' && obj.error) ||
          `LinkupAPI returnerade status ${upstream.status}.`;
        res.status(400).json({ error: message.slice(0, 300) });
        return;
      }

      const allAccounts = normalizeLinkupAccountList(data);
      const linkedinAccounts = allAccounts.filter(
        (acc) => !acc.platform || acc.platform.includes('linkedin')
      );
      const list = linkedinAccounts.length > 0 ? linkedinAccounts : allAccounts;

      // Auto-select first active LinkedIn account if none selected yet
      let current = selectedLinkupAccounts.get(uid);
      if (!current && list.length > 0) {
        const preferred =
          list.find((acc) => ['connected', 'active', 'ok', 'ready'].includes(acc.status)) || list[0];
        current = {
          accountId: preferred.id,
          label: preferred.email || preferred.name,
          connectedAt: new Date().toISOString(),
        };
        selectedLinkupAccounts.set(uid, current);
      } else if (current) {
        const matched = list.find((acc) => acc.id === current!.accountId);
        if (matched) {
          current = {
            ...current,
            label: matched.email || matched.name,
          };
          selectedLinkupAccounts.set(uid, current);
        }
      }

      const rootObj = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
      const responseKeys =
        list.length === 0 ? Object.keys(rootObj).slice(0, 8) : undefined;

      res.json({
        ok: true,
        accounts: list,
        totalUpstreamAccounts: allAccounts.length,
        hasPendingLink: pendingConnectLinks.has(uid),
        responseKeys,
        selectedAccountId: current?.accountId || null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(502).json({ error: `Kunde inte hämta konton från linkupapi.com: ${msg.slice(0, 240)}` });
    }
  });

  const selectLinkupAccountSchema = z.object({
    accountId: z.string().min(1).max(200),
    label: z.string().max(120).optional(),
  });

  app.post('/api/linkup/select-account', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const parsed = selectLinkupAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Ogiltigt konto-ID.' });
      return;
    }

    disconnectedLinkupUsers.delete(uid);
    linkupAutoDiscoverCache.delete(uid);
    selectedLinkupAccounts.set(uid, {
      accountId: parsed.data.accountId.trim(),
      label: parsed.data.label?.trim() || `LinkedIn-konto (${parsed.data.accountId.slice(0, 12)})`,
      connectedAt: new Date().toISOString(),
    });
    res.json({ ok: true });
  });

  // LinkupAPI: Initiate LinkedIn login (legacy direct login fallback)
  app.post('/api/linkup/login', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    disconnectedLinkupUsers.delete(uid);
    linkupAutoDiscoverCache.delete(uid);
    const apiKey = (process.env.LINKUP_API_KEY || '').trim();
    if (!apiKey) {
      res.status(400).json({
        error: 'LINKUP_API_KEY saknas på servern. Lägg till din nyckel från linkupapi.com som miljövariabel (AI Studio Secrets eller Vercel Environment Variables).',
      });
      return;
    }

    const parsed = linkupLoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Ange giltig LinkedIn e-postadress, lösenord och landskod.' });
      return;
    }

    const { email, password, country } = parsed.data;
    const normalizedCountry = country.toUpperCase();

    try {
      const upstream = await fetch(`${LINKUP_BASE_URL}/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify({
          email,
          password,
          country: normalizedCountry,
        }),
      });

      const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;

      if (!upstream.ok) {
        const message =
          (typeof data.message === 'string' && data.message) ||
          (typeof data.error === 'string' && data.error) ||
          `LinkupAPI returnerade status ${upstream.status}.`;
        res.status(400).json({ error: message.slice(0, 300) });
        return;
      }

      // Extract token if returned directly without MFA checkpoint
      const nestedData =
        data.data && typeof data.data === 'object' ? (data.data as Record<string, unknown>) : undefined;
      const loginToken =
        (typeof data.login_token === 'string' && data.login_token) ||
        (typeof nestedData?.login_token === 'string' && nestedData.login_token) ||
        (typeof data.token === 'string' && data.token) ||
        '';

      if (loginToken) {
        linkupSessions.set(uid, {
          loginToken,
          accountEmail: email,
          country: normalizedCountry,
          connectedAt: new Date().toISOString(),
        });
        pendingChallenges.delete(uid);
        res.json({
          ok: true,
          status: 'connected',
          accountEmail: email,
          country: normalizedCountry,
        });
        return;
      }

      // Otherwise store pending challenge metadata for verification step
      pendingChallenges.set(uid, {
        email,
        country: normalizedCountry,
        verificationType: typeof data.type === 'string' ? data.type : undefined,
        data: nestedData || data,
        createdAt: Date.now(),
      });

      res.json({
        ok: true,
        status: 'verification_required',
        message:
          (typeof data.message === 'string' && data.message) ||
          'LinkedIn begär en verifieringskod (2FA). Ange koden nedan för att slutföra kopplingen.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(502).json({ error: `Kunde inte kontakta linkupapi.com: ${msg.slice(0, 240)}` });
    }
  });

  // LinkupAPI: Verify 2FA / checkpoint code
  app.post('/api/linkup/verify', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    disconnectedLinkupUsers.delete(uid);
    linkupAutoDiscoverCache.delete(uid);
    const apiKey = (process.env.LINKUP_API_KEY || '').trim();
    if (!apiKey) {
      res.status(400).json({ error: 'LINKUP_API_KEY saknas på servern.' });
      return;
    }

    const challenge = pendingChallenges.get(uid);
    if (!challenge) {
      res.status(400).json({ error: 'Ingen aktiv verifieringsförfrågan hittades. Starta inloggningen igen.' });
      return;
    }

    const parsed = linkupVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Ange en giltig verifieringskod.' });
      return;
    }

    try {
      const upstream = await fetch(`${LINKUP_BASE_URL}/v1/auth/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify({
          email: challenge.email,
          code: parsed.data.code.trim(),
          country: challenge.country,
        }),
      });

      const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      if (!upstream.ok) {
        const message =
          (typeof data.message === 'string' && data.message) ||
          (typeof data.error === 'string' && data.error) ||
          `Verifieringen misslyckades (status ${upstream.status}).`;
        res.status(400).json({ error: message.slice(0, 300) });
        return;
      }

      const nestedData =
        data.data && typeof data.data === 'object' ? (data.data as Record<string, unknown>) : undefined;
      const loginToken =
        (typeof data.login_token === 'string' && data.login_token) ||
        (typeof nestedData?.login_token === 'string' && nestedData.login_token) ||
        (typeof data.token === 'string' && data.token) ||
        '';

      if (!loginToken) {
        res.status(400).json({
          error: 'LinkupAPI returnerade ingen aktiv sessionstoken. Kontrollera koden eller ange LINKUP_LOGIN_TOKEN i Secrets.',
        });
        return;
      }

      linkupSessions.set(uid, {
        loginToken,
        accountEmail: challenge.email,
        country: challenge.country,
        connectedAt: new Date().toISOString(),
      });
      pendingChallenges.delete(uid);

      res.json({
        ok: true,
        status: 'connected',
        accountEmail: challenge.email,
        country: challenge.country,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(502).json({ error: `Kunde inte kontakta linkupapi.com: ${msg.slice(0, 240)}` });
    }
  });

  // LinkupAPI: Disconnect in-memory LinkedIn session & selected v2 account
  app.post('/api/linkup/disconnect', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    disconnectedLinkupUsers.add(uid);
    linkupAutoDiscoverCache.delete(uid);
    linkupSessions.delete(uid);
    selectedLinkupAccounts.delete(uid);
    pendingConnectLinks.delete(uid);
    pendingChallenges.delete(uid);
    res.json({ ok: true });
  });

  // LinkupAPI: Send LinkedIn DM or Connection Request (prefers v2 account_id, falls back to v1 login_token)
  app.post('/api/linkup/send', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const status = await ensureLinkupAccountResolved(uid, req);

    if (!status.apiKeyConfigured) {
      res.status(400).json({
        error: 'LINKUP_API_KEY saknas på servern. Lägg till den i serverns miljövariabler (AI Studio Secrets eller Vercel Environment Variables).',
      });
      return;
    }
    if (!status.accountId && !status.loginToken) {
      res.status(400).json({
        error: 'Inget LinkedIn-konto är kopplat. Klicka på "Anslut LinkedIn-konto" under fliken Kopplingar.',
      });
      return;
    }

    const parsed = linkupSendSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Ogiltig LinkedIn-URL eller meddelandetext.',
      });
      return;
    }

    const { linkedinUrl, channel, message } = parsed.data;
    const scheduleCheck = evaluateSendSchedule(getEffectiveSchedule(req.user!.uid), channel);
    if (!scheduleCheck.allowed) {
      res.status(403).json({
        error:
          scheduleCheck.reason || 'LinkedIn-aktivitet är inte tillåten just nu enligt ditt schema.',
      });
      return;
    }

    const useV2 = Boolean(status.accountId);

    const endpoint = useV2
      ? channel === 'linkedin_invite'
        ? `${LINKUP_BASE_URL}/v2/network`
        : `${LINKUP_BASE_URL}/v2/messages`
      : channel === 'linkedin_invite'
      ? `${LINKUP_BASE_URL}/v1/network/connect`
      : `${LINKUP_BASE_URL}/v1/messages/send-message`;

    const payload = useV2
      ? channel === 'linkedin_invite'
        ? {
            account_id: status.accountId,
            action: 'invite',
            params: {
              profile_url: linkedinUrl,
              message: message.slice(0, 300),
            },
          }
        : {
            account_id: status.accountId,
            action: 'send',
            params: {
              profile_url: linkedinUrl,
              message_text: message,
            },
          }
      : channel === 'linkedin_invite'
      ? {
          login_token: status.loginToken,
          linkedin_url: linkedinUrl,
          message: message.slice(0, 300),
          country: status.country,
        }
      : {
          login_token: status.loginToken,
          linkedin_url: linkedinUrl,
          message_text: message,
          country: status.country,
        };

    try {
      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': status.apiKey,
        },
        body: JSON.stringify(payload),
      });

      const rawText = await upstream.text().catch(() => '');
      if (!upstream.ok) {
        res.status(400).json({ error: extractUpstreamError(rawText, upstream.status) });
        return;
      }

      res.json({ ok: true, channel });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(502).json({ error: `Kunde inte skicka via linkupapi.com: ${msg.slice(0, 240)}` });
    }
  });

  // LinkupAPI: Check whether a LinkedIn profile is already connected (1st degree) or pending invite
  const linkupStatusSchema = z.object({
    linkedinUrl: z.string().min(1).max(300).refine(isSafeLinkedinUrl, {
      message: 'Ogiltig LinkedIn-URL. Ange en länk till linkedin.com.',
    }),
  });

  function extractUpstreamError(rawText: string, status: number): string {
    if (rawText) {
      try {
        const parsed = JSON.parse(rawText) as Record<string, unknown>;
        const errObj =
          parsed.error && typeof parsed.error === 'object'
            ? (parsed.error as Record<string, unknown>)
            : null;
        const firstErr = Array.isArray(parsed.errors) ? parsed.errors[0] : undefined;
        const firstErrMsg =
          typeof firstErr === 'string'
            ? firstErr
            : firstErr && typeof firstErr === 'object'
            ? String((firstErr as Record<string, unknown>).message ?? '')
            : '';
        const candidate =
          (typeof parsed.message === 'string' && parsed.message) ||
          (typeof parsed.detail === 'string' && parsed.detail) ||
          (typeof parsed.error === 'string' && parsed.error) ||
          (typeof errObj?.message === 'string' && errObj.message) ||
          firstErrMsg ||
          '';
        if (candidate.trim()) {
          return candidate.trim().slice(0, 300);
        }
      } catch {
        const plain = rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (plain) return plain.slice(0, 260);
      }
    }
    return `LinkupAPI returnerade status ${status}.`;
  }

  function parseConnectionStateFromResponse(raw: unknown): 'connected' | 'not_connected' | 'pending_invite' | 'unknown' {
    if (!raw || typeof raw !== 'object') return 'unknown';
    const root = raw as Record<string, unknown>;
    const dataObj =
      root.data && typeof root.data === 'object' ? (root.data as Record<string, unknown>) : root;
    const profileObj =
      dataObj.profile && typeof dataObj.profile === 'object'
        ? (dataObj.profile as Record<string, unknown>)
        : root.profile && typeof root.profile === 'object'
        ? (root.profile as Record<string, unknown>)
        : dataObj;
    const relObj =
      profileObj.relationship && typeof profileObj.relationship === 'object'
        ? (profileObj.relationship as Record<string, unknown>)
        : dataObj.relationship && typeof dataObj.relationship === 'object'
        ? (dataObj.relationship as Record<string, unknown>)
        : null;

    const candidates = [profileObj, dataObj, relObj, root].filter(Boolean) as Record<string, unknown>[];

    for (const obj of candidates) {
      if (
        obj.is_connected === true ||
        obj.connected === true ||
        obj.is_connection === true ||
        obj.is_first_degree === true
      ) {
        return 'connected';
      }
      if (
        obj.pending_invitation === true ||
        obj.invitation_pending === true ||
        obj.has_pending_invitation === true
      ) {
        return 'pending_invite';
      }
    }

    for (const obj of candidates) {
      const statusStr = String(
        obj.connection_status ??
          obj.invitation_status ??
          obj.status ??
          (typeof obj.relationship === 'string' ? obj.relationship : '') ??
          ''
      )
        .toLowerCase()
        .trim();

      if (
        statusStr === 'connected' ||
        statusStr === 'accepted' ||
        statusStr === 'first_degree' ||
        statusStr === 'distance_1' ||
        statusStr === '1st' ||
        statusStr === '1st_degree' ||
        statusStr === '1st degree' ||
        statusStr === 'f'
      ) {
        return 'connected';
      }
      if (
        statusStr === 'pending' ||
        statusStr === 'pending_invite' ||
        statusStr === 'invited' ||
        statusStr === 'sent' ||
        statusStr === 'invitation_sent'
      ) {
        return 'pending_invite';
      }
      if (
        statusStr === 'not_connected' ||
        statusStr === 'none' ||
        statusStr === 'out_of_network' ||
        statusStr === 'second_degree' ||
        statusStr === 'third_degree' ||
        statusStr === 'distance_2' ||
        statusStr === 'distance_3' ||
        statusStr === '2nd' ||
        statusStr === '2nd degree' ||
        statusStr === '3rd' ||
        statusStr === '3rd+ degree' ||
        statusStr === 's' ||
        statusStr === 'o'
      ) {
        return 'not_connected';
      }

      const levelRaw =
        obj.connection_level ??
        obj.connection_degree ??
        obj.network_distance ??
        obj.distance ??
        obj.degree;
      if (levelRaw !== undefined && levelRaw !== null && levelRaw !== '') {
        const levelStr = String(levelRaw).toLowerCase().trim();
        if (
          levelRaw === 1 ||
          levelStr === '1' ||
          levelStr === 'distance_1' ||
          levelStr.includes('1st') ||
          levelStr.includes('first')
        ) {
          return 'connected';
        }
        if (
          levelRaw === 2 ||
          levelRaw === 3 ||
          levelStr === '2' ||
          levelStr === '3' ||
          levelStr === 'distance_2' ||
          levelStr === 'distance_3' ||
          levelStr.includes('2nd') ||
          levelStr.includes('3rd') ||
          levelStr.includes('second') ||
          levelStr.includes('third') ||
          levelStr.includes('out')
        ) {
          return 'not_connected';
        }
      }

      if (obj.is_connected === false || obj.connected === false || obj.is_connection === false) {
        return 'not_connected';
      }
    }

    return 'unknown';
  }

  app.post('/api/linkup/connection-status', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const status = await ensureLinkupAccountResolved(uid, req);

    if (!status.apiKeyConfigured) {
      res.status(400).json({
        error: 'LINKUP_API_KEY saknas på servern. Lägg till den i serverns miljövariabler (AI Studio Secrets eller Vercel Environment Variables).',
      });
      return;
    }
    if (!status.accountId && !status.loginToken) {
      res.status(400).json({
        error: 'Inget LinkedIn-konto är kopplat. Anslut ditt konto under fliken Kopplingar.',
      });
      return;
    }

    const parsed = linkupStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Ogiltig LinkedIn-URL.',
      });
      return;
    }

    const { linkedinUrl } = parsed.data;
    const useV2 = Boolean(status.accountId);
    const endpoint = useV2
      ? `${LINKUP_BASE_URL}/v2/profiles`
      : `${LINKUP_BASE_URL}/v1/network/invitation-status`;
    const payload = useV2
      ? {
          account_id: status.accountId,
          action: 'get',
          params: {
            profile_url: linkedinUrl,
          },
        }
      : {
          login_token: status.loginToken,
          linkedin_url: linkedinUrl,
          country: status.country,
        };

    try {
      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': status.apiKey,
        },
        body: JSON.stringify(payload),
      });

      const rawText = await upstream.text().catch(() => '');
      if (!upstream.ok) {
        const errMsg = extractUpstreamError(rawText, upstream.status);
        res.status(200).json({
          ok: false,
          connectionState: 'unknown',
          message: `Kunde inte läsa kontaktstatus från linkupapi.com: ${errMsg}`,
        });
        return;
      }

      let data: unknown = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = {};
      }

      const connectionState = parseConnectionStateFromResponse(data);
      res.json({
        ok: connectionState !== 'unknown',
        connectionState,
        message:
          connectionState === 'unknown'
            ? 'LinkupAPI gav inget entydigt svar om kontaktstatus. Du kan välja steg manuellt.'
            : null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(200).json({
        ok: false,
        connectionState: 'unknown',
        message: `Kunde inte kontakta linkupapi.com: ${msg.slice(0, 220)}`,
      });
    }
  });

  // Return JSON for any unexpected Express error instead of HTML 500
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const msg = err instanceof Error ? err.message : 'Internt serverfel.';
    console.error('Unhandled API error:', msg);
    if (!res.headersSent) {
      res.status(500).json({ error: `Serverfel: ${msg.slice(0, 240)}` });
    }
  });

  return app;
}

const apiApp = createApiApp();

export default apiApp;

async function startStandaloneServer() {
  const app = apiApp;

  // Mount Vite middleware in development, static dist in production
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Mindwile Outreach server running on http://0.0.0.0:${port}`);
  });
}

if (!process.env.VERCEL) {
  startStandaloneServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
