import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, FileText, Plus, Trash2 } from 'lucide-react';
import {
  CHANNEL_LABELS_SV,
  LIMITS,
  OUTREACH_CHANNELS,
  TEMPLATE_TONES,
  TONE_LABELS_SV,
  type OutreachChannel,
  type TemplateRecord,
  type TemplateTone,
} from '../shared/constants';

interface TemplatesViewProps {
  templates: TemplateRecord[];
  loading: boolean;
  onCreateTemplate: (input: {
    name: string;
    channel: OutreachChannel;
    subject: string;
    body: string;
    tone: TemplateTone;
    aiInstructions: string;
  }) => Promise<TemplateRecord>;
  onUpdateTemplate: (
    id: string,
    input: {
      name: string;
      channel: OutreachChannel;
      subject: string;
      body: string;
      tone: TemplateTone;
      aiInstructions: string;
    }
  ) => Promise<void>;
  onDeleteTemplate: (id: string) => Promise<void>;
  onAddStarterTemplates: () => Promise<void>;
}

const PLACEHOLDERS = ['{{förnamn}}', '{{namn}}', '{{företag}}', '{{roll}}'];

function formatReadableError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as { error?: unknown };
    if (typeof parsed.error === 'string' && parsed.error) {
      if (parsed.error.toLowerCase().includes('permission')) {
        return 'Åtkomst nekades när mallen skulle sparas i databasen. Kontrollera att du är inloggad med ett verifierat Google-konto.';
      }
      if (parsed.error.toLowerCase().includes('offline')) {
        return 'Ingen kontakt med databasen just nu. Kontrollera internetanslutningen och försök igen.';
      }
      return parsed.error;
    }
  } catch {
    // Plain error message
  }
  return raw;
}

function formatSavedTime(date: Date | null | undefined): string | null {
  if (!date || !(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  try {
    return date.toLocaleString('sv-SE', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: 'short',
    });
  } catch {
    return null;
  }
}

export function TemplatesView({
  templates,
  loading,
  onCreateTemplate,
  onUpdateTemplate,
  onDeleteTemplate,
  onAddStarterTemplates,
}: TemplatesViewProps) {
  const initialTemplate = templates[0] || null;
  const [selectedId, setSelectedId] = useState<string | null>(initialTemplate?.id || null);
  const [isCreating, setIsCreating] = useState(false);

  const [name, setName] = useState(initialTemplate?.name || '');
  const [channel, setChannel] = useState<OutreachChannel>(initialTemplate?.channel || 'email');
  const [subject, setSubject] = useState(initialTemplate?.subject || '');
  const [body, setBody] = useState(initialTemplate?.body || '');
  const [tone, setTone] = useState<TemplateTone>(initialTemplate?.tone || 'professionell');
  const [aiInstructions, setAiInstructions] = useState(initialTemplate?.aiInstructions || '');
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  // Track which template ID has been hydrated into the form so we never overwrite unsaved edits
  const hydratedIdRef = useRef<string | null>(initialTemplate?.id || null);

  function loadFieldsFromTemplate(t: TemplateRecord) {
    setName(t.name);
    setChannel(t.channel);
    setSubject(t.subject);
    setBody(t.body);
    setTone(t.tone);
    setAiInstructions(t.aiInstructions);
    hydratedIdRef.current = t.id;
  }

  function clearFields() {
    setName('');
    setChannel('email');
    setSubject('');
    setBody('');
    setTone('professionell');
    setAiInstructions('');
    hydratedIdRef.current = null;
  }

  // Hydrate the editor automatically when templates load asynchronously or when selectedId has not yet been loaded
  useEffect(() => {
    if (isCreating) return;
    if (templates.length === 0) {
      if (selectedId) {
        setSelectedId(null);
        clearFields();
      }
      return;
    }

    const activeTemplate = selectedId
      ? templates.find((t) => t.id === selectedId) || null
      : templates[0];

    if (!activeTemplate) {
      const first = templates[0];
      setSelectedId(first.id);
      loadFieldsFromTemplate(first);
      return;
    }

    if (selectedId !== activeTemplate.id) {
      setSelectedId(activeTemplate.id);
    }

    if (hydratedIdRef.current !== activeTemplate.id) {
      loadFieldsFromTemplate(activeTemplate);
    }
  }, [templates, selectedId, isCreating]);

  function selectTemplate(t: TemplateRecord) {
    setIsCreating(false);
    setSelectedId(t.id);
    loadFieldsFromTemplate(t);
    setError(null);
    setSavedMessage(null);
  }

  function startNew() {
    setIsCreating(true);
    setSelectedId(null);
    hydratedIdRef.current = null;
    setName('');
    setChannel('email');
    setSubject('Snabb fråga om {{företag}}');
    setBody(
      'Hej {{förnamn}},\n\nJag noterade ert arbete på {{företag}} och ville kort höra hur ni arbetar med era kommande satsningar i rollen som {{roll}}.\n\nHar du 15 minuter nästa vecka för ett kort samtal?\n\nVänliga hälsningar,\nNiklas\nMindwile'
    );
    setTone('professionell');
    setAiInstructions('Håll meddelandet kort, konkret och mänskligt utan säljfloskler.');
    setError(null);
    setSavedMessage(null);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSavedMessage(null);
    if (!name.trim() || !body.trim()) {
      setError('Ange både namn och malltext.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        channel,
        subject: channel === 'email' ? subject.trim() : '',
        body: body.trim(),
        tone,
        aiInstructions: aiInstructions.trim(),
      };
      if (isCreating || !selectedId) {
        const created = await onCreateTemplate(payload);
        setIsCreating(false);
        setSelectedId(created.id);
        loadFieldsFromTemplate(created);
        setSavedMessage('Mallen skapades och sparades.');
      } else {
        await onUpdateTemplate(selectedId, payload);
        hydratedIdRef.current = selectedId;
        setSavedMessage('Ändringarna sparades.');
      }
    } catch (err) {
      setError(formatReadableError(err, 'Kunde inte spara mallen.'));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!selectedId) return;
    setDeleting(true);
    setError(null);
    setSavedMessage(null);
    try {
      const deletingId = selectedId;
      await onDeleteTemplate(deletingId);
      const remaining = templates.filter((t) => t.id !== deletingId);
      if (remaining.length > 0) {
        setSelectedId(remaining[0].id);
        loadFieldsFromTemplate(remaining[0]);
      } else {
        setSelectedId(null);
        clearFields();
      }
      setIsCreating(false);
    } catch (err) {
      setError(formatReadableError(err, 'Kunde inte ta bort mallen.'));
    } finally {
      setDeleting(false);
    }
  }

  async function handleSeedStarters() {
    setSeeding(true);
    setError(null);
    setSavedMessage(null);
    try {
      await onAddStarterTemplates();
    } catch (err) {
      setError(formatReadableError(err, 'Kunde inte lägga in startmallar.'));
    } finally {
      setSeeding(false);
    }
  }

  const activeTemplateRecord = !isCreating && selectedId
    ? templates.find((t) => t.id === selectedId) || null
    : null;
  const lastSavedText = formatSavedTime(activeTemplateRecord?.updatedAt || activeTemplateRecord?.createdAt);
  const showEditor = isCreating || Boolean(selectedId);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left column: Template list */}
      <div className="lg:col-span-4 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">
            Sparade mallar <span className="text-slate-400 font-mono tabular-nums ml-1">{templates.length}</span>
          </h2>
          <button
            type="button"
            onClick={startNew}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] transition-colors whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Ny mall</span>
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden">
          {loading ? (
            <div className="p-5 space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-12 bg-slate-100 rounded animate-pulse" />
              ))}
            </div>
          ) : templates.length === 0 ? (
            <div className="p-6 text-center">
              <FileText className="w-6 h-6 text-slate-300 mx-auto" />
              <p className="mt-3 text-sm font-medium text-slate-900">Inga mallar ännu</p>
              <p className="mt-1 text-xs text-slate-500">
                Skapa en egen mall eller lägg in tre färdiga startmallar för e-post och LinkedIn.
              </p>
              <button
                type="button"
                disabled={seeding}
                onClick={() => void handleSeedStarters()}
                className="mt-4 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
              >
                {seeding ? 'Lägger in...' : 'Lägg in startmallar'}
              </button>
            </div>
          ) : (
            templates.map((t) => {
              const active = !isCreating && selectedId === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => selectTemplate(t)}
                  className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                    active ? 'bg-[#0F4C5C]/[0.06]' : 'hover:bg-slate-50'
                  }`}
                >
                  <p className={`text-sm font-medium truncate ${active ? 'text-[#0F4C5C]' : 'text-slate-900'}`}>
                    {t.name}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 truncate">
                    {CHANNEL_LABELS_SV[t.channel]} · {TONE_LABELS_SV[t.tone]}
                  </p>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right column: Template editor */}
      <div className="lg:col-span-8">
        {!showEditor ? (
          <div className="bg-white border border-slate-200 rounded-xl px-8 py-16 text-center">
            <h3 className="text-base font-medium text-slate-900">Välj eller skapa en mall</h3>
            <p className="mt-2 text-sm text-slate-500 max-w-md mx-auto">
              Använd mallar som grund för AI-genereringen så att varje e-postmeddelande och LinkedIn-meddelande behåller din röst och struktur.
            </p>
            {error && (
              <p className="mt-4 text-xs text-red-700" role="alert">
                {error}
              </p>
            )}
            <div className="mt-6 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={startNew}
                className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] transition-colors cursor-pointer"
              >
                Skapa ny mall
              </button>
              {templates.length === 0 && (
                <button
                  type="button"
                  disabled={seeding}
                  onClick={() => void handleSeedStarters()}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  {seeding ? 'Lägger in...' : 'Lägg in startmallar'}
                </button>
              )}
            </div>
          </div>
        ) : (
          <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {isCreating ? 'Ny utskicksmall' : 'Redigera mall'}
                </h3>
                {lastSavedText && (
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Sparad i databasen · {lastSavedText}
                  </p>
                )}
              </div>
              {!isCreating && selectedId && (
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void handleDelete()}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-700 disabled:opacity-60 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{deleting ? 'Tar bort...' : 'Ta bort'}</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Mallnamn *
                </label>
                <input
                  type="text"
                  required
                  maxLength={LIMITS.NAME_MAX}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setSavedMessage(null);
                  }}
                  placeholder="T.ex. Introduktion — SaaS-bolag"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Kanal</label>
                <select
                  value={channel}
                  onChange={(e) => {
                    setChannel(e.target.value as OutreachChannel);
                    setSavedMessage(null);
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                >
                  {OUTREACH_CHANNELS.map((ch) => (
                    <option key={ch} value={ch}>
                      {CHANNEL_LABELS_SV[ch]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Tonläge</label>
                <select
                  value={tone}
                  onChange={(e) => {
                    setTone(e.target.value as TemplateTone);
                    setSavedMessage(null);
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                >
                  {TEMPLATE_TONES.map((t) => (
                    <option key={t} value={t}>
                      {TONE_LABELS_SV[t]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {channel === 'email' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Ämnesrad (e-post)
                </label>
                <input
                  type="text"
                  maxLength={LIMITS.TEMPLATE_SUBJECT_MAX}
                  value={subject}
                  onChange={(e) => {
                    setSubject(e.target.value);
                    setSavedMessage(null);
                  }}
                  placeholder="Kort fråga om {{företag}}"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                />
              </div>
            )}

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <label className="text-xs font-medium text-slate-700">
                  Malltext * {channel === 'linkedin_invite' && '(rekommenderat max 280 tecken)'}
                </label>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {PLACEHOLDERS.map((ph) => (
                    <button
                      key={ph}
                      type="button"
                      onClick={() => {
                        setBody((prev) => `${prev}${prev.endsWith(' ') || !prev ? '' : ' '}${ph}`);
                        setSavedMessage(null);
                      }}
                      className="px-2 py-0.5 text-[11px] font-mono text-[#0F4C5C] bg-[#0F4C5C]/[0.07] hover:bg-[#0F4C5C]/[0.14] rounded transition-colors cursor-pointer"
                    >
                      {ph}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                rows={8}
                required
                maxLength={LIMITS.TEMPLATE_BODY_MAX}
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  setSavedMessage(null);
                }}
                className="w-full px-3 py-2.5 text-sm leading-relaxed border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
              />
              <p className="mt-1 text-xs font-mono tabular-nums text-slate-400">
                {body.length} / {channel === 'linkedin_invite' ? '280 rek.' : LIMITS.TEMPLATE_BODY_MAX} tecken
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                AI-instruktioner (valfritt)
              </label>
              <textarea
                rows={2}
                maxLength={LIMITS.AI_INSTRUCTIONS_MAX}
                value={aiInstructions}
                onChange={(e) => {
                  setAiInstructions(e.target.value);
                  setSavedMessage(null);
                }}
                placeholder="T.ex. nämn att vi hjälper B2B-bolag i Norden, undvik utropstecken..."
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
              />
            </div>

            {error && (
              <p className="text-xs text-red-700" role="alert">
                {error}
              </p>
            )}

            <div className="flex items-center justify-between gap-3 pt-2">
              <div className="min-h-5">
                {savedMessage && (
                  <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>{savedMessage}</span>
                  </p>
                )}
              </div>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
              >
                {saving ? 'Sparar...' : isCreating ? 'Skapa mall' : 'Spara mall'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
