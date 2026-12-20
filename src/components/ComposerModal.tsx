import { useMemo, useState } from 'react';
import { Check, Loader2, Send, Sparkles, X } from 'lucide-react';
import {
  generateOutreachMessage,
  sendEmailMessage,
  sendLinkupMessage,
} from '../lib/api';
import { sendEmailViaGmail } from '../lib/gmail';
import {
  CHANNEL_LABELS_SV,
  type ContactRecord,
  type IntegrationStatus,
  type MessageStatus,
  type OutreachChannel,
  type TemplateRecord,
} from '../shared/constants';
import { evaluateSendSchedule, type SendSchedule } from '../shared/schedule';

interface ComposerModalProps {
  contacts: ContactRecord[];
  templates: TemplateRecord[];
  senderName: string;
  senderEmail: string;
  gmailConnected: boolean;
  onGmailExpired: () => void;
  integrationStatus: IntegrationStatus | null;
  sendSchedule: SendSchedule;
  onClose: () => void;
  onRecordMessage: (params: {
    contact: ContactRecord;
    templateId: string;
    channel: OutreachChannel;
    subject: string;
    body: string;
    status: MessageStatus;
    errorMessage?: string;
  }) => Promise<void>;
}

interface BatchItemState {
  contactId: string;
  contactName: string;
  target: string;
  state: 'waiting' | 'generating' | 'sending' | 'sent' | 'draft' | 'failed';
  subject: string;
  body: string;
  error?: string;
}

export function ComposerModal({
  contacts,
  templates,
  senderName,
  senderEmail,
  gmailConnected,
  onGmailExpired,
  integrationStatus,
  sendSchedule,
  onClose,
  onRecordMessage,
}: ComposerModalProps) {
  const isBatch = contacts.length > 1;
  const [selectedTemplateId, setSelectedTemplateId] = useState(templates[0]?.id || '');
  const [autoSend, setAutoSend] = useState(true);
  const [confirmBatchSend, setConfirmBatchSend] = useState(false);

  // Single-contact preview state
  const [singleSubject, setSingleSubject] = useState('');
  const [singleBody, setSingleBody] = useState('');
  const [singleStep, setSingleStep] = useState<'select' | 'preview' | 'sent'>('select');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Batch run state
  const [batchItems, setBatchItems] = useState<BatchItemState[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchDone, setBatchDone] = useState(false);

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.id === selectedTemplateId) || null,
    [templates, selectedTemplateId]
  );

  const channelReady = useMemo(() => {
    if (!selectedTemplate) return false;
    if (selectedTemplate.channel === 'email') {
      return (
        gmailConnected ||
        Boolean(integrationStatus?.smtp.configured && !integrationStatus.smtp.hostLooksInvalid)
      );
    }
    return Boolean(integrationStatus?.linkup.connected);
  }, [selectedTemplate, integrationStatus, gmailConnected]);

  const scheduleCheck = useMemo(() => {
    if (!selectedTemplate) return null;
    return evaluateSendSchedule(sendSchedule, selectedTemplate.channel);
  }, [selectedTemplate, sendSchedule]);

  const effectiveAutoSend = autoSend && Boolean(scheduleCheck?.allowed ?? true);

  function getRecipientTarget(contact: ContactRecord, channel: OutreachChannel): string {
    return channel === 'email' ? contact.email : contact.linkedinUrl;
  }

  async function handleGenerateSingle() {
    if (!selectedTemplate) return;
    setError(null);
    setBusy(true);
    try {
      const contact = contacts[0];
      const generated = await generateOutreachMessage({
        contact: {
          name: contact.name,
          email: contact.email,
          linkedinUrl: contact.linkedinUrl,
          company: contact.company,
          role: contact.role,
          notes: contact.notes,
        },
        template: {
          channel: selectedTemplate.channel,
          subject: selectedTemplate.subject,
          body: selectedTemplate.body,
          tone: selectedTemplate.tone,
          aiInstructions: selectedTemplate.aiInstructions,
        },
        senderName,
        senderEmail,
      });
      setSingleSubject(generated.subject);
      setSingleBody(generated.body);
      setSingleStep('preview');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte generera meddelandet.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveDraftSingle() {
    if (!selectedTemplate) return;
    setBusy(true);
    setError(null);
    try {
      await onRecordMessage({
        contact: contacts[0],
        templateId: selectedTemplate.id,
        channel: selectedTemplate.channel,
        subject: singleSubject,
        body: singleBody,
        status: 'draft',
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte spara utkast.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSendSingle() {
    if (!selectedTemplate) return;
    const contact = contacts[0];
    const target = getRecipientTarget(contact, selectedTemplate.channel);
    if (!target) {
      setError(
        selectedTemplate.channel === 'email'
          ? 'Kontakten saknar e-postadress.'
          : 'Kontakten saknar LinkedIn-URL.'
      );
      return;
    }

    const currentCheck = evaluateSendSchedule(sendSchedule, selectedTemplate.channel);
    if (!currentCheck.allowed) {
      setError(
        currentCheck.reason || 'Utskick är spärrat utanför dina inställda utskickstider.'
      );
      return;
    }

    setBusy(true);
    setError(null);
    try {
      if (selectedTemplate.channel === 'email') {
        if (gmailConnected) {
          try {
            await sendEmailViaGmail({
              to: contact.email,
              subject: singleSubject || 'Hälsning från Mindwile',
              body: singleBody,
            });
          } catch (err) {
            if (err instanceof Error && err.message.includes('löpt ut')) {
              onGmailExpired();
            }
            throw err;
          }
        } else {
          await sendEmailMessage({
            to: contact.email,
            subject: singleSubject || 'Hälsning från Mindwile',
            body: singleBody,
            replyTo: senderEmail,
          });
        }
      } else {
        await sendLinkupMessage({
          linkedinUrl: contact.linkedinUrl,
          channel: selectedTemplate.channel,
          message: singleBody,
        });
      }

      await onRecordMessage({
        contact,
        templateId: selectedTemplate.id,
        channel: selectedTemplate.channel,
        subject: singleSubject,
        body: singleBody,
        status: 'sent',
      });
      setSingleStep('sent');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Utskicket misslyckades.';
      setError(msg);
      await onRecordMessage({
        contact,
        templateId: selectedTemplate.id,
        channel: selectedTemplate.channel,
        subject: singleSubject,
        body: singleBody,
        status: 'failed',
        errorMessage: msg,
      }).catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  async function handleRunBatch() {
    if (!selectedTemplate) return;
    setError(null);
    setBatchRunning(true);
    setBatchDone(false);

    const initial: BatchItemState[] = contacts.map((c) => ({
      contactId: c.id,
      contactName: c.name,
      target: getRecipientTarget(c, selectedTemplate.channel),
      state: 'waiting',
      subject: '',
      body: '',
    }));
    setBatchItems(initial);

    for (let i = 0; i < contacts.length; i++) {
      const contact = contacts[i];
      const target = getRecipientTarget(contact, selectedTemplate.channel);

      if (!target) {
        const missingMsg =
          selectedTemplate.channel === 'email' ? 'Saknar e-postadress' : 'Saknar LinkedIn-URL';
        setBatchItems((prev) =>
          prev.map((item, idx) =>
            idx === i ? { ...item, state: 'failed', error: missingMsg } : item
          )
        );
        continue;
      }

      setBatchItems((prev) =>
        prev.map((item, idx) => (idx === i ? { ...item, state: 'generating' } : item))
      );

      let generated: { subject: string; body: string };
      try {
        generated = await generateOutreachMessage({
          contact: {
            name: contact.name,
            email: contact.email,
            linkedinUrl: contact.linkedinUrl,
            company: contact.company,
            role: contact.role,
            notes: contact.notes,
          },
          template: {
            channel: selectedTemplate.channel,
            subject: selectedTemplate.subject,
            body: selectedTemplate.body,
            tone: selectedTemplate.tone,
            aiInstructions: selectedTemplate.aiInstructions,
          },
          senderName,
          senderEmail,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Generering misslyckades';
        setBatchItems((prev) =>
          prev.map((item, idx) => (idx === i ? { ...item, state: 'failed', error: msg } : item))
        );
        continue;
      }

      const batchCheck = evaluateSendSchedule(sendSchedule, selectedTemplate.channel);
      if (!effectiveAutoSend || !batchCheck.allowed) {
        await onRecordMessage({
          contact,
          templateId: selectedTemplate.id,
          channel: selectedTemplate.channel,
          subject: generated.subject,
          body: generated.body,
          status: 'draft',
        });
        setBatchItems((prev) =>
          prev.map((item, idx) =>
            idx === i
              ? { ...item, state: 'draft', subject: generated.subject, body: generated.body }
              : item
          )
        );
        continue;
      }

      setBatchItems((prev) =>
        prev.map((item, idx) =>
          idx === i
            ? { ...item, state: 'sending', subject: generated.subject, body: generated.body }
            : item
        )
      );

      try {
        if (selectedTemplate.channel === 'email') {
          if (gmailConnected) {
            try {
              await sendEmailViaGmail({
                to: contact.email,
                subject: generated.subject || 'Hälsning från Mindwile',
                body: generated.body,
              });
            } catch (err) {
              if (err instanceof Error && err.message.includes('löpt ut')) {
                onGmailExpired();
              }
              throw err;
            }
          } else {
            await sendEmailMessage({
              to: contact.email,
              subject: generated.subject || 'Hälsning från Mindwile',
              body: generated.body,
              replyTo: senderEmail,
            });
          }
        } else {
          await sendLinkupMessage({
            linkedinUrl: contact.linkedinUrl,
            channel: selectedTemplate.channel,
            message: generated.body,
          });
        }

        await onRecordMessage({
          contact,
          templateId: selectedTemplate.id,
          channel: selectedTemplate.channel,
          subject: generated.subject,
          body: generated.body,
          status: 'sent',
        });

        setBatchItems((prev) =>
          prev.map((item, idx) => (idx === i ? { ...item, state: 'sent' } : item))
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Utskick misslyckades';
        await onRecordMessage({
          contact,
          templateId: selectedTemplate.id,
          channel: selectedTemplate.channel,
          subject: generated.subject,
          body: generated.body,
          status: 'failed',
          errorMessage: msg,
        }).catch(() => {});
        setBatchItems((prev) =>
          prev.map((item, idx) => (idx === i ? { ...item, state: 'failed', error: msg } : item))
        );
      }

      // Short pacing delay between automated sends
      if (i < contacts.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
    }

    setBatchRunning(false);
    setBatchDone(true);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 px-4 py-6 overflow-y-auto">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl overflow-hidden my-auto">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {isBatch
                ? `Automatiskt utskick till ${contacts.length} kontakter`
                : `Skapa & skicka till ${contacts[0]?.name}`}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Avsändare e-post: {senderEmail} · LinkedIn via linkupapi.com
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={batchRunning}
            aria-label="Stäng"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {templates.length === 0 ? (
            <div className="py-8 text-center">
              <p className="text-sm font-medium text-slate-900">Du har inga mallar ännu</p>
              <p className="mt-1 text-xs text-slate-500">
                Gå till fliken Mallar för att skapa din första e-post- eller LinkedIn-mall.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="mt-5 px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg cursor-pointer"
              >
                Stäng
              </button>
            </div>
          ) : singleStep === 'sent' ? (
            <div className="py-10 text-center">
              <div className="w-10 h-10 rounded-full bg-emerald-50 text-emerald-700 flex items-center justify-center mx-auto">
                <Check className="w-5 h-5" />
              </div>
              <h3 className="mt-4 text-base font-semibold text-slate-900">Meddelandet skickades</h3>
              <p className="mt-1 text-xs text-slate-500">
                Utskicket till {contacts[0]?.name} har loggats i din historik.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="mt-6 px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg cursor-pointer"
              >
                Klar
              </button>
            </div>
          ) : (
            <>
              {/* Template selector */}
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Välj mall
                </label>
                <select
                  disabled={busy || batchRunning}
                  value={selectedTemplateId}
                  onChange={(e) => {
                    setSelectedTemplateId(e.target.value);
                    setSingleStep('select');
                    setBatchItems([]);
                    setBatchDone(false);
                    setError(null);
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                >
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({CHANNEL_LABELS_SV[t.channel]})
                    </option>
                  ))}
                </select>
                {selectedTemplate && !channelReady && (
                  <p className="mt-2 text-xs text-amber-700">
                    {selectedTemplate.channel === 'email'
                      ? `SMTP för ${senderEmail} är inte kopplat ännu. Du kan fortfarande generera och spara utkast, och aktivera utskick under Kopplingar.`
                      : 'LinkedIn via linkupapi.com är inte kopplat ännu. Du kan fortfarande generera och spara utkast, och logga in under Kopplingar.'}
                  </p>
                )}
                {selectedTemplate && scheduleCheck && !scheduleCheck.allowed && (
                  <p className="mt-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 leading-relaxed">
                    {scheduleCheck.reason} Du kan fortfarande generera och spara utkast nu, och skicka dem under tillåten tid.
                  </p>
                )}
              </div>

              {/* Single contact preview editor */}
              {!isBatch && singleStep === 'preview' && selectedTemplate && (
                <div className="space-y-4 pt-2 border-t border-slate-100">
                  {selectedTemplate.channel === 'email' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Ämnesrad
                      </label>
                      <input
                        type="text"
                        value={singleSubject}
                        onChange={(e) => setSingleSubject(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Genererat meddelande
                    </label>
                    <textarea
                      rows={8}
                      value={singleBody}
                      onChange={(e) => setSingleBody(e.target.value)}
                      className="w-full px-3 py-2.5 text-sm leading-relaxed border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                    />
                    <p className="mt-1 text-xs font-mono tabular-nums text-slate-400">
                      {singleBody.length} tecken · Mottagare:{' '}
                      {getRecipientTarget(contacts[0], selectedTemplate.channel) || 'saknas'}
                    </p>
                  </div>
                </div>
              )}

              {/* Batch options & progress */}
              {isBatch && (
                <div className="space-y-4">
                  <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={effectiveAutoSend}
                      disabled={batchRunning || !scheduleCheck?.allowed}
                      onChange={(e) => setAutoSend(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-[#0F4C5C] focus:ring-[#0F4C5C]"
                    />
                    <span>
                      <span className="font-medium text-slate-900">Skicka automatiskt direkt</span>
                      <span className="block text-xs text-slate-500 mt-0.5">
                        {scheduleCheck && !scheduleCheck.allowed
                          ? 'Inaktiverat utanför tillåten utskickstid — meddelanden sparas som utkast.'
                          : 'Avmarkera för att enbart generera och spara som utkast i historiken.'}
                      </span>
                    </span>
                  </label>

                  {batchItems.length > 0 && (
                    <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-64 overflow-y-auto">
                      {batchItems.map((item) => (
                        <div key={item.contactId} className="flex items-center justify-between px-4 py-2.5 text-xs">
                          <div className="min-w-0 pr-3">
                            <p className="font-medium text-slate-900 truncate">{item.contactName}</p>
                            <p className="text-slate-500 font-mono truncate">{item.target || '—'}</p>
                            {item.error && (
                              <p className="text-red-600 mt-0.5">{item.error}</p>
                            )}
                          </div>
                          <span
                            className={`whitespace-nowrap shrink-0 font-medium ${
                              item.state === 'sent'
                                ? 'text-emerald-700'
                                : item.state === 'failed'
                                ? 'text-red-700'
                                : item.state === 'draft'
                                ? 'text-amber-700'
                                : 'text-slate-500'
                            }`}
                          >
                            {item.state === 'waiting' && 'Väntar'}
                            {item.state === 'generating' && 'Genererar...'}
                            {item.state === 'sending' && 'Skickar...'}
                            {item.state === 'sent' && 'Skickat'}
                            {item.state === 'draft' && 'Utkast sparat'}
                            {item.state === 'failed' && 'Misslyckades'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {error && (
                <p className="text-xs text-red-700 leading-relaxed" role="alert">
                  {error}
                </p>
              )}

              {/* Actions */}
              <div className="flex items-center justify-between pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={batchRunning}
                  className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer disabled:opacity-40"
                >
                  {batchDone ? 'Stäng' : 'Avbryt'}
                </button>

                <div className="flex items-center gap-2">
                  {!isBatch && singleStep === 'select' && (
                    <button
                      type="button"
                      disabled={busy || !selectedTemplate}
                      onClick={() => void handleGenerateSingle()}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      {busy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>{busy ? 'Genererar...' : 'Generera meddelande'}</span>
                    </button>
                  )}

                  {!isBatch && singleStep === 'preview' && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleGenerateSingle()}
                        className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                      >
                        Generera om
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveDraftSingle()}
                        className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                      >
                        Spara utkast
                      </button>
                      <button
                        type="button"
                        disabled={busy || !singleBody.trim() || !scheduleCheck?.allowed}
                        onClick={() => void handleSendSingle()}
                        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
                      >
                        {busy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Send className="w-3.5 h-3.5" />
                        )}
                        <span>{busy ? 'Skickar...' : 'Skicka nu'}</span>
                      </button>
                    </>
                  )}

                  {isBatch && !batchDone && !confirmBatchSend && (
                    <button
                      type="button"
                      disabled={batchRunning || !selectedTemplate}
                      onClick={() => {
                        if (effectiveAutoSend) {
                          setConfirmBatchSend(true);
                        } else {
                          void handleRunBatch();
                        }
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      {batchRunning ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {batchRunning
                          ? 'Kör utskick...'
                          : effectiveAutoSend
                          ? `Generera & skicka (${contacts.length})`
                          : `Generera utkast (${contacts.length})`}
                      </span>
                    </button>
                  )}

                  {isBatch && !batchDone && confirmBatchSend && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-slate-600">
                        Skicka {contacts.length} meddelanden från{' '}
                        <strong className="font-mono text-slate-900">{senderEmail}</strong>?
                      </span>
                      <button
                        type="button"
                        onClick={() => setConfirmBatchSend(false)}
                        className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                      >
                        Avbryt
                      </button>
                      <button
                        type="button"
                        disabled={batchRunning}
                        onClick={() => {
                          setConfirmBatchSend(false);
                          void handleRunBatch();
                        }}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Bekräfta &amp; skicka</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
