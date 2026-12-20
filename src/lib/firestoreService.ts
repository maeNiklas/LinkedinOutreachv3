import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  DEFAULT_SENDER_EMAIL,
  getSequenceSteps,
  LIMITS,
  normalizeLinkedinUrl,
  sanitizeSequenceSteps,
  type ContactRecord,
  type ContactStatus,
  type LinkedinConnectionState,
  type MessageRecord,
  type MessageStatus,
  type OutreachChannel,
  type SequenceDmStepStatus,
  type SequenceEmailStepStatus,
  type SequenceInviteStepStatus,
  type SequenceRecord,
  type SequenceRunRecord,
  type SequenceRunStage,
  type SequenceStep,
  type TemplateRecord,
  type TemplateTone,
} from '../shared/constants';
import {
  DEFAULT_SEND_SCHEDULE,
  sanitizeSchedule,
  type SendSchedule,
} from '../shared/schedule';

function toDateOrNull(value: unknown): Date | null {
  if (value instanceof Timestamp) return value.toDate();
  if (value instanceof Date) return value;
  return null;
}

function generateSafeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/[^a-zA-Z0-9-]/g, '')
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rand}`.slice(0, LIMITS.ID_MAX);
}

export async function ensureUserProfile(
  uid: string,
  displayName: string
): Promise<{ senderEmail: string; displayName: string; sendSchedule: SendSchedule }> {
  const path = `users/${uid}`;
  try {
    const ref = doc(db, 'users', uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      return {
        senderEmail:
          typeof data.senderEmail === 'string' && data.senderEmail
            ? data.senderEmail
            : DEFAULT_SENDER_EMAIL,
        displayName:
          typeof data.displayName === 'string' && data.displayName
            ? data.displayName
            : displayName || 'Niklas',
        sendSchedule: sanitizeSchedule(data.sendSchedule),
      };
    }
    const cleanName = (displayName || 'Niklas').trim().slice(0, LIMITS.NAME_MAX);
    const defaultSchedule: SendSchedule = { ...DEFAULT_SEND_SCHEDULE };
    await setDoc(ref, {
      uid,
      displayName: cleanName,
      senderEmail: DEFAULT_SENDER_EMAIL,
      sendSchedule: defaultSchedule,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return {
      senderEmail: DEFAULT_SENDER_EMAIL,
      displayName: cleanName,
      sendSchedule: defaultSchedule,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateUserSchedule(uid: string, schedule: SendSchedule): Promise<SendSchedule> {
  const path = `users/${uid}`;
  const clean = sanitizeSchedule(schedule);
  try {
    await updateDoc(doc(db, 'users', uid), {
      sendSchedule: clean,
      updatedAt: serverTimestamp(),
    });
    return clean;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function listContacts(uid: string): Promise<ContactRecord[]> {
  const path = 'contacts';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          name: String(data.name || ''),
          email: String(data.email || ''),
          linkedinUrl: String(data.linkedinUrl || ''),
          company: String(data.company || ''),
          role: String(data.role || ''),
          notes: String(data.notes || ''),
          status: (data.status as ContactStatus) || 'new',
          lastContactedAt: toDateOrNull(data.lastContactedAt),
          createdAt: toDateOrNull(data.createdAt),
          updatedAt: toDateOrNull(data.updatedAt),
        };
      })
      .sort((a, b) => (b.createdAt?.getTime() || 0) - (a.createdAt?.getTime() || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createContact(
  uid: string,
  input: {
    name: string;
    email: string;
    linkedinUrl: string;
    company?: string;
    role?: string;
    notes?: string;
  }
): Promise<ContactRecord> {
  const id = generateSafeId('c');
  const path = `contacts/${id}`;
  const payload = {
    ownerId: uid,
    name: input.name.trim().slice(0, LIMITS.NAME_MAX),
    email: input.email.trim().toLowerCase().slice(0, LIMITS.EMAIL_MAX),
    linkedinUrl: normalizeLinkedinUrl(input.linkedinUrl).slice(0, LIMITS.LINKEDIN_URL_MAX),
    company: (input.company || '').trim().slice(0, LIMITS.COMPANY_MAX),
    role: (input.role || '').trim().slice(0, LIMITS.ROLE_MAX),
    notes: (input.notes || '').trim().slice(0, LIMITS.NOTES_MAX),
    status: 'new' as ContactStatus,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'contacts', id), payload);
    const now = new Date();
    return {
      id,
      ownerId: uid,
      name: payload.name,
      email: payload.email,
      linkedinUrl: payload.linkedinUrl,
      company: payload.company,
      role: payload.role,
      notes: payload.notes,
      status: 'new',
      lastContactedAt: null,
      createdAt: now,
      updatedAt: now,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateContactDetails(
  id: string,
  input: {
    name: string;
    email: string;
    linkedinUrl: string;
    company: string;
    role: string;
    notes: string;
  }
): Promise<void> {
  const path = `contacts/${id}`;
  try {
    await updateDoc(doc(db, 'contacts', id), {
      name: input.name.trim().slice(0, LIMITS.NAME_MAX),
      email: input.email.trim().toLowerCase().slice(0, LIMITS.EMAIL_MAX),
      linkedinUrl: normalizeLinkedinUrl(input.linkedinUrl).slice(0, LIMITS.LINKEDIN_URL_MAX),
      company: input.company.trim().slice(0, LIMITS.COMPANY_MAX),
      role: input.role.trim().slice(0, LIMITS.ROLE_MAX),
      notes: input.notes.trim().slice(0, LIMITS.NOTES_MAX),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateContactStatus(
  id: string,
  status: ContactStatus,
  markContacted: boolean
): Promise<void> {
  const path = `contacts/${id}`;
  try {
    await updateDoc(doc(db, 'contacts', id), {
      status,
      ...(markContacted ? { lastContactedAt: serverTimestamp() } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteContact(id: string): Promise<void> {
  const path = `contacts/${id}`;
  try {
    await deleteDoc(doc(db, 'contacts', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function listTemplates(uid: string): Promise<TemplateRecord[]> {
  const path = 'templates';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          name: String(data.name || ''),
          channel: (data.channel as OutreachChannel) || 'email',
          subject: String(data.subject || ''),
          body: String(data.body || ''),
          tone: (data.tone as TemplateTone) || 'professionell',
          aiInstructions: String(data.aiInstructions || ''),
          createdAt: toDateOrNull(data.createdAt),
          updatedAt: toDateOrNull(data.updatedAt),
        };
      })
      .sort((a, b) => (b.createdAt?.getTime() || 0) - (a.createdAt?.getTime() || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createTemplate(
  uid: string,
  input: {
    name: string;
    channel: OutreachChannel;
    subject: string;
    body: string;
    tone: TemplateTone;
    aiInstructions: string;
  }
): Promise<TemplateRecord> {
  const id = generateSafeId('t');
  const path = `templates/${id}`;
  const payload = {
    ownerId: uid,
    name: input.name.trim().slice(0, LIMITS.NAME_MAX),
    channel: input.channel,
    subject: input.subject.trim().slice(0, LIMITS.TEMPLATE_SUBJECT_MAX),
    body: input.body.trim().slice(0, LIMITS.TEMPLATE_BODY_MAX),
    tone: input.tone,
    aiInstructions: input.aiInstructions.trim().slice(0, LIMITS.AI_INSTRUCTIONS_MAX),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'templates', id), payload);
    const now = new Date();
    return {
      id,
      ...payload,
      createdAt: now,
      updatedAt: now,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateTemplate(
  id: string,
  input: {
    name: string;
    channel: OutreachChannel;
    subject: string;
    body: string;
    tone: TemplateTone;
    aiInstructions: string;
  }
): Promise<void> {
  const path = `templates/${id}`;
  try {
    await updateDoc(doc(db, 'templates', id), {
      name: input.name.trim().slice(0, LIMITS.NAME_MAX),
      channel: input.channel,
      subject: input.subject.trim().slice(0, LIMITS.TEMPLATE_SUBJECT_MAX),
      body: input.body.trim().slice(0, LIMITS.TEMPLATE_BODY_MAX),
      tone: input.tone,
      aiInstructions: input.aiInstructions.trim().slice(0, LIMITS.AI_INSTRUCTIONS_MAX),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteTemplate(id: string): Promise<void> {
  const path = `templates/${id}`;
  try {
    await deleteDoc(doc(db, 'templates', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function listMessages(uid: string): Promise<MessageRecord[]> {
  const path = 'messages';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          contactId: String(data.contactId || ''),
          contactName: String(data.contactName || ''),
          contactEmail: String(data.contactEmail || ''),
          contactLinkedinUrl: String(data.contactLinkedinUrl || ''),
          templateId: String(data.templateId || ''),
          channel: (data.channel as OutreachChannel) || 'email',
          subject: String(data.subject || ''),
          body: String(data.body || ''),
          status: (data.status as MessageStatus) || 'draft',
          errorMessage: String(data.errorMessage || ''),
          sentAt: toDateOrNull(data.sentAt),
          createdAt: toDateOrNull(data.createdAt),
          updatedAt: toDateOrNull(data.updatedAt),
        };
      })
      .sort((a, b) => (b.createdAt?.getTime() || 0) - (a.createdAt?.getTime() || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createOutreachMessage(
  uid: string,
  input: {
    contactId: string;
    contactName: string;
    contactEmail: string;
    contactLinkedinUrl: string;
    templateId: string;
    channel: OutreachChannel;
    subject: string;
    body: string;
    status: MessageStatus;
    errorMessage?: string;
  }
): Promise<MessageRecord> {
  const id = generateSafeId('m');
  const path = `messages/${id}`;
  const payload = {
    ownerId: uid,
    contactId: input.contactId.slice(0, LIMITS.ID_MAX),
    contactName: input.contactName.slice(0, LIMITS.NAME_MAX),
    contactEmail: input.contactEmail.slice(0, LIMITS.EMAIL_MAX),
    contactLinkedinUrl: input.contactLinkedinUrl.slice(0, LIMITS.LINKEDIN_URL_MAX),
    templateId: input.templateId.slice(0, LIMITS.ID_MAX),
    channel: input.channel,
    subject: input.subject.slice(0, LIMITS.MESSAGE_SUBJECT_MAX),
    body: input.body.slice(0, LIMITS.MESSAGE_BODY_MAX),
    status: input.status,
    errorMessage: (input.errorMessage || '').slice(0, LIMITS.ERROR_MESSAGE_MAX),
    ...(input.status === 'sent' ? { sentAt: serverTimestamp() } : {}),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'messages', id), payload);
    const now = new Date();
    return {
      id,
      ownerId: uid,
      contactId: payload.contactId,
      contactName: payload.contactName,
      contactEmail: payload.contactEmail,
      contactLinkedinUrl: payload.contactLinkedinUrl,
      templateId: payload.templateId,
      channel: payload.channel,
      subject: payload.subject,
      body: payload.body,
      status: payload.status,
      errorMessage: payload.errorMessage,
      sentAt: input.status === 'sent' ? now : null,
      createdAt: now,
      updatedAt: now,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateMessageContent(
  id: string,
  subject: string,
  body: string
): Promise<void> {
  const path = `messages/${id}`;
  try {
    await updateDoc(doc(db, 'messages', id), {
      subject: subject.slice(0, LIMITS.MESSAGE_SUBJECT_MAX),
      body: body.slice(0, LIMITS.MESSAGE_BODY_MAX),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateMessageStatus(
  id: string,
  status: MessageStatus,
  errorMessage = ''
): Promise<void> {
  const path = `messages/${id}`;
  try {
    await updateDoc(doc(db, 'messages', id), {
      status,
      errorMessage: errorMessage.slice(0, LIMITS.ERROR_MESSAGE_MAX),
      ...(status === 'sent' ? { sentAt: serverTimestamp() } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteOutreachMessage(id: string): Promise<void> {
  const path = `messages/${id}`;
  try {
    await deleteDoc(doc(db, 'messages', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// Sequences CRUD
export interface SequenceWriteInput {
  name: string;
  steps: SequenceStep[];
  useAiPersonalization: boolean;
  autoFollowUpOnAccept: boolean;
}

function serializeSequenceSteps(steps: SequenceStep[]): {
  cleanSteps: SequenceStep[];
  stepsJson: string;
} {
  const cleanSteps = sanitizeSequenceSteps(steps);
  let trimmed = [...cleanSteps];
  let json = JSON.stringify(trimmed);
  while (json.length > 12000 && trimmed.length > 0) {
    trimmed = trimmed.slice(0, -1);
    json = JSON.stringify(trimmed);
  }
  return { cleanSteps: trimmed, stepsJson: json };
}

function deriveLegacySequenceFields(steps: SequenceStep[]) {
  const firstEmail = steps.find((s) => s.type === 'email');
  const firstBranch = steps.find((s) => s.type === 'linkedin_branch');
  const firstInvite = steps.find((s) => s.type === 'linkedin_invite');
  const firstDm = steps.find((s) => s.type === 'linkedin_message');
  const followUpDm =
    steps.find((s) => s.type === 'linkedin_message' && s.onlyIfInvited) || firstDm;
  return {
    sendEmailStep: Boolean(firstEmail),
    emailTemplateId: (firstEmail?.templateId || '').slice(0, LIMITS.ID_MAX),
    connectedDmTemplateId: (firstBranch?.templateId || firstDm?.templateId || '').slice(
      0,
      LIMITS.ID_MAX
    ),
    inviteTemplateId: (firstBranch?.inviteTemplateId || firstInvite?.templateId || '').slice(
      0,
      LIMITS.ID_MAX
    ),
    followUpDmTemplateId: (followUpDm?.templateId || firstBranch?.templateId || '').slice(
      0,
      LIMITS.ID_MAX
    ),
  };
}

function clampStepIndex(value: number | undefined): number {
  const raw = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : 0;
  return Math.max(0, Math.min(20, raw));
}

function clampTotalSteps(value: number | undefined): number {
  const raw = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : 1;
  return Math.max(1, Math.min(20, raw));
}

export async function listSequences(uid: string): Promise<SequenceRecord[]> {
  const path = 'sequences';
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(100));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        const base = {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          name: String(data.name || ''),
          sendEmailStep: Boolean(data.sendEmailStep),
          emailTemplateId: String(data.emailTemplateId || ''),
          connectedDmTemplateId: String(data.connectedDmTemplateId || ''),
          inviteTemplateId: String(data.inviteTemplateId || ''),
          followUpDmTemplateId: String(data.followUpDmTemplateId || ''),
          useAiPersonalization: Boolean(data.useAiPersonalization),
          autoFollowUpOnAccept: Boolean(data.autoFollowUpOnAccept),
          stepsJson: typeof data.stepsJson === 'string' ? data.stepsJson : undefined,
          createdAt: toDateOrNull(data.createdAt),
          updatedAt: toDateOrNull(data.updatedAt),
        };
        return {
          ...base,
          steps: getSequenceSteps(base),
        };
      })
      .sort((a, b) => (b.createdAt?.getTime() || 0) - (a.createdAt?.getTime() || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createSequence(
  uid: string,
  input: SequenceWriteInput
): Promise<SequenceRecord> {
  const id = generateSafeId('seq');
  const path = `sequences/${id}`;
  const { cleanSteps, stepsJson } = serializeSequenceSteps(input.steps);
  const legacy = deriveLegacySequenceFields(cleanSteps);
  const payload = {
    ownerId: uid,
    name: input.name.trim().slice(0, LIMITS.NAME_MAX),
    ...legacy,
    useAiPersonalization: Boolean(input.useAiPersonalization),
    autoFollowUpOnAccept: Boolean(input.autoFollowUpOnAccept),
    stepsJson,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'sequences', id), payload);
    const now = new Date();
    return {
      id,
      ...payload,
      steps: cleanSteps,
      createdAt: now,
      updatedAt: now,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateSequence(id: string, input: SequenceWriteInput): Promise<SequenceRecord> {
  const path = `sequences/${id}`;
  const { cleanSteps, stepsJson } = serializeSequenceSteps(input.steps);
  const legacy = deriveLegacySequenceFields(cleanSteps);
  const updatePayload = {
    name: input.name.trim().slice(0, LIMITS.NAME_MAX),
    ...legacy,
    useAiPersonalization: Boolean(input.useAiPersonalization),
    autoFollowUpOnAccept: Boolean(input.autoFollowUpOnAccept),
    stepsJson,
    updatedAt: serverTimestamp(),
  };
  try {
    await updateDoc(doc(db, 'sequences', id), updatePayload);
    return {
      id,
      ownerId: '',
      name: updatePayload.name,
      ...legacy,
      useAiPersonalization: updatePayload.useAiPersonalization,
      autoFollowUpOnAccept: updatePayload.autoFollowUpOnAccept,
      stepsJson,
      steps: cleanSteps,
      updatedAt: new Date(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteSequence(id: string): Promise<void> {
  const path = `sequences/${id}`;
  try {
    await deleteDoc(doc(db, 'sequences', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// Sequence Runs CRUD
export async function listSequenceRuns(uid: string): Promise<SequenceRunRecord[]> {
  const path = 'sequenceRuns';
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(100));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          sequenceId: String(data.sequenceId || ''),
          sequenceName: String(data.sequenceName || ''),
          contactId: String(data.contactId || ''),
          contactName: String(data.contactName || ''),
          contactEmail: String(data.contactEmail || ''),
          contactLinkedinUrl: String(data.contactLinkedinUrl || ''),
          stage: (data.stage as SequenceRunStage) || 'pending',
          connectionState: (data.connectionState as LinkedinConnectionState) || 'unknown',
          emailStatus: (data.emailStatus as SequenceEmailStepStatus) || 'pending',
          inviteStatus: (data.inviteStatus as SequenceInviteStepStatus) || 'pending',
          dmStatus: (data.dmStatus as SequenceDmStepStatus) || 'pending',
          currentStepIndex: clampStepIndex(data.currentStepIndex as number | undefined),
          totalSteps: clampTotalSteps(data.totalSteps as number | undefined),
          nextActionAt: toDateOrNull(data.nextActionAt),
          acceptedAt: toDateOrNull(data.acceptedAt),
          stepLogJson: typeof data.stepLogJson === 'string' ? data.stepLogJson : '[]',
          lastError: String(data.lastError || ''),
          createdAt: toDateOrNull(data.createdAt),
          updatedAt: toDateOrNull(data.updatedAt),
        };
      })
      .sort(
        (a, b) =>
          (b.updatedAt?.getTime() || b.createdAt?.getTime() || 0) -
          (a.updatedAt?.getTime() || a.createdAt?.getTime() || 0)
      );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createSequenceRun(
  uid: string,
  input: {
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
    currentStepIndex?: number;
    totalSteps?: number;
    nextActionAt?: Date | null;
    acceptedAt?: Date | null;
    stepLogJson?: string;
    lastError?: string;
  }
): Promise<SequenceRunRecord> {
  const id = generateSafeId('run');
  const path = `sequenceRuns/${id}`;
  const currentStepIndex = clampStepIndex(input.currentStepIndex);
  const totalSteps = clampTotalSteps(input.totalSteps);
  const nextActionAt = input.nextActionAt || null;
  const acceptedAt = input.acceptedAt || null;
  const stepLogJson = (input.stepLogJson || '[]').slice(0, 8000);
  const payload = {
    ownerId: uid,
    sequenceId: input.sequenceId.slice(0, LIMITS.ID_MAX),
    sequenceName: input.sequenceName.slice(0, LIMITS.NAME_MAX),
    contactId: input.contactId.slice(0, LIMITS.ID_MAX),
    contactName: input.contactName.slice(0, LIMITS.NAME_MAX),
    contactEmail: input.contactEmail.slice(0, LIMITS.EMAIL_MAX),
    contactLinkedinUrl: input.contactLinkedinUrl.slice(0, LIMITS.LINKEDIN_URL_MAX),
    stage: input.stage,
    connectionState: input.connectionState,
    emailStatus: input.emailStatus,
    inviteStatus: input.inviteStatus,
    dmStatus: input.dmStatus,
    currentStepIndex,
    totalSteps,
    nextActionAt: nextActionAt ? Timestamp.fromDate(nextActionAt) : null,
    acceptedAt: acceptedAt ? Timestamp.fromDate(acceptedAt) : null,
    stepLogJson,
    lastError: (input.lastError || '').slice(0, LIMITS.ERROR_MESSAGE_MAX),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'sequenceRuns', id), payload);
    const now = new Date();
    return {
      id,
      ownerId: uid,
      sequenceId: payload.sequenceId,
      sequenceName: payload.sequenceName,
      contactId: payload.contactId,
      contactName: payload.contactName,
      contactEmail: payload.contactEmail,
      contactLinkedinUrl: payload.contactLinkedinUrl,
      stage: payload.stage,
      connectionState: payload.connectionState,
      emailStatus: payload.emailStatus,
      inviteStatus: payload.inviteStatus,
      dmStatus: payload.dmStatus,
      currentStepIndex,
      totalSteps,
      nextActionAt,
      acceptedAt,
      stepLogJson,
      lastError: payload.lastError,
      createdAt: now,
      updatedAt: now,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export interface SequenceRunPatch {
  stage: SequenceRunStage;
  connectionState: LinkedinConnectionState;
  emailStatus: SequenceEmailStepStatus;
  inviteStatus: SequenceInviteStepStatus;
  dmStatus: SequenceDmStepStatus;
  currentStepIndex: number;
  totalSteps: number;
  nextActionAt: Date | null;
  acceptedAt: Date | null;
  stepLogJson: string;
  lastError: string;
}

export async function updateSequenceRun(id: string, patch: SequenceRunPatch): Promise<void> {
  const path = `sequenceRuns/${id}`;
  try {
    await updateDoc(doc(db, 'sequenceRuns', id), {
      stage: patch.stage,
      connectionState: patch.connectionState,
      emailStatus: patch.emailStatus,
      inviteStatus: patch.inviteStatus,
      dmStatus: patch.dmStatus,
      currentStepIndex: clampStepIndex(patch.currentStepIndex),
      totalSteps: clampTotalSteps(patch.totalSteps),
      nextActionAt: patch.nextActionAt ? Timestamp.fromDate(patch.nextActionAt) : null,
      acceptedAt: patch.acceptedAt ? Timestamp.fromDate(patch.acceptedAt) : null,
      stepLogJson: (patch.stepLogJson || '[]').slice(0, 8000),
      lastError: patch.lastError.slice(0, LIMITS.ERROR_MESSAGE_MAX),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteSequenceRun(id: string): Promise<void> {
  const path = `sequenceRuns/${id}`;
  try {
    await deleteDoc(doc(db, 'sequenceRuns', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
