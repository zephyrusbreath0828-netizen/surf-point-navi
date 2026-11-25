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
export const supabase = usable ? createClient(url, key, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: 'pkce',
    storageKey: 'ssn.auth.v2',
  },
  global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) }) },
}) : null;
