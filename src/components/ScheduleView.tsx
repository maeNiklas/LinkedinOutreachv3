import { useEffect, useState } from 'react';
import { CheckCircle2, Clock, Linkedin, Mail, RotateCcw, ShieldAlert } from 'lucide-react';
import {
  DEFAULT_SEND_SCHEDULE,
  evaluateSendSchedule,
  formatAllowedDaysSummary,
  padHour,
  TIMEZONE_OPTIONS,
  WEEKDAYS_SV,
  type SendSchedule,
  type WeekdayKey,
} from '../shared/schedule';

interface ScheduleViewProps {
  schedule: SendSchedule;
  onSaveSchedule: (next: SendSchedule) => Promise<void>;
}

const START_HOURS = Array.from({ length: 24 }, (_, i) => i);
const END_HOURS = Array.from({ length: 24 }, (_, i) => i + 1);

export function ScheduleView({ schedule, onSaveSchedule }: ScheduleViewProps) {
  const [draft, setDraft] = useState<SendSchedule>(schedule);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    setDraft(schedule);
  }, [schedule]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const emailEval = evaluateSendSchedule(draft, 'email', now);
  const liMsgEval = evaluateSendSchedule(draft, 'linkedin_message', now);
  const liActEval = evaluateSendSchedule(draft, 'linkedin_invite', now);

  const hasChanges = JSON.stringify(draft) !== JSON.stringify(schedule);
  const anyDaySelected = WEEKDAYS_SV.some((d) => draft[d.key]);

  function toggleDay(dayKey: WeekdayKey) {
    setFeedback(null);
    setDraft((prev) => ({ ...prev, [dayKey]: !prev[dayKey] }));
  }

  function applyWeekdaysPreset() {
    setFeedback(null);
    setDraft((prev) => ({
      ...prev,
      enabled: true,
      startHour: 8,
      endHour: 16,
      mon: true,
      tue: true,
      wed: true,
      thu: true,
      fri: true,
      sat: false,
      sun: false,
      applyEmail: true,
      applyLinkedinMessage: true,
      applyLinkedinActivity: true,
    }));
  }

  function handleStartHourChange(value: number) {
    setFeedback(null);
    setDraft((prev) => ({
      ...prev,
      startHour: value,
      endHour: prev.endHour <= value ? Math.min(24, value + 1) : prev.endHour,
    }));
  }

  function handleEndHourChange(value: number) {
    setFeedback(null);
    setDraft((prev) => ({
      ...prev,
      endHour: value,
      startHour: prev.startHour >= value ? Math.max(0, value - 1) : prev.startHour,
    }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    if (draft.endHour <= draft.startHour) {
      setFeedback({ ok: false, text: 'Sluttiden måste vara efter starttiden.' });
      return;
    }
    setSaving(true);
    try {
      await onSaveSchedule(draft);
      setFeedback({ ok: true, text: 'Utskickstiderna sparades och gäller nu direkt.' });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Kunde inte spara utskickstiderna.',
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Styr vilka dagar och tider e-post, LinkedIn-meddelanden och LinkedIn-aktivitet får skickas.
        </p>
        <button
          type="button"
          onClick={applyWeekdaysPreset}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap self-start sm:self-auto"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Återställ Mån–Fre 08–16</span>
        </button>
      </div>

      {/* Live status summary */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="flex items-start gap-3">
            <Clock className="w-5 h-5 text-[#0F4C5C] mt-0.5 shrink-0" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">Status just nu</h2>
              <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                {emailEval.currentDayLabel.charAt(0).toUpperCase() + emailEval.currentDayLabel.slice(1)}{' '}
                kl {emailEval.currentTimeLabel} ({draft.timezone})
              </p>
            </div>
          </div>
          <p className="text-xs font-medium text-slate-600 tabular-nums">
            Aktivt fönster: <span className="text-slate-900">{formatAllowedDaysSummary(draft)}</span>{' '}
            kl <span className="font-mono text-slate-900">{padHour(draft.startHour)}–{padHour(draft.endHour)}</span>
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4">
          {[
            { label: 'E-postutskick', icon: Mail, evalResult: emailEval },
            { label: 'LinkedIn-meddelanden', icon: Linkedin, evalResult: liMsgEval },
            { label: 'LinkedIn-aktivitet', icon: Linkedin, evalResult: liActEval },
          ].map(({ label, icon: Icon, evalResult }) => (
            <div key={label} className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/50 space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
                <Icon className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span>{label}</span>
              </div>
              <div className="flex items-center gap-1.5 text-xs font-medium">
                {evalResult.allowed ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span className="text-emerald-700">
                      {evalResult.enforced ? 'Tillåtet just nu' : 'Ingen tidsgräns'}
                    </span>
                  </>
                ) : (
                  <>
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span className="text-amber-700">Pausat utanför schema</span>
                  </>
                )}
              </div>
              {!evalResult.allowed && evalResult.nextWindowLabel && (
                <p className="text-[11px] text-slate-500">
                  Öppnar {evalResult.nextWindowLabel}
                </p>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Configuration form */}
      <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
        <div className="flex items-start justify-between gap-4 pb-5 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Tidsbegränsning</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              När begränsningen är aktiverad kan inga utskick göras utanför valda dagar och tider. Du kan alltid generera och spara utkast.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer shrink-0 select-none">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) => {
                setFeedback(null);
                setDraft((prev) => ({ ...prev, enabled: e.target.checked }));
              }}
              className="rounded border-slate-300 text-[#0F4C5C] focus:ring-[#0F4C5C]"
            />
            <span>{draft.enabled ? 'Aktiv' : 'Avstängd'}</span>
          </label>
        </div>

        {/* Allowed days */}
        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-slate-700">Tillåtna vardagar / veckodagar</label>
            <p className="text-xs text-slate-500 mt-0.5">
              Markera de dagar då e-post och LinkedIn-aktivitet får skickas.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {WEEKDAYS_SV.map((day) => {
              const active = draft[day.key];
              return (
                <button
                  key={day.key}
                  type="button"
                  onClick={() => toggleDay(day.key)}
                  className={`px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#0F4C5C] text-white border-[#0F4C5C]'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {day.label}
                </button>
              );
            })}
          </div>
          {draft.enabled && !anyDaySelected && (
            <p className="text-xs text-amber-700">
              Inga dagar är valda — alla aktiverade utskick kommer att vara spärrade tills du väljer minst en dag.
            </p>
          )}
        </div>

        {/* Hours and timezone */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Starttid (tidigast)
            </label>
            <select
              value={draft.startHour}
              onChange={(e) => handleStartHourChange(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
            >
              {START_HOURS.map((h) => (
                <option key={h} value={h}>
                  {padHour(h)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Sluttid (senast)
            </label>
            <select
              value={draft.endHour}
              onChange={(e) => handleEndHourChange(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
            >
              {END_HOURS.filter((h) => h > draft.startHour).map((h) => (
                <option key={h} value={h}>
                  {padHour(h)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Tidszon
            </label>
            <select
              value={draft.timezone}
              onChange={(e) => {
                setFeedback(null);
                setDraft((prev) => ({ ...prev, timezone: e.target.value }));
              }}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
            >
              {TIMEZONE_OPTIONS.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {tz.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Which channels are governed */}
        <div className="space-y-3 pt-4 border-t border-slate-100">
          <p className="text-xs font-medium text-slate-700">Gäller för följande aktiviteter</p>
          <div className="space-y-2.5">
            <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.applyEmail}
                onChange={(e) => {
                  setFeedback(null);
                  setDraft((prev) => ({ ...prev, applyEmail: e.target.checked }));
                }}
                className="mt-0.5 rounded border-slate-300 text-[#0F4C5C] focus:ring-[#0F4C5C]"
              />
              <span>
                <span className="font-medium text-slate-900">E-postutskick</span>
                <span className="block text-xs text-slate-500">
                  Begränsar både Gmail- och SMTP-utskick till valda tider.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.applyLinkedinMessage}
                onChange={(e) => {
                  setFeedback(null);
                  setDraft((prev) => ({ ...prev, applyLinkedinMessage: e.target.checked }));
                }}
                className="mt-0.5 rounded border-slate-300 text-[#0F4C5C] focus:ring-[#0F4C5C]"
              />
              <span>
                <span className="font-medium text-slate-900">LinkedIn-meddelanden</span>
                <span className="block text-xs text-slate-500">
                  Begränsar direktmeddelanden som skickas via linkupapi.com.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.applyLinkedinActivity}
                onChange={(e) => {
                  setFeedback(null);
                  setDraft((prev) => ({ ...prev, applyLinkedinActivity: e.target.checked }));
                }}
                className="mt-0.5 rounded border-slate-300 text-[#0F4C5C] focus:ring-[#0F4C5C]"
              />
              <span>
                <span className="font-medium text-slate-900">LinkedIn-aktivitet (kontaktförfrågningar)</span>
                <span className="block text-xs text-slate-500">
                  Begränsar kontaktförfrågningar och övrig utgående LinkedIn-aktivitet via linkupapi.com.
                </span>
              </span>
            </label>
          </div>
        </div>

        {feedback && (
          <p className={`text-xs ${feedback.ok ? 'text-emerald-700' : 'text-red-700'}`} role="status">
            {feedback.text}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-100">
          <p className="text-xs text-slate-500">
            Standardinställning: {DEFAULT_SEND_SCHEDULE.mon ? 'Måndag–Fredag' : ''} kl{' '}
            {padHour(DEFAULT_SEND_SCHEDULE.startHour)}–{padHour(DEFAULT_SEND_SCHEDULE.endHour)} (svensk tid).
          </p>
          <button
            type="submit"
            disabled={saving || (!hasChanges && Boolean(feedback?.ok))}
            className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
          >
            {saving ? 'Sparar...' : 'Spara utskickstider'}
          </button>
        </div>
      </form>
    </div>
  );
}
