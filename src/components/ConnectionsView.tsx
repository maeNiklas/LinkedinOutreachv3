import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Linkedin,
  Mail,
  RefreshCw,
  AlertCircle,
  LogOut,
  Pencil,
  Server,
} from 'lucide-react';
import {
  checkLinkupConnectStatus,
  createLinkupConnectLink,
  disconnectLinkupLinkedin,
  listLinkupAccounts,
  loginLinkupLinkedin,
  selectLinkupAccount,
  sendEmailMessage,
  updateSmtpConfig,
  verifyLinkupCode,
  verifySmtpConnection,
} from '../lib/api';
import { sendEmailViaGmail, type GmailConnectionState } from '../lib/gmail';
import type { IntegrationStatus, LinkupAccountSummary } from '../shared/constants';

interface ConnectionsViewProps {
  status: IntegrationStatus | null;
  statusError?: string | null;
  loading: boolean;
  gmailConnection: GmailConnectionState;
  onConnectGmail: (loginHint?: string) => Promise<void>;
  onDisconnectGmail: () => Promise<void>;
  onGmailExpired: () => void;
  onRefreshStatus: () => Promise<void>;
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="w-4 h-4 shrink-0" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export function ConnectionsView({
  status,
  statusError,
  loading,
  gmailConnection,
  onConnectGmail,
  onDisconnectGmail,
  onGmailExpired,
  onRefreshStatus,
}: ConnectionsViewProps) {
  // Gmail state
  const [gmailBusy, setGmailBusy] = useState(false);
  const [gmailFeedback, setGmailFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [gmailTestTo, setGmailTestTo] = useState('');
  const [sendingGmailTest, setSendingGmailTest] = useState(false);
  const [showSmtpSection, setShowSmtpSection] = useState(false);

  async function handleConnectGmailClick(loginHint?: string) {
    setGmailBusy(true);
    setGmailFeedback(null);
    try {
      await onConnectGmail(loginHint);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user') {
        setGmailFeedback({ ok: false, text: 'Inloggningen avbröts. Försök igen när du är redo.' });
      } else {
        setGmailFeedback({
          ok: false,
          text: err instanceof Error ? err.message : 'Kunde inte ansluta Google-kontot.',
        });
      }
    } finally {
      setGmailBusy(false);
    }
  }

  async function handleSendGmailTest(e: React.FormEvent) {
    e.preventDefault();
    if (!gmailTestTo.trim()) return;
    setSendingGmailTest(true);
    setGmailFeedback(null);
    try {
      const res = await sendEmailViaGmail({
        to: gmailTestTo.trim(),
        subject: 'Testmail från Mindwile Outreach',
        body: `Detta är ett testutskick från ${gmailConnection.email || 'ditt anslutna Google-konto'} via Gmail.`,
      });
      setGmailFeedback({
        ok: true,
        text: `Testmail skickat via Gmail från ${res.from || 'ditt Google-konto'} till ${gmailTestTo.trim()}.`,
      });
    } catch (err) {
      if (err instanceof Error && err.message.includes('löpt ut')) {
        onGmailExpired();
      }
      setGmailFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Kunde inte skicka testmail via Gmail.',
      });
    } finally {
      setSendingGmailTest(false);
    }
  }

  // SMTP test & edit state
  const [smtpBusy, setSmtpBusy] = useState(false);
  const [smtpFeedback, setSmtpFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [testTo, setTestTo] = useState('');
  const [sendingTest, setSendingTest] = useState(false);
  const [editingSmtp, setEditingSmtp] = useState(false);
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState('587');
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPass, setSmtpPass] = useState('');
  const [smtpFrom, setSmtpFrom] = useState('');
  const [savingSmtp, setSavingSmtp] = useState(false);

  const SMTP_PRESETS = [
    { label: 'Google Workspace', host: 'smtp.gmail.com', port: '587' },
    { label: 'Microsoft 365', host: 'smtp.office365.com', port: '587' },
    { label: 'Loopia', host: 'mailcluster.loopia.se', port: '587' },
    { label: 'One.com', host: 'send.one.com', port: '587' },
    { label: 'Oderland / cPanel', host: 'mail.mindwile.se', port: '587' },
  ];

  function openSmtpEditor() {
    setSmtpHost(
      status?.smtp.host && !status.smtp.hostLooksInvalid ? status.smtp.host : ''
    );
    setSmtpPort(String(status?.smtp.port || 587));
    setSmtpUser(status?.smtp.user || 'niklas@mindwile.se');
    setSmtpPass('');
    setSmtpFrom(status?.smtp.fromEmail || 'niklas@mindwile.se');
    setSmtpFeedback(null);
    setEditingSmtp(true);
  }

  async function handleSaveSmtp(e: React.FormEvent) {
    e.preventDefault();
    setSavingSmtp(true);
    setSmtpFeedback(null);
    try {
      await updateSmtpConfig({
        host: smtpHost.trim(),
        port: Number(smtpPort) || 587,
        user: smtpUser.trim(),
        pass: smtpPass.length > 0 ? smtpPass : undefined,
        fromEmail: smtpFrom.trim(),
      });
      setSmtpPass('');
      await onRefreshStatus();
      setEditingSmtp(false);
      const check = await verifySmtpConnection();
      setSmtpFeedback({ ok: true, text: check.message });
    } catch (err) {
      setSmtpFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Kunde inte spara SMTP-inställningarna.',
      });
    } finally {
      setSavingSmtp(false);
    }
  }

  // LinkupAPI LinkedIn state (v2 hosted connect-link primary + legacy direct login fallback)
  const [liConnectUrl, setLiConnectUrl] = useState<string | null>(null);
  const [liAccounts, setLiAccounts] = useState<LinkupAccountSummary[]>([]);
  const [liSelectedId, setLiSelectedId] = useState<string | null>(null);
  const [showLegacyLinkedinLogin, setShowLegacyLinkedinLogin] = useState(false);
  const [liEmail, setLiEmail] = useState('');
  const [liPassword, setLiPassword] = useState('');
  const [liCountry, setLiCountry] = useState('SE');
  const [liStep, setLiStep] = useState<'login' | 'verify'>('login');
  const [liCode, setLiCode] = useState('');
  const [liBusy, setLiBusy] = useState(false);
  const [liFeedback, setLiFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const autoCheckedRef = useRef(false);

  async function handleVerifySmtp() {
    setSmtpBusy(true);
    setSmtpFeedback(null);
    try {
      const res = await verifySmtpConnection();
      setSmtpFeedback({ ok: true, text: res.message });
    } catch (err) {
      setSmtpFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'SMTP-test misslyckades.',
      });
    } finally {
      setSmtpBusy(false);
    }
  }

  async function handleSendTestEmail(e: React.FormEvent) {
    e.preventDefault();
    if (!testTo.trim()) return;
    setSendingTest(true);
    setSmtpFeedback(null);
    try {
      const res = await sendEmailMessage({
        to: testTo.trim(),
        subject: 'Testmail från Mindwile Outreach',
        body: `Detta är ett testutskick från ${status?.smtp.fromEmail || 'niklas@mindwile.se'} för att verifiera att din SMTP-koppling fungerar som den ska.`,
      });
      setSmtpFeedback({
        ok: true,
        text: `Testmail skickat från ${res.from} till ${testTo.trim()}.`,
      });
    } catch (err) {
      setSmtpFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Kunde inte skicka testmail.',
      });
    } finally {
      setSendingTest(false);
    }
  }

  async function handleLinkupLogin(e: React.FormEvent) {
    e.preventDefault();
    setLiBusy(true);
    setLiFeedback(null);
    try {
      const res = await loginLinkupLinkedin({
        email: liEmail.trim(),
        password: liPassword,
        country: liCountry.trim().toUpperCase() || 'SE',
      });
      if (res.status === 'verification_required') {
        setLiStep('verify');
        setLiFeedback({
          ok: true,
          text: res.message || 'Ange verifieringskoden från LinkedIn för att slutföra.',
        });
      } else {
        setLiPassword('');
        setLiFeedback({
          ok: true,
          text: `LinkedIn-kontot ${res.accountEmail || liEmail} är nu kopplat via linkupapi.com.`,
        });
        await onRefreshStatus();
      }
    } catch (err) {
      setLiFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Kunde inte logga in på LinkedIn.',
      });
    } finally {
      setLiBusy(false);
    }
  }

  async function handleLinkupVerify(e: React.FormEvent) {
    e.preventDefault();
    setLiBusy(true);
    setLiFeedback(null);
    try {
      const res = await verifyLinkupCode(liCode.trim());
      setLiCode('');
      setLiPassword('');
      setLiStep('login');
      setLiFeedback({
        ok: true,
        text: `Verifieringen lyckades. ${res.accountEmail || 'LinkedIn-konto'} är nu kopplat.`,
      });
      await onRefreshStatus();
    } catch (err) {
      setLiFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Felaktig verifieringskod.',
      });
    } finally {
      setLiBusy(false);
    }
  }

  async function handleStartLinkupConnect() {
    setLiBusy(true);
    setLiFeedback(null);
    try {
      const res = await createLinkupConnectLink();
      if (!res.url || !res.url.startsWith('https://')) {
        throw new Error('LinkupAPI returnerade ingen giltig säker kopplingslänk.');
      }
      setLiConnectUrl(res.url);
      setLiFeedback({
        ok: true,
        text: 'Kopplingslänk klar. Klicka på "Öppna LinkedIn-koppling i ny flik", logga in där och klicka sedan på "Jag har anslutit — hämta konto".',
      });
    } catch (err) {
      setLiFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Kunde inte skapa LinkedIn-kopplingslänk.',
      });
    } finally {
      setLiBusy(false);
    }
  }

  const handleRefreshLinkupAccounts = useCallback(
    async (fromConnectFlow = false, silent = false) => {
      if (!silent) {
        setLiBusy(true);
        setLiFeedback(null);
      }
      try {
        // Always check pending hosted link status in case page reloaded / redirected via success_url
        const linkStatus = await checkLinkupConnectStatus().catch(() => null);
        const connectedViaLink = linkStatus?.status === 'connected';
        if (connectedViaLink) {
          setLiConnectUrl(null);
        }

        const accRes = await listLinkupAccounts();
        setLiAccounts(accRes.accounts);
        setLiSelectedId(accRes.selectedAccountId);

        if (accRes.accounts.length > 0 || connectedViaLink) {
          setLiConnectUrl(null);
          await onRefreshStatus();
          if (!silent) {
            setLiFeedback({
              ok: true,
              text: `Hittade ${accRes.accounts.length || 1} anslutet LinkedIn-konto via linkupapi.com.`,
            });
          }
          return;
        }

        if (silent) return;

        await onRefreshStatus();

        if (linkStatus?.status === 'checkpoint') {
          setLiFeedback({
            ok: false,
            text: 'Verifieringskod (2FA) väntar fortfarande i LinkupAPI-fliken. Slutför verifieringen där och klicka sedan igen.',
          });
        } else if (linkStatus?.status === 'expired') {
          setLiConnectUrl(null);
          setLiFeedback({
            ok: false,
            text: 'Kopplingslänken har löpt ut. Klicka på "Anslut LinkedIn-konto" för att skapa en ny länk.',
          });
        } else if (fromConnectFlow || accRes.hasPendingLink || linkStatus?.hasPendingLink) {
          setLiFeedback({
            ok: false,
            text: linkStatus?.message
              ? `Kunde inte bekräfta kopplingen ännu: ${linkStatus.message}`
              : 'Kopplingen har inte slutförts ännu i LinkupAPI. Logga in i LinkedIn-fliken som öppnades, vänta några sekunder och försök sedan igen.',
          });
        } else {
          setLiFeedback({
            ok: false,
            text: 'Inga anslutna LinkedIn-konton finns ännu på din LinkupAPI-nyckel. Klicka på "Anslut LinkedIn-konto" för att koppla ett konto först.',
          });
        }
      } catch (err) {
        if (!silent) {
          setLiFeedback({
            ok: false,
            text:
              err instanceof Error
                ? err.message
                : 'Kunde inte hämta anslutna konton från linkupapi.com.',
          });
        }
      } finally {
        if (!silent) {
          setLiBusy(false);
        }
      }
    },
    [onRefreshStatus]
  );

  // Silently re-attach an existing/completed LinkedIn account on mount (e.g. after success_url redirect or server restart)
  useEffect(() => {
    if (!status?.linkup.apiKeyConfigured || status.linkup.connected) return;
    if (autoCheckedRef.current) return;
    autoCheckedRef.current = true;
    void handleRefreshLinkupAccounts(false, true);
  }, [status?.linkup.apiKeyConfigured, status?.linkup.connected, handleRefreshLinkupAccounts]);

  // Automatically check status when user returns to this tab after finishing LinkupAPI login
  useEffect(() => {
    if (!liConnectUrl || status?.linkup.connected) return;
    const onFocus = () => {
      void handleRefreshLinkupAccounts(true, true);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [liConnectUrl, status?.linkup.connected, handleRefreshLinkupAccounts]);

  async function handleSelectLinkupAccount(account: LinkupAccountSummary) {
    setLiBusy(true);
    setLiFeedback(null);
    try {
      const label = account.email || account.name;
      await selectLinkupAccount({ accountId: account.id, label });
      setLiSelectedId(account.id);
      await onRefreshStatus();
      setLiFeedback({ ok: true, text: `Valt LinkedIn-konto: ${label}.` });
    } catch (err) {
      setLiFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Kunde inte välja LinkedIn-konto.',
      });
    } finally {
      setLiBusy(false);
    }
  }

  async function handleDisconnectLinkup() {
    setLiBusy(true);
    setLiFeedback(null);
    try {
      await disconnectLinkupLinkedin();
      setLiConnectUrl(null);
      setLiAccounts([]);
      setLiSelectedId(null);
      setLiFeedback({ ok: true, text: 'LinkedIn-kopplingen har tagits bort.' });
      await onRefreshStatus();
    } catch (err) {
      setLiFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Kunde inte koppla från.',
      });
    } finally {
      setLiBusy(false);
    }
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex items-center justify-between gap-4">
        <p className="text-sm text-slate-600">
          Anslut det Google-konto du vill skicka e-post ifrån, och koppla LinkedIn via <strong className="text-slate-900">linkupapi.com</strong>.
        </p>
        <button
          type="button"
          disabled={loading}
          onClick={() => void onRefreshStatus()}
          className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Uppdatera status</span>
        </button>
      </div>

      {/* Primary Email Card: One-click Google / Gmail connect */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="flex items-start gap-3">
            <Mail className="w-5 h-5 text-[#0F4C5C] mt-0.5 shrink-0" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                E-post via Google-konto (Gmail)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {gmailConnection.connected
                  ? `Skickar från ${gmailConnection.email || 'anslutet Google-konto'} (sparas vid omladdning)`
                  : gmailConnection.needsReconnect && gmailConnection.email
                  ? `Senast anslutet konto: ${gmailConnection.email} — sessionen har löpt ut`
                  : 'Enklast — välj vilket Google-konto du vill skicka ifrån utan lösenord eller SMTP-fält.'}
              </p>
            </div>
          </div>

          <div className="inline-flex items-center gap-1.5 text-xs font-medium shrink-0">
            {gmailConnection.connected ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span className="text-emerald-700">Ansluten</span>
              </>
            ) : gmailConnection.needsReconnect ? (
              <>
                <AlertCircle className="w-4 h-4 text-amber-600" />
                <span className="text-amber-700">Behöver återanslutas</span>
              </>
            ) : (
              <>
                <AlertCircle className="w-4 h-4 text-amber-600" />
                <span className="text-amber-700">Ej ansluten</span>
              </>
            )}
          </div>
        </div>

        {!gmailConnection.connected ? (
          <div className="space-y-3">
            {gmailConnection.needsReconnect && gmailConnection.email ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={gmailBusy}
                    onClick={() => void handleConnectGmailClick(gmailConnection.email || undefined)}
                    className="inline-flex items-center gap-3 px-4 py-2.5 text-sm font-medium text-[#1F1F1F] bg-white border border-[#747775]/40 hover:bg-slate-50 rounded-lg shadow-xs disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    <GoogleMark />
                    <span>{gmailBusy ? 'Återansluter...' : `Återanslut ${gmailConnection.email}`}</span>
                  </button>
                  <button
                    type="button"
                    disabled={gmailBusy}
                    onClick={() => void handleConnectGmailClick()}
                    className="px-3.5 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
                  >
                    Byt konto
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setGmailFeedback(null);
                      void onDisconnectGmail();
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Koppla från</span>
                  </button>
                </div>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Google låter av säkerhetsskäl webbläsarkopplingar vara aktiva i cirka 1 timme innan de behöver bekräftas på nytt. För en <strong>permanent</strong> koppling som aldrig löper ut, använd SMTP med ett Google App-lösenord nedan.
                  </p>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={gmailBusy}
                    onClick={() => void handleConnectGmailClick()}
                    className="inline-flex items-center gap-3 px-4 py-2.5 text-sm font-medium text-[#1F1F1F] bg-white border border-[#747775]/40 hover:bg-slate-50 rounded-lg shadow-xs disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    <GoogleMark />
                    <span>{gmailBusy ? 'Ansluter...' : 'Anslut Google-konto'}</span>
                  </button>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Välj t.ex. <span className="font-mono text-slate-700">niklas@mindwile.se</span> eller{' '}
                    <span className="font-mono text-slate-700">niklas@mindwile.com</span> i popup-fönstret. Kopplingen behålls över omladdningar och nya flikar i cirka 1 timme.
                  </p>
              </>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={gmailBusy}
                onClick={() => void handleConnectGmailClick()}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
              >
                <GoogleMark />
                <span>Byt Google-konto</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setGmailFeedback(null);
                  void onDisconnectGmail();
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Koppla från</span>
              </button>
            </div>

            <form
              onSubmit={handleSendGmailTest}
              className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row gap-2"
            >
              <input
                type="email"
                required
                value={gmailTestTo}
                onChange={(e) => setGmailTestTo(e.target.value)}
                placeholder="Skicka testmail via Gmail till..."
                className="flex-1 px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
              />
              <button
                type="submit"
                disabled={sendingGmailTest}
                className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer"
              >
                {sendingGmailTest ? 'Skickar...' : 'Skicka testmail'}
              </button>
            </form>
          </div>
        )}

        {gmailFeedback && (
          <p className={`text-xs ${gmailFeedback.ok ? 'text-emerald-700' : 'text-red-700'}`}>
            {gmailFeedback.text}
          </p>
        )}
      </section>

      {/* Secondary / Fallback Email Card: Custom SMTP */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <button
          type="button"
          onClick={() => setShowSmtpSection((prev) => !prev)}
          className="w-full flex items-center justify-between gap-3 text-left cursor-pointer"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Alternativ: Permanent SMTP-koppling (löper aldrig ut)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {status?.smtp.configured && !status.smtp.hostLooksInvalid
                ? `Konfigurerad via ${status.smtp.host}:${status.smtp.port}`
                : 'Ställ in med t.ex. Google App-lösenord (SMTP_HOST, SMTP_USER, SMTP_PASS i Vercel) så slipper du återansluta.'}
            </p>
          </div>
          {showSmtpSection ? (
            <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
          )}
        </button>

        {showSmtpSection && (
        <>
        {/* Always-visible SMTP fields summary & inline editor */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <h3 className="text-xs font-medium text-slate-700">
              SMTP-inställningar
            </h3>
            {!editingSmtp && (
              <button
                type="button"
                onClick={openSmtpEditor}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F4C5C] bg-[#0F4C5C]/[0.07] hover:bg-[#0F4C5C]/[0.14] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Redigera värden</span>
              </button>
            )}
          </div>

          {!editingSmtp ? (
            <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 overflow-hidden text-xs">
              <div className="grid grid-cols-12 gap-3 px-3.5 py-2.5 bg-slate-50/70">
                <span className="col-span-4 font-mono font-medium text-slate-700">SMTP_HOST</span>
                <div className="col-span-8 min-w-0">
                  <span className={`font-mono break-all ${status?.smtp.hostLooksInvalid ? 'text-red-700 font-medium' : 'text-slate-900'}`}>
                    {status?.smtp.host || 'Ej angiven'}
                  </span>
                  {status?.smtp.hostLooksInvalid && (
                    <p className="mt-1 text-red-700 leading-relaxed">
                      Ser ut som en e-postadress. Klicka på <strong>Redigera värden</strong> och ange din leverantörs serveradress.
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-12 gap-3 px-3.5 py-2.5">
                <span className="col-span-4 font-mono font-medium text-slate-700">SMTP_PORT</span>
                <span className="col-span-8 font-mono tabular-nums text-slate-900">
                  {status?.smtp.port || 587}
                </span>
              </div>

              <div className="grid grid-cols-12 gap-3 px-3.5 py-2.5">
                <span className="col-span-4 font-mono font-medium text-slate-700">SMTP_USER</span>
                <span className="col-span-8 font-mono text-slate-900 break-all">
                  {status?.smtp.user || 'Ej angiven (ska vara niklas@mindwile.se)'}
                </span>
              </div>

              <div className="grid grid-cols-12 gap-3 px-3.5 py-2.5">
                <span className="col-span-4 font-mono font-medium text-slate-700">SMTP_PASS</span>
                <span className="col-span-8 font-mono text-slate-900">
                  {status?.smtp.passConfigured ? '••••••••' : 'Ej angiven'}
                </span>
              </div>

              <div className="grid grid-cols-12 gap-3 px-3.5 py-2.5">
                <span className="col-span-4 font-mono font-medium text-slate-700">SMTP_FROM</span>
                <span className="col-span-8 font-mono text-slate-900 break-all">
                  {status?.smtp.fromEmail || 'niklas@mindwile.se'}
                </span>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSaveSmtp} className="space-y-4 p-4 bg-slate-50/70 border border-slate-200 rounded-lg">
              <div>
                <p className="text-[11px] font-medium text-slate-600 mb-2">
                  Snabbval för vanligaste leverantörer:
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {SMTP_PRESETS.map((p) => (
                    <button
                      key={p.host}
                      type="button"
                      onClick={() => {
                        setSmtpHost(p.host);
                        setSmtpPort(p.port);
                      }}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                        smtpHost === p.host
                          ? 'bg-[#0F4C5C] text-white border-[#0F4C5C]'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-9">
                  <label className="block text-xs font-mono font-medium text-slate-700 mb-1">
                    SMTP_HOST *
                  </label>
                  <input
                    type="text"
                    required
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    placeholder="t.ex. smtp.gmail.com"
                    className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-xs font-mono font-medium text-slate-700 mb-1">
                    SMTP_PORT *
                  </label>
                  <select
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                  >
                    <option value="587">587 (TLS)</option>
                    <option value="465">465 (SSL)</option>
                    <option value="2525">2525</option>
                    <option value="25">25</option>
                  </select>
                </div>

                <div className="sm:col-span-6">
                  <label className="block text-xs font-mono font-medium text-slate-700 mb-1">
                    SMTP_USER *
                  </label>
                  <input
                    type="email"
                    required
                    value={smtpUser}
                    onChange={(e) => setSmtpUser(e.target.value)}
                    placeholder="niklas@mindwile.se"
                    className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                  />
                </div>

                <div className="sm:col-span-6">
                  <label className="block text-xs font-mono font-medium text-slate-700 mb-1">
                    SMTP_FROM *
                  </label>
                  <input
                    type="email"
                    required
                    value={smtpFrom}
                    onChange={(e) => setSmtpFrom(e.target.value)}
                    placeholder="niklas@mindwile.se"
                    className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                  />
                </div>

                <div className="sm:col-span-12">
                  <label className="block text-xs font-mono font-medium text-slate-700 mb-1">
                    SMTP_PASS {status?.smtp.passConfigured ? '(lämna tomt för att behålla nuvarande)' : '*'}
                  </label>
                  <input
                    type="password"
                    required={!status?.smtp.passConfigured}
                    value={smtpPass}
                    onChange={(e) => setSmtpPass(e.target.value)}
                    placeholder={
                      status?.smtp.passConfigured
                        ? '•••••••• (behåll nuvarande lösenord)'
                        : 'Ditt lösenord eller applösenord'
                    }
                    className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <p className="text-[11px] text-slate-500">
                  Sparas säkert i serverns minne. För permanent lagring efter omstart, lägg in värdena som miljövariabler i din hosting (t.ex. <strong>Settings → Environment Variables</strong> i Vercel eller <strong>Settings → Secrets</strong> i AI Studio).
                </p>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setEditingSmtp(false)}
                    className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    Avbryt
                  </button>
                  <button
                    type="submit"
                    disabled={savingSmtp}
                    className="px-4 py-1.5 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    {savingSmtp ? 'Sparar & testar...' : 'Spara & testa'}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>

        {status?.smtp.configured && (
          <div className="space-y-4 pt-2 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={smtpBusy}
                onClick={() => void handleVerifySmtp()}
                className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
              >
                {smtpBusy ? 'Verifierar...' : 'Testa SMTP-anslutning'}
              </button>
            </div>

            <form onSubmit={handleSendTestEmail} className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row gap-2">
              <input
                type="email"
                required
                value={testTo}
                onChange={(e) => setTestTo(e.target.value)}
                placeholder="Skicka testmail till e-postadress..."
                className="flex-1 px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
              />
              <button
                type="submit"
                disabled={sendingTest}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer"
              >
                {sendingTest ? 'Skickar...' : 'Skicka testmail'}
              </button>
            </form>
          </div>
        )}

        {smtpFeedback && (
          <p className={`text-xs ${smtpFeedback.ok ? 'text-emerald-700' : 'text-red-700'}`}>
            {smtpFeedback.text}
          </p>
        )}
        </>
        )}
      </section>

      {/* LinkedIn / LinkupAPI Card */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="flex items-start gap-3">
            <Linkedin className="w-5 h-5 text-[#0F4C5C] mt-0.5 shrink-0" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                LinkedIn via linkupapi.com
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {status?.linkup.connected
                  ? `Kopplat konto: ${status.linkup.accountEmail || 'Aktiv session'} (${status.linkup.country})`
                  : 'Skicka direktmeddelanden och kontaktförfrågningar'}
              </p>
            </div>
          </div>

          <div className="inline-flex items-center gap-1.5 text-xs font-medium">
            {status?.linkup.connected ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span className="text-emerald-700">Kopplat</span>
              </>
            ) : statusError && !status ? (
              <>
                <AlertCircle className="w-4 h-4 text-red-600" />
                <span className="text-red-700">API-fel</span>
              </>
            ) : (
              <>
                <AlertCircle className="w-4 h-4 text-amber-600" />
                <span className="text-amber-700">
                  {status?.linkup.apiKeyConfigured ? 'Inte inloggad' : 'API-nyckel saknas'}
                </span>
              </>
            )}
          </div>
        </div>

        {statusError && !status ? (
          <div className="p-4 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800 space-y-1.5">
            <p className="font-semibold">Kunde inte nå serverns API (/api/integrations/status).</p>
            <p className="leading-relaxed">
              Detta betyder att serverdelen inte svarar ännu (inte att dina nycklar saknas). Gör en ny deploy efter att du pushat senaste koden till GitHub.
            </p>
            <p className="font-mono text-[11px] text-red-700 break-words">{statusError}</p>
          </div>
        ) : !status?.linkup.apiKeyConfigured ? (
          <div className="text-sm text-slate-600 space-y-4">
            <p className="text-xs leading-relaxed">
              Av säkerhetsskäl skrivs API-nycklar aldrig in i själva appen, utan läggs in som miljövariabler på servern. Så snart <span className="font-mono text-slate-900">LINKUP_API_KEY</span> är tillagd aktiveras knappen för att ansluta ditt LinkedIn-konto här.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
                <p className="font-semibold text-slate-900">Om du kör i AI Studio</p>
                <p className="text-slate-600 leading-relaxed">
                  Öppna <strong>Settings → Secrets</strong> i AI Studios sidopanel (utanför appens egen meny) och lägg in variablerna nedan.
                </p>
              </div>
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
                <p className="font-semibold text-slate-900">Om du kör i Vercel</p>
                <p className="text-slate-600 leading-relaxed">
                  Öppna <strong>Vercel Dashboard → ditt projekt → Settings → Environment Variables</strong>, lägg in variablerna och gör en ny deploy.
                </p>
              </div>
            </div>
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg font-mono text-xs text-slate-700 space-y-1">
              <p>LINKUP_API_KEY=din-api-nyckel-fran-linkupapi</p>
              <p>LINKUP_COUNTRY=SE</p>
            </div>
          </div>
        ) : status.linkup.connected ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-slate-600">
                Ditt LinkedIn-konto är redo för direktmeddelanden och kontaktförfrågningar.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {status.linkup.source === 'v2_account' && (
                  <button
                    type="button"
                    disabled={liBusy}
                    onClick={() => void handleRefreshLinkupAccounts(false)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${liBusy ? 'animate-spin' : ''}`} />
                    <span>Byt / uppdatera konto</span>
                  </button>
                )}
                {status.linkup.source !== 'env' && (
                  <button
                    type="button"
                    disabled={liBusy}
                    onClick={() => void handleDisconnectLinkup()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 transition-colors cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Koppla från LinkedIn</span>
                  </button>
                )}
              </div>
            </div>

            {liAccounts.length > 1 && (
              <div className="pt-3 border-t border-slate-100 space-y-2">
                <p className="text-xs font-medium text-slate-700">Välj vilket LinkedIn-konto som ska användas:</p>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                  {liAccounts.map((acc) => {
                    const active = acc.id === (liSelectedId || status.linkup.accountId);
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        disabled={liBusy}
                        onClick={() => void handleSelectLinkupAccount(acc)}
                        className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs transition-colors cursor-pointer ${
                          active ? 'bg-[#0F4C5C]/[0.06] text-slate-900' : 'bg-white hover:bg-slate-50 text-slate-700'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="font-medium truncate">{acc.name}</p>
                          {acc.email && <p className="font-mono text-slate-500 truncate">{acc.email}</p>}
                        </div>
                        <span className={`font-medium shrink-0 ${active ? 'text-[#0F4C5C]' : 'text-slate-400'}`}>
                          {active ? 'Valt' : 'Välj'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-5">
            {/* Primary one-click Hosted Connection Link flow */}
            {!liConnectUrl ? (
              <div className="space-y-3">
                <p className="text-xs text-slate-600 leading-relaxed">
                  Anslut ditt LinkedIn-konto direkt via LinkupAPI:s säkra kopplingssida. Ditt LinkedIn-lösenord hanteras aldrig av appen.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={liBusy}
                    onClick={() => void handleStartLinkupConnect()}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    <Linkedin className="w-4 h-4 shrink-0" />
                    <span>{liBusy ? 'Skapar länk...' : 'Anslut LinkedIn-konto'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={liBusy}
                    onClick={() => void handleRefreshLinkupAccounts(false)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${liBusy ? 'animate-spin' : ''}`} />
                    <span>Hämta redan anslutna konton</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
                <p className="text-xs text-slate-700 leading-relaxed">
                  1. Öppna kopplingssidan i en ny flik och logga in på LinkedIn.<br />
                  2. Kom tillbaka hit och klicka på <strong>Jag har anslutit — hämta konto</strong>.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={liConnectUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                    <span>Öppna LinkedIn-koppling i ny flik</span>
                  </a>
                  <button
                    type="button"
                    disabled={liBusy}
                    onClick={() => void handleRefreshLinkupAccounts(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${liBusy ? 'animate-spin' : ''}`} />
                    <span>Jag har anslutit — hämta konto</span>
                  </button>
                  <button
                    type="button"
                    disabled={liBusy}
                    onClick={() => void handleStartLinkupConnect()}
                    className="px-3 py-2 text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                  >
                    Skapa ny länk
                  </button>
                </div>
              </div>
            )}

            {/* Account selector if accounts were fetched */}
            {liAccounts.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-slate-700">Tillgängliga LinkedIn-konton:</p>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                  {liAccounts.map((acc) => (
                    <button
                      key={acc.id}
                      type="button"
                      disabled={liBusy}
                      onClick={() => void handleSelectLinkupAccount(acc)}
                      className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs bg-white hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-slate-900 truncate">{acc.name}</p>
                        {acc.email && <p className="font-mono text-slate-500 truncate">{acc.email}</p>}
                      </div>
                      <span className="font-medium text-[#0F4C5C] shrink-0">Välj konto</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Optional legacy direct login fallback */}
            <div className="pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowLegacyLinkedinLogin((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2 text-left text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                <span>Alternativ: Logga in direkt med e-post &amp; lösenord</span>
                {showLegacyLinkedinLogin ? (
                  <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                )}
              </button>

              {showLegacyLinkedinLogin && (
                <div className="mt-4">
                  {liStep === 'login' ? (
                    <form onSubmit={handleLinkupLogin} className="space-y-4">
                      <p className="text-xs text-slate-600 leading-relaxed">
                        Logga in på ditt LinkedIn-konto via LinkupAPI:s direkta session. Lösenordet skickas enbart till LinkupAPI och lagras aldrig i webbläsaren eller databasen.
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <input
                          type="email"
                          required
                          value={liEmail}
                          onChange={(e) => setLiEmail(e.target.value)}
                          placeholder="LinkedIn e-post"
                          className="px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                        />
                        <input
                          type="password"
                          required
                          value={liPassword}
                          onChange={(e) => setLiPassword(e.target.value)}
                          placeholder="LinkedIn lösenord"
                          className="px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                        />
                        <input
                          type="text"
                          maxLength={2}
                          value={liCountry}
                          onChange={(e) => setLiCountry(e.target.value.toUpperCase())}
                          placeholder="Landskod (SE)"
                          className="px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={liBusy}
                        className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
                      >
                        {liBusy ? 'Ansluter...' : 'Logga in via LinkupAPI'}
                      </button>
                    </form>
                  ) : (
                    <form onSubmit={handleLinkupVerify} className="space-y-4">
                      <p className="text-xs text-slate-600">
                        Ange verifieringskoden som LinkedIn skickade till din e-post eller telefon.
                      </p>
                      <div className="flex flex-col sm:flex-row gap-2 max-w-sm">
                        <input
                          type="text"
                          required
                          value={liCode}
                          onChange={(e) => setLiCode(e.target.value)}
                          placeholder="Verifieringskod"
                          className="flex-1 px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                        />
                        <button
                          type="submit"
                          disabled={liBusy}
                          className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 cursor-pointer whitespace-nowrap"
                        >
                          {liBusy ? 'Verifierar...' : 'Verifiera'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {liFeedback && (
          <p className={`text-xs ${liFeedback.ok ? 'text-emerald-700' : 'text-red-700'}`}>
            {liFeedback.text}
          </p>
        )}
      </section>

      {/* Read-only Server Environment Variables Overview */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-start gap-3 pb-3 border-b border-slate-100">
          <Server className="w-5 h-5 text-[#0F4C5C] mt-0.5 shrink-0" />
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Servervariabler (miljöinställningar)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Översikt över vilka nycklar servern hittar just nu. Själva nyckelvärdena hanteras i ditt hosting-verktyg (Vercel eller AI Studio), aldrig i appens gränssnitt.
            </p>
          </div>
        </div>

        <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 overflow-hidden text-xs">
          <div className="grid grid-cols-12 gap-3 px-3.5 py-2.5">
            <span className="col-span-5 font-mono font-medium text-slate-700">LINKUP_API_KEY</span>
            <span className="col-span-4 text-slate-500">LinkedIn (linkupapi.com)</span>
            <span className={`col-span-3 text-right font-medium ${status?.linkup.apiKeyConfigured ? 'text-emerald-700' : statusError && !status ? 'text-red-700' : 'text-amber-700'}`}>
              {status?.linkup.apiKeyConfigured ? 'Inställd' : statusError && !status ? 'Okänd (API-fel)' : 'Saknas'}
            </span>
          </div>
          <div className="grid grid-cols-12 gap-3 px-3.5 py-2.5">
            <span className="col-span-5 font-mono font-medium text-slate-700">LINKUP_COUNTRY</span>
            <span className="col-span-4 text-slate-500">Landskod (standard: SE)</span>
            <span className="col-span-3 text-right font-mono text-slate-900">
              {status?.linkup.country || 'SE'}
            </span>
          </div>
          <div className="grid grid-cols-12 gap-3 px-3.5 py-2.5">
            <span className="col-span-5 font-mono font-medium text-slate-700">GEMINI_API_KEY</span>
            <span className="col-span-4 text-slate-500">AI-generering av utskick</span>
            <span className={`col-span-3 text-right font-medium ${status?.geminiConfigured ? 'text-emerald-700' : statusError && !status ? 'text-red-700' : 'text-amber-700'}`}>
              {status?.geminiConfigured ? 'Inställd' : statusError && !status ? 'Okänd (API-fel)' : 'Saknas'}
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
