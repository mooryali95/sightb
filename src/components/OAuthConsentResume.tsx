import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { takeRememberedConsent } from '@/lib/oauth-return-path';

/**
 * Someone who opened an assistant's connection request while signed out is
 * sent to sign in, and lands on the home page afterwards. This takes them
 * back to the request. The request page sits behind the same guard as every
 * other page, so the code step is never skipped.
 */
export function OAuthConsentResume() {
  const { user, loading } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (loading || !user || pathname !== '/') return;
    const path = takeRememberedConsent();
    if (path) navigate(path, { replace: true });
  }, [loading, user, pathname, navigate]);

  return null;
}
