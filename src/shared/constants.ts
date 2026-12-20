// Shared validation constants synchronized verbatim with firebase-blueprint.json and firestore.rules

export const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

export const LIMITS = {
  ID_MAX: 128,
  NAME_MAX: 120,
  EMAIL_MAX: 200,
  LINKEDIN_URL_MAX: 300,
  COMPANY_MAX: 120,
  ROLE_MAX: 120,
  NOTES_MAX: 1000,
  TEMPLATE_SUBJECT_MAX: 200,
  TEMPLATE_BODY_MAX: 5000,
  AI_INSTRUCTIONS_MAX: 1000,
  MESSAGE_SUBJECT_MAX: 250,
  MESSAGE_BODY_MAX: 8000,
  ERROR_MESSAGE_MAX: 500,
  LINKEDIN_INVITE_SOFT_MAX: 295,
} as const;

export const CONTACT_STATUSES = ['new', 'drafted', 'sent', 'replied', 'failed'] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];

export const OUTREACH_CHANNELS = ['email', 'linkedin_message', 'linkedin_invite'] as const;
export type OutreachChannel = (typeof OUTREACH_CHANNELS)[number];

export const TEMPLATE_TONES = ['professionell', 'personlig', 'direkt', 'vanlig'] as const;
export type TemplateTone = (typeof TEMPLATE_TONES)[number];

export const MESSAGE_STATUSES = ['draft', 'sent', 'failed'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export const STATUS_LABELS_SV: Record<ContactStatus, string> = {
  new: 'Ej kontaktad',
  drafted: 'Utkast klart',
  sent: 'Skickat',
  replied: 'Svarat',
  failed: 'Misslyckades',
};

export const CHANNEL_LABELS_SV: Record<OutreachChannel, string> = {
  email: 'E-post',
  linkedin_message: 'LinkedIn-meddelande',
  linkedin_invite: 'LinkedIn-kontaktförfrågan',
};

export const TONE_LABELS_SV: Record<TemplateTone, string> = {
  professionell: 'Professionell',
  personlig: 'Personlig',
  direkt: 'Direkt & kortfattad',
  vanlig: 'Vänlig & avslappnad',
};

export const MESSAGE_STATUS_LABELS_SV: Record<MessageStatus, string> = {
  draft: 'Utkast',
  sent: 'Skickat',
  failed: 'Misslyckades',
};

export const DEFAULT_SENDER_EMAIL = 'niklas@mindwile.se';

export function isValidEmailFormat(value: string): boolean {
  if (!value) return true;
  if (value.length > LIMITS.EMAIL_MAX) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export function isValidLinkedinUrl(value: string): boolean {
  if (!value) return true;
  if (value.length > LIMITS.LINKEDIN_URL_MAX) return false;
  try {
    const parsed = new URL(value.startsWith('http') ? value : `https://${value}`);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'linkedin.com' || host === 'www.linkedin.com' || host.endsWith('.linkedin.com');
  } catch {
    return false;
  }
}

export function normalizeLinkedinUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  return `https://${trimmed.replace(/^\/+/, '')}`;
}

export function interpolateTemplate(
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

export interface ContactRecord {
  id: string;
  ownerId: string;
  name: string;
  email: string;
  linkedinUrl: string;
  company: string;
  role: string;
  notes: string;
  status: ContactStatus;
  lastContactedAt?: Date | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}

export interface TemplateRecord {
  id: string;
  ownerId: string;
  name: string;
  channel: OutreachChannel;
  subject: string;
  body: string;
  tone: TemplateTone;
  aiInstructions: string;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}

export interface MessageRecord {
  id: string;
  ownerId: string;
  contactId: string;
  contactName: string;
  contactEmail: string;
  contactLinkedinUrl: string;
  templateId: string;
  channel: OutreachChannel;
  subject: string;
  body: string;
  status: MessageStatus;
  errorMessage: string;
  sentAt?: Date | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}

export interface LinkupAccountSummary {
  id: string;
  platform: string;
  name: string;
  email: string | null;
  status: string;
}

export interface IntegrationStatus {
  geminiConfigured: boolean;
  smtp: {
    configured: boolean;
    host: string | null;
    port: number;
    user: string | null;
    passConfigured: boolean;
    hostLooksInvalid: boolean;
    fromEmail: string;
    fromName: string;
    missingVars: string[];
  };
  linkup: {
    apiKeyConfigured: boolean;
    connected: boolean;
    source: 'v2_account' | 'session' | 'env' | 'none';
    accountId: string | null;
    accountEmail: string | null;
    country: string;
    missingVars: string[];
  };
}

export const SEQUENCE_RUN_STAGES = [
  'pending',
  'email_sent',
  'awaiting_accept',
  'waiting_delay',
  'completed',
  'paused_schedule',
  'failed',
] as const;
export type SequenceRunStage = (typeof SEQUENCE_RUN_STAGES)[number];

export type SequenceStepType =
  | 'email'
  | 'linkedin_branch'
  | 'linkedin_message'
  | 'linkedin_invite';

export type DelayUnit = 'minutes' | 'hours' | 'days';

export interface SequenceStep {
  id: string;
  type: SequenceStepType;
  templateId: string;
  inviteTemplateId?: string;
  delayAmount: number;
  delayUnit: DelayUnit;
  onlyIfInvited?: boolean;
  label?: string;
}

export interface SequenceStepLogEntry {
  stepIndex: number;
  type: SequenceStepType;
  status: 'sent' | 'skipped' | 'awaiting_accept' | 'failed';
  detail: string;
  at: string;
}

export const SEQUENCE_STEP_TYPE_LABELS_SV: Record<SequenceStepType, string> = {
  email: 'Skicka e-post',
  linkedin_branch: 'LinkedIn-kontroll (DM / förfrågan)',
  linkedin_message: 'Skicka LinkedIn-meddelande',
  linkedin_invite: 'Skicka kontaktförfrågan',
};

export const DELAY_UNIT_LABELS_SV: Record<DelayUnit, string> = {
  minutes: 'minuter',
  hours: 'timmar',
  days: 'dagar',
};

export const MAX_SEQUENCE_STEPS = 15;

export function delayToMs(amount: number, unit: DelayUnit): number {
  const safe = Math.max(0, Math.min(999, Math.floor(Number.isFinite(amount) ? amount : 0)));
  if (unit === 'days') return safe * 24 * 60 * 60 * 1000;
  if (unit === 'hours') return safe * 60 * 60 * 1000;
  return safe * 60 * 1000;
}

export function formatDelaySv(amount: number, unit: DelayUnit): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(amount) ? amount : 0));
  if (safe === 0) return 'Direkt';
  if (unit === 'days') return `${safe} ${safe === 1 ? 'dag' : 'dagar'}`;
  if (unit === 'hours') return `${safe} ${safe === 1 ? 'timme' : 'timmar'}`;
  return `${safe} ${safe === 1 ? 'minut' : 'minuter'}`;
}

export function buildLegacyStepsFromSequence(seq: {
  sendEmailStep: boolean;
  emailTemplateId: string;
  connectedDmTemplateId: string;
  inviteTemplateId: string;
  followUpDmTemplateId: string;
}): SequenceStep[] {
  const steps: SequenceStep[] = [];
  if (seq.sendEmailStep) {
    steps.push({
      id: 'st_email',
      type: 'email',
      templateId: seq.emailTemplateId || '',
      delayAmount: 0,
      delayUnit: 'minutes',
    });
  }
  steps.push({
    id: 'st_li_branch',
    type: 'linkedin_branch',
    templateId: seq.connectedDmTemplateId || '',
    inviteTemplateId: seq.inviteTemplateId || '',
    delayAmount: seq.sendEmailStep ? 2 : 0,
    delayUnit: 'hours',
  });
  if (seq.followUpDmTemplateId) {
    steps.push({
      id: 'st_li_followup',
      type: 'linkedin_message',
      templateId: seq.followUpDmTemplateId,
      delayAmount: 1,
      delayUnit: 'days',
      onlyIfInvited: true,
    });
  }
  return steps;
}

export function sanitizeSequenceSteps(raw: unknown): SequenceStep[] {
  if (!Array.isArray(raw)) return [];
  const validTypes: SequenceStepType[] = [
    'email',
    'linkedin_branch',
    'linkedin_message',
    'linkedin_invite',
  ];
  const validUnits: DelayUnit[] = ['minutes', 'hours', 'days'];
  const out: SequenceStep[] = [];
  for (let i = 0; i < Math.min(raw.length, MAX_SEQUENCE_STEPS); i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const type = validTypes.includes(obj.type as SequenceStepType)
      ? (obj.type as SequenceStepType)
      : 'email';
    const unit = validUnits.includes(obj.delayUnit as DelayUnit)
      ? (obj.delayUnit as DelayUnit)
      : 'days';
    const amountRaw = typeof obj.delayAmount === 'number' ? obj.delayAmount : Number(obj.delayAmount || 0);
    const delayAmount = Math.max(0, Math.min(999, Math.floor(Number.isFinite(amountRaw) ? amountRaw : 0)));
    out.push({
      id: typeof obj.id === 'string' && obj.id ? obj.id.slice(0, 64) : `st_${i + 1}`,
      type,
      templateId: typeof obj.templateId === 'string' ? obj.templateId.slice(0, LIMITS.ID_MAX) : '',
      inviteTemplateId:
        typeof obj.inviteTemplateId === 'string' ? obj.inviteTemplateId.slice(0, LIMITS.ID_MAX) : '',
      delayAmount,
      delayUnit: unit,
      onlyIfInvited: Boolean(obj.onlyIfInvited),
      label: typeof obj.label === 'string' ? obj.label.slice(0, 80) : '',
    });
  }
  return out;
}

export function getSequenceSteps(seq: {
  steps?: SequenceStep[];
  stepsJson?: string;
  sendEmailStep: boolean;
  emailTemplateId: string;
  connectedDmTemplateId: string;
  inviteTemplateId: string;
  followUpDmTemplateId: string;
}): SequenceStep[] {
  if (Array.isArray(seq.steps) && seq.steps.length > 0) {
    return seq.steps;
  }
  if (seq.stepsJson) {
    try {
      const parsed = JSON.parse(seq.stepsJson) as unknown;
      const clean = sanitizeSequenceSteps(parsed);
      if (clean.length > 0) return clean;
    } catch {
      // Fall back to legacy fields
    }
  }
  return buildLegacyStepsFromSequence(seq);
}

export function parseStepLog(json?: string): SequenceStepLogEntry[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as SequenceStepLogEntry[]) : [];
  } catch {
    return [];
  }
}

export type LinkedinConnectionState = 'unknown' | 'connected' | 'not_connected' | 'pending_invite';
export type SequenceEmailStepStatus = 'skipped' | 'pending' | 'sent' | 'failed';
export type SequenceInviteStepStatus = 'skipped' | 'pending' | 'sent' | 'accepted' | 'failed';
export type SequenceDmStepStatus = 'skipped' | 'pending' | 'sent' | 'failed';

export const SEQUENCE_STAGE_LABELS_SV: Record<SequenceRunStage, string> = {
  pending: 'Väntar på start',
  email_sent: 'E-post skickat',
  awaiting_accept: 'Väntar på accept',
  waiting_delay: 'Väntar (tidsfördröjning)',
  completed: 'Klar',
  paused_schedule: 'Pausad (utanför schema)',
  failed: 'Misslyckades',
};

export const CONNECTION_STATE_LABELS_SV: Record<LinkedinConnectionState, string> = {
  unknown: 'Okänd status',
  connected: 'Connectad',
  not_connected: 'Ej connectad',
  pending_invite: 'Förfrågan skickad',
};

export interface SequenceRecord {
  id: string;
  ownerId: string;
  name: string;
  sendEmailStep: boolean;
  emailTemplateId: string;
  connectedDmTemplateId: string;
  inviteTemplateId: string;
  followUpDmTemplateId: string;
  useAiPersonalization: boolean;
  autoFollowUpOnAccept: boolean;
  stepsJson?: string;
  steps: SequenceStep[];
  createdAt?: Date | null;
  updatedAt?: Date | null;
}

export interface SequenceRunRecord {
  id: string;
  ownerId: string;
  sequenceId: string;
  sequenceName: string;
  contactId: string;
  contactName: string;
  contactEmail: string;
  contactLinkedinUrl: string;
  stage: SequenceRunStage;
  connectionState: LinkedinConnectionState;
  emailStatus: SequenceEmailStepStatus;
  inviteStatus: SequenceInviteStepStatus;
  dmStatus: SequenceDmStepStatus;
  currentStepIndex: number;
  totalSteps: number;
  nextActionAt?: Date | null;
  acceptedAt?: Date | null;
  stepLogJson?: string;
  lastError: string;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}
