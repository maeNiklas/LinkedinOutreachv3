// server.ts
import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nodemailer from "nodemailer";
import { GoogleGenAI } from "@google/genai";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";

// src/shared/schedule.ts
var WEEKDAYS_SV = [
  { key: "mon", short: "M\xE5n", label: "M\xE5ndag" },
  { key: "tue", short: "Tis", label: "Tisdag" },
  { key: "wed", short: "Ons", label: "Onsdag" },
  { key: "thu", short: "Tor", label: "Torsdag" },
  { key: "fri", short: "Fre", label: "Fredag" },
  { key: "sat", short: "L\xF6r", label: "L\xF6rdag" },
  { key: "sun", short: "S\xF6n", label: "S\xF6ndag" }
];
var DEFAULT_SEND_SCHEDULE = {
  enabled: true,
  timezone: "Europe/Stockholm",
  startHour: 8,
  endHour: 16,
  applyEmail: true,
  applyLinkedinMessage: true,
  applyLinkedinActivity: true,
  mon: true,
  tue: true,
  wed: true,
  thu: true,
  fri: true,
  sat: false,
  sun: false
};
var JS_DAY_TO_KEY = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
var SHORT_EN_TO_KEY = {
  mon: "mon",
  tue: "tue",
  wed: "wed",
  thu: "thu",
  fri: "fri",
  sat: "sat",
  sun: "sun"
};
var KEY_TO_INDEX = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6
};
var KEY_TO_LABEL_SV = {
  mon: "m\xE5ndag",
  tue: "tisdag",
  wed: "onsdag",
  thu: "torsdag",
  fri: "fredag",
  sat: "l\xF6rdag",
  sun: "s\xF6ndag"
};
function padHour(hour) {
  return `${String(Math.max(0, Math.min(24, Math.floor(hour)))).padStart(2, "0")}:00`;
}
function isValidTimezone(tz) {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz }).format(/* @__PURE__ */ new Date());
    return true;
  } catch {
    return false;
  }
}
function isScheduleAppliedToChannel(schedule, channel) {
  if (!schedule.enabled) return false;
  if (channel === "email") return schedule.applyEmail;
  if (channel === "linkedin_message") return schedule.applyLinkedinMessage;
  return schedule.applyLinkedinActivity;
}
function getLocalTimeParts(date, timezone) {
  const safeTz = isValidTimezone(timezone) ? timezone : "Europe/Stockholm";
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: safeTz,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  });
  const parts = formatter.formatToParts(date);
  const weekdayRaw = (parts.find((p) => p.type === "weekday")?.value || "mon").toLowerCase().slice(0, 3);
  const hourRaw = Number(parts.find((p) => p.type === "hour")?.value || "0");
  const minuteRaw = Number(parts.find((p) => p.type === "minute")?.value || "0");
  const dayKey = SHORT_EN_TO_KEY[weekdayRaw] || "mon";
  const hour = Number.isFinite(hourRaw) ? hourRaw % 24 : 0;
  const minute = Number.isFinite(minuteRaw) ? minuteRaw : 0;
  const timeLabel = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return {
    dayKey,
    hour,
    minute,
    timeLabel,
    dayLabelSv: KEY_TO_LABEL_SV[dayKey]
  };
}
function formatAllowedDaysSummary(schedule) {
  const active = WEEKDAYS_SV.filter((d) => schedule[d.key]);
  if (active.length === 0) return "Inga dagar valda";
  if (schedule.mon && schedule.tue && schedule.wed && schedule.thu && schedule.fri && !schedule.sat && !schedule.sun) {
    return "M\xE5n\u2013Fre";
  }
  if (active.length === 7) return "Alla dagar";
  return active.map((d) => d.short).join(", ");
}
function findNextAllowedWindowLabel(schedule, now = /* @__PURE__ */ new Date()) {
  const local = getLocalTimeParts(now, schedule.timezone);
  const currentMinutes = local.hour * 60 + local.minute;
  const startMinutes = schedule.startHour * 60;
  const todayIndex = KEY_TO_INDEX[local.dayKey];
  if (schedule[local.dayKey] && currentMinutes < startMinutes) {
    return `idag kl ${padHour(schedule.startHour)}`;
  }
  for (let offset = 1; offset <= 7; offset += 1) {
    const candidateKey = JS_DAY_TO_KEY[(todayIndex + offset) % 7];
    if (schedule[candidateKey]) {
      const dayText = offset === 1 ? "imorgon" : `p\xE5 ${KEY_TO_LABEL_SV[candidateKey]}`;
      return `${dayText} kl ${padHour(schedule.startHour)}`;
    }
  }
  return null;
}
function evaluateSendSchedule(schedule, channel, now = /* @__PURE__ */ new Date()) {
  const local = getLocalTimeParts(now, schedule.timezone);
  const enforced = isScheduleAppliedToChannel(schedule, channel);
  if (!enforced) {
    return {
      allowed: true,
      enforced: false,
      currentTimeLabel: local.timeLabel,
      currentDayLabel: local.dayLabelSv,
      nextWindowLabel: null,
      reason: null
    };
  }
  const currentMinutes = local.hour * 60 + local.minute;
  const startMinutes = schedule.startHour * 60;
  const endMinutes = schedule.endHour * 60;
  const dayAllowed = Boolean(schedule[local.dayKey]);
  const hourAllowed = currentMinutes >= startMinutes && currentMinutes < endMinutes;
  if (dayAllowed && hourAllowed) {
    return {
      allowed: true,
      enforced: true,
      currentTimeLabel: local.timeLabel,
      currentDayLabel: local.dayLabelSv,
      nextWindowLabel: null,
      reason: null
    };
  }
  const nextWindowLabel = findNextAllowedWindowLabel(schedule, now);
  const channelText = channel === "email" ? "E-postutskick" : channel === "linkedin_message" ? "LinkedIn-meddelanden" : "LinkedIn-aktivitet";
  const daysSummary = formatAllowedDaysSummary(schedule);
  const windowText = `${daysSummary} kl ${padHour(schedule.startHour)}\u2013${padHour(schedule.endHour)}`;
  const reason = nextWindowLabel ? `${channelText} \xE4r sp\xE4rrat just nu (${local.dayLabelSv} ${local.timeLabel}). Till\xE5tet ${windowText}. N\xE4sta till\xE5tna tillf\xE4lle \xE4r ${nextWindowLabel}.` : `${channelText} \xE4r sp\xE4rrat eftersom inga aktiva dagar \xE4r valda i utskicksschemat.`;
  return {
    allowed: false,
    enforced: true,
    currentTimeLabel: local.timeLabel,
    currentDayLabel: local.dayLabelSv,
    nextWindowLabel,
    reason
  };
}

// src/shared/emailFormat.ts
function normalizeEmailBody(raw) {
  return raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").split("\n").map((line) => line.replace(/[ \t]+$/g, "")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
function toPlainTextCrlf(raw) {
  return normalizeEmailBody(raw).replace(/\n/g, "\r\n");
}
function escapeHtml(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function formatEmailHtml(raw) {
  const normalized = normalizeEmailBody(raw);
  const paragraphs = normalized ? normalized.split(/\n{2,}/) : [""];
  const htmlParagraphs = paragraphs.map((paragraph, index) => {
    const isLast = index === paragraphs.length - 1;
    const escaped = escapeHtml(paragraph).replace(/\n/g, "<br />");
    const marginBottom = isLast ? "0" : "14px";
    return `<p style="margin:0 0 ${marginBottom} 0;line-height:1.6;">${escaped}</p>`;
  });
  return [
    "<!DOCTYPE html>",
    '<html lang="sv">',
    '<head><meta charset="UTF-8" /></head>',
    `<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;color:#1e293b;">`,
    htmlParagraphs.join("\n"),
    "</body>",
    "</html>"
  ].join("\n");
}

// server.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var firebaseProjectId = process.env.FIREBASE_PROJECT_ID || "";
try {
  const candidatePaths = [
    path.join(__dirname, "firebase-applet-config.json"),
    path.join(__dirname, "..", "firebase-applet-config.json"),
    path.join(process.cwd(), "firebase-applet-config.json")
  ];
  for (const cfgPath of candidatePaths) {
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      if (parsed.projectId) {
        firebaseProjectId = parsed.projectId;
        break;
      }
    }
  }
} catch {
}
var JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")
);
var LINKUP_BASE_URL = "https://api.linkupapi.com";
var DEFAULT_SENDER_EMAIL = "niklas@mindwile.se";
var DEFAULT_SENDER_NAME = "Niklas \xB7 Mindwile";
var linkupSessions = /* @__PURE__ */ new Map();
var selectedLinkupAccounts = /* @__PURE__ */ new Map();
var pendingConnectLinks = /* @__PURE__ */ new Map();
var pendingChallenges = /* @__PURE__ */ new Map();
var userSmtpOverrides = /* @__PURE__ */ new Map();
var userSchedules = /* @__PURE__ */ new Map();
var disconnectedLinkupUsers = /* @__PURE__ */ new Set();
var linkupAutoDiscoverCache = /* @__PURE__ */ new Map();
function getEffectiveSchedule(uid) {
  return userSchedules.get(uid) || DEFAULT_SEND_SCHEDULE;
}
function isSafeHttpsUrl(raw) {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}
function getSafeAppUrl() {
  const raw = (process.env.APP_URL || "").trim();
  if (!raw || !isSafeHttpsUrl(raw)) return null;
  return raw.replace(/\/+$/, "");
}
function normalizeLinkupAccountList(raw) {
  const root = raw && typeof raw === "object" ? raw : {};
  const dataObj = root.data && typeof root.data === "object" && !Array.isArray(root.data) ? root.data : null;
  const listCandidate = Array.isArray(raw) ? raw : Array.isArray(root.data) ? root.data : Array.isArray(root.accounts) ? root.accounts : Array.isArray(root.items) ? root.items : Array.isArray(root.results) ? root.results : Array.isArray(root.connected_accounts) ? root.connected_accounts : Array.isArray(dataObj?.accounts) ? dataObj.accounts : Array.isArray(dataObj?.items) ? dataObj.items : Array.isArray(dataObj?.results) ? dataObj.results : Array.isArray(dataObj?.connected_accounts) ? dataObj.connected_accounts : dataObj && (typeof dataObj.account_id === "string" || typeof dataObj.id === "string" || typeof dataObj.id === "number") ? [dataObj] : [];
  const result = [];
  for (const item of listCandidate) {
    if (!item || typeof item !== "object") continue;
    const obj = item;
    const rawId = obj.account_id ?? obj.id ?? obj._id ?? "";
    const id = typeof rawId === "string" ? rawId.trim() : typeof rawId === "number" ? String(rawId) : "";
    if (!id || id.length > 200) continue;
    const platform = String(obj.platform ?? obj.provider ?? obj.type ?? "linkedin").toLowerCase().slice(0, 40);
    const email = typeof obj.email === "string" && obj.email || (typeof obj.username === "string" && obj.username.includes("@") ? obj.username : null);
    const name = typeof obj.name === "string" && obj.name || typeof obj.display_name === "string" && obj.display_name || typeof obj.full_name === "string" && obj.full_name || typeof obj.linkedin_name === "string" && obj.linkedin_name || email || `LinkedIn-konto (${id.slice(0, 8)})`;
    const status = String(obj.status ?? obj.connection_status ?? obj.state ?? "connected").toLowerCase().slice(0, 40);
    result.push({
      id,
      platform,
      name: name.slice(0, 120),
      email: email ? email.slice(0, 200) : null,
      status
    });
  }
  return result;
}
function isSafeSmtpHost(raw) {
  const host = raw.trim().toLowerCase();
  if (!host || host.length > 200) return false;
  if (host.includes("@") || host.includes("/") || host.includes(":") || /\s/.test(host)) {
    return false;
  }
  if (!/^[a-z0-9.-]+$/.test(host) || !host.includes(".")) return false;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "0.0.0.0" || host.startsWith("127.") || host.startsWith("10.") || host.startsWith("192.168.") || host.startsWith("169.254.") || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) {
    return false;
  }
  return true;
}
var ALLOWED_SMTP_PORTS = /* @__PURE__ */ new Set([25, 465, 587, 2525]);
function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY saknas p\xE5 servern. L\xE4gg till den som milj\xF6variabel (AI Studio Secrets eller Vercel Environment Variables).");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } }
  });
}
function getSmtpConfig(uid) {
  const override = uid ? userSmtpOverrides.get(uid) : void 0;
  const host = (override?.host ?? process.env.SMTP_HOST ?? "").trim();
  const envPortRaw = Number(process.env.SMTP_PORT || "587");
  const envPort = Number.isFinite(envPortRaw) && envPortRaw > 0 ? envPortRaw : 587;
  const port = override?.port ?? envPort;
  const secure = override?.secure ?? (process.env.SMTP_SECURE === "true" || port === 465);
  const user = (override?.user ?? process.env.SMTP_USER ?? "").trim();
  const pass = override?.pass !== void 0 ? override.pass : process.env.SMTP_PASS || "";
  const fromEmail = (override?.fromEmail ?? process.env.SMTP_FROM ?? DEFAULT_SENDER_EMAIL).trim();
  const fromName = (override?.fromName ?? process.env.SMTP_FROM_NAME ?? DEFAULT_SENDER_NAME).trim();
  const missingVars = [];
  if (!host) missingVars.push("SMTP_HOST");
  if (!user) missingVars.push("SMTP_USER");
  if (!pass) missingVars.push("SMTP_PASS");
  const hostLooksInvalid = Boolean(host && (host.includes("@") || /\s/.test(host) || !isSafeSmtpHost(host)));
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
    missingVars
  };
}
function createSmtpTransport(uid) {
  const cfg = getSmtpConfig(uid);
  if (!cfg.configured || !cfg.host || !cfg.user) {
    throw new Error(
      `SMTP \xE4r inte konfigurerat \xE4nnu. L\xE4gg till ${cfg.missingVars.join(", ")} i formul\xE4ret ovan eller som milj\xF6variabel p\xE5 servern.`
    );
  }
  if (cfg.hostLooksInvalid) {
    throw new Error(
      `SMTP_HOST \xE4r satt till "${cfg.host}", vilket inte \xE4r en giltig SMTP-server. Ange t.ex. smtp.gmail.com, smtp.office365.com, mailcluster.loopia.se, send.one.com eller mail.mindwile.se.`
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
        pass: cfg.pass
      },
      connectionTimeout: 1e4,
      greetingTimeout: 1e4,
      socketTimeout: 15e3
    })
  };
}
function getLinkupStatusForUser(uid) {
  const apiKey = (process.env.LINKUP_API_KEY || "").trim();
  const envToken = (process.env.LINKUP_LOGIN_TOKEN || "").trim();
  const defaultCountry = (process.env.LINKUP_COUNTRY || "SE").trim().toUpperCase().slice(0, 2) || "SE";
  const v2Account = selectedLinkupAccounts.get(uid);
  const session = linkupSessions.get(uid);
  const missingVars = [];
  if (!apiKey) missingVars.push("LINKUP_API_KEY");
  const source = v2Account ? "v2_account" : session ? "session" : envToken ? "env" : "none";
  return {
    apiKeyConfigured: Boolean(apiKey),
    connected: Boolean(apiKey && (v2Account?.accountId || session?.loginToken || envToken)),
    source,
    accountId: v2Account?.accountId || null,
    accountEmail: v2Account?.label || session?.accountEmail || (envToken ? "Milj\xF6variabel (LINKUP_LOGIN_TOKEN)" : null),
    country: session?.country || defaultCountry,
    missingVars,
    apiKey,
    loginToken: session?.loginToken || envToken || ""
  };
}
function getPreferredLinkupAccountId(req) {
  const raw = req.headers["x-linkup-account-id"];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 200 ? trimmed : null;
}
function isLinkupDisconnectedByClient(req) {
  return req.headers["x-linkup-disconnected"] === "1";
}
async function ensureLinkupAccountResolved(uid, req) {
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
  if (cacheEntry && Date.now() - cacheEntry.checkedAt < 15e3) {
    return getLinkupStatusForUser(uid);
  }
  const task = (async () => {
    try {
      const upstream = await fetch(`${LINKUP_BASE_URL}/v2/accounts`, {
        method: "GET",
        headers: { "x-api-key": current.apiKey },
        signal: AbortSignal.timeout(5e3)
      });
      if (!upstream.ok) return;
      const data = await upstream.json().catch(() => ({}));
      const allAccounts = normalizeLinkupAccountList(data);
      const linkedinAccounts = allAccounts.filter(
        (acc) => !acc.platform || acc.platform.includes("linkedin")
      );
      const list = linkedinAccounts.length > 0 ? linkedinAccounts : allAccounts;
      if (list.length === 0) return;
      const preferred = (preferredId ? list.find((acc) => acc.id === preferredId) : void 0) || list.find((acc) => ["connected", "active", "ok", "ready"].includes(acc.status)) || list[0];
      selectedLinkupAccounts.set(uid, {
        accountId: preferred.id,
        label: preferred.email || preferred.name,
        connectedAt: (/* @__PURE__ */ new Date()).toISOString()
      });
    } catch {
    } finally {
      linkupAutoDiscoverCache.set(uid, { checkedAt: Date.now() });
    }
  })();
  linkupAutoDiscoverCache.set(uid, { checkedAt: Date.now(), inFlight: task });
  await task;
  return getLinkupStatusForUser(uid);
}
async function requireAuth(req, res, next) {
  try {
    if (!firebaseProjectId) {
      res.status(500).json({ error: "Firebase-projekt-ID saknas p\xE5 servern." });
      return;
    }
    const header = req.headers.authorization || "";
    if (!header.startsWith("Bearer ")) {
      res.status(401).json({ error: "Inloggning kr\xE4vs. Logga in med Google och f\xF6rs\xF6k igen." });
      return;
    }
    const token = header.slice("Bearer ".length).trim();
    if (!token || token.length > 4096) {
      res.status(401).json({ error: "Ogiltig autentiseringstoken." });
      return;
    }
    const { payload } = await jwtVerify(token, JWKS, {
      issuer: `https://securetoken.google.com/${firebaseProjectId}`,
      audience: firebaseProjectId
    });
    const uid = typeof payload.sub === "string" ? payload.sub : "";
    const email = typeof payload.email === "string" ? payload.email : "";
    const emailVerified = payload.email_verified === true;
    if (!uid || !emailVerified) {
      res.status(403).json({ error: "Verifierad e-postadress kr\xE4vs." });
      return;
    }
    req.user = { uid, email };
    next();
  } catch {
    res.status(401).json({ error: "Sessionen har l\xF6pt ut eller \xE4r ogiltig. Ladda om sidan." });
  }
}
function isSafeLinkedinUrl(raw) {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    return host === "linkedin.com" || host === "www.linkedin.com" || host.endsWith(".linkedin.com");
  } catch {
    return false;
  }
}
function interpolatePlaceholders(text, contact) {
  const firstName = contact.name.trim().split(/\s+/)[0] || contact.name.trim();
  return text.replace(/\{\{\s*namn\s*\}\}/gi, contact.name.trim()).replace(/\{\{\s*förnamn\s*\}\}/gi, firstName).replace(/\{\{\s*fornamn\s*\}\}/gi, firstName).replace(/\{\{\s*företag\s*\}\}/gi, contact.company.trim() || "ert bolag").replace(/\{\{\s*foretag\s*\}\}/gi, contact.company.trim() || "ert bolag").replace(/\{\{\s*roll\s*\}\}/gi, contact.role.trim() || "din roll").replace(/\{\{\s*epost\s*\}\}/gi, contact.email.trim()).replace(/\{\{\s*linkedin\s*\}\}/gi, contact.linkedinUrl.trim());
}
var generateSchema = z.object({
  contact: z.object({
    name: z.string().min(1).max(120),
    email: z.string().max(200).optional().default(""),
    linkedinUrl: z.string().max(300).optional().default(""),
    company: z.string().max(120).optional().default(""),
    role: z.string().max(120).optional().default(""),
    notes: z.string().max(1e3).optional().default("")
  }),
  template: z.object({
    channel: z.enum(["email", "linkedin_message", "linkedin_invite"]),
    subject: z.string().max(200).optional().default(""),
    body: z.string().min(1).max(5e3),
    tone: z.enum(["professionell", "personlig", "direkt", "vanlig"]).optional().default("professionell"),
    aiInstructions: z.string().max(1e3).optional().default("")
  }),
  senderName: z.string().max(120).optional().default("Niklas"),
  senderCompany: z.string().max(120).optional().default("Mindwile"),
  senderEmail: z.string().max(200).optional().default(DEFAULT_SENDER_EMAIL)
});
var sendEmailSchema = z.object({
  to: z.string().email().max(200),
  subject: z.string().min(1).max(250),
  body: z.string().min(1).max(8e3),
  replyTo: z.string().email().max(200).optional()
});
var linkupLoginSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(1).max(300),
  country: z.string().min(2).max(2).optional().default("SE")
});
var linkupVerifySchema = z.object({
  code: z.string().min(1).max(32)
});
var linkupSendSchema = z.object({
  linkedinUrl: z.string().min(1).max(300).refine(isSafeLinkedinUrl, {
    message: "Ogiltig LinkedIn-URL. Ange en l\xE4nk till linkedin.com."
  }),
  channel: z.enum(["linkedin_message", "linkedin_invite"]),
  message: z.string().min(1).max(8e3)
});
function formatSmtpError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("Invalid login") || msg.includes("535")) {
    return "SMTP-inloggningen nekades. Kontrollera SMTP_USER och SMTP_PASS (t.ex. appl\xF6senord).";
  }
  if (msg.includes("ECONNREFUSED") || msg.includes("ETIMEDOUT") || msg.includes("ENOTFOUND")) {
    return "Kunde inte n\xE5 SMTP-servern. Kontrollera SMTP_HOST och SMTP_PORT.";
  }
  return msg.slice(0, 300);
}
function createApiApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "256kb" }));
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.get("/api/integrations/status", requireAuth, async (req, res) => {
    const uid = req.user.uid;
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
        missingVars: smtp.missingVars
      },
      linkup: {
        apiKeyConfigured: linkup.apiKeyConfigured,
        connected: linkup.connected,
        source: linkup.source,
        accountId: linkup.accountId,
        accountEmail: linkup.accountEmail,
        country: linkup.country,
        missingVars: linkup.missingVars
      }
    });
  });
  const updateSmtpSchema = z.object({
    host: z.string().min(1).max(200),
    port: z.number().int(),
    user: z.string().email().max(200),
    pass: z.string().max(300).optional(),
    fromEmail: z.string().email().max(200),
    fromName: z.string().max(120).optional()
  });
  app.put("/api/integrations/smtp", requireAuth, (req, res) => {
    const uid = req.user.uid;
    const parsed = updateSmtpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Kontrollera att SMTP_USER och SMTP_FROM \xE4r giltiga e-postadresser." });
      return;
    }
    const host = parsed.data.host.trim();
    if (!isSafeSmtpHost(host)) {
      res.status(400).json({
        error: "Ogiltig SMTP_HOST. Ange en publik serveradress (t.ex. smtp.gmail.com, smtp.office365.com, mailcluster.loopia.se, send.one.com eller mail.mindwile.se), inte en e-postadress."
      });
      return;
    }
    if (!ALLOWED_SMTP_PORTS.has(parsed.data.port)) {
      res.status(400).json({
        error: "Ogiltig SMTP_PORT. Anv\xE4nd en standardport: 587, 465, 25 eller 2525."
      });
      return;
    }
    const current = userSmtpOverrides.get(uid);
    const nextPass = parsed.data.pass && parsed.data.pass.length > 0 ? parsed.data.pass : current?.pass !== void 0 ? current.pass : process.env.SMTP_PASS || "";
    userSmtpOverrides.set(uid, {
      host,
      port: parsed.data.port,
      secure: parsed.data.port === 465,
      user: parsed.data.user.trim(),
      pass: nextPass,
      fromEmail: parsed.data.fromEmail.trim(),
      fromName: parsed.data.fromName?.trim() || DEFAULT_SENDER_NAME
    });
    res.json({ ok: true });
  });
  app.delete("/api/integrations/smtp", requireAuth, (req, res) => {
    userSmtpOverrides.delete(req.user.uid);
    res.json({ ok: true });
  });
  const sendScheduleSchema = z.object({
    enabled: z.boolean(),
    timezone: z.string().min(1).max(64).refine(isValidTimezone, {
      message: "Ogiltig tidszon."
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
    sun: z.boolean()
  }).refine((data) => data.endHour > data.startHour, {
    message: "Sluttiden m\xE5ste vara efter starttiden."
  });
  app.put("/api/integrations/schedule", requireAuth, (req, res) => {
    const parsed = sendScheduleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || "Ogiltiga utskickstider."
      });
      return;
    }
    userSchedules.set(req.user.uid, parsed.data);
    res.json({ ok: true });
  });
  app.post("/api/integrations/smtp/verify", requireAuth, async (req, res) => {
    try {
      const { transporter, cfg } = createSmtpTransport(req.user.uid);
      await transporter.verify();
      res.json({
        ok: true,
        message: `SMTP-anslutning verifierad f\xF6r ${cfg.fromEmail} via ${cfg.host}:${cfg.port}.`
      });
    } catch (err) {
      res.status(400).json({ error: formatSmtpError(err) });
    }
  });
  app.post("/api/generate", requireAuth, async (req, res) => {
    const parsed = generateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Ogiltig indata f\xF6r meddelandegenerering." });
      return;
    }
    const { contact, template, senderName, senderCompany, senderEmail } = parsed.data;
    const interpolatedSubject = interpolatePlaceholders(template.subject, contact);
    const interpolatedBody = interpolatePlaceholders(template.body, contact);
    const channelInstructions = {
      email: "Skriv ett koncist, naturligt svenskt B2B-e-postmeddelande med en tydlig, engagerande \xE4mnesrad och en enkel uppmaning till samtal. Inga \xF6verdrivna s\xE4ljfraser, inga emojis. VIKTIGT om formatering: anv\xE4nd tydliga radbrytningar och styckesindelningar \u2014 tom rad (\\n\\n) efter h\xE4lsningsfrasen, mellan korta stycken och f\xF6re avslutningen, samt enkel radbrytning (\\n) i signaturen.",
      linkedin_message: "Skriv ett kort, m\xE4nskligt svenskt LinkedIn-direktmeddelande (max 600 tecken) med tydliga styckesindelningar vid behov. Returnera tom str\xE4ng f\xF6r subject.",
      linkedin_invite: "Skriv en mycket kort svensk LinkedIn-kontaktf\xF6rfr\xE5gan (STRIKT max 280 tecken totalt!). Returnera tom str\xE4ng f\xF6r subject."
    };
    const toneInstructions = {
      professionell: "Saklig, f\xF6rtroendeingivande och respektfull aff\xE4rston.",
      personlig: "Varm, genuin och individuellt anpassad till mottagarens roll och bolag.",
      direkt: "Kortfattad, konkret och rakt p\xE5 sak utan on\xF6digt sm\xE5prat.",
      vanlig: "Avslappnad, kollegial och l\xE4ttsam svensk ton."
    };
    const prompt = [
      `Kanal: ${template.channel}`,
      `Ton: ${toneInstructions[template.tone]}`,
      `Avs\xE4ndare: ${senderName} p\xE5 ${senderCompany} (${senderEmail})`,
      `Mottagare:`,
      `- Namn: ${contact.name}`,
      contact.company ? `- F\xF6retag: ${contact.company}` : "",
      contact.role ? `- Roll: ${contact.role}` : "",
      contact.email ? `- E-post: ${contact.email}` : "",
      contact.linkedinUrl ? `- LinkedIn: ${contact.linkedinUrl}` : "",
      contact.notes ? `- Kontext/anteckningar: ${contact.notes}` : "",
      "",
      "Grundmall att utg\xE5 fr\xE5n (beh\xE5ll k\xE4rnbudskapet men personalisera naturligt):",
      template.channel === "email" ? `\xC4mne: ${interpolatedSubject}` : "",
      `Text:
${interpolatedBody}`,
      template.aiInstructions ? `
Extra instruktioner: ${template.aiInstructions}` : "",
      "",
      "Viktigt: Beh\xE5ll korrekt svenska (\xE5, \xE4, \xF6). Hitta inte p\xE5 falska fakta om mottagaren."
    ].filter(Boolean).join("\n");
    try {
      const ai = getGeminiClient();
      const interaction = await ai.interactions.create({
        model: "gemini-helium",
        input: prompt,
        system_instruction: "Du \xE4r en svensk B2B-kommunikationsexpert p\xE5 Mindwile. " + channelInstructions[template.channel] + " Svara alltid strikt som JSON enligt angivet schema.",
        generation_config: {
          thinking_level: "low"
        },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: {
            type: "object",
            properties: {
              subject: {
                type: "string",
                description: "\xC4mnesrad f\xF6r e-post, eller tom str\xE4ng f\xF6r LinkedIn."
              },
              body: {
                type: "string",
                description: "F\xE4rdigt personaliserat meddelande p\xE5 svenska."
              }
            },
            required: ["subject", "body"]
          }
        },
        store: false
      });
      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.status(502).json({ error: "Tomt svar fr\xE5n AI-tj\xE4nsten. F\xF6rs\xF6k igen." });
        return;
      }
      const result = JSON.parse(rawText);
      let subject = typeof result.subject === "string" ? result.subject.trim() : interpolatedSubject;
      let body = typeof result.body === "string" ? normalizeEmailBody(result.body) : "";
      if (!body) {
        res.status(502).json({ error: "Kunde inte generera meddelandetext." });
        return;
      }
      if (template.channel !== "email") {
        subject = "";
      }
      if (template.channel === "linkedin_invite" && body.length > 295) {
        body = body.slice(0, 292).trimEnd() + "...";
      }
      res.json({
        subject: subject.slice(0, 250),
        body: body.slice(0, 8e3)
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("API_KEY_INVALID") || msg.includes("PERMISSION_DENIED") || msg.includes("GEMINI_API_KEY")) {
        res.status(503).json({
          error: "Kontrollera att GEMINI_API_KEY \xE4r korrekt inst\xE4lld i serverns milj\xF6variabler (AI Studio Secrets eller Vercel Environment Variables)."
        });
        return;
      }
      res.status(502).json({ error: `Kunde inte generera meddelande: ${msg.slice(0, 240)}` });
    }
  });
  app.post("/api/email/send", requireAuth, async (req, res) => {
    const parsed = sendEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Ogiltig e-postadress, \xE4mnesrad eller meddelandetext." });
      return;
    }
    const scheduleCheck = evaluateSendSchedule(getEffectiveSchedule(req.user.uid), "email");
    if (!scheduleCheck.allowed) {
      res.status(403).json({
        error: scheduleCheck.reason || "E-postutskick \xE4r inte till\xE5tet just nu enligt ditt schema."
      });
      return;
    }
    const { to, subject, body, replyTo } = parsed.data;
    try {
      const { transporter, cfg } = createSmtpTransport(req.user.uid);
      const fromHeader = cfg.fromName ? `"${cfg.fromName.replace(/["\r\n]/g, "")}" <${cfg.fromEmail}>` : cfg.fromEmail;
      const info = await transporter.sendMail({
        from: fromHeader,
        to,
        replyTo: replyTo || cfg.fromEmail,
        subject,
        text: toPlainTextCrlf(body),
        html: formatEmailHtml(body)
      });
      res.json({
        ok: true,
        messageId: info.messageId || null,
        from: cfg.fromEmail
      });
    } catch (err) {
      res.status(400).json({ error: formatSmtpError(err) });
    }
  });
  app.post("/api/linkup/connect-link", requireAuth, async (req, res) => {
    const uid = req.user.uid;
    disconnectedLinkupUsers.delete(uid);
    linkupAutoDiscoverCache.delete(uid);
    const apiKey = (process.env.LINKUP_API_KEY || "").trim();
    if (!apiKey) {
      res.status(400).json({
        error: "LINKUP_API_KEY saknas p\xE5 servern. L\xE4gg till din nyckel fr\xE5n linkupapi.com som milj\xF6variabel (AI Studio Secrets eller Vercel Environment Variables)."
      });
      return;
    }
    const bodyPayload = {
      platforms: ["linkedin"],
      name: (req.user.email || uid).slice(0, 120),
      brand_name: "Mindwile Outreach"
    };
    const safeAppUrl = getSafeAppUrl();
    if (safeAppUrl) {
      bodyPayload.success_url = safeAppUrl;
    }
    try {
      const upstream = await fetch(`${LINKUP_BASE_URL}/v2/accounts/connect-link`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey
        },
        body: JSON.stringify(bodyPayload)
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        const message = typeof data.message === "string" && data.message || typeof data.error === "string" && data.error || `LinkupAPI returnerade status ${upstream.status}.`;
        res.status(400).json({ error: message.slice(0, 300) });
        return;
      }
      const nested = data.data && typeof data.data === "object" ? data.data : void 0;
      const rawUrl = typeof nested?.url === "string" && nested.url || typeof nested?.connect_url === "string" && nested.connect_url || typeof nested?.connect_link === "string" && nested.connect_link || typeof nested?.hosted_url === "string" && nested.hosted_url || typeof nested?.link === "string" && nested.link || typeof data.url === "string" && data.url || typeof data.connect_url === "string" && data.connect_url || typeof data.connect_link === "string" && data.connect_link || typeof data.hosted_url === "string" && data.hosted_url || typeof data.link === "string" && data.link || "";
      if (!rawUrl || !isSafeHttpsUrl(rawUrl)) {
        const keys = Object.keys(nested || data).slice(0, 8).join(", ");
        res.status(502).json({
          error: `LinkupAPI returnerade ingen giltig s\xE4ker kopplingsl\xE4nk (https://).${keys ? ` (Svarsf\xE4lt: ${keys})` : ""}`
        });
        return;
      }
      const linkId = typeof nested?.link_id === "string" && nested.link_id || typeof nested?.connect_link_id === "string" && nested.connect_link_id || typeof nested?.id === "string" && nested.id || typeof data.link_id === "string" && data.link_id || typeof data.connect_link_id === "string" && data.connect_link_id || typeof data.id === "string" && data.id || "";
      if (linkId && linkId.length <= 200) {
        pendingConnectLinks.set(uid, { linkId, createdAt: Date.now() });
      }
      res.json({
        ok: true,
        url: rawUrl,
        linkId: linkId || null
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(502).json({ error: `Kunde inte kontakta linkupapi.com: ${msg.slice(0, 240)}` });
    }
  });
  app.get("/api/linkup/connect-status", requireAuth, async (req, res) => {
    const uid = req.user.uid;
    const apiKey = (process.env.LINKUP_API_KEY || "").trim();
    if (!apiKey) {
      res.status(400).json({ error: "LINKUP_API_KEY saknas p\xE5 servern." });
      return;
    }
    const pending = pendingConnectLinks.get(uid);
    if (!pending) {
      res.json({
        ok: true,
        status: "none",
        rawStatus: null,
        hasPendingLink: false,
        accountId: selectedLinkupAccounts.get(uid)?.accountId || null,
        message: null
      });
      return;
    }
    try {
      const upstream = await fetch(
        `${LINKUP_BASE_URL}/v2/accounts/connect-link/${encodeURIComponent(pending.linkId)}`,
        {
          method: "GET",
          headers: { "x-api-key": apiKey }
        }
      );
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        const errMsg = typeof data.message === "string" && data.message || typeof data.error === "string" && data.error || `Statuskontroll returnerade HTTP ${upstream.status}.`;
        if (upstream.status === 404 || upstream.status === 410) {
          pendingConnectLinks.delete(uid);
        }
        res.json({
          ok: false,
          status: upstream.status === 404 || upstream.status === 410 ? "expired" : "pending",
          rawStatus: `http_${upstream.status}`,
          hasPendingLink: upstream.status !== 404 && upstream.status !== 410,
          accountId: selectedLinkupAccounts.get(uid)?.accountId || null,
          message: errMsg.slice(0, 240)
        });
        return;
      }
      const nested = data.data && typeof data.data === "object" ? data.data : data;
      const rawStatus = typeof nested.status === "string" ? nested.status.toLowerCase().trim() : "pending";
      const accountObj = nested.account && typeof nested.account === "object" ? nested.account : null;
      const rawAccId = nested.account_id ?? accountObj?.account_id ?? accountObj?.id ?? data.account_id ?? "";
      const accountId = typeof rawAccId === "string" ? rawAccId.trim() : typeof rawAccId === "number" ? String(rawAccId) : "";
      if ((rawStatus === "used" || rawStatus === "reconnected" || rawStatus === "connected" || rawStatus === "completed") && accountId) {
        selectedLinkupAccounts.set(uid, {
          accountId,
          label: `LinkedIn-konto (${accountId.slice(0, 12)})`,
          connectedAt: (/* @__PURE__ */ new Date()).toISOString()
        });
        pendingConnectLinks.delete(uid);
        res.json({
          ok: true,
          status: "connected",
          rawStatus,
          hasPendingLink: false,
          accountId,
          message: null
        });
        return;
      }
      if (rawStatus === "expired") {
        pendingConnectLinks.delete(uid);
      }
      res.json({
        ok: true,
        status: rawStatus,
        rawStatus,
        hasPendingLink: rawStatus !== "expired",
        accountId: accountId || null,
        message: null
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.json({
        ok: false,
        status: "pending",
        rawStatus: null,
        hasPendingLink: true,
        accountId: selectedLinkupAccounts.get(uid)?.accountId || null,
        message: msg.slice(0, 200)
      });
    }
  });
  app.get("/api/linkup/accounts", requireAuth, async (req, res) => {
    const uid = req.user.uid;
    disconnectedLinkupUsers.delete(uid);
    const apiKey = (process.env.LINKUP_API_KEY || "").trim();
    if (!apiKey) {
      res.status(400).json({ error: "LINKUP_API_KEY saknas p\xE5 servern." });
      return;
    }
    try {
      const upstream = await fetch(`${LINKUP_BASE_URL}/v2/accounts`, {
        method: "GET",
        headers: { "x-api-key": apiKey }
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        const obj = data && typeof data === "object" ? data : {};
        const message = typeof obj.message === "string" && obj.message || typeof obj.error === "string" && obj.error || `LinkupAPI returnerade status ${upstream.status}.`;
        res.status(400).json({ error: message.slice(0, 300) });
        return;
      }
      const allAccounts = normalizeLinkupAccountList(data);
      const linkedinAccounts = allAccounts.filter(
        (acc) => !acc.platform || acc.platform.includes("linkedin")
      );
      const list = linkedinAccounts.length > 0 ? linkedinAccounts : allAccounts;
      let current = selectedLinkupAccounts.get(uid);
      if (!current && list.length > 0) {
        const preferred = list.find((acc) => ["connected", "active", "ok", "ready"].includes(acc.status)) || list[0];
        current = {
          accountId: preferred.id,
          label: preferred.email || preferred.name,
          connectedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        selectedLinkupAccounts.set(uid, current);
      } else if (current) {
        const matched = list.find((acc) => acc.id === current.accountId);
        if (matched) {
          current = {
            ...current,
            label: matched.email || matched.name
          };
          selectedLinkupAccounts.set(uid, current);
        }
      }
      const rootObj = data && typeof data === "object" ? data : {};
      const responseKeys = list.length === 0 ? Object.keys(rootObj).slice(0, 8) : void 0;
      res.json({
        ok: true,
        accounts: list,
        totalUpstreamAccounts: allAccounts.length,
        hasPendingLink: pendingConnectLinks.has(uid),
        responseKeys,
        selectedAccountId: current?.accountId || null
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(502).json({ error: `Kunde inte h\xE4mta konton fr\xE5n linkupapi.com: ${msg.slice(0, 240)}` });
    }
  });
  const selectLinkupAccountSchema = z.object({
    accountId: z.string().min(1).max(200),
    label: z.string().max(120).optional()
  });
  app.post("/api/linkup/select-account", requireAuth, (req, res) => {
    const uid = req.user.uid;
    const parsed = selectLinkupAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Ogiltigt konto-ID." });
      return;
    }
    disconnectedLinkupUsers.delete(uid);
    linkupAutoDiscoverCache.delete(uid);
    selectedLinkupAccounts.set(uid, {
      accountId: parsed.data.accountId.trim(),
      label: parsed.data.label?.trim() || `LinkedIn-konto (${parsed.data.accountId.slice(0, 12)})`,
      connectedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    res.json({ ok: true });
  });
  app.post("/api/linkup/login", requireAuth, async (req, res) => {
    const uid = req.user.uid;
    disconnectedLinkupUsers.delete(uid);
    linkupAutoDiscoverCache.delete(uid);
    const apiKey = (process.env.LINKUP_API_KEY || "").trim();
    if (!apiKey) {
      res.status(400).json({
        error: "LINKUP_API_KEY saknas p\xE5 servern. L\xE4gg till din nyckel fr\xE5n linkupapi.com som milj\xF6variabel (AI Studio Secrets eller Vercel Environment Variables)."
      });
      return;
    }
    const parsed = linkupLoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Ange giltig LinkedIn e-postadress, l\xF6senord och landskod." });
      return;
    }
    const { email, password, country } = parsed.data;
    const normalizedCountry = country.toUpperCase();
    try {
      const upstream = await fetch(`${LINKUP_BASE_URL}/v1/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey
        },
        body: JSON.stringify({
          email,
          password,
          country: normalizedCountry
        })
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        const message = typeof data.message === "string" && data.message || typeof data.error === "string" && data.error || `LinkupAPI returnerade status ${upstream.status}.`;
        res.status(400).json({ error: message.slice(0, 300) });
        return;
      }
      const nestedData = data.data && typeof data.data === "object" ? data.data : void 0;
      const loginToken = typeof data.login_token === "string" && data.login_token || typeof nestedData?.login_token === "string" && nestedData.login_token || typeof data.token === "string" && data.token || "";
      if (loginToken) {
        linkupSessions.set(uid, {
          loginToken,
          accountEmail: email,
          country: normalizedCountry,
          connectedAt: (/* @__PURE__ */ new Date()).toISOString()
        });
        pendingChallenges.delete(uid);
        res.json({
          ok: true,
          status: "connected",
          accountEmail: email,
          country: normalizedCountry
        });
        return;
      }
      pendingChallenges.set(uid, {
        email,
        country: normalizedCountry,
        verificationType: typeof data.type === "string" ? data.type : void 0,
        data: nestedData || data,
        createdAt: Date.now()
      });
      res.json({
        ok: true,
        status: "verification_required",
        message: typeof data.message === "string" && data.message || "LinkedIn beg\xE4r en verifieringskod (2FA). Ange koden nedan f\xF6r att slutf\xF6ra kopplingen."
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(502).json({ error: `Kunde inte kontakta linkupapi.com: ${msg.slice(0, 240)}` });
    }
  });
  app.post("/api/linkup/verify", requireAuth, async (req, res) => {
    const uid = req.user.uid;
    disconnectedLinkupUsers.delete(uid);
    linkupAutoDiscoverCache.delete(uid);
    const apiKey = (process.env.LINKUP_API_KEY || "").trim();
    if (!apiKey) {
      res.status(400).json({ error: "LINKUP_API_KEY saknas p\xE5 servern." });
      return;
    }
    const challenge = pendingChallenges.get(uid);
    if (!challenge) {
      res.status(400).json({ error: "Ingen aktiv verifieringsf\xF6rfr\xE5gan hittades. Starta inloggningen igen." });
      return;
    }
    const parsed = linkupVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Ange en giltig verifieringskod." });
      return;
    }
    try {
      const upstream = await fetch(`${LINKUP_BASE_URL}/v1/auth/verify`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey
        },
        body: JSON.stringify({
          email: challenge.email,
          code: parsed.data.code.trim(),
          country: challenge.country
        })
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        const message = typeof data.message === "string" && data.message || typeof data.error === "string" && data.error || `Verifieringen misslyckades (status ${upstream.status}).`;
        res.status(400).json({ error: message.slice(0, 300) });
        return;
      }
      const nestedData = data.data && typeof data.data === "object" ? data.data : void 0;
      const loginToken = typeof data.login_token === "string" && data.login_token || typeof nestedData?.login_token === "string" && nestedData.login_token || typeof data.token === "string" && data.token || "";
      if (!loginToken) {
        res.status(400).json({
          error: "LinkupAPI returnerade ingen aktiv sessionstoken. Kontrollera koden eller ange LINKUP_LOGIN_TOKEN i Secrets."
        });
        return;
      }
      linkupSessions.set(uid, {
        loginToken,
        accountEmail: challenge.email,
        country: challenge.country,
        connectedAt: (/* @__PURE__ */ new Date()).toISOString()
      });
      pendingChallenges.delete(uid);
      res.json({
        ok: true,
        status: "connected",
        accountEmail: challenge.email,
        country: challenge.country
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(502).json({ error: `Kunde inte kontakta linkupapi.com: ${msg.slice(0, 240)}` });
    }
  });
  app.post("/api/linkup/disconnect", requireAuth, (req, res) => {
    const uid = req.user.uid;
    disconnectedLinkupUsers.add(uid);
    linkupAutoDiscoverCache.delete(uid);
    linkupSessions.delete(uid);
    selectedLinkupAccounts.delete(uid);
    pendingConnectLinks.delete(uid);
    pendingChallenges.delete(uid);
    res.json({ ok: true });
  });
  app.post("/api/linkup/send", requireAuth, async (req, res) => {
    const uid = req.user.uid;
    const status = await ensureLinkupAccountResolved(uid, req);
    if (!status.apiKeyConfigured) {
      res.status(400).json({
        error: "LINKUP_API_KEY saknas p\xE5 servern. L\xE4gg till den i serverns milj\xF6variabler (AI Studio Secrets eller Vercel Environment Variables)."
      });
      return;
    }
    if (!status.accountId && !status.loginToken) {
      res.status(400).json({
        error: 'Inget LinkedIn-konto \xE4r kopplat. Klicka p\xE5 "Anslut LinkedIn-konto" under fliken Kopplingar.'
      });
      return;
    }
    const parsed = linkupSendSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || "Ogiltig LinkedIn-URL eller meddelandetext."
      });
      return;
    }
    const { linkedinUrl, channel, message } = parsed.data;
    const scheduleCheck = evaluateSendSchedule(getEffectiveSchedule(req.user.uid), channel);
    if (!scheduleCheck.allowed) {
      res.status(403).json({
        error: scheduleCheck.reason || "LinkedIn-aktivitet \xE4r inte till\xE5ten just nu enligt ditt schema."
      });
      return;
    }
    const useV2 = Boolean(status.accountId);
    const endpoint = useV2 ? channel === "linkedin_invite" ? `${LINKUP_BASE_URL}/v2/network` : `${LINKUP_BASE_URL}/v2/messages` : channel === "linkedin_invite" ? `${LINKUP_BASE_URL}/v1/network/connect` : `${LINKUP_BASE_URL}/v1/messages/send-message`;
    const payload = useV2 ? channel === "linkedin_invite" ? {
      account_id: status.accountId,
      action: "invite",
      params: {
        profile_url: linkedinUrl,
        message: message.slice(0, 300)
      }
    } : {
      account_id: status.accountId,
      action: "send",
      params: {
        profile_url: linkedinUrl,
        message_text: message
      }
    } : channel === "linkedin_invite" ? {
      login_token: status.loginToken,
      linkedin_url: linkedinUrl,
      message: message.slice(0, 300),
      country: status.country
    } : {
      login_token: status.loginToken,
      linkedin_url: linkedinUrl,
      message_text: message,
      country: status.country
    };
    try {
      const upstream = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": status.apiKey
        },
        body: JSON.stringify(payload)
      });
      const rawText = await upstream.text().catch(() => "");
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
  const linkupStatusSchema = z.object({
    linkedinUrl: z.string().min(1).max(300).refine(isSafeLinkedinUrl, {
      message: "Ogiltig LinkedIn-URL. Ange en l\xE4nk till linkedin.com."
    })
  });
  function extractUpstreamError(rawText, status) {
    if (rawText) {
      try {
        const parsed = JSON.parse(rawText);
        const errObj = parsed.error && typeof parsed.error === "object" ? parsed.error : null;
        const firstErr = Array.isArray(parsed.errors) ? parsed.errors[0] : void 0;
        const firstErrMsg = typeof firstErr === "string" ? firstErr : firstErr && typeof firstErr === "object" ? String(firstErr.message ?? "") : "";
        const candidate = typeof parsed.message === "string" && parsed.message || typeof parsed.detail === "string" && parsed.detail || typeof parsed.error === "string" && parsed.error || typeof errObj?.message === "string" && errObj.message || firstErrMsg || "";
        if (candidate.trim()) {
          return candidate.trim().slice(0, 300);
        }
      } catch {
        const plain = rawText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        if (plain) return plain.slice(0, 260);
      }
    }
    return `LinkupAPI returnerade status ${status}.`;
  }
  function parseConnectionStateFromResponse(raw) {
    if (!raw || typeof raw !== "object") return "unknown";
    const root = raw;
    const dataObj = root.data && typeof root.data === "object" ? root.data : root;
    const profileObj = dataObj.profile && typeof dataObj.profile === "object" ? dataObj.profile : root.profile && typeof root.profile === "object" ? root.profile : dataObj;
    const relObj = profileObj.relationship && typeof profileObj.relationship === "object" ? profileObj.relationship : dataObj.relationship && typeof dataObj.relationship === "object" ? dataObj.relationship : null;
    const candidates = [profileObj, dataObj, relObj, root].filter(Boolean);
    for (const obj of candidates) {
      if (obj.is_connected === true || obj.connected === true || obj.is_connection === true || obj.is_first_degree === true) {
        return "connected";
      }
      if (obj.pending_invitation === true || obj.invitation_pending === true || obj.has_pending_invitation === true) {
        return "pending_invite";
      }
    }
    for (const obj of candidates) {
      const statusStr = String(
        obj.connection_status ?? obj.invitation_status ?? obj.status ?? (typeof obj.relationship === "string" ? obj.relationship : "") ?? ""
      ).toLowerCase().trim();
      if (statusStr === "connected" || statusStr === "accepted" || statusStr === "first_degree" || statusStr === "distance_1" || statusStr === "1st" || statusStr === "1st_degree" || statusStr === "1st degree" || statusStr === "f") {
        return "connected";
      }
      if (statusStr === "pending" || statusStr === "pending_invite" || statusStr === "invited" || statusStr === "sent" || statusStr === "invitation_sent") {
        return "pending_invite";
      }
      if (statusStr === "not_connected" || statusStr === "none" || statusStr === "out_of_network" || statusStr === "second_degree" || statusStr === "third_degree" || statusStr === "distance_2" || statusStr === "distance_3" || statusStr === "2nd" || statusStr === "2nd degree" || statusStr === "3rd" || statusStr === "3rd+ degree" || statusStr === "s" || statusStr === "o") {
        return "not_connected";
      }
      const levelRaw = obj.connection_level ?? obj.connection_degree ?? obj.network_distance ?? obj.distance ?? obj.degree;
      if (levelRaw !== void 0 && levelRaw !== null && levelRaw !== "") {
        const levelStr = String(levelRaw).toLowerCase().trim();
        if (levelRaw === 1 || levelStr === "1" || levelStr === "distance_1" || levelStr.includes("1st") || levelStr.includes("first")) {
          return "connected";
        }
        if (levelRaw === 2 || levelRaw === 3 || levelStr === "2" || levelStr === "3" || levelStr === "distance_2" || levelStr === "distance_3" || levelStr.includes("2nd") || levelStr.includes("3rd") || levelStr.includes("second") || levelStr.includes("third") || levelStr.includes("out")) {
          return "not_connected";
        }
      }
      if (obj.is_connected === false || obj.connected === false || obj.is_connection === false) {
        return "not_connected";
      }
    }
    return "unknown";
  }
  app.post("/api/linkup/connection-status", requireAuth, async (req, res) => {
    const uid = req.user.uid;
    const status = await ensureLinkupAccountResolved(uid, req);
    if (!status.apiKeyConfigured) {
      res.status(400).json({
        error: "LINKUP_API_KEY saknas p\xE5 servern. L\xE4gg till den i serverns milj\xF6variabler (AI Studio Secrets eller Vercel Environment Variables)."
      });
      return;
    }
    if (!status.accountId && !status.loginToken) {
      res.status(400).json({
        error: "Inget LinkedIn-konto \xE4r kopplat. Anslut ditt konto under fliken Kopplingar."
      });
      return;
    }
    const parsed = linkupStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || "Ogiltig LinkedIn-URL."
      });
      return;
    }
    const { linkedinUrl } = parsed.data;
    const useV2 = Boolean(status.accountId);
    const endpoint = useV2 ? `${LINKUP_BASE_URL}/v2/profiles` : `${LINKUP_BASE_URL}/v1/network/invitation-status`;
    const payload = useV2 ? {
      account_id: status.accountId,
      action: "get",
      params: {
        profile_url: linkedinUrl
      }
    } : {
      login_token: status.loginToken,
      linkedin_url: linkedinUrl,
      country: status.country
    };
    try {
      const upstream = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": status.apiKey
        },
        body: JSON.stringify(payload)
      });
      const rawText = await upstream.text().catch(() => "");
      if (!upstream.ok) {
        const errMsg = extractUpstreamError(rawText, upstream.status);
        res.status(200).json({
          ok: false,
          connectionState: "unknown",
          message: `Kunde inte l\xE4sa kontaktstatus fr\xE5n linkupapi.com: ${errMsg}`
        });
        return;
      }
      let data = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = {};
      }
      const connectionState = parseConnectionStateFromResponse(data);
      res.json({
        ok: connectionState !== "unknown",
        connectionState,
        message: connectionState === "unknown" ? "LinkupAPI gav inget entydigt svar om kontaktstatus. Du kan v\xE4lja steg manuellt." : null
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(200).json({
        ok: false,
        connectionState: "unknown",
        message: `Kunde inte kontakta linkupapi.com: ${msg.slice(0, 220)}`
      });
    }
  });
  app.use((err, _req, res, _next) => {
    const msg = err instanceof Error ? err.message : "Internt serverfel.";
    console.error("Unhandled API error:", msg);
    if (!res.headersSent) {
      res.status(500).json({ error: `Serverfel: ${msg.slice(0, 240)}` });
    }
  });
  return app;
}
var apiApp = createApiApp();
var server_default = apiApp;
async function startStandaloneServer() {
  const app = apiApp;
  if (process.env.NODE_ENV === "production") {
    const distPath = path.join(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  }
  const port = Number(process.env.PORT || 3e3);
  app.listen(port, "0.0.0.0", () => {
    console.log(`Mindwile Outreach server running on http://0.0.0.0:${port}`);
  });
}
if (!process.env.VERCEL) {
  startStandaloneServer().catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
}
export {
  createApiApp,
  server_default as default
};
