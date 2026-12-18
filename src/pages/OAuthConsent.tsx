import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Link2, ShieldCheck, Eye, Ban } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import { useAuth } from '@/hooks/useAuth';
import { useSecondFactorGate } from '@/hooks/useSecondFactorGate';
import { CONSENT_PATH, forgetConsent, rememberConsent } from '@/lib/oauth-return-path';
import { answerConsentRequest, getConsentRequest, type ConsentRequest } from '@/services/oauthConsentService';

const SCOPE_LABELS: Record<string, string> = {
  openid: 'التعرّف على هويتك',
  profile: 'الاطلاع على اسمك',
  email: 'الاطلاع على بريدك الإلكتروني',
  phone: 'الاطلاع على رقم جوالك',
};

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; request: ConsentRequest }
  | { kind: 'leaving' };

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-dvh flex items-center justify-center bg-background p-4">
      <div className="pop-in w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-sm space-y-5">{children}</div>
    </main>
  );
}

function ConsentBody({ authorizationId }: { authorizationId: string }) {
  const { user, signOut } = useAuth();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    // Signed in and past the code step: nothing left to resume.
    forgetConsent();
    getConsentRequest(authorizationId)
      .then((result) => {
        if (!active) return;
        if (result.kind === 'redirect') {
          setState({ kind: 'leaving' });
          window.location.href = result.url;
          return;
        }
        setState({ kind: 'ready', request: result.request });
      })
      .catch(() => {
        if (active) setState({ kind: 'error', message: 'انتهت صلاحية طلب الربط أو أنه غير صالح. أعد المحاولة من المساعد نفسه.' });
      });
    return () => {
      active = false;
    };
  }, [authorizationId]);

  async function decide(approve: boolean) {
    setBusy(approve ? 'approve' : 'deny');
    setActionError(null);
    try {
      const target = await answerConsentRequest(authorizationId, approve);
      setState({ kind: 'leaving' });
      window.location.href = target;
    } catch {
      setBusy(null);
      setActionError(approve ? 'تعذّر إتمام الربط. حاول مرة أخرى.' : 'تعذّر إلغاء الطلب. يمكنك إغلاق هذه الصفحة.');
    }
  }

  if (state.kind === 'loading' || state.kind === 'leaving') {
    return (
      <Shell>
        <div className="text-center space-y-3 py-6" role="status">
          <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto" aria-hidden="true" />
          <p className="text-sm text-muted-foreground">{state.kind === 'leaving' ? 'جاري إعادتك إلى المساعد...' : 'جاري تحميل طلب الربط...'}</p>
        </div>
      </Shell>
    );
  }

  if (state.kind === 'error') {
    return (
      <Shell>
        <div className="text-center space-y-3">
          <div className="w-12 h-12 rounded-full bg-destructive/10 text-destructive flex items-center justify-center mx-auto" aria-hidden="true">
            <Ban className="w-6 h-6" />
          </div>
          <h1 className="text-lg font-semibold text-foreground">تعذّر فتح طلب الربط</h1>
          <p className="text-sm text-muted-foreground" role="alert">{state.message}</p>
          <Button asChild variant="outline"><Link to="/">العودة إلى رؤية</Link></Button>
        </div>
      </Shell>
    );
  }

  const { request } = state;
  const client = request.clientName || 'تطبيق خارجي';
  const known = request.scopes.filter((s) => SCOPE_LABELS[s]);
  const unknown = request.scopes.filter((s) => !SCOPE_LABELS[s]);

  return (
    <Shell>
      <header className="text-center space-y-2">
        <div className="w-12 h-12 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto" aria-hidden="true">
          <Link2 className="w-6 h-6" />
        </div>
        <h1 className="text-lg font-semibold text-foreground">ربط {client} بحسابك في رؤية</h1>
        <p className="text-sm text-muted-foreground">سيتمكن {client} من قراءة بياناتك في رؤية باسمك.</p>
      </header>

      <dl className="rounded-xl bg-muted/50 p-3 text-sm space-y-2">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">الحساب</dt>
          <dd className="font-medium text-foreground truncate" dir="ltr">{user?.email}</dd>
        </div>
        {request.redirectHost && (
          <div className="flex items-center justify-between gap-3">
            <dt className="text-muted-foreground">سيعود إلى</dt>
            <dd className="font-medium text-foreground truncate" dir="ltr">{request.redirectHost}</dd>
          </div>
        )}
      </dl>

      <ul className="space-y-3 text-sm text-foreground">
        <li className="flex gap-3">
          <Eye className="w-4 h-4 mt-0.5 shrink-0 text-primary" aria-hidden="true" />
          <span>الاطلاع على الشركات والمشاريع وملخصها المالي ومصروفاتها، للقراءة فقط. لا يستطيع الإضافة أو التعديل أو الاعتماد أو الحذف.</span>
        </li>
        {known.length > 0 && (
          <li className="flex gap-3">
            <Link2 className="w-4 h-4 mt-0.5 shrink-0 text-primary" aria-hidden="true" />
            <span>{known.map((s) => SCOPE_LABELS[s]).join('، ')}.</span>
          </li>
        )}
        {unknown.map((s) => (
          <li key={s} className="flex gap-3">
            <Link2 className="w-4 h-4 mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            <span>إذن إضافي مطلوب: <span dir="ltr">{s}</span></span>
          </li>
        ))}
        <li className="flex gap-3">
          <ShieldCheck className="w-4 h-4 mt-0.5 shrink-0 text-success" aria-hidden="true" />
          <span>يرى فقط ما تسمح به صلاحياتك الحالية في رؤية، ولا يتجاوزها.</span>
        </li>
      </ul>

      {actionError && <p className="text-sm text-destructive" role="alert">{actionError}</p>}

      <div className="flex flex-col gap-2">
        <Button onClick={() => decide(true)} disabled={busy !== null}>
          {busy === 'approve' ? 'جاري الربط...' : `السماح لـ ${client}`}
        </Button>
        <Button variant="outline" onClick={() => decide(false)} disabled={busy !== null}>
          {busy === 'deny' ? 'جاري الإلغاء...' : 'إلغاء الربط'}
        </Button>
      </div>

      <p className="text-center text-xs text-muted-foreground">
        لست {user?.email ? <span dir="ltr">{user.email}</span> : 'صاحب هذا الحساب'}؟{' '}
        <button
          type="button"
          className="text-primary hover:underline"
          onClick={() => {
            // Keep the request, so signing in as someone else comes back here.
            rememberConsent(`${CONSENT_PATH}?authorization_id=${encodeURIComponent(authorizationId)}`);
            void signOut();
          }}
        >
          الدخول بحساب آخر
        </button>
      </p>
    </Shell>
  );
}

export default function OAuthConsent() {
  const [params] = useSearchParams();
  const authorizationId = params.get('authorization_id') ?? '';
  const { user, loading } = useAuth();
  const secondFactor = useSecondFactorGate(user?.id);

  // Before the guard sends a signed-out visitor away, note where to return.
  useEffect(() => {
    if (!loading && (!user || secondFactor === 'needs-code') && authorizationId) {
      rememberConsent(`${CONSENT_PATH}?authorization_id=${encodeURIComponent(authorizationId)}`);
    }
  }, [loading, user, secondFactor, authorizationId]);

  if (!authorizationId) {
    return (
      <Shell>
        <div className="text-center space-y-3">
          <h1 className="text-lg font-semibold text-foreground">طلب ربط غير مكتمل</h1>
          <p className="text-sm text-muted-foreground" role="alert">هذه الصفحة تُفتح من المساعد عند ربطه بحسابك. ابدأ الربط من Claude أو ChatGPT.</p>
          <Button asChild variant="outline"><Link to="/">العودة إلى رؤية</Link></Button>
        </div>
      </Shell>
    );
  }

  return (
    <ProtectedRoute>
      <ConsentBody authorizationId={authorizationId} />
    </ProtectedRoute>
  );
}
