import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  GitBranch,
  Linkedin,
  Loader2,
  Mail,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import {
  CONNECTION_STATE_LABELS_SV,
  DELAY_UNIT_LABELS_SV,
  formatDelaySv,
  getSequenceSteps,
  LIMITS,
  MAX_SEQUENCE_STEPS,
  normalizeLinkedinUrl,
  parseStepLog,
  SEQUENCE_STAGE_LABELS_SV,
  SEQUENCE_STEP_TYPE_LABELS_SV,
  type ContactRecord,
  type DelayUnit,
  type IntegrationStatus,
  type SequenceRecord,
  type SequenceRunRecord,
  type SequenceRunStage,
  type SequenceStep,
  type SequenceStepType,
  type TemplateRecord,
} from '../shared/constants';
import { evaluateSendSchedule, type SendSchedule } from '../shared/schedule';

interface SequenceFormInput {
  name: string;
  steps: SequenceStep[];
  useAiPersonalization: boolean;
  autoFollowUpOnAccept: boolean;
}

interface SequencesViewProps {
  sequences: SequenceRecord[];
  runs: SequenceRunRecord[];
  contacts: ContactRecord[];
  templates: TemplateRecord[];
  loading: boolean;
  gmailConnected: boolean;
  gmailEmail?: string | null;
  onConnectGmail?: (loginHint?: string) => Promise<void>;
  integrationStatus: IntegrationStatus | null;
  sendSchedule: SendSchedule;
  onCreateSequence: (input: SequenceFormInput) => Promise<SequenceRecord>;
  onUpdateSequence: (id: string, input: SequenceFormInput) => Promise<void>;
  onDeleteSequence: (id: string) => Promise<void>;
  onStartSequence: (sequence: SequenceRecord, targets: ContactRecord[]) => Promise<void>;
  onCheckWaitingRuns: (targetRuns?: SequenceRunRecord[]) => Promise<void>;
  onMarkAccepted: (run: SequenceRunRecord) => Promise<void>;
  onRunNextStepNow: (run: SequenceRunRecord) => Promise<void>;
  onForceFollowUpDm: (run: SequenceRunRecord) => Promise<void>;
  onForceSendInvite: (run: SequenceRunRecord) => Promise<void>;
  onRetryRun: (run: SequenceRunRecord) => Promise<void>;
  onRetryFailedRuns: () => Promise<void>;
  onDeleteRun: (id: string) => Promise<void>;
}

const STAGE_TEXT_COLORS: Record<SequenceRunStage, string> = {
  pending: 'text-slate-600',
  email_sent: 'text-sky-700',
  awaiting_accept: 'text-amber-700',
  waiting_delay: 'text-sky-700',
  completed: 'text-emerald-700',
  paused_schedule: 'text-amber-700',
  failed: 'text-red-700',
};

const STEP_SHORT_LABELS: Record<SequenceStepType, string> = {
  email: 'E-post',
  linkedin_branch: 'LinkedIn-kontroll',
  linkedin_message: 'LinkedIn-DM',
  linkedin_invite: 'Förfrågan',
};

function makeStepId(): string {
  return `st_${Math.random().toString(36).slice(2, 10)}`;
}

function formatSwedishDateTime(date: Date): string {
  return date.toLocaleString('sv-SE', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatRelativeUntil(date: Date): string {
  const diffMs = date.getTime() - Date.now();
  if (diffMs <= 0) return 'Redo nu';
  const mins = Math.ceil(diffMs / 60000);
  if (mins < 60) return `Om ${mins} min`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return remMins > 0 ? `Om ${hours} tim ${remMins} min` : `Om ${hours} tim`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `Om ${days} d ${remHours} tim` : `Om ${days} d`;
}

function getStepIcon(type: SequenceStepType) {
  if (type === 'email') return Mail;
  if (type === 'linkedin_branch') return GitBranch;
  if (type === 'linkedin_invite') return UserPlus;
  return MessageSquare;
}

export function SequencesView({
  sequences,
  runs,
  contacts,
  templates,
  loading,
  gmailConnected,
  gmailEmail,
  onConnectGmail,
  integrationStatus,
  sendSchedule,
  onCreateSequence,
  onUpdateSequence,
  onDeleteSequence,
  onStartSequence,
  onCheckWaitingRuns,
  onMarkAccepted,
  onRunNextStepNow,
  onForceFollowUpDm,
  onForceSendInvite,
  onRetryRun,
  onRetryFailedRuns,
  onDeleteRun,
}: SequencesViewProps) {
  const smtpReady = Boolean(
    integrationStatus?.smtp.configured && !integrationStatus.smtp.hostLooksInvalid
  );
  const emailTemplates = useMemo(
    () => templates.filter((t) => t.channel === 'email'),
    [templates]
  );
  const inviteTemplates = useMemo(
    () => templates.filter((t) => t.channel === 'linkedin_invite'),
    [templates]
  );
  const dmTemplates = useMemo(
    () => templates.filter((t) => t.channel === 'linkedin_message'),
    [templates]
  );

  const [selectedId, setSelectedId] = useState<string | null>(sequences[0]?.id || null);
  const [isCreating, setIsCreating] = useState(false);

  const [name, setName] = useState('');
  const [steps, setSteps] = useState<SequenceStep[]>([]);
  const [useAiPersonalization, setUseAiPersonalization] = useState(true);
  const [autoFollowUpOnAccept, setAutoFollowUpOnAccept] = useState(true);

  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  // Start modal state
  const [launchModalSeq, setLaunchModalSeq] = useState<SequenceRecord | null>(null);
  const [pickedContactIds, setPickedContactIds] = useState<string[]>([]);
  const [launching, setLaunching] = useState(false);

  const activeSequence = useMemo(
    () => sequences.find((s) => s.id === selectedId) || null,
    [sequences, selectedId]
  );

  const emailReady =
    gmailConnected ||
    Boolean(integrationStatus?.smtp.configured && !integrationStatus.smtp.hostLooksInvalid);
  const linkupReady = Boolean(integrationStatus?.linkup.connected);
  const emailSchedule = evaluateSendSchedule(sendSchedule, 'email');
  const liSchedule = evaluateSendSchedule(sendSchedule, 'linkedin_invite');

  const nowMs = Date.now();
  const awaitingAcceptCount = runs.filter((r) => r.stage === 'awaiting_accept').length;
  const waitingDelayCount = runs.filter((r) => r.stage === 'waiting_delay').length;
  const readyDelayCount = runs.filter(
    (r) =>
      (r.stage === 'waiting_delay' || r.stage === 'paused_schedule') &&
      (!r.nextActionAt || r.nextActionAt.getTime() <= nowMs)
  ).length;
  const completedRunsCount = runs.filter((r) => r.stage === 'completed').length;
  const failedRunsCount = runs.filter((r) => r.stage === 'failed').length;
  const checkableCount = awaitingAcceptCount + readyDelayCount;

  function loadIntoEditor(seq: SequenceRecord) {
    setIsCreating(false);
    setSelectedId(seq.id);
    setName(seq.name);
    setSteps(getSequenceSteps(seq).map((s) => ({ ...s })));
    setUseAiPersonalization(seq.useAiPersonalization);
    setAutoFollowUpOnAccept(seq.autoFollowUpOnAccept);
    setEditorError(null);
  }

  function startNewSequence() {
    setIsCreating(true);
    setSelectedId(null);
    setName('E-post + LinkedIn-flöde');
    setSteps([
      {
        id: makeStepId(),
        type: 'email',
        templateId: emailTemplates[0]?.id || '',
        delayAmount: 0,
        delayUnit: 'minutes',
      },
      {
        id: makeStepId(),
        type: 'linkedin_branch',
        templateId: dmTemplates[0]?.id || '',
        inviteTemplateId: inviteTemplates[0]?.id || '',
        delayAmount: 2,
        delayUnit: 'hours',
      },
      {
        id: makeStepId(),
        type: 'linkedin_message',
        templateId: dmTemplates[0]?.id || '',
        delayAmount: 1,
        delayUnit: 'days',
        onlyIfInvited: true,
      },
    ]);
    setUseAiPersonalization(true);
    setAutoFollowUpOnAccept(true);
    setEditorError(null);
  }

  function addStep(type: SequenceStepType) {
    if (steps.length >= MAX_SEQUENCE_STEPS) return;
    const prev = steps[steps.length - 1];
    const defaultDelay = steps.length === 0 ? 0 : type === 'linkedin_branch' ? 2 : 2;
    const defaultUnit: DelayUnit =
      steps.length === 0 ? 'minutes' : type === 'linkedin_branch' ? 'hours' : 'days';
    const next: SequenceStep = {
      id: makeStepId(),
      type,
      templateId:
        type === 'email'
          ? emailTemplates[0]?.id || ''
          : type === 'linkedin_invite'
          ? inviteTemplates[0]?.id || ''
          : dmTemplates[0]?.id || '',
      inviteTemplateId: type === 'linkedin_branch' ? inviteTemplates[0]?.id || '' : '',
      delayAmount: defaultDelay,
      delayUnit: defaultUnit,
      onlyIfInvited:
        type === 'linkedin_message' &&
        (prev?.type === 'linkedin_branch' || prev?.type === 'linkedin_invite'),
    };
    setSteps((curr) => [...curr, next]);
  }

  function updateStep(index: number, patch: Partial<SequenceStep>) {
    setSteps((curr) =>
      curr.map((step, i) => {
        if (i !== index) return step;
        const updated: SequenceStep = { ...step, ...patch };
        if (patch.type && patch.type !== step.type) {
          if (patch.type === 'email') {
            updated.templateId = emailTemplates[0]?.id || '';
            updated.inviteTemplateId = '';
            updated.onlyIfInvited = false;
          } else if (patch.type === 'linkedin_invite') {
            updated.templateId = inviteTemplates[0]?.id || '';
            updated.inviteTemplateId = '';
            updated.onlyIfInvited = false;
          } else if (patch.type === 'linkedin_message') {
            updated.templateId = dmTemplates[0]?.id || '';
            updated.inviteTemplateId = '';
          } else if (patch.type === 'linkedin_branch') {
            updated.templateId = dmTemplates[0]?.id || '';
            updated.inviteTemplateId = inviteTemplates[0]?.id || '';
            updated.onlyIfInvited = false;
          }
        }
        return updated;
      })
    );
  }

  function moveStep(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= steps.length) return;
    setSteps((curr) => {
      const copy = [...curr];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      if (target === 0) {
        copy[0] = { ...copy[0], delayAmount: 0 };
      }
      return copy;
    });
  }

  function removeStep(index: number) {
    if (steps.length <= 1) return;
    setSteps((curr) => {
      const next = curr.filter((_, i) => i !== index);
      if (next[0]) {
        next[0] = { ...next[0], delayAmount: 0 };
      }
      return next;
    });
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setEditorError(null);
    if (!name.trim()) {
      setEditorError('Ange ett namn på sekvensen.');
      return;
    }
    if (steps.length === 0) {
      setEditorError('Lägg till minst ett steg i sekvensen.');
      return;
    }

    for (let i = 0; i < steps.length; i += 1) {
      const s = steps[i];
      if (s.type === 'email' && !s.templateId) {
        setEditorError(`Steg ${i + 1}: välj en e-postmall.`);
        return;
      }
      if (s.type === 'linkedin_message' && !s.templateId) {
        setEditorError(`Steg ${i + 1}: välj en LinkedIn-meddelandemall.`);
        return;
      }
      if (s.type === 'linkedin_invite' && !s.templateId) {
        setEditorError(`Steg ${i + 1}: välj en mall för kontaktförfrågan.`);
        return;
      }
      if (s.type === 'linkedin_branch' && !s.templateId && !s.inviteTemplateId) {
        setEditorError(`Steg ${i + 1}: välj minst en DM- eller kontaktförfrågningsmall.`);
        return;
      }
    }

    const normalizedSteps = steps.map((s, idx) => ({
      ...s,
      delayAmount: idx === 0 ? 0 : Math.max(0, Math.min(999, Math.floor(s.delayAmount || 0))),
    }));

    setSaving(true);
    try {
      const payload: SequenceFormInput = {
        name: name.trim(),
        steps: normalizedSteps,
        useAiPersonalization,
        autoFollowUpOnAccept,
      };
      if (isCreating || !selectedId) {
        const created = await onCreateSequence(payload);
        setIsCreating(false);
        setSelectedId(created.id);
        setSteps(created.steps);
      } else {
        await onUpdateSequence(selectedId, payload);
        setSteps(normalizedSteps);
      }
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Kunde inte spara sekvensen.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteCurrent() {
    if (!selectedId) return;
    await onDeleteSequence(selectedId);
    setSelectedId(null);
    setIsCreating(false);
  }

  const enrolledRunByContactId = useMemo(() => {
    const map = new Map<string, SequenceRunRecord>();
    if (!launchModalSeq) return map;
    const seqRuns = runs.filter((r) => r.sequenceId === launchModalSeq.id);
    for (const c of contacts) {
      const cleanEmail = c.email.trim().toLowerCase();
      const cleanLi = normalizeLinkedinUrl(c.linkedinUrl);
      const match = seqRuns.find((r) => {
        if (r.contactId === c.id) return true;
        if (cleanEmail && r.contactEmail.trim().toLowerCase() === cleanEmail) return true;
        if (cleanLi && normalizeLinkedinUrl(r.contactLinkedinUrl) === cleanLi) return true;
        return false;
      });
      if (match) map.set(c.id, match);
    }
    return map;
  }, [launchModalSeq, runs, contacts]);

  const eligibleLaunchContacts = useMemo(
    () => contacts.filter((c) => !enrolledRunByContactId.has(c.id)),
    [contacts, enrolledRunByContactId]
  );

  function openLaunchModal(seq: SequenceRecord) {
    setActionFeedback(null);
    setLaunchModalSeq(seq);
    setPickedContactIds([]);
  }

  async function handleConfirmLaunch() {
    if (!launchModalSeq || pickedContactIds.length === 0) return;
    const targets = contacts.filter(
      (c) => pickedContactIds.includes(c.id) && !enrolledRunByContactId.has(c.id)
    );
    if (targets.length === 0) return;
    setLaunching(true);
    setActionFeedback(null);
    try {
      await onStartSequence(launchModalSeq, targets);
      setLaunchModalSeq(null);
      setPickedContactIds([]);
      setActionFeedback({
        ok: true,
        text: `Sekvensen bearbetades för ${targets.length} ${targets.length === 1 ? 'kontakt' : 'kontakter'}. Se status och väntetider nedan.`,
      });
    } catch (err) {
      setActionFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Kunde inte starta sekvensen.',
      });
    } finally {
      setLaunching(false);
    }
  }

  async function runBusy(key: string, fn: () => Promise<void>) {
    setBusyAction(key);
    setActionFeedback(null);
    try {
      await fn();
    } catch (err) {
      setActionFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Åtgärden misslyckades.',
      });
    } finally {
      setBusyAction(null);
    }
  }

  function getSequenceSummary(seq: SequenceRecord): string {
    const seqSteps = getSequenceSteps(seq);
    return seqSteps.map((s) => STEP_SHORT_LABELS[s.type]).join(' → ');
  }

  const showEditor = isCreating || Boolean(selectedId);

  return (
    <div className="space-y-8">
      {/* Builder layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Saved sequences */}
        <div className="lg:col-span-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              Sekvenser <span className="text-slate-400 font-mono tabular-nums ml-1">{sequences.length}</span>
            </h2>
            <button
              type="button"
              onClick={startNewSequence}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Ny sekvens</span>
            </button>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden">
            {loading ? (
              <div className="p-5 space-y-3">
                {[1, 2].map((i) => (
                  <div key={i} className="h-12 bg-slate-100 rounded animate-pulse" />
                ))}
              </div>
            ) : sequences.length === 0 ? (
              <div className="p-6 text-center">
                <GitBranch className="w-6 h-6 text-slate-300 mx-auto" />
                <p className="mt-3 text-sm font-medium text-slate-900">Inga sekvenser ännu</p>
                <p className="mt-1 text-xs text-slate-500">
                  Bygg flerstegsflöden med egna väntetider mellan e-post, LinkedIn-förfrågan och uppföljningar.
                </p>
                <button
                  type="button"
                  onClick={startNewSequence}
                  className="mt-4 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Skapa första sekvensen
                </button>
              </div>
            ) : (
              sequences.map((seq) => {
                const active = !isCreating && selectedId === seq.id;
                const stepCount = getSequenceSteps(seq).length;
                return (
                  <button
                    key={seq.id}
                    type="button"
                    onClick={() => loadIntoEditor(seq)}
                    className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                      active ? 'bg-[#0F4C5C]/[0.06]' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className={`text-sm font-medium truncate ${active ? 'text-[#0F4C5C]' : 'text-slate-900'}`}>
                        {seq.name}
                      </p>
                      <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                        {stepCount} steg
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500 truncate">
                      {getSequenceSummary(seq)}
                    </p>
                  </button>
                );
              })
            )}
          </div>

          {/* Environment readiness note */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 text-xs space-y-1.5">
            <p className="font-medium text-slate-700 mb-2">Förutsättningar</p>
            <div className="flex items-center justify-between text-slate-600">
              <span>E-post (Gmail / SMTP)</span>
              <span className={emailReady ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                {emailReady ? 'Klar' : 'Ej kopplad'}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-600">
              <span>LinkedIn (Linkup)</span>
              <span className={linkupReady ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                {linkupReady ? 'Klar' : 'Ej kopplad'}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-600">
              <span>Utskickstider</span>
              <span className={emailSchedule.allowed && liSchedule.allowed ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                {emailSchedule.allowed && liSchedule.allowed ? 'Öppet nu' : 'Pausat nu'}
              </span>
            </div>
          </div>
        </div>

        {/* Right: Multi-step flow editor */}
        <div className="lg:col-span-8">
          {!showEditor ? (
            <div className="bg-white border border-slate-200 rounded-xl px-8 py-14 text-center">
              <GitBranch className="w-7 h-7 text-slate-300 mx-auto" />
              <h3 className="mt-3 text-base font-medium text-slate-900">
                Bygg flerstegssekvenser med väntetider
              </h3>
              <p className="mt-2 text-sm text-slate-500 max-w-md mx-auto">
                Lägg till valfritt antal steg för e-post och LinkedIn, kontrollera anslutningsstatus automatiskt och välj exakt hur länge sekvensen ska vänta mellan varje steg — till exempel efter att en kontaktförfrågan accepterats.
              </p>
              <button
                type="button"
                onClick={startNewSequence}
                className="mt-6 px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] transition-colors cursor-pointer"
              >
                Skapa ny sekvens
              </button>
            </div>
          ) : (
            <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
                <h3 className="text-base font-semibold text-slate-900">
                  {isCreating ? 'Ny sekvens' : 'Redigera sekvens'}
                </h3>
                <div className="flex items-center gap-2">
                  {!isCreating && activeSequence && (
                    <>
                      <button
                        type="button"
                        onClick={() => openLaunchModal(activeSequence)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] transition-colors cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>Starta för kontakter</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteCurrent()}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:text-red-700 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Ta bort</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Sekvensnamn *
                </label>
                <input
                  type="text"
                  required
                  maxLength={LIMITS.NAME_MAX}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="T.ex. Introduktion: E-post + LinkedIn + uppföljningar"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                />
              </div>

              {/* Dynamic Steps Timeline */}
              <div className="space-y-3">
                {steps.map((step, index) => {
                  const Icon = getStepIcon(step.type);
                  const prevStep = index > 0 ? steps[index - 1] : null;
                  const followsInvite =
                    prevStep?.type === 'linkedin_branch' || prevStep?.type === 'linkedin_invite';

                  return (
                    <div key={step.id} className="space-y-3">
                      {/* Delay connector between steps */}
                      {index > 0 && (
                        <div className="flex flex-wrap items-center gap-2.5 pl-4 py-1 border-l-2 border-slate-200 ml-5">
                          <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="text-xs text-slate-600">Vänta</span>
                          <input
                            type="number"
                            min={0}
                            max={999}
                            value={step.delayAmount}
                            onChange={(e) =>
                              updateStep(index, {
                                delayAmount: Math.max(
                                  0,
                                  Math.min(999, Math.floor(Number(e.target.value) || 0))
                                ),
                              })
                            }
                            aria-label={`Väntetid före steg ${index + 1}`}
                            className="w-16 px-2 py-1 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                          />
                          <select
                            value={step.delayUnit}
                            onChange={(e) =>
                              updateStep(index, { delayUnit: e.target.value as DelayUnit })
                            }
                            aria-label={`Tidsenhet före steg ${index + 1}`}
                            className="px-2 py-1 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                          >
                            {(['minutes', 'hours', 'days'] as DelayUnit[]).map((u) => (
                              <option key={u} value={u}>
                                {DELAY_UNIT_LABELS_SV[u]}
                              </option>
                            ))}
                          </select>
                          <span className="text-xs text-slate-500">
                            {followsInvite
                              ? 'efter accepterad förfrågan'
                              : 'efter föregående steg'}
                            {step.delayAmount === 0 ? ' (direkt)' : ''}
                          </span>
                        </div>
                      )}

                      {/* Step Card */}
                      <div className="p-4 border border-slate-200 rounded-lg bg-slate-50/40 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span className="inline-flex items-center justify-center w-6 h-6 text-[11px] font-mono font-semibold tabular-nums rounded-md bg-white border border-slate-200 text-slate-700 shrink-0">
                              {index + 1}
                            </span>
                            <Icon className="w-4 h-4 text-[#0F4C5C] shrink-0" />
                            <select
                              value={step.type}
                              onChange={(e) =>
                                updateStep(index, { type: e.target.value as SequenceStepType })
                              }
                              aria-label={`Typ för steg ${index + 1}`}
                              className="min-w-0 max-w-full px-2.5 py-1.5 text-xs font-medium text-slate-900 bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                            >
                              {(Object.keys(SEQUENCE_STEP_TYPE_LABELS_SV) as SequenceStepType[]).map(
                                (st) => (
                                  <option key={st} value={st}>
                                    {SEQUENCE_STEP_TYPE_LABELS_SV[st]}
                                  </option>
                                )
                              )}
                            </select>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={index === 0}
                              onClick={() => moveStep(index, -1)}
                              aria-label={`Flytta steg ${index + 1} uppåt`}
                              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-white rounded-md disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={index === steps.length - 1}
                              onClick={() => moveStep(index, 1)}
                              aria-label={`Flytta steg ${index + 1} nedåt`}
                              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-white rounded-md disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={steps.length <= 1}
                              onClick={() => removeStep(index)}
                              aria-label={`Ta bort steg ${index + 1}`}
                              className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md disabled:opacity-30 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Step Body Controls */}
                        {step.type === 'email' && (
                          <div className="space-y-1.5">
                            <select
                              value={step.templateId}
                              onChange={(e) => updateStep(index, { templateId: e.target.value })}
                              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                            >
                              <option value="">Välj e-postmall...</option>
                              {emailTemplates.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.name}
                                </option>
                              ))}
                            </select>
                            {emailTemplates.length === 0 && (
                              <p className="text-[11px] text-amber-700">
                                Skapa en e-postmall under fliken Mallar först.
                              </p>
                            )}
                          </div>
                        )}

                        {step.type === 'linkedin_message' && (
                          <div className="space-y-2.5">
                            <select
                              value={step.templateId}
                              onChange={(e) => updateStep(index, { templateId: e.target.value })}
                              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                            >
                              <option value="">Välj LinkedIn-meddelandemall...</option>
                              {dmTemplates.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.name}
                                </option>
                              ))}
                            </select>
                            <label className="flex items-start gap-2 text-[11px] text-slate-600 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(step.onlyIfInvited)}
                                onChange={(e) =>
                                  updateStep(index, { onlyIfInvited: e.target.checked })
                                }
                                className="mt-0.5 rounded border-slate-300 text-[#0F4C5C] focus:ring-[#0F4C5C]"
                              />
                              <span>
                                Endast om kontaktförfrågan skickades (hoppa över om ni redan var connectade och DM gick ut i kontrollsteget)
                              </span>
                            </label>
                            {dmTemplates.length === 0 && (
                              <p className="text-[11px] text-amber-700">
                                Skapa en LinkedIn-meddelandemall under fliken Mallar först.
                              </p>
                            )}
                          </div>
                        )}

                        {step.type === 'linkedin_invite' && (
                          <div className="space-y-1.5">
                            <select
                              value={step.templateId}
                              onChange={(e) => updateStep(index, { templateId: e.target.value })}
                              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                            >
                              <option value="">Välj mall för kontaktförfrågan...</option>
                              {inviteTemplates.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.name}
                                </option>
                              ))}
                            </select>
                            <p className="text-[11px] text-slate-500">
                              Sekvensen pausar sedan och väntar på att mottagaren accepterar innan nästa steg startar.
                            </p>
                          </div>
                        )}

                        {step.type === 'linkedin_branch' && (
                          <div className="space-y-2.5">
                            <p className="text-[11px] text-slate-600">
                              Kontrollerar status via <span className="font-mono">linkupapi.com</span> och väljer väg automatiskt:
                            </p>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              <div className="p-3 border border-emerald-200 bg-emerald-50/40 rounded-lg space-y-2">
                                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-800">
                                  <UserCheck className="w-3.5 h-3.5 shrink-0" />
                                  <span>Om redan connectade → skicka DM</span>
                                </div>
                                <select
                                  value={step.templateId}
                                  onChange={(e) => updateStep(index, { templateId: e.target.value })}
                                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                                >
                                  <option value="">Välj DM-mall...</option>
                                  {dmTemplates.map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {t.name}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="p-3 border border-slate-200 bg-white rounded-lg space-y-2">
                                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-800">
                                  <UserPlus className="w-3.5 h-3.5 text-[#0F4C5C] shrink-0" />
                                  <span>Om ej connectade → skicka förfrågan</span>
                                </div>
                                <select
                                  value={step.inviteTemplateId || ''}
                                  onChange={(e) =>
                                    updateStep(index, { inviteTemplateId: e.target.value })
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                                >
                                  <option value="">Välj mall för förfrågan...</option>
                                  {inviteTemplates.map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {t.name}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}

                {/* Add Step Toolbar */}
                <div className="pt-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-slate-500 mr-1">
                      Lägg till steg ({steps.length}/{MAX_SEQUENCE_STEPS}):
                    </span>
                    <button
                      type="button"
                      disabled={steps.length >= MAX_SEQUENCE_STEPS}
                      onClick={() => addStep('email')}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                    >
                      <Mail className="w-3.5 h-3.5 text-[#0F4C5C]" />
                      <span>+ E-post</span>
                    </button>
                    <button
                      type="button"
                      disabled={steps.length >= MAX_SEQUENCE_STEPS}
                      onClick={() => addStep('linkedin_branch')}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                    >
                      <GitBranch className="w-3.5 h-3.5 text-[#0F4C5C]" />
                      <span>+ LinkedIn-kontroll</span>
                    </button>
                    <button
                      type="button"
                      disabled={steps.length >= MAX_SEQUENCE_STEPS}
                      onClick={() => addStep('linkedin_message')}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                    >
                      <MessageSquare className="w-3.5 h-3.5 text-[#0F4C5C]" />
                      <span>+ LinkedIn-DM</span>
                    </button>
                    <button
                      type="button"
                      disabled={steps.length >= MAX_SEQUENCE_STEPS}
                      onClick={() => addStep('linkedin_invite')}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                    >
                      <UserPlus className="w-3.5 h-3.5 text-[#0F4C5C]" />
                      <span>+ Förfrågan</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Options */}
              <div className="space-y-2.5 pt-3 border-t border-slate-100">
                <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useAiPersonalization}
                    onChange={(e) => setUseAiPersonalization(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-[#0F4C5C] focus:ring-[#0F4C5C]"
                  />
                  <span>
                    <span className="font-medium text-slate-900">Personalisera med AI</span> — anpassa varje mejl och LinkedIn-meddelande utifrån kontaktens företag och roll.
                  </span>
                </label>
                <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoFollowUpOnAccept}
                    onChange={(e) => setAutoFollowUpOnAccept(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-[#0F4C5C] focus:ring-[#0F4C5C]"
                  />
                  <span>
                    <span className="font-medium text-slate-900">Fortsätt flödet efter accepterad förfrågan</span> — väntar inställd fördröjning efter bekräftad accept och skickar nästa steg inom dina utskickstider.
                  </span>
                </label>
                <p className="text-[11px] text-slate-500 pt-1">
                  Steg med väntetid och accepterade förfrågningar kontrolleras och körs när du klickar på <strong>Kör redo steg &amp; kolla accepterade</strong> nedan. Inga dolda bakgrundsutskick görs när fliken är stängd.
                </p>
              </div>

              {editorError && (
                <p className="text-xs text-red-700" role="alert">
                  {editorError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {saving ? 'Sparar...' : isCreating ? 'Skapa sekvens' : 'Spara sekvens'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      {/* Runs monitor */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Sekvenskörningar</h2>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {awaitingAcceptCount} väntar på accept · {waitingDelayCount} väntar på fördröjning
              {readyDelayCount > 0 ? ` (${readyDelayCount} redo nu)` : ''} · {completedRunsCount} klara · {failedRunsCount} misslyckade
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            {failedRunsCount > 0 && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runBusy('retry_failed', () => onRetryFailedRuns())}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${busyAction === 'retry_failed' ? 'animate-spin' : ''}`} />
                <span>Kör om misslyckade ({failedRunsCount})</span>
              </button>
            )}
            <button
              type="button"
              disabled={busyAction !== null || checkableCount === 0}
              onClick={() => void runBusy('check_all', () => onCheckWaitingRuns())}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'check_all' ? 'animate-spin' : ''}`} />
              <span>Kör redo steg &amp; kolla accepterade</span>
            </button>
          </div>
        </div>

        {!gmailConnected && !smtpReady && (
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800 flex flex-wrap items-center justify-between gap-2">
            <span>
              E-post är inte ansluten just nu{gmailEmail ? ` (${gmailEmail})` : ''}. Anslut Gmail innan du startar eller kör om sekvenser med e-post.
            </span>
            {onConnectGmail && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runBusy('reconnect_gmail', () => onConnectGmail(gmailEmail || undefined))}
                className="px-3 py-1.5 text-xs font-medium text-amber-900 bg-white border border-amber-300 rounded-md hover:bg-amber-100/60 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
              >
                {busyAction === 'reconnect_gmail' ? 'Ansluter...' : gmailEmail ? `Återanslut ${gmailEmail}` : 'Anslut Gmail'}
              </button>
            )}
          </div>
        )}

        {actionFeedback && (
          <p className={`text-xs ${actionFeedback.ok ? 'text-emerald-700' : 'text-red-700'}`} role="status">
            {actionFeedback.text}
          </p>
        )}

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {runs.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-slate-900">Inga aktiva sekvenskörningar ännu</p>
              <p className="mt-1 text-xs text-slate-500">
                Välj en sparad sekvens ovan och klicka på <strong>Starta för kontakter</strong>.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 pl-4 pr-3">Kontakt</th>
                    <th className="py-3 px-3">Sekvens</th>
                    <th className="py-3 px-3">Framsteg &amp; logg</th>
                    <th className="py-3 px-3">Status &amp; tidplan</th>
                    <th className="py-3 pl-3 pr-4 text-right">Åtgärder</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {runs.map((run) => {
                    const rowBusy = busyAction === run.id;
                    const logEntries = parseStepLog(run.stepLogJson);
                    const isExpanded = expandedRunId === run.id;
                    const displayedStep =
                      run.stage === 'completed'
                        ? run.totalSteps
                        : Math.min(run.totalSteps, run.currentStepIndex + 1);
                    const isDue =
                      Boolean(run.nextActionAt) &&
                      (run.nextActionAt as Date).getTime() <= nowMs;

                    return (
                      <tr key={run.id} className="hover:bg-slate-50/70 align-top">
                        <td className="py-3 pl-4 pr-3">
                          <p className="font-medium text-slate-900">{run.contactName}</p>
                          <p className="font-mono text-slate-500 truncate max-w-[190px]">
                            {run.contactEmail || run.contactLinkedinUrl || '—'}
                          </p>
                        </td>
                        <td className="py-3 px-3 text-slate-600">
                          <p className="truncate max-w-[160px]">{run.sequenceName}</p>
                          <p className="text-[11px] text-slate-400">
                            {CONNECTION_STATE_LABELS_SV[run.connectionState]}
                          </p>
                        </td>
                        <td className="py-3 px-3 text-slate-600 space-y-1">
                          <div className="flex items-center gap-2 whitespace-nowrap">
                            <span className="font-medium text-slate-800 font-mono tabular-nums">
                              Steg {displayedStep} av {run.totalSteps}
                            </span>
                            {logEntries.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setExpandedRunId(isExpanded ? null : run.id)}
                                className="inline-flex items-center gap-0.5 text-[11px] text-[#0F4C5C] hover:underline cursor-pointer"
                              >
                                <span>{logEntries.length} händelser</span>
                                {isExpanded ? (
                                  <ChevronUp className="w-3 h-3" />
                                ) : (
                                  <ChevronDown className="w-3 h-3" />
                                )}
                              </button>
                            )}
                          </div>
                          {logEntries.length > 0 && !isExpanded && (
                            <p className="text-[11px] text-slate-500 max-w-[240px] truncate">
                              {logEntries[logEntries.length - 1].detail}
                            </p>
                          )}
                          {isExpanded && logEntries.length > 0 && (
                            <ul className="mt-1 space-y-1 border-l border-slate-200 pl-2.5 text-[11px] text-slate-600 max-w-[260px]">
                              {logEntries.map((entry, idx) => (
                                <li key={`${entry.at}-${idx}`}>
                                  <span className="font-mono text-slate-400">
                                    Steg {entry.stepIndex + 1}:
                                  </span>{' '}
                                  {entry.detail}
                                </li>
                              ))}
                            </ul>
                          )}
                        </td>
                        <td className="py-3 px-3 space-y-1">
                          <span className={`font-medium whitespace-nowrap ${STAGE_TEXT_COLORS[run.stage]}`}>
                            {SEQUENCE_STAGE_LABELS_SV[run.stage]}
                          </span>
                          {run.acceptedAt && (
                            <p className="text-[11px] text-emerald-700 font-mono tabular-nums">
                              Accepterad: {formatSwedishDateTime(run.acceptedAt)}
                            </p>
                          )}
                          {run.nextActionAt && (run.stage === 'waiting_delay' || run.stage === 'paused_schedule') && (
                            <p className={`text-[11px] font-mono tabular-nums ${isDue ? 'text-emerald-700 font-medium' : 'text-slate-500'}`}>
                              Nästa steg: {formatSwedishDateTime(run.nextActionAt)} ({formatRelativeUntil(run.nextActionAt)})
                            </p>
                          )}
                          {run.lastError && (
                            <p className="text-[11px] text-red-700 max-w-[260px] leading-relaxed">
                              {run.lastError}
                            </p>
                          )}
                        </td>
                        <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            {run.stage === 'awaiting_accept' && (
                              <>
                                <button
                                  type="button"
                                  disabled={rowBusy}
                                  onClick={() =>
                                    void runBusy(run.id, () => onCheckWaitingRuns([run]))
                                  }
                                  className="px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                                >
                                  {rowBusy ? 'Kollar...' : 'Kolla accept'}
                                </button>
                                <button
                                  type="button"
                                  disabled={rowBusy}
                                  onClick={() => void runBusy(run.id, () => onMarkAccepted(run))}
                                  className="px-2.5 py-1.5 text-[11px] font-medium text-white bg-[#0F4C5C] rounded-md hover:bg-[#0B3B48] cursor-pointer"
                                >
                                  Accepterad
                                </button>
                              </>
                            )}
                            {run.stage === 'waiting_delay' && (
                              <button
                                type="button"
                                disabled={rowBusy}
                                onClick={() => void runBusy(run.id, () => onRunNextStepNow(run))}
                                className="px-2.5 py-1.5 text-[11px] font-medium text-white bg-[#0F4C5C] rounded-md hover:bg-[#0B3B48] cursor-pointer"
                              >
                                {rowBusy ? 'Kör...' : 'Kör nu (hoppa väntetid)'}
                              </button>
                            )}
                            {run.stage === 'failed' && run.connectionState === 'unknown' && (
                              <>
                                <button
                                  type="button"
                                  disabled={rowBusy}
                                  onClick={() =>
                                    void runBusy(run.id, () => onForceSendInvite(run))
                                  }
                                  className="px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                                >
                                  Skicka förfrågan
                                </button>
                                <button
                                  type="button"
                                  disabled={rowBusy}
                                  onClick={() =>
                                    void runBusy(run.id, () => onForceFollowUpDm(run))
                                  }
                                  className="px-2.5 py-1.5 text-[11px] font-medium text-white bg-[#0F4C5C] rounded-md hover:bg-[#0B3B48] cursor-pointer"
                                >
                                  Skicka DM
                                </button>
                              </>
                            )}
                            {(run.stage === 'failed' || run.stage === 'paused_schedule') && (
                              <button
                                type="button"
                                disabled={rowBusy}
                                onClick={() => void runBusy(run.id, () => onRetryRun(run))}
                                className="px-2.5 py-1.5 text-[11px] font-medium text-[#0F4C5C] bg-[#0F4C5C]/[0.07] hover:bg-[#0F4C5C]/[0.14] rounded-md cursor-pointer"
                              >
                                {rowBusy ? 'Kör...' : 'Kör igen'}
                              </button>
                            )}
                            <button
                              type="button"
                              aria-label={`Ta bort körning för ${run.contactName}`}
                              onClick={() => void onDeleteRun(run.id)}
                              className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Launch sequence modal */}
      {launchModalSeq && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 px-4 py-6">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-slate-900 truncate">
                  Starta: {launchModalSeq.name}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {getSequenceSteps(launchModalSeq)
                    .map((s, idx) =>
                      idx === 0 || s.delayAmount === 0
                        ? STEP_SHORT_LABELS[s.type]
                        : `(${formatDelaySv(s.delayAmount, s.delayUnit)}) ${STEP_SHORT_LABELS[s.type]}`
                    )
                    .join(' → ')}
                </p>
              </div>
              <button
                type="button"
                disabled={launching}
                onClick={() => setLaunchModalSeq(null)}
                aria-label="Stäng"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {(!emailSchedule.allowed || !liSchedule.allowed) && (
                <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 leading-relaxed">
                  {(!emailSchedule.allowed ? emailSchedule.reason : liSchedule.reason) ||
                    'Utanför dina inställda utskickstider.'}{' '}
                  Körningar sparas som <strong>Pausad (utanför schema)</strong> så du kan starta dem när fönstret öppnar.
                </p>
              )}

              <div className="flex items-center justify-between text-xs text-slate-600 gap-2">
                <span className="tabular-nums">
                  Välj kontakter ({pickedContactIds.length} valda
                  {enrolledRunByContactId.size > 0
                    ? ` · ${enrolledRunByContactId.size} redan i sekvensen`
                    : ''}
                  )
                </span>
                {eligibleLaunchContacts.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setPickedContactIds(
                        pickedContactIds.length === eligibleLaunchContacts.length
                          ? []
                          : eligibleLaunchContacts.map((c) => c.id)
                      )
                    }
                    className="font-medium text-[#0F4C5C] hover:underline cursor-pointer whitespace-nowrap"
                  >
                    {pickedContactIds.length === eligibleLaunchContacts.length
                      ? 'Avmarkera alla'
                      : 'Välj alla tillgängliga'}
                  </button>
                )}
              </div>

              {contacts.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">
                  Lägg till eller importera kontakter under fliken <strong>Kontakter</strong> först.
                </p>
              ) : (
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-64 overflow-y-auto">
                  {contacts.map((c) => {
                    const existingRun = enrolledRunByContactId.get(c.id);
                    const alreadyInSeq = Boolean(existingRun);
                    const checked = !alreadyInSeq && pickedContactIds.includes(c.id);
                    return (
                      <label
                        key={c.id}
                        className={`flex items-center gap-3 px-3.5 py-2.5 text-xs ${
                          alreadyInSeq
                            ? 'bg-slate-50/80 opacity-65 cursor-not-allowed'
                            : checked
                            ? 'bg-[#0F4C5C]/[0.04] cursor-pointer hover:bg-slate-50'
                            : 'cursor-pointer hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={alreadyInSeq}
                          onChange={() => {
                            if (alreadyInSeq) return;
                            setPickedContactIds((prev) =>
                              prev.includes(c.id)
                                ? prev.filter((id) => id !== c.id)
                                : [...prev, c.id]
                            );
                          }}
                          className="rounded border-slate-300 text-[#0F4C5C] focus:ring-[#0F4C5C] disabled:opacity-50"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="font-medium text-slate-900 truncate">{c.name}</p>
                          <p className="font-mono text-slate-500 truncate">
                            {[c.email, c.linkedinUrl ? 'LinkedIn' : ''].filter(Boolean).join(' · ') || 'Saknar uppgifter'}
                          </p>
                        </div>
                        {alreadyInSeq ? (
                          <span className="text-[11px] font-medium text-slate-500 shrink-0 text-right">
                            Redan i sekvensen{existingRun ? ` · ${SEQUENCE_STAGE_LABELS_SV[existingRun.stage]}` : ''}
                          </span>
                        ) : (
                          <>
                            {c.linkedinUrl && <Linkedin className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                            {c.email && <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                          </>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={launching}
                  onClick={() => setLaunchModalSeq(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  Avbryt
                </button>
                <button
                  type="button"
                  disabled={launching || pickedContactIds.length === 0}
                  onClick={() => void handleConfirmLaunch()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {launching ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {launching ? 'Kör sekvens...' : `Starta för ${pickedContactIds.length} kontakter`}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
