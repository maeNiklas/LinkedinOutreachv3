import { useMemo, useState } from 'react';
import { Send, Trash2, X } from 'lucide-react';
import {
  CHANNEL_LABELS_SV,
  MESSAGE_STATUS_LABELS_SV,
  type MessageRecord,
  type MessageStatus,
  type OutreachChannel,
} from '../shared/constants';
import { evaluateSendSchedule, type SendSchedule } from '../shared/schedule';

interface HistoryViewProps {
  messages: MessageRecord[];
  loading: boolean;
  sendSchedule: SendSchedule;
  onDispatchMessage: (msg: MessageRecord) => Promise<void>;
  onDeleteMessage: (id: string) => Promise<void>;
}

const STATUS_COLORS: Record<MessageStatus, string> = {
  sent: 'text-emerald-700',
  draft: 'text-amber-700',
  failed: 'text-red-700',
};

export function HistoryView({
  messages,
  loading,
  sendSchedule,
  onDispatchMessage,
  onDeleteMessage,
}: HistoryViewProps) {
  const [channelFilter, setChannelFilter] = useState<'all' | OutreachChannel>('all');
  const [activeMsg, setActiveMsg] = useState<MessageRecord | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    if (channelFilter === 'all') return messages;
    return messages.filter((m) => m.channel === channelFilter);
  }, [messages, channelFilter]);

  function formatTimestamp(d?: Date | null) {
    if (!d) return '—';
    return new Intl.DateTimeFormat('sv-SE', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  }

  async function handleSend(msg: MessageRecord) {
    setActionError(null);
    setSendingId(msg.id);
    try {
      await onDispatchMessage(msg);
      setActiveMsg(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Kunde inte skicka meddelandet.');
    } finally {
      setSendingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          {(['all', 'email', 'linkedin_message', 'linkedin_invite'] as const).map((ch) => (
            <button
              key={ch}
              type="button"
              onClick={() => setChannelFilter(ch)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                channelFilter === ch
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {ch === 'all' ? 'Alla kanaler' : CHANNEL_LABELS_SV[ch]}
            </button>
          ))}
        </div>

        <p className="text-xs text-slate-500 tabular-nums">
          {messages.filter((m) => m.status === 'sent').length} skickade ·{' '}
          {messages.filter((m) => m.status === 'draft').length} utkast ·{' '}
          {messages.filter((m) => m.status === 'failed').length} misslyckade
        </p>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <h3 className="text-base font-medium text-slate-900">Ingen utskickshistorik ännu</h3>
            <p className="mt-2 text-sm text-slate-500 max-w-sm mx-auto">
              Genererade utkast, skickade e-postmeddelanden och LinkedIn-meddelanden samlas här automatiskt.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 pl-4 pr-3">Mottagare</th>
                  <th className="py-3 px-3">Kanal</th>
                  <th className="py-3 px-3">Ämne / utdrag</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 pl-3 pr-4 text-right">Tidpunkt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((m) => (
                  <tr
                    key={m.id}
                    onClick={() => {
                      setActionError(null);
                      setActiveMsg(m);
                    }}
                    className="hover:bg-slate-50/80 transition-colors cursor-pointer"
                  >
                    <td className="py-3 pl-4 pr-3">
                      <p className="font-medium text-slate-900">{m.contactName}</p>
                      <p className="text-xs font-mono text-slate-500 truncate max-w-[200px]">
                        {m.channel === 'email' ? m.contactEmail : m.contactLinkedinUrl}
                      </p>
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600 whitespace-nowrap">
                      {CHANNEL_LABELS_SV[m.channel]}
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600 max-w-[300px] truncate">
                      {m.subject || m.body}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className={`text-xs font-medium ${STATUS_COLORS[m.status]}`}>
                        {MESSAGE_STATUS_LABELS_SV[m.status]}
                      </span>
                    </td>
                    <td className="py-3 pl-3 pr-4 text-right text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {formatTimestamp(m.sentAt || m.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Message Detail Modal */}
      {activeMsg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
              <div>
                <h3 className="text-base font-semibold text-slate-900">{activeMsg.contactName}</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {CHANNEL_LABELS_SV[activeMsg.channel]} · {MESSAGE_STATUS_LABELS_SV[activeMsg.status]}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveMsg(null)}
                aria-label="Stäng"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              {activeMsg.subject && (
                <div>
                  <p className="text-xs text-slate-500 mb-1">Ämnesrad</p>
                  <p className="text-sm font-medium text-slate-900">{activeMsg.subject}</p>
                </div>
              )}
              <div>
                <p className="text-xs text-slate-500 mb-1">Meddelande</p>
                <div className="p-4 text-sm text-slate-700 bg-slate-50 border border-slate-200 rounded-lg whitespace-pre-wrap leading-relaxed max-h-72 overflow-y-auto">
                  {activeMsg.body}
                </div>
              </div>
              {activeMsg.errorMessage && (
                <p className="text-xs text-red-700">{activeMsg.errorMessage}</p>
              )}
              {activeMsg.status !== 'sent' && !evaluateSendSchedule(sendSchedule, activeMsg.channel).allowed && (
                <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 leading-relaxed">
                  {evaluateSendSchedule(sendSchedule, activeMsg.channel).reason}
                </p>
              )}
              {actionError && <p className="text-xs text-red-700">{actionError}</p>}

              <div className="flex items-center justify-between pt-2">
                {activeMsg.status !== 'sent' ? (
                  <button
                    type="button"
                    onClick={() => {
                      void onDeleteMessage(activeMsg.id);
                      setActiveMsg(null);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-700 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Ta bort</span>
                  </button>
                ) : (
                  <span className="text-xs text-slate-400">
                    Skickad {formatTimestamp(activeMsg.sentAt)}
                  </span>
                )}
                {activeMsg.status !== 'sent' && (
                  <button
                    type="button"
                    disabled={
                      sendingId === activeMsg.id ||
                      !evaluateSendSchedule(sendSchedule, activeMsg.channel).allowed
                    }
                    onClick={() => void handleSend(activeMsg)}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{sendingId === activeMsg.id ? 'Skickar...' : 'Skicka nu'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
