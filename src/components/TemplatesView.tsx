import { useState } from 'react';
import { FileText, Plus, Trash2 } from 'lucide-react';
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

export function TemplatesView({
  templates,
  loading,
  onCreateTemplate,
  onUpdateTemplate,
  onDeleteTemplate,
  onAddStarterTemplates,
}: TemplatesViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(templates[0]?.id || null);
  const [isCreating, setIsCreating] = useState(false);

  const [name, setName] = useState('');
  const [channel, setChannel] = useState<OutreachChannel>('email');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [tone, setTone] = useState<TemplateTone>('professionell');
  const [aiInstructions, setAiInstructions] = useState('');
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function selectTemplate(t: TemplateRecord) {
    setIsCreating(false);
    setSelectedId(t.id);
    setName(t.name);
    setChannel(t.channel);
    setSubject(t.subject);
    setBody(t.body);
    setTone(t.tone);
    setAiInstructions(t.aiInstructions);
    setError(null);
  }

  function startNew() {
    setIsCreating(true);
    setSelectedId(null);
    setName('');
    setChannel('email');
    setSubject('Snabb fråga om {{företag}}');
    setBody(
      'Hej {{förnamn}},\n\nJag noterade ert arbete på {{företag}} och ville kort höra hur ni arbetar med era kommande satsningar i rollen som {{roll}}.\n\nHar du 15 minuter nästa vecka för ett kort samtal?\n\nVänliga hälsningar,\nNiklas\nMindwile'
    );
    setTone('professionell');
    setAiInstructions('Håll meddelandet kort, konkret och mänskligt utan säljfloskler.');
    setError(null);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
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
      } else {
        await onUpdateTemplate(selectedId, payload);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte spara mallen.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!selectedId) return;
    await onDeleteTemplate(selectedId);
    setSelectedId(null);
    setIsCreating(false);
  }

  async function handleSeedStarters() {
    setSeeding(true);
    try {
      await onAddStarterTemplates();
    } finally {
      setSeeding(false);
    }
  }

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
                onClick={handleSeedStarters}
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
                  onClick={handleSeedStarters}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  {seeding ? 'Lägger in...' : 'Lägg in startmallar'}
                </button>
              )}
            </div>
          </div>
        ) : (
          <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <h3 className="text-base font-semibold text-slate-900">
                {isCreating ? 'Ny utskicksmall' : 'Redigera mall'}
              </h3>
              {!isCreating && selectedId && (
                <button
                  type="button"
                  onClick={() => void handleDelete()}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-700 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Ta bort</span>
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
                  onChange={(e) => setName(e.target.value)}
                  placeholder="T.ex. Introduktion — SaaS-bolag"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Kanal</label>
                <select
                  value={channel}
                  onChange={(e) => setChannel(e.target.value as OutreachChannel)}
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
                  onChange={(e) => setTone(e.target.value as TemplateTone)}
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
                  onChange={(e) => setSubject(e.target.value)}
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
                      onClick={() => setBody((prev) => `${prev}${prev.endsWith(' ') || !prev ? '' : ' '}${ph}`)}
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
                onChange={(e) => setBody(e.target.value)}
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
                onChange={(e) => setAiInstructions(e.target.value)}
                placeholder="T.ex. nämn att vi hjälper B2B-bolag i Norden, undvik utropstecken..."
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
              />
            </div>

            {error && (
              <p className="text-xs text-red-700" role="alert">
                {error}
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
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
