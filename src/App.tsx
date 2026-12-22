import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import {
  Clock,
  FileText,
  GitBranch,
  History,
  Link2,
  LogOut,
  Menu,
  RefreshCw,
  Send,
  Users,
  X,
} from 'lucide-react';
import { auth } from './lib/firebase';
import {
  checkLinkupConnectionStatus,
  fetchIntegrationStatus,
  generateOutreachMessage,
  sendEmailMessage,
  sendLinkupMessage,
  syncSendSchedule,
} from './lib/api';
import {
  clearGmailTokenInMemory,
  connectGmailAccount,
  disconnectGmailAccount,
  expireGmailToken,
  getGmailConnectionState,
  getGmailSessionKey,
  sendEmailViaGmail,
  type GmailConnectionState,
} from './lib/gmail';
import {
  createContact,
  createOutreachMessage,
  createSequence,
  createSequenceRun,
  createTemplate,
  deleteContact,
  deleteOutreachMessage,
  deleteSequence,
  deleteSequenceRun,
  deleteTemplate,
  ensureUserProfile,
  listContacts,
  listMessages,
  listSequenceRuns,
  listSequences,
  listTemplates,
  updateContactDetails,
  updateContactStatus,
  updateMessageStatus,
  updateSequence,
  updateSequenceRun,
  updateTemplate,
  updateUserSchedule,
  type SequenceRunPatch,
  type SequenceWriteInput,
} from './lib/firestoreService';
import {
  DEFAULT_SENDER_EMAIL,
  delayToMs,
  formatDelaySv,
  getSequenceSteps,
  interpolateTemplate,
  normalizeLinkedinUrl,
  parseStepLog,
  type ContactRecord,
  type IntegrationStatus,
  type MessageRecord,
  type MessageStatus,
  type OutreachChannel,
  type SequenceRecord,
  type SequenceRunRecord,
  type SequenceStepLogEntry,
  type TemplateRecord,
  type TemplateTone,
} from './shared/constants';
import {
  DEFAULT_SEND_SCHEDULE,
  evaluateSendSchedule,
  formatAllowedDaysSummary,
  padHour,
  type SendSchedule,
} from './shared/schedule';
import { SignInScreen } from './components/SignInScreen';
import { ContactsView } from './components/ContactsView';
import { TemplatesView } from './components/TemplatesView';
import { HistoryView } from './components/HistoryView';
import { ConnectionsView } from './components/ConnectionsView';
import { ScheduleView } from './components/ScheduleView';
import { SequencesView } from './components/SequencesView';
import { ComposerModal } from './components/ComposerModal';

type ViewKey = 'contacts' | 'templates' | 'sequences' | 'history' | 'schedule' | 'connections';

const NAV_ITEMS: Array<{ key: ViewKey; label: string; icon: typeof Users }> = [
  { key: 'contacts', label: 'Kontakter', icon: Users },
  { key: 'templates', label: 'Mallar', icon: FileText },
  { key: 'sequences', label: 'Sekvenser', icon: GitBranch },
  { key: 'history', label: 'Utskickshistorik', icon: History },
  { key: 'schedule', label: 'Utskickstider', icon: Clock },
  { key: 'connections', label: 'Kopplingar', icon: Link2 },
];

const VIEW_TITLES: Record<ViewKey, string> = {
  contacts: 'Kontakter',
  templates: 'Mallar',
  sequences: 'Sekvenser',
  history: 'Utskickshistorik',
  schedule: 'Utskickstider',
  connections: 'Kopplingar',
};

const STARTER_TEMPLATES: Array<{
  name: string;
  channel: OutreachChannel;
  subject: string;
  body: string;
  tone: TemplateTone;
  aiInstructions: string;
}> = [
  {
    name: 'Första introduktion (E-post)',
    channel: 'email',
    subject: 'Kort fråga om {{företag}}',
    body: 'Hej {{förnamn}},\n\nJag följer ert arbete på {{företag}} och tänkte höra hur ni prioriterar tillväxt och kunddialog framöver i din roll som {{roll}}.\n\nPå Mindwile hjälper vi svenska B2B-team att effektivisera sin uppsökande dialog utan att tappa den personliga känslan. Vore det relevant med ett kort 15-minuterssamtal nästa vecka?\n\nVänliga hälsningar,\nNiklas\nMindwile',
    tone: 'professionell',
    aiInstructions: 'Håll mejlet kort, konkret och mänskligt utan överdrivna säljfraser.',
  },
  {
    name: 'LinkedIn-kontaktförfrågan',
    channel: 'linkedin_invite',
    subject: '',
    body: 'Hej {{förnamn}}! Kul att se vad ni bygger på {{företag}}. Skulle gärna få lägga till dig i mitt nätverk här på LinkedIn. /Niklas',
    tone: 'vanlig',
    aiInstructions: 'Strikt under 280 tecken, avslappnad och genuin ton.',
  },
  {
    name: 'LinkedIn-uppföljning (DM)',
    channel: 'linkedin_message',
    subject: '',
    body: 'Hej {{förnamn}}, tack för att vi fick koppla ihop oss! Jag noterade din roll som {{roll}} på {{företag}} och undrade om ni tittar på nya sätt att nå rätt beslutsfattare under året. Hör gärna av dig om du vill bolla idéer kort!',
    tone: 'personlig',
    aiInstructions: 'Kort direktmeddelande (max 450 tecken) som bjuder in till dialog utan press.',
  },
];

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [senderEmail, setSenderEmail] = useState(DEFAULT_SENDER_EMAIL);
  const [senderName, setSenderName] = useState('Niklas');

  const [activeView, setActiveView] = useState<ViewKey>('contacts');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [templates, setTemplates] = useState<TemplateRecord[]>([]);
  const [sequences, setSequences] = useState<SequenceRecord[]>([]);
  const [sequenceRuns, setSequenceRuns] = useState<SequenceRunRecord[]>([]);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [sendSchedule, setSendSchedule] = useState<SendSchedule>(() => ({
    ...DEFAULT_SEND_SCHEDULE,
  }));
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatus | null>(null);
  const [gmailConnection, setGmailConnection] = useState<GmailConnectionState>({
    connected: false,
    email: null,
  });

  const [dataLoading, setDataLoading] = useState(false);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  const [composerContacts, setComposerContacts] = useState<ContactRecord[] | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);

  const showToast = useCallback((text: string, tone: 'ok' | 'error' = 'ok') => {
    setToast({ text, tone });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const refreshIntegrationStatus = useCallback(async () => {
    if (!auth.currentUser) return;
    setStatusLoading(true);
    try {
      const st = await fetchIntegrationStatus();
      setIntegrationStatus(st);
      setStatusError(null);
    } catch (err) {
      setIntegrationStatus(null);
      setStatusError(
        err instanceof Error
          ? err.message
          : 'Kunde inte nå serverns API (/api/integrations/status).'
      );
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const loadAllData = useCallback(
    async (currentUser: User) => {
      setDataLoading(true);
      try {
        const [profileRes, cRes, tRes, mRes, sRes, rRes] = await Promise.allSettled([
          ensureUserProfile(currentUser.uid, currentUser.displayName || 'Niklas'),
          listContacts(currentUser.uid),
          listTemplates(currentUser.uid),
          listMessages(currentUser.uid),
          listSequences(currentUser.uid),
          listSequenceRuns(currentUser.uid),
        ]);

        const failedLabels: string[] = [];

        if (profileRes.status === 'fulfilled') {
          const profile = profileRes.value;
          setSenderEmail(profile.senderEmail);
          setSenderName(profile.displayName);
          setSendSchedule(profile.sendSchedule);
          void syncSendSchedule(profile.sendSchedule).catch(() => {});
        } else {
          failedLabels.push('profil');
        }

        if (cRes.status === 'fulfilled') {
          setContacts(cRes.value);
        } else {
          failedLabels.push('kontakter');
        }

        if (tRes.status === 'fulfilled') {
          setTemplates(tRes.value);
        } else {
          failedLabels.push('mallar');
        }

        if (mRes.status === 'fulfilled') {
          setMessages(mRes.value);
        } else {
          failedLabels.push('utskick');
        }

        if (sRes.status === 'fulfilled') {
          setSequences(sRes.value);
        } else {
          failedLabels.push('sekvenser');
        }

        if (rRes.status === 'fulfilled') {
          setSequenceRuns(rRes.value);
        } else {
          failedLabels.push('sekvenskörningar');
        }

        if (failedLabels.length > 0) {
          showToast(`Kunde inte hämta allt från databasen: ${failedLabels.join(', ')}.`, 'error');
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Kunde inte hämta data från databasen.',
          'error'
        );
      } finally {
        setDataLoading(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        setGmailConnection(getGmailConnectionState(nextUser.uid));
        void loadAllData(nextUser);
        void refreshIntegrationStatus();
      } else {
        clearGmailTokenInMemory();
        setGmailConnection({ connected: false, email: null, needsReconnect: false });
        setContacts([]);
        setTemplates([]);
        setSequences([]);
        setSequenceRuns([]);
        setMessages([]);
        setSendSchedule({ ...DEFAULT_SEND_SCHEDULE });
        setSelectedContactIds([]);
        setIntegrationStatus(null);
        setStatusError(null);
      }
    });
    return unsub;
  }, [loadAllData, refreshIntegrationStatus]);

  async function handleSignOut() {
    await disconnectGmailAccount(user?.uid);
    setGmailConnection({ connected: false, email: null, needsReconnect: false });
    await signOut(auth);
  }

  async function handleConnectGmail(loginHint?: string) {
    if (!user) return;
    const connected = await connectGmailAccount(user.uid, loginHint);
    setGmailConnection(connected);
    if (connected.email) {
      setSenderEmail(connected.email);
    }
    showToast(`Google-konto anslutet: ${connected.email || 'Gmail'}.`);
  }

  async function handleDisconnectGmail() {
    await disconnectGmailAccount(user?.uid);
    setGmailConnection({ connected: false, email: null, needsReconnect: false });
    showToast('Google-kontot har kopplats från.');
  }

  function handleGmailExpired() {
    setGmailConnection(expireGmailToken(user?.uid));
  }

  useEffect(() => {
    if (!user?.uid) return;
    const key = getGmailSessionKey(user.uid);
    const onStorage = (e: StorageEvent) => {
      if (e.key === key || e.key === null) {
        setGmailConnection(getGmailConnectionState(user.uid));
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [user?.uid]);

  async function handleSaveSchedule(next: SendSchedule) {
    if (!user) throw new Error('Inte inloggad.');
    const saved = await updateUserSchedule(user.uid, next);
    setSendSchedule(saved);
    await syncSendSchedule(saved).catch(() => {});
    showToast('Utskickstiderna sparades.');
  }

  // Contact handlers
  async function handleAddContact(input: {
    name: string;
    email: string;
    linkedinUrl: string;
    company: string;
    role: string;
    notes: string;
  }) {
    if (!user) return;
    const created = await createContact(user.uid, input);
    setContacts((prev) => [created, ...prev]);
    showToast(`${created.name} lades till.`);
  }

  async function handleUpdateContact(
    id: string,
    input: {
      name: string;
      email: string;
      linkedinUrl: string;
      company: string;
      role: string;
      notes: string;
    }
  ) {
    await updateContactDetails(id, input);
    setContacts((prev) =>
      prev.map((c) => (c.id === id ? { ...c, ...input, updatedAt: new Date() } : c))
    );
    showToast('Kontakten uppdaterades.');
  }

  async function handleDeleteContact(id: string) {
    await deleteContact(id);
    setContacts((prev) => prev.filter((c) => c.id !== id));
    setSelectedContactIds((prev) => prev.filter((sid) => sid !== id));
    showToast('Kontakten togs bort.');
  }

  async function handleBulkImport(
    rows: Array<{
      name: string;
      email: string;
      linkedinUrl: string;
      company: string;
      role: string;
      notes: string;
    }>
  ): Promise<number> {
    if (!user) return 0;
    const createdList: ContactRecord[] = [];
    for (const row of rows) {
      const created = await createContact(user.uid, row);
      createdList.push(created);
    }
    setContacts((prev) => [...createdList.reverse(), ...prev]);
    showToast(`${createdList.length} kontakter importerades.`);
    return createdList.length;
  }

  // Template handlers
  async function handleCreateTemplate(input: {
    name: string;
    channel: OutreachChannel;
    subject: string;
    body: string;
    tone: TemplateTone;
    aiInstructions: string;
  }): Promise<TemplateRecord> {
    if (!user) throw new Error('Inte inloggad');
    const created = await createTemplate(user.uid, input);
    setTemplates((prev) => [created, ...prev]);
    showToast('Mallen sparades.');
    return created;
  }

  async function handleUpdateTemplate(
    id: string,
    input: {
      name: string;
      channel: OutreachChannel;
      subject: string;
      body: string;
      tone: TemplateTone;
      aiInstructions: string;
    }
  ) {
    await updateTemplate(id, input);
    setTemplates((prev) =>
      prev.map((t) => (t.id === id ? { ...t, ...input, updatedAt: new Date() } : t))
    );
    showToast('Mallen uppdaterades.');
  }

  async function handleDeleteTemplate(id: string) {
    await deleteTemplate(id);
    setTemplates((prev) => prev.filter((t) => t.id !== id));
    showToast('Mallen togs bort.');
  }

  async function handleAddStarterTemplates() {
    if (!user) return;
    const createdList: TemplateRecord[] = [];
    for (const tpl of STARTER_TEMPLATES) {
      const created = await createTemplate(user.uid, tpl);
      createdList.push(created);
    }
    setTemplates((prev) => [...createdList, ...prev]);
    showToast('Tre startmallar lades till.');
  }

  // Record & dispatch outreach messages
  async function handleRecordMessage(params: {
    contact: ContactRecord;
    templateId: string;
    channel: OutreachChannel;
    subject: string;
    body: string;
    status: MessageStatus;
    errorMessage?: string;
  }) {
    if (!user) return;
    const msg = await createOutreachMessage(user.uid, {
      contactId: params.contact.id,
      contactName: params.contact.name,
      contactEmail: params.contact.email,
      contactLinkedinUrl: params.contact.linkedinUrl,
      templateId: params.templateId,
      channel: params.channel,
      subject: params.subject,
      body: params.body,
      status: params.status,
      errorMessage: params.errorMessage,
    });
    setMessages((prev) => [msg, ...prev]);

    const nextContactStatus =
      params.status === 'sent' ? 'sent' : params.status === 'failed' ? 'failed' : 'drafted';
    await updateContactStatus(params.contact.id, nextContactStatus, params.status === 'sent');
    setContacts((prev) =>
      prev.map((c) =>
        c.id === params.contact.id
          ? {
              ...c,
              status: nextContactStatus,
              lastContactedAt: params.status === 'sent' ? new Date() : c.lastContactedAt,
            }
          : c
      )
    );
  }

  async function handleDispatchExistingMessage(msg: MessageRecord) {
    const scheduleCheck = evaluateSendSchedule(sendSchedule, msg.channel);
    if (!scheduleCheck.allowed) {
      throw new Error(
        scheduleCheck.reason || 'Utskicket är spärrat utanför dina inställda utskickstider.'
      );
    }

    try {
      if (msg.channel === 'email') {
        if (gmailConnection.connected) {
          try {
            await sendEmailViaGmail({
              to: msg.contactEmail,
              subject: msg.subject || 'Hälsning från Mindwile',
              body: msg.body,
            });
          } catch (err) {
            if (err instanceof Error && err.message.includes('löpt ut')) {
              setGmailConnection({ connected: false, email: null });
            }
            throw err;
          }
        } else {
          await sendEmailMessage({
            to: msg.contactEmail,
            subject: msg.subject || 'Hälsning från Mindwile',
            body: msg.body,
            replyTo: senderEmail,
          });
        }
      } else {
        await sendLinkupMessage({
          linkedinUrl: msg.contactLinkedinUrl,
          channel: msg.channel,
          message: msg.body,
        });
      }
      await updateMessageStatus(msg.id, 'sent', '');
      await updateContactStatus(msg.contactId, 'sent', true);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msg.id ? { ...m, status: 'sent', errorMessage: '', sentAt: new Date() } : m
        )
      );
      setContacts((prev) =>
        prev.map((c) =>
          c.id === msg.contactId ? { ...c, status: 'sent', lastContactedAt: new Date() } : c
        )
      );
      showToast(`Skickat till ${msg.contactName}.`);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Utskick misslyckades.';
      await updateMessageStatus(msg.id, 'failed', errMsg).catch(() => {});
      setMessages((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, status: 'failed', errorMessage: errMsg } : m))
      );
      throw err;
    }
  }

  async function handleDeleteMessage(id: string) {
    await deleteOutreachMessage(id);
    setMessages((prev) => prev.filter((m) => m.id !== id));
    showToast('Utkastet togs bort.');
  }

  // Sequence handlers & execution engine
  async function handleCreateSequence(input: SequenceWriteInput): Promise<SequenceRecord> {
    if (!user) throw new Error('Inte inloggad');
    const created = await createSequence(user.uid, input);
    setSequences((prev) => [created, ...prev]);
    showToast('Sekvensen sparades.');
    return created;
  }

  async function handleUpdateSequence(id: string, input: SequenceWriteInput) {
    const updated = await updateSequence(id, input);
    setSequences((prev) =>
      prev.map((s) =>
        s.id === id
          ? {
              ...updated,
              ownerId: s.ownerId,
              createdAt: s.createdAt,
            }
          : s
      )
    );
    showToast('Sekvensen uppdaterades.');
  }

  async function handleDeleteSequence(id: string) {
    await deleteSequence(id);
    setSequences((prev) => prev.filter((s) => s.id !== id));
    showToast('Sekvensen togs bort.');
  }

  async function handleDeleteSequenceRun(id: string) {
    await deleteSequenceRun(id);
    setSequenceRuns((prev) => prev.filter((r) => r.id !== id));
    showToast('Körningen togs bort.');
  }

  function appendStepLog(currentJson: string | undefined, entry: SequenceStepLogEntry): string {
    const list = [...parseStepLog(currentJson), entry];
    let json = JSON.stringify(list);
    while (json.length > 8000 && list.length > 1) {
      list.shift();
      json = JSON.stringify(list);
    }
    return json.slice(0, 8000);
  }

  function resolveContactForRun(run: SequenceRunRecord): ContactRecord {
    return (
      contacts.find((c) => c.id === run.contactId) || {
        id: run.contactId,
        ownerId: run.ownerId,
        name: run.contactName,
        email: run.contactEmail,
        linkedinUrl: run.contactLinkedinUrl,
        company: '',
        role: '',
        notes: '',
        status: 'new' as const,
      }
    );
  }

  async function resolveSequenceText(
    tpl: TemplateRecord,
    contact: ContactRecord,
    useAi: boolean
  ): Promise<{ subject: string; body: string }> {
    if (useAi) {
      return generateOutreachMessage({
        contact: {
          name: contact.name,
          email: contact.email,
          linkedinUrl: contact.linkedinUrl,
          company: contact.company,
          role: contact.role,
          notes: contact.notes,
        },
        template: {
          channel: tpl.channel,
          subject: tpl.subject,
          body: tpl.body,
          tone: tpl.tone,
          aiInstructions: tpl.aiInstructions,
        },
        senderName,
        senderEmail: gmailConnection.email || senderEmail,
      });
    }
    return {
      subject: tpl.channel === 'email' ? interpolateTemplate(tpl.subject, contact) : '',
      body: interpolateTemplate(tpl.body, contact),
    };
  }

  async function patchRun(runId: string, patch: SequenceRunPatch) {
    await updateSequenceRun(runId, patch);
    setSequenceRuns((prev) =>
      prev.map((r) => (r.id === runId ? { ...r, ...patch, updatedAt: new Date() } : r))
    );
  }

  async function dispatchEmailChannel(to: string, subject: string, body: string) {
    const check = evaluateSendSchedule(sendSchedule, 'email');
    if (!check.allowed) {
      throw new Error(check.reason || 'E-postutskick är pausat utanför ditt schema.');
    }
    if (gmailConnection.connected) {
      try {
        await sendEmailViaGmail({ to, subject: subject || 'Hälsning från Mindwile', body });
      } catch (err) {
        if (err instanceof Error && err.message.includes('löpt ut')) {
          handleGmailExpired();
        }
        throw err;
      }
      return;
    }

    const smtpReady = Boolean(
      integrationStatus?.smtp.configured && !integrationStatus.smtp.hostLooksInvalid
    );
    if (!smtpReady) {
      throw new Error(
        gmailConnection.needsReconnect && gmailConnection.email
          ? `Google-kontot (${gmailConnection.email}) behöver återanslutas under fliken Kopplingar innan e-post kan skickas.`
          : 'Ditt Google-konto (Gmail) är inte anslutet. Gå till fliken Kopplingar och klicka på "Anslut Google-konto" innan du skickar e-post.'
      );
    }

    await sendEmailMessage({
      to,
      subject: subject || 'Hälsning från Mindwile',
      body,
      replyTo: senderEmail,
    });
  }

  async function runSequenceForContact(
    seq: SequenceRecord,
    contact: ContactRecord,
    existingRun?: SequenceRunRecord,
    options?: { skipDelay?: boolean }
  ) {
    if (!user) return;
    const steps = getSequenceSteps(seq);
    const totalSteps = Math.max(1, steps.length);

    let run = existingRun;
    if (!run) {
      run = await createSequenceRun(user.uid, {
        sequenceId: seq.id,
        sequenceName: seq.name,
        contactId: contact.id,
        contactName: contact.name,
        contactEmail: contact.email,
        contactLinkedinUrl: contact.linkedinUrl,
        stage: 'pending',
        connectionState: 'unknown',
        emailStatus: steps.some((s) => s.type === 'email') ? 'pending' : 'skipped',
        inviteStatus: contact.linkedinUrl ? 'pending' : 'skipped',
        dmStatus: contact.linkedinUrl ? 'pending' : 'skipped',
        currentStepIndex: 0,
        totalSteps,
        nextActionAt: null,
        acceptedAt: null,
        stepLogJson: '[]',
        lastError: '',
      });
      setSequenceRuns((prev) => [run!, ...prev]);
    }

    // Respect remaining delay on resumed run unless explicitly skipped
    if (
      !options?.skipDelay &&
      existingRun?.stage === 'waiting_delay' &&
      existingRun.nextActionAt &&
      existingRun.nextActionAt.getTime() > Date.now()
    ) {
      return;
    }

    let emailStatus = run.emailStatus;
    let inviteStatus = run.inviteStatus;
    let dmStatus = run.dmStatus;
    let connectionState = run.connectionState;
    const acceptedAt = run.acceptedAt || null;
    let stepLogJson = run.stepLogJson || '[]';
    let startIndex = Math.max(0, Math.min(steps.length, existingRun ? existingRun.currentStepIndex : 0));
    let justCompletedPreviousStep = false;

    if (steps.length === 0) {
      await patchRun(run.id, {
        stage: 'completed',
        connectionState,
        emailStatus,
        inviteStatus,
        dmStatus,
        currentStepIndex: 0,
        totalSteps: 1,
        nextActionAt: null,
        acceptedAt,
        stepLogJson,
        lastError: '',
      });
      return;
    }

    for (let i = startIndex; i < steps.length; i += 1) {
      const step = steps[i];
      const delayMs = delayToMs(step.delayAmount, step.delayUnit);

      // Pause for configured delay before advancing from a step just executed in this pass
      if (justCompletedPreviousStep && !options?.skipDelay && delayMs > 0) {
        const nextActionAt = new Date(Date.now() + delayMs);
        await patchRun(run.id, {
          stage: 'waiting_delay',
          connectionState,
          emailStatus,
          inviteStatus,
          dmStatus,
          currentStepIndex: i,
          totalSteps,
          nextActionAt,
          acceptedAt,
          stepLogJson,
          lastError: '',
        });
        return;
      }

      // Skip follow-up DM intended only for invite branch if contact was already connected
      if (step.onlyIfInvited && inviteStatus === 'skipped') {
        stepLogJson = appendStepLog(stepLogJson, {
          stepIndex: i,
          type: step.type,
          status: 'skipped',
          detail: 'Hoppade över (ni var redan connectade).',
          at: new Date().toISOString(),
        });
        justCompletedPreviousStep = false;
        continue;
      }

      if (step.type === 'email') {
        const emailCheck = evaluateSendSchedule(sendSchedule, 'email');
        if (!emailCheck.allowed) {
          await patchRun(run.id, {
            stage: 'paused_schedule',
            connectionState,
            emailStatus,
            inviteStatus,
            dmStatus,
            currentStepIndex: i,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: emailCheck.reason || 'Utanför tillåten e-posttid.',
          });
          return;
        }
        const emailTpl = templates.find((t) => t.id === step.templateId);
        if (!emailTpl) {
          emailStatus = 'failed';
          const errText = `Steg ${i + 1}: vald e-postmall saknas.`;
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'failed',
            detail: errText,
            at: new Date().toISOString(),
          });
          await patchRun(run.id, {
            stage: 'failed',
            connectionState,
            emailStatus,
            inviteStatus,
            dmStatus,
            currentStepIndex: i,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: errText,
          });
          return;
        }
        if (!contact.email) {
          emailStatus = 'failed';
          const errText = `Steg ${i + 1}: kontakten saknar e-postadress.`;
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'failed',
            detail: errText,
            at: new Date().toISOString(),
          });
          await patchRun(run.id, {
            stage: 'failed',
            connectionState,
            emailStatus,
            inviteStatus,
            dmStatus,
            currentStepIndex: i,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: errText,
          });
          return;
        }
        try {
          const content = await resolveSequenceText(emailTpl, contact, seq.useAiPersonalization);
          await dispatchEmailChannel(contact.email, content.subject, content.body);
          await handleRecordMessage({
            contact,
            templateId: emailTpl.id,
            channel: 'email',
            subject: content.subject,
            body: content.body,
            status: 'sent',
          });
          emailStatus = 'sent';
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'sent',
            detail: `E-post skickat (${emailTpl.name}).`,
            at: new Date().toISOString(),
          });
          justCompletedPreviousStep = true;
        } catch (err) {
          emailStatus = 'failed';
          const errText = err instanceof Error ? err.message : 'E-postutskick misslyckades.';
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'failed',
            detail: errText,
            at: new Date().toISOString(),
          });
          await patchRun(run.id, {
            stage: 'failed',
            connectionState,
            emailStatus,
            inviteStatus,
            dmStatus,
            currentStepIndex: i,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: errText,
          });
          return;
        }
      } else if (step.type === 'linkedin_message') {
        if (!contact.linkedinUrl) {
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'skipped',
            detail: 'Hoppade över (kontakten saknar LinkedIn-URL).',
            at: new Date().toISOString(),
          });
          continue;
        }
        const dmCheck = evaluateSendSchedule(sendSchedule, 'linkedin_message');
        if (!dmCheck.allowed) {
          await patchRun(run.id, {
            stage: 'paused_schedule',
            connectionState,
            emailStatus,
            inviteStatus,
            dmStatus,
            currentStepIndex: i,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: dmCheck.reason || 'Utanför tillåten LinkedIn-tid.',
          });
          return;
        }
        const dmTpl = templates.find((t) => t.id === step.templateId);
        if (!dmTpl) {
          dmStatus = 'failed';
          const errText = `Steg ${i + 1}: vald LinkedIn-meddelandemall saknas.`;
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'failed',
            detail: errText,
            at: new Date().toISOString(),
          });
          await patchRun(run.id, {
            stage: 'failed',
            connectionState,
            emailStatus,
            inviteStatus,
            dmStatus,
            currentStepIndex: i,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: errText,
          });
          return;
        }
        try {
          const content = await resolveSequenceText(dmTpl, contact, seq.useAiPersonalization);
          await sendLinkupMessage({
            linkedinUrl: contact.linkedinUrl,
            channel: 'linkedin_message',
            message: content.body,
          });
          await handleRecordMessage({
            contact,
            templateId: dmTpl.id,
            channel: 'linkedin_message',
            subject: '',
            body: content.body,
            status: 'sent',
          });
          dmStatus = 'sent';
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'sent',
            detail: `LinkedIn-DM skickat (${dmTpl.name}).`,
            at: new Date().toISOString(),
          });
          justCompletedPreviousStep = true;
        } catch (err) {
          dmStatus = 'failed';
          const errText = err instanceof Error ? err.message : 'Kunde inte skicka LinkedIn-DM.';
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'failed',
            detail: errText,
            at: new Date().toISOString(),
          });
          await patchRun(run.id, {
            stage: 'failed',
            connectionState,
            emailStatus,
            inviteStatus,
            dmStatus,
            currentStepIndex: i,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: errText,
          });
          return;
        }
      } else if (step.type === 'linkedin_invite') {
        if (!contact.linkedinUrl) {
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'skipped',
            detail: 'Hoppade över (kontakten saknar LinkedIn-URL).',
            at: new Date().toISOString(),
          });
          continue;
        }
        const invCheck = evaluateSendSchedule(sendSchedule, 'linkedin_invite');
        if (!invCheck.allowed) {
          await patchRun(run.id, {
            stage: 'paused_schedule',
            connectionState,
            emailStatus,
            inviteStatus,
            dmStatus,
            currentStepIndex: i,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: invCheck.reason || 'Utanför tillåten LinkedIn-tid.',
          });
          return;
        }
        const inviteTpl = templates.find((t) => t.id === step.templateId);
        if (!inviteTpl) {
          inviteStatus = 'failed';
          const errText = `Steg ${i + 1}: vald mall för kontaktförfrågan saknas.`;
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'failed',
            detail: errText,
            at: new Date().toISOString(),
          });
          await patchRun(run.id, {
            stage: 'failed',
            connectionState,
            emailStatus,
            inviteStatus,
            dmStatus,
            currentStepIndex: i,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: errText,
          });
          return;
        }
        try {
          const content = await resolveSequenceText(inviteTpl, contact, seq.useAiPersonalization);
          await sendLinkupMessage({
            linkedinUrl: contact.linkedinUrl,
            channel: 'linkedin_invite',
            message: content.body,
          });
          await handleRecordMessage({
            contact,
            templateId: inviteTpl.id,
            channel: 'linkedin_invite',
            subject: '',
            body: content.body,
            status: 'sent',
          });
          inviteStatus = 'sent';
          connectionState = 'pending_invite';
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'awaiting_accept',
            detail: `Kontaktförfrågan skickad (${inviteTpl.name}). Väntar på accept.`,
            at: new Date().toISOString(),
          });
          await patchRun(run.id, {
            stage: 'awaiting_accept',
            connectionState: 'pending_invite',
            emailStatus,
            inviteStatus: 'sent',
            dmStatus,
            currentStepIndex: i + 1,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: '',
          });
          return;
        } catch (err) {
          inviteStatus = 'failed';
          const errText =
            err instanceof Error ? err.message : 'Kunde inte skicka kontaktförfrågan.';
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'failed',
            detail: errText,
            at: new Date().toISOString(),
          });
          await patchRun(run.id, {
            stage: 'failed',
            connectionState,
            emailStatus,
            inviteStatus,
            dmStatus,
            currentStepIndex: i,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: errText,
          });
          return;
        }
      } else if (step.type === 'linkedin_branch') {
        if (!contact.linkedinUrl) {
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'skipped',
            detail: 'Hoppade över LinkedIn-kontroll (saknar LinkedIn-URL).',
            at: new Date().toISOString(),
          });
          continue;
        }
        const liCheck = evaluateSendSchedule(sendSchedule, 'linkedin_invite');
        if (!liCheck.allowed) {
          await patchRun(run.id, {
            stage: 'paused_schedule',
            connectionState,
            emailStatus,
            inviteStatus,
            dmStatus,
            currentStepIndex: i,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: liCheck.reason || 'Utanför tillåten LinkedIn-tid.',
          });
          return;
        }
        let statusRes;
        try {
          statusRes = await checkLinkupConnectionStatus(contact.linkedinUrl);
        } catch (err) {
          const errText =
            err instanceof Error ? err.message : 'Kunde inte kontrollera LinkedIn-status.';
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'failed',
            detail: errText,
            at: new Date().toISOString(),
          });
          await patchRun(run.id, {
            stage: 'failed',
            connectionState: 'unknown',
            emailStatus,
            inviteStatus,
            dmStatus,
            currentStepIndex: i,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: errText,
          });
          return;
        }

        connectionState = statusRes.connectionState;

        if (connectionState === 'connected') {
          const dmTpl =
            templates.find((t) => t.id === step.templateId) ||
            templates.find((t) => t.id === seq.connectedDmTemplateId) ||
            templates.find((t) => t.id === seq.followUpDmTemplateId);
          if (!dmTpl) {
            const errText = 'Redan connectad, men ingen DM-mall är vald i kontrollsteget.';
            stepLogJson = appendStepLog(stepLogJson, {
              stepIndex: i,
              type: step.type,
              status: 'failed',
              detail: errText,
              at: new Date().toISOString(),
            });
            await patchRun(run.id, {
              stage: 'failed',
              connectionState,
              emailStatus,
              inviteStatus: 'skipped',
              dmStatus: 'failed',
              currentStepIndex: i,
              totalSteps,
              nextActionAt: null,
              acceptedAt,
              stepLogJson,
              lastError: errText,
            });
            return;
          }
          try {
            const content = await resolveSequenceText(dmTpl, contact, seq.useAiPersonalization);
            await sendLinkupMessage({
              linkedinUrl: contact.linkedinUrl,
              channel: 'linkedin_message',
              message: content.body,
            });
            await handleRecordMessage({
              contact,
              templateId: dmTpl.id,
              channel: 'linkedin_message',
              subject: '',
              body: content.body,
              status: 'sent',
            });
            inviteStatus = 'skipped';
            dmStatus = 'sent';
            stepLogJson = appendStepLog(stepLogJson, {
              stepIndex: i,
              type: step.type,
              status: 'sent',
              detail: `Redan connectade → DM skickat direkt (${dmTpl.name}).`,
              at: new Date().toISOString(),
            });
            justCompletedPreviousStep = true;
          } catch (err) {
            const errText = err instanceof Error ? err.message : 'Kunde inte skicka LinkedIn-DM.';
            stepLogJson = appendStepLog(stepLogJson, {
              stepIndex: i,
              type: step.type,
              status: 'failed',
              detail: errText,
              at: new Date().toISOString(),
            });
            await patchRun(run.id, {
              stage: 'failed',
              connectionState: 'connected',
              emailStatus,
              inviteStatus: 'skipped',
              dmStatus: 'failed',
              currentStepIndex: i,
              totalSteps,
              nextActionAt: null,
              acceptedAt,
              stepLogJson,
              lastError: errText,
            });
            return;
          }
        } else if (connectionState === 'pending_invite') {
          inviteStatus = 'sent';
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'awaiting_accept',
            detail: 'Förfrågan redan skickad. Väntar på accept.',
            at: new Date().toISOString(),
          });
          await patchRun(run.id, {
            stage: 'awaiting_accept',
            connectionState: 'pending_invite',
            emailStatus,
            inviteStatus: 'sent',
            dmStatus,
            currentStepIndex: i + 1,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: '',
          });
          return;
        } else if (connectionState === 'not_connected') {
          const inviteTpl =
            templates.find((t) => t.id === step.inviteTemplateId) ||
            templates.find((t) => t.id === seq.inviteTemplateId);
          if (!inviteTpl) {
            const errText = 'Ej connectad, men ingen mall för kontaktförfrågan är vald.';
            stepLogJson = appendStepLog(stepLogJson, {
              stepIndex: i,
              type: step.type,
              status: 'failed',
              detail: errText,
              at: new Date().toISOString(),
            });
            await patchRun(run.id, {
              stage: 'failed',
              connectionState: 'not_connected',
              emailStatus,
              inviteStatus: 'failed',
              dmStatus,
              currentStepIndex: i,
              totalSteps,
              nextActionAt: null,
              acceptedAt,
              stepLogJson,
              lastError: errText,
            });
            return;
          }
          try {
            const content = await resolveSequenceText(inviteTpl, contact, seq.useAiPersonalization);
            await sendLinkupMessage({
              linkedinUrl: contact.linkedinUrl,
              channel: 'linkedin_invite',
              message: content.body,
            });
            await handleRecordMessage({
              contact,
              templateId: inviteTpl.id,
              channel: 'linkedin_invite',
              subject: '',
              body: content.body,
              status: 'sent',
            });
            inviteStatus = 'sent';
            connectionState = 'pending_invite';
            stepLogJson = appendStepLog(stepLogJson, {
              stepIndex: i,
              type: step.type,
              status: 'awaiting_accept',
              detail: `Ej connectade → förfrågan skickad (${inviteTpl.name}). Väntar på accept.`,
              at: new Date().toISOString(),
            });
            await patchRun(run.id, {
              stage: 'awaiting_accept',
              connectionState: 'pending_invite',
              emailStatus,
              inviteStatus: 'sent',
              dmStatus,
              currentStepIndex: i + 1,
              totalSteps,
              nextActionAt: null,
              acceptedAt,
              stepLogJson,
              lastError: '',
            });
            return;
          } catch (err) {
            const errText =
              err instanceof Error ? err.message : 'Kunde inte skicka kontaktförfrågan.';
            stepLogJson = appendStepLog(stepLogJson, {
              stepIndex: i,
              type: step.type,
              status: 'failed',
              detail: errText,
              at: new Date().toISOString(),
            });
            await patchRun(run.id, {
              stage: 'failed',
              connectionState: 'not_connected',
              emailStatus,
              inviteStatus: 'failed',
              dmStatus,
              currentStepIndex: i,
              totalSteps,
              nextActionAt: null,
              acceptedAt,
              stepLogJson,
              lastError: errText,
            });
            return;
          }
        } else {
          const errText =
            statusRes.message ||
            'LinkupAPI kunde inte avgöra kontaktstatus. Välj "Skicka förfrågan" eller "Skicka DM" manuellt.';
          stepLogJson = appendStepLog(stepLogJson, {
            stepIndex: i,
            type: step.type,
            status: 'failed',
            detail: errText,
            at: new Date().toISOString(),
          });
          await patchRun(run.id, {
            stage: 'failed',
            connectionState: 'unknown',
            emailStatus,
            inviteStatus,
            dmStatus,
            currentStepIndex: i,
            totalSteps,
            nextActionAt: null,
            acceptedAt,
            stepLogJson,
            lastError: errText,
          });
          return;
        }
      }
      startIndex = i + 1;
    }

    // All steps completed
    await patchRun(run.id, {
      stage: 'completed',
      connectionState,
      emailStatus,
      inviteStatus,
      dmStatus,
      currentStepIndex: Math.max(0, steps.length - 1),
      totalSteps,
      nextActionAt: null,
      acceptedAt,
      stepLogJson,
      lastError: '',
    });
  }

  async function processAcceptedInvite(
    run: SequenceRunRecord
  ): Promise<'completed' | 'scheduled' | 'ran_next'> {
    const acceptedAt = new Date();
    const seq = sequences.find((s) => s.id === run.sequenceId);
    const steps = seq ? getSequenceSteps(seq) : [];
    const totalSteps = Math.max(1, steps.length || run.totalSteps);

    let stepLogJson = appendStepLog(run.stepLogJson, {
      stepIndex: Math.max(0, run.currentStepIndex - 1),
      type: 'linkedin_invite',
      status: 'sent',
      detail: 'Kontaktförfrågan accepterades.',
      at: acceptedAt.toISOString(),
    });

    if (!seq || !seq.autoFollowUpOnAccept || run.currentStepIndex >= steps.length) {
      await patchRun(run.id, {
        stage: 'completed',
        connectionState: 'connected',
        emailStatus: run.emailStatus,
        inviteStatus: 'accepted',
        dmStatus: run.dmStatus,
        currentStepIndex: Math.max(0, totalSteps - 1),
        totalSteps,
        nextActionAt: null,
        acceptedAt,
        stepLogJson,
        lastError: '',
      });
      return 'completed';
    }

    const nextStep = steps[run.currentStepIndex];
    const delayMs = delayToMs(nextStep.delayAmount, nextStep.delayUnit);

    if (delayMs > 0) {
      const nextActionAt = new Date(acceptedAt.getTime() + delayMs);
      stepLogJson = appendStepLog(stepLogJson, {
        stepIndex: run.currentStepIndex,
        type: nextStep.type,
        status: 'awaiting_accept',
        detail: `Väntar ${formatDelaySv(nextStep.delayAmount, nextStep.delayUnit)} efter accept.`,
        at: acceptedAt.toISOString(),
      });
      await patchRun(run.id, {
        stage: 'waiting_delay',
        connectionState: 'connected',
        emailStatus: run.emailStatus,
        inviteStatus: 'accepted',
        dmStatus: run.dmStatus,
        currentStepIndex: run.currentStepIndex,
        totalSteps,
        nextActionAt,
        acceptedAt,
        stepLogJson,
        lastError: '',
      });
      return 'scheduled';
    }

    const acceptedRun: SequenceRunRecord = {
      ...run,
      connectionState: 'connected',
      inviteStatus: 'accepted',
      acceptedAt,
      stepLogJson,
      nextActionAt: null,
      totalSteps,
    };
    await patchRun(run.id, {
      stage: 'pending',
      connectionState: 'connected',
      emailStatus: run.emailStatus,
      inviteStatus: 'accepted',
      dmStatus: run.dmStatus,
      currentStepIndex: run.currentStepIndex,
      totalSteps,
      nextActionAt: null,
      acceptedAt,
      stepLogJson,
      lastError: '',
    });
    await runSequenceForContact(seq, resolveContactForRun(run), acceptedRun, { skipDelay: true });
    return 'ran_next';
  }

  function isContactInSequence(seqId: string, contact: ContactRecord, existingRuns: SequenceRunRecord[]): boolean {
    const cleanEmail = contact.email.trim().toLowerCase();
    const cleanLi = normalizeLinkedinUrl(contact.linkedinUrl);
    return existingRuns.some((r) => {
      if (r.sequenceId !== seqId) return false;
      if (r.contactId === contact.id) return true;
      if (cleanEmail && r.contactEmail.trim().toLowerCase() === cleanEmail) return true;
      if (cleanLi && normalizeLinkedinUrl(r.contactLinkedinUrl) === cleanLi) return true;
      return false;
    });
  }

  async function handleStartSequence(seq: SequenceRecord, targets: ContactRecord[]) {
    const seenIds = new Set<string>();
    const eligibleTargets: ContactRecord[] = [];
    let skippedDuplicates = 0;

    for (const target of targets) {
      if (seenIds.has(target.id) || isContactInSequence(seq.id, target, sequenceRuns)) {
        skippedDuplicates += 1;
        continue;
      }
      seenIds.add(target.id);
      eligibleTargets.push(target);
    }

    if (eligibleTargets.length === 0) {
      throw new Error(
        targets.length === 1
          ? `${targets[0].name} ligger redan i sekvensen "${seq.name}" och kan inte startas igen.`
          : `Alla valda kontakter ligger redan i sekvensen "${seq.name}" och kan inte startas igen.`
      );
    }

    const steps = getSequenceSteps(seq);
    const hasEmailStep = steps.some((s) => s.type === 'email');
    const smtpReady = Boolean(
      integrationStatus?.smtp.configured && !integrationStatus.smtp.hostLooksInvalid
    );
    if (hasEmailStep && !gmailConnection.connected && !smtpReady) {
      throw new Error(
        gmailConnection.needsReconnect && gmailConnection.email
          ? `Återanslut ditt Google-konto (${gmailConnection.email}) under fliken Kopplingar innan du startar sekvensen.`
          : 'Anslut ditt Google-konto (Gmail) under fliken Kopplingar innan du startar en sekvens som innehåller e-post.'
      );
    }
    for (let i = 0; i < eligibleTargets.length; i += 1) {
      await runSequenceForContact(seq, eligibleTargets[i]);
      if (i < eligibleTargets.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }
    showToast(
      skippedDuplicates > 0
        ? `Sekvensen "${seq.name}" bearbetade ${eligibleTargets.length} kontakter (${skippedDuplicates} hoppades över eftersom de redan ligger i sekvensen).`
        : `Sekvensen "${seq.name}" har bearbetat ${eligibleTargets.length} kontakter.`
    );
  }

  async function handleMarkAccepted(run: SequenceRunRecord) {
    const outcome = await processAcceptedInvite(run);
    if (outcome === 'scheduled') {
      showToast(`${run.contactName} markerad som accepterad — uppföljning schemalagd enligt väntetid.`);
    } else if (outcome === 'ran_next') {
      showToast(`${run.contactName} accepterad — nästa steg kördes.`);
    } else {
      showToast(`${run.contactName} markerad som accepterad (sekvensen är klar).`);
    }
  }

  async function handleRunNextStepNow(run: SequenceRunRecord) {
    const seq = sequences.find((s) => s.id === run.sequenceId);
    if (!seq) {
      throw new Error('Sekvensen finns inte kvar.');
    }
    await runSequenceForContact(seq, resolveContactForRun(run), run, { skipDelay: true });
    showToast(`Körde nästa steg för ${run.contactName}.`);
  }

  async function handleForceFollowUpDm(run: SequenceRunRecord) {
    const seq = sequences.find((s) => s.id === run.sequenceId);
    const contact = resolveContactForRun(run);
    const dmTpl =
      templates.find((t) => t.id === seq?.followUpDmTemplateId) ||
      templates.find((t) => t.id === seq?.connectedDmTemplateId) ||
      templates.find((t) => t.channel === 'linkedin_message');
    if (!dmTpl) {
      throw new Error('Ingen LinkedIn-meddelandemall hittades. Skapa en under Mallar först.');
    }
    const check = evaluateSendSchedule(sendSchedule, 'linkedin_message');
    if (!check.allowed) {
      throw new Error(check.reason || 'LinkedIn-meddelanden är pausade utanför ditt schema.');
    }

    const content = await resolveSequenceText(dmTpl, contact, Boolean(seq?.useAiPersonalization));
    await sendLinkupMessage({
      linkedinUrl: contact.linkedinUrl,
      channel: 'linkedin_message',
      message: content.body,
    });
    await handleRecordMessage({
      contact,
      templateId: dmTpl.id,
      channel: 'linkedin_message',
      subject: '',
      body: content.body,
      status: 'sent',
    });
    const stepLogJson = appendStepLog(run.stepLogJson, {
      stepIndex: run.currentStepIndex,
      type: 'linkedin_message',
      status: 'sent',
      detail: `LinkedIn-DM skickat manuellt (${dmTpl.name}).`,
      at: new Date().toISOString(),
    });
    await patchRun(run.id, {
      stage: 'completed',
      connectionState: 'connected',
      emailStatus: run.emailStatus,
      inviteStatus: run.inviteStatus === 'sent' ? 'accepted' : run.inviteStatus,
      dmStatus: 'sent',
      currentStepIndex: Math.max(0, run.totalSteps - 1),
      totalSteps: run.totalSteps,
      nextActionAt: null,
      acceptedAt: run.acceptedAt || new Date(),
      stepLogJson,
      lastError: '',
    });
    showToast(`LinkedIn-meddelande skickat till ${run.contactName}.`);
  }

  async function handleForceSendInvite(run: SequenceRunRecord) {
    const seq = sequences.find((s) => s.id === run.sequenceId);
    const contact = resolveContactForRun(run);
    const inviteTpl =
      templates.find((t) => t.id === seq?.inviteTemplateId) ||
      templates.find((t) => t.channel === 'linkedin_invite');
    if (!inviteTpl) {
      throw new Error('Ingen mall för kontaktförfrågan hittades. Skapa en under Mallar först.');
    }
    const check = evaluateSendSchedule(sendSchedule, 'linkedin_invite');
    if (!check.allowed) {
      throw new Error(check.reason || 'LinkedIn-aktivitet är pausad utanför ditt schema.');
    }

    const content = await resolveSequenceText(inviteTpl, contact, Boolean(seq?.useAiPersonalization));
    await sendLinkupMessage({
      linkedinUrl: contact.linkedinUrl,
      channel: 'linkedin_invite',
      message: content.body,
    });
    await handleRecordMessage({
      contact,
      templateId: inviteTpl.id,
      channel: 'linkedin_invite',
      subject: '',
      body: content.body,
      status: 'sent',
    });
    const nextIdx = Math.min(run.totalSteps, run.currentStepIndex + 1);
    const stepLogJson = appendStepLog(run.stepLogJson, {
      stepIndex: run.currentStepIndex,
      type: 'linkedin_invite',
      status: 'awaiting_accept',
      detail: `Kontaktförfrågan skickad manuellt (${inviteTpl.name}). Väntar på accept.`,
      at: new Date().toISOString(),
    });
    await patchRun(run.id, {
      stage: 'awaiting_accept',
      connectionState: 'pending_invite',
      emailStatus: run.emailStatus,
      inviteStatus: 'sent',
      dmStatus: 'pending',
      currentStepIndex: nextIdx,
      totalSteps: run.totalSteps,
      nextActionAt: null,
      acceptedAt: run.acceptedAt || null,
      stepLogJson,
      lastError: '',
    });
    showToast(`Kontaktförfrågan skickad till ${run.contactName}.`);
  }

  async function handleCheckWaitingRuns(targetRuns?: SequenceRunRecord[]) {
    const nowMs = Date.now();
    const list =
      targetRuns ||
      sequenceRuns.filter(
        (r) =>
          r.stage === 'awaiting_accept' ||
          ((r.stage === 'waiting_delay' || r.stage === 'paused_schedule') &&
            (!r.nextActionAt || r.nextActionAt.getTime() <= nowMs))
      );
    let acceptedCount = 0;
    let scheduledCount = 0;
    let ranCount = 0;

    for (const run of list) {
      if (run.stage === 'waiting_delay' || run.stage === 'paused_schedule') {
        const seq = sequences.find((s) => s.id === run.sequenceId);
        if (!seq) continue;
        await runSequenceForContact(seq, resolveContactForRun(run), run, { skipDelay: false });
        ranCount += 1;
        continue;
      }

      if (run.stage === 'awaiting_accept' && run.contactLinkedinUrl) {
        const statusRes = await checkLinkupConnectionStatus(run.contactLinkedinUrl);
        if (statusRes.connectionState === 'connected') {
          acceptedCount += 1;
          const outcome = await processAcceptedInvite(run);
          if (outcome === 'scheduled') scheduledCount += 1;
          if (outcome === 'ran_next') ranCount += 1;
        } else if (statusRes.connectionState === 'unknown' && statusRes.message) {
          await patchRun(run.id, {
            stage: run.stage,
            connectionState: run.connectionState,
            emailStatus: run.emailStatus,
            inviteStatus: run.inviteStatus,
            dmStatus: run.dmStatus,
            currentStepIndex: run.currentStepIndex,
            totalSteps: run.totalSteps,
            nextActionAt: run.nextActionAt || null,
            acceptedAt: run.acceptedAt || null,
            stepLogJson: run.stepLogJson || '[]',
            lastError: statusRes.message,
          });
        }
      }
    }

    if (acceptedCount > 0 || ranCount > 0) {
      const parts: string[] = [];
      if (acceptedCount > 0) parts.push(`${acceptedCount} accepterade`);
      if (scheduledCount > 0) parts.push(`${scheduledCount} schemalagda med väntetid`);
      if (ranCount > 0) parts.push(`${ranCount} steg bearbetade`);
      showToast(parts.join(' · '));
    } else {
      showToast('Inga redo steg eller nya accepterade förfrågningar just nu.');
    }
  }

  async function handleRetryRun(run: SequenceRunRecord) {
    const seq = sequences.find((s) => s.id === run.sequenceId);
    if (!seq) {
      throw new Error('Sekvensen finns inte kvar.');
    }
    await runSequenceForContact(seq, resolveContactForRun(run), run, { skipDelay: true });
  }

  async function handleRetryFailedRuns() {
    const failedList = sequenceRuns.filter((r) => r.stage === 'failed');
    if (failedList.length === 0) {
      showToast('Inga misslyckade körningar att köra om.');
      return;
    }
    const smtpReady = Boolean(
      integrationStatus?.smtp.configured && !integrationStatus.smtp.hostLooksInvalid
    );
    const needsEmail = failedList.some((r) => r.emailStatus === 'failed' || r.emailStatus === 'pending');
    if (needsEmail && !gmailConnection.connected && !smtpReady) {
      throw new Error(
        gmailConnection.needsReconnect && gmailConnection.email
          ? `Återanslut ditt Google-konto (${gmailConnection.email}) under fliken Kopplingar innan du kör om misslyckade körningar.`
          : 'Anslut ditt Google-konto (Gmail) under fliken Kopplingar innan du kör om misslyckade e-postutskick.'
      );
    }
    let retried = 0;
    for (const run of failedList) {
      const seq = sequences.find((s) => s.id === run.sequenceId);
      if (!seq) continue;
      await runSequenceForContact(seq, resolveContactForRun(run), run, { skipDelay: true });
      retried += 1;
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
    showToast(`Körde om ${retried} misslyckade sekvenskörningar.`);
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <p className="text-sm text-slate-500">Laddar arbetsyta...</p>
      </div>
    );
  }

  if (!user) {
    return <SignInScreen />;
  }

  const emailReady =
    gmailConnection.connected ||
    Boolean(integrationStatus?.smtp.configured && !integrationStatus.smtp.hostLooksInvalid);
  const linkupConnected = Boolean(integrationStatus?.linkup.connected);
  const emailWindow = evaluateSendSchedule(sendSchedule, 'email');
  const scheduleSummaryText = sendSchedule.enabled
    ? `${formatAllowedDaysSummary(sendSchedule)} ${padHour(sendSchedule.startHour).slice(0, 2)}–${padHour(sendSchedule.endHour).slice(0, 2)}`
    : 'Alltid';

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 bg-white border-r border-slate-200 shrink-0">
        <div className="h-16 px-6 flex items-center border-b border-slate-100">
          <span className="text-base font-semibold tracking-tight text-slate-900 whitespace-nowrap">
            Mindwile Outreach
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map(({ key, label, icon: Icon }) => {
            const active = activeView === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setActiveView(key)}
                className={`w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#0F4C5C]/[0.08] text-[#0F4C5C]'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-100 space-y-3">
          <div className="text-xs space-y-1.5">
            <div className="flex items-center justify-between text-slate-600">
              <span>{gmailConnection.connected || gmailConnection.needsReconnect ? 'E-post (Gmail)' : 'E-post'}</span>
              <span className={emailReady ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                {emailReady ? 'Klar' : gmailConnection.needsReconnect ? 'Återanslut' : 'Ej kopplad'}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-600">
              <span>LinkedIn (Linkup)</span>
              <span className={linkupConnected ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                {linkupConnected ? 'Klar' : 'Ej kopplad'}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-600">
              <span className="truncate pr-2">Schema ({scheduleSummaryText})</span>
              <span className={emailWindow.allowed ? 'text-emerald-700 font-medium shrink-0' : 'text-amber-700 font-medium shrink-0'}>
                {emailWindow.allowed ? 'Öppet' : 'Pausat'}
              </span>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-900 truncate">{senderName}</p>
              <p className="text-[11px] font-mono text-slate-500 truncate">{senderEmail}</p>
            </div>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              aria-label="Logga ut"
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-64 bg-white h-full flex flex-col border-r border-slate-200 z-10">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-100">
              <span className="text-base font-semibold tracking-tight text-slate-900">
                Mindwile Outreach
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Stäng meny"
                className="p-1.5 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setActiveView(key);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg ${
                    activeView === key
                      ? 'bg-[#0F4C5C]/[0.08] text-[#0F4C5C]'
                      : 'text-slate-600'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{label}</span>
                </button>
              ))}
            </nav>
            <div className="p-4 border-t border-slate-100">
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="flex items-center gap-2 text-xs font-medium text-slate-600"
              >
                <LogOut className="w-4 h-4" />
                <span>Logga ut</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 bg-white border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Öppna meny"
              className="lg:hidden p-2 text-slate-600 hover:bg-slate-100 rounded-lg"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-400 hidden sm:inline">Mindwile</span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <h1 className="font-semibold text-slate-900 truncate">
                {VIEW_TITLES[activeView]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (user) void loadAllData(user);
                void refreshIntegrationStatus();
              }}
              aria-label="Uppdatera data"
              className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${dataLoading ? 'animate-spin' : ''}`} />
            </button>
            {contacts.length > 0 && activeView !== 'connections' && (
              <button
                type="button"
                onClick={() => {
                  const targets =
                    selectedContactIds.length > 0
                      ? contacts.filter((c) => selectedContactIds.includes(c.id))
                      : contacts.slice(0, 1);
                  setComposerContacts(targets);
                }}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Nytt utskick</span>
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 px-4 py-6 lg:px-8 lg:py-8 max-w-[1440px] w-full mx-auto">
          {activeView === 'contacts' && (
            <ContactsView
              contacts={contacts}
              loading={dataLoading}
              selectedIds={selectedContactIds}
              onToggleSelect={(id) =>
                setSelectedContactIds((prev) =>
                  prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                )
              }
              onSelectAll={setSelectedContactIds}
              onAddContact={handleAddContact}
              onUpdateContact={handleUpdateContact}
              onDeleteContact={handleDeleteContact}
              onBulkImport={handleBulkImport}
              onOpenComposer={(targetList) => setComposerContacts(targetList)}
            />
          )}

          {activeView === 'templates' && (
            <TemplatesView
              templates={templates}
              loading={dataLoading}
              onCreateTemplate={handleCreateTemplate}
              onUpdateTemplate={handleUpdateTemplate}
              onDeleteTemplate={handleDeleteTemplate}
              onAddStarterTemplates={handleAddStarterTemplates}
            />
          )}

          {activeView === 'sequences' && (
            <SequencesView
              sequences={sequences}
              runs={sequenceRuns}
              contacts={contacts}
              templates={templates}
              loading={dataLoading}
              gmailConnected={gmailConnection.connected}
              gmailEmail={gmailConnection.email}
              onConnectGmail={handleConnectGmail}
              integrationStatus={integrationStatus}
              sendSchedule={sendSchedule}
              onCreateSequence={handleCreateSequence}
              onUpdateSequence={handleUpdateSequence}
              onDeleteSequence={handleDeleteSequence}
              onStartSequence={handleStartSequence}
              onCheckWaitingRuns={handleCheckWaitingRuns}
              onMarkAccepted={handleMarkAccepted}
              onRunNextStepNow={handleRunNextStepNow}
              onForceFollowUpDm={handleForceFollowUpDm}
              onForceSendInvite={handleForceSendInvite}
              onRetryRun={handleRetryRun}
              onRetryFailedRuns={handleRetryFailedRuns}
              onDeleteRun={handleDeleteSequenceRun}
            />
          )}

          {activeView === 'history' && (
            <HistoryView
              messages={messages}
              loading={dataLoading}
              sendSchedule={sendSchedule}
              onDispatchMessage={handleDispatchExistingMessage}
              onDeleteMessage={handleDeleteMessage}
            />
          )}

          {activeView === 'schedule' && (
            <ScheduleView schedule={sendSchedule} onSaveSchedule={handleSaveSchedule} />
          )}

          {activeView === 'connections' && (
            <ConnectionsView
              status={integrationStatus}
              statusError={statusError}
              loading={statusLoading}
              gmailConnection={gmailConnection}
              onConnectGmail={handleConnectGmail}
              onDisconnectGmail={handleDisconnectGmail}
              onGmailExpired={handleGmailExpired}
              onRefreshStatus={refreshIntegrationStatus}
            />
          )}
        </main>
      </div>

      {/* Generate & Send Composer Modal */}
      {composerContacts && (
        <ComposerModal
          contacts={composerContacts}
          templates={templates}
          senderName={senderName}
          senderEmail={gmailConnection.email || senderEmail}
          gmailConnected={gmailConnection.connected}
          onGmailExpired={handleGmailExpired}
          integrationStatus={integrationStatus}
          sendSchedule={sendSchedule}
          onClose={() => setComposerContacts(null)}
          onRecordMessage={handleRecordMessage}
        />
      )}

      {/* Subtle Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 px-4 py-2.5 text-xs font-medium rounded-lg border shadow-sm transition-opacity ${
            toast.tone === 'error'
              ? 'bg-red-50 text-red-800 border-red-200'
              : 'bg-slate-900 text-white border-slate-800'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
