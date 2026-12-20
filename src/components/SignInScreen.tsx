import { useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import { ArrowRight } from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';

export function SignInScreen() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  async function handleGoogleSignIn() {
    setLoading(true);
    setError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      const host = typeof window !== 'undefined' ? window.location.hostname : '';
      if (code === 'auth/unauthorized-domain') {
        setError(
          `Domänen "${host}" är inte godkänd i Firebase Authentication. Lägg till "${host}" under Firebase Console → Authentication → Settings → Authorized domains (projekt: gen-lang-client-0521749335).`
        );
      } else if (code === 'auth/popup-blocked') {
        setError('Webbläsaren blockerade popup-fönstret. Tillåt popup-fönster för denna sida och försök igen.');
      } else if (code === 'auth/popup-closed-by-user') {
        setError('Inloggningsfönstret stängdes innan inloggningen blev klar. Försök igen.');
      } else if (code === 'auth/cancelled-popup-request') {
        setError('Ett annat inloggningsfönster var redan öppet. Försök igen.');
      } else if (code === 'auth/operation-not-allowed') {
        setError('Google-inloggning är inte aktiverad i Firebase Authentication.');
      } else {
        setError(
          `Kunde inte logga in med Google${code ? ` (${code})` : ''}. Kontrollera att popup-fönster är tillåtna och att domänen "${host}" är godkänd i Firebase.`
        );
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-stretch">
      {/* Left panel: Brand & Sign in */}
      <div className="flex-1 flex flex-col justify-between px-8 py-10 lg:px-16 xl:px-24">
        <div>
          <span className="text-lg font-semibold tracking-tight text-slate-900">
            Mindwile Outreach
          </span>
        </div>

        <div className="max-w-md w-full my-auto py-12">
          <p className="text-xs font-medium text-[#0F4C5C] tracking-wide mb-3">
            niklas@mindwile.se · linkupapi.com
          </p>
          <h1
            className="text-3xl lg:text-4xl font-semibold tracking-tight text-slate-900 leading-[1.15]"
            style={{ textWrap: 'balance' }}
          >
            Personliga utskick via e-post och LinkedIn på ett ställe.
          </h1>
          <p className="mt-4 text-sm text-slate-600 leading-relaxed">
            Lägg in kontakter med e-postadress och LinkedIn-URL, skapa återanvändbara mallar och generera skräddarsydda meddelanden som skickas direkt från ditt konto.
          </p>

          <div className="mt-8 space-y-3">
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={loading}
              className="w-full flex items-center justify-center gap-3 px-5 py-3 text-sm font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3B48] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
            >
              <span>{loading ? 'Loggar in...' : 'Logga in med Google'}</span>
              {!loading && <ArrowRight className="w-4 h-4" />}
            </button>

            {error && (
              <p className="text-xs text-red-700 leading-relaxed" role="alert">
                {error}
              </p>
            )}
          </div>

          <div className="mt-10 pt-6 border-t border-slate-200 grid grid-cols-3 gap-6 text-xs">
            <div>
              <p className="font-medium text-slate-900">Kontakter</p>
              <p className="mt-1 text-slate-500">Manuellt eller CSV</p>
            </div>
            <div>
              <p className="font-medium text-slate-900">Mallar</p>
              <p className="mt-1 text-slate-500">E-post &amp; LinkedIn</p>
            </div>
            <div>
              <p className="font-medium text-slate-900">Utskick</p>
              <p className="mt-1 text-slate-500">SMTP &amp; LinkupAPI</p>
            </div>
          </div>
        </div>

        <p className="text-xs text-slate-500">
          Mindwile AB · Alla kontakter och utskick lagras privat för ditt konto.
        </p>
      </div>

      {/* Right panel: Editorial architectural image */}
      <div className="hidden lg:block lg:w-[46%] relative overflow-hidden bg-slate-200">
        {!imgFailed ? (
          <img
            src="/src/assets/images/nordic_workspace_cover_1797794843273.jpg"
            alt="Minimalistiskt nordiskt arbetsrum med dagsljus och ekbord"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="absolute inset-0 w-full h-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-[#0F4C5C] via-slate-800 to-slate-900" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/65 via-slate-950/15 to-transparent" />
        <div className="absolute bottom-10 left-10 right-10 text-white">
          <p className="text-sm leading-relaxed text-white/90 max-w-sm">
            “Tydligare struktur i dialogen, färre manuella steg och full kontroll över varje meddelande innan det går iväg.”
          </p>
          <p className="mt-3 text-xs text-white/75">
            Mindwile · E-post och LinkedIn-arbetsyta
          </p>
        </div>
      </div>
    </div>
  );
}
