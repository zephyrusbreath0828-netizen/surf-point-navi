import { createClient } from '@supabase/supabase-js';

// Only the project's browser-safe publishable/anon key belongs here. Never use service_role.
const url = import.meta.env.VITE_SUPABASE_URL?.trim() ?? '';
const key = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();
let usable = false;
try {
  const parsed = new URL(url);
  usable = ['https:', 'http:'].includes(parsed.protocol) && key.length > 10
    && !key.startsWith('sb_secret_');
  if (key.split('.').length === 3) {
    const payload = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (payload.role === 'service_role') usable = false;
  }
} catch { usable = false; }
export const cloudConfigured = usable;
// v2.0.3: dedicated OAuth callback route. The PKCE code is exchanged ONLY here,
// on a path the service worker never caches (public/sw.js skips /auth/*).
export const authCallbackPath = `${import.meta.env.BASE_URL}auth/callback`;
// Mirrors the SDK default (sb-<project-ref>-auth-token) for the debug panel.
export const authStorageKey = usable ? `sb-${new URL(url).hostname.split('.')[0]}-auth-token` : 'sb-auth-token';
export const supabase = usable ? createClient(url, key, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    // v2.0.3: OFF — the code exchange runs explicitly on /auth/callback
    // (exchangeCodeForSession), so it can never race a redirect back to "/".
    detectSessionInUrl: false,
    flowType: 'pkce',
  },
  global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) }) },
}) : null;
