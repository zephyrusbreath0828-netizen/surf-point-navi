import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { cloudConfigured, supabase } from '../lib/supabase.ts';
import { db, destroyPoint, editPoint, errorText, insertPoint, listCloudPoints, listFriendships, visibleProfiles,
  type CloudPoint, type Friendship, type PointInput, type PointPatch, type Profile } from '../lib/cloud.ts';
import { loadPoints } from '../lib/storage.ts';
import { loadAllPoints } from '../lib/loadPoints.ts';
import { loadUserMeta } from '../lib/userPoints.ts';

const standardIds = new Set(loadAllPoints().map((p) => p.id));
const legacyMeta = loadUserMeta();
const LEGACY = loadPoints().filter((p) => !standardIds.has(p.id) || !!legacyMeta[p.id]);
function imported(uid: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(`ssn.imported.v2.${uid}`) || '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

export function useCloud() {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(cloudConfigured);
  const [points, setPoints] = useState<CloudPoint[]>([]);
  const [friendships, setFriendships] = useState<Friendship[]>([]);
  const [profiles, setProfiles] = useState<Record<string, Profile>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  const [importedIds, setImportedIds] = useState<string[]>([]);
  const [authEvent, setAuthEvent] = useState<string | null>(null);
  const [sessionExpiresAt, setSessionExpiresAt] = useState<number | null>(null);
  const uidRef = useRef<string | null>(null);
  const revision = useRef(0);
  const clear = useCallback(() => {
    revision.current++;
    setPoints([]); setFriendships([]); setProfiles({}); setSyncedAt(null); setLoading(false);
  }, []);

  const reload = useCallback(async () => {
    if (!supabase) return true;
    const seq = ++revision.current;
    const uid = uidRef.current;
    setLoading(true); setError(null);
    // Never continue displaying a revoked private/friends row after a failed revalidation.
    setPoints([]); setFriendships([]); setProfiles({}); setSyncedAt(null);
    try {
      if (!navigator.onLine) throw new Error('オフラインです。共有ポイントはオンラインで再確認するまで表示しません。');
      const [rows, friends] = await Promise.all([listCloudPoints(), uid ? listFriendships() : Promise.resolve([])]);
      const people = await visibleProfiles([...rows.map((p) => p.created_by), ...friends.flatMap((f) => [f.user_id, f.friend_id]), ...(uid ? [uid] : [])]);
      if (seq !== revision.current || uid !== uidRef.current) return true;
      setPoints(rows); setFriendships(friends); setProfiles(people); setSyncedAt(Date.now());
      return true;
    } catch (e) {
      if (seq === revision.current) setError(errorText(e));
      return false;
    } finally { if (seq === revision.current) setLoading(false); }
  }, []);

  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    // Auth callbacks must stay synchronous (no SDK calls under the auth lock).
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!alive) return;
      setAuthEvent(event);
      setSessionExpiresAt(session?.expires_at ?? null);
      const next = session?.user ?? null;
      const changed = uidRef.current !== (next?.id ?? null);
      if (changed || event === 'INITIAL_SESSION' || event === 'SIGNED_OUT') {
        uidRef.current = next?.id ?? null;
        clear(); setUser(next); setNotice(null); setError(null);
        setImportedIds(next ? imported(next.id) : []);
        window.setTimeout(() => { if (alive) void reload(); }, 0);
      } else setUser(next);
      setAuthLoading(false);
    });
    const params = new URLSearchParams(window.location.search);
    if (params.has('error_description')) setError(params.get('error_description'));
    // v2.0.1: initialize() runs FIRST — it performs the PKCE exchange on the OAuth
    // callback and restores/refreshes the persisted session. Running getSession()
    // before it would read storage before the exchange and see "not logged in".
    const returnedFromOAuth = params.has('code') || params.has('error') || params.has('error_description');
    const client = supabase;
    void client.auth.initialize().then(({ error: e }) => {
      if (!alive) return null;
      if (e) {
        setError(returnedFromOAuth
          ? 'Googleログインを完了できませんでした（確認コードの有効期限切れ・再利用の可能性があります）。恐れ入りますが、もう一度ログインしてください。'
          : errorText(e));
      }
      // Persisted-session verification (startup getSession): runs after initialization
      // so the storage read reflects the exchanged/restored session.
      return client.auth.getSession();
    }).then((restored) => {
      if (!alive || !restored) return;
      if (restored.error) setError(errorText(restored.error));
      // v2.0.2: callback diagnostics — Google returned a code but no session exists.
      // This means the PKCE exchange failed on the Supabase side (typically a
      // Redirect URLs / Google Authorized redirect URI mismatch), not the app.
      if (!restored.data.session && returnedFromOAuth
        && !params.has('error') && !params.has('error_description')) {
        setError('Googleログインは完了しましたが、セッションを確立できませんでした。Supabase「Authentication → URL Configuration」のRedirect URLsにこのアプリのURLが登録されているか、Google側の「Authorized redirect URIs」にSupabaseのコールバックURL（https://<project-ref>.supabase.co/auth/v1/callback）が登録されているか確認してください。');
      }
      // INITIAL_SESSION normally resolves the gate; this guarantees the login
      // screen never hangs on (or flashes before) the restored state.
      setAuthLoading(false);
      // Remove one-time codes/errors only after initialization has settled.
      if (returnedFromOAuth) history.replaceState(null, '', window.location.pathname);
    }).catch(() => { if (alive) setAuthLoading(false); });
    const focus = () => { if (document.visibilityState === 'visible') void reload(); };
    const offline = () => { clear(); setError('オフラインです。共有ポイントは表示しません。標準ポイントは利用できます。'); };
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void reload(); }, 60_000);
    window.addEventListener('focus', focus); window.addEventListener('online', focus); window.addEventListener('offline', offline);
    return () => { alive = false; revision.current++; subscription.unsubscribe(); window.clearInterval(timer);
      window.removeEventListener('focus', focus); window.removeEventListener('online', focus); window.removeEventListener('offline', offline); };
  }, [clear, reload]);

  const requireUser = () => {
    if (!uidRef.current) throw new Error('Googleログインが必要です。');
    return uidRef.current;
  };
  const changed = async (message: string) => { setNotice(message); await reload(); };
  const login = async () => {
    setError(null);
    const redirectTo = new URL(import.meta.env.BASE_URL, window.location.origin).href;
    const { error: e } = await db().auth.signInWithOAuth({ provider: 'google', options: { redirectTo, queryParams: { prompt: 'select_account' } } });
    if (e) throw e;
  };
  const logout = async () => {
    const { error: e } = await db().auth.signOut({ scope: 'local' });
    if (e) throw e;
    // onAuthStateChange is the only authority for identity transitions. An older
    // logout response must never overwrite a newer sign-in from another tab.

  };
  const createPoint = async (input: PointInput) => {
    const uid = requireUser();
    const row = await insertPoint(input, uid);
    if (uid === uidRef.current) await changed('ポイントを保存しました。');
    return row;
  };
  const updatePoint = async (id: string, patch: PointPatch, expectedUpdatedAt: string) => {
    const uid = requireUser();
    await editPoint(id, uid, patch, expectedUpdatedAt);
    if (uid === uidRef.current) await changed('ポイントを更新しました。');
  };
  const deletePoint = async (id: string) => {
    const uid = requireUser();
    await destroyPoint(id, uid);
    if (uid === uidRef.current) await changed('ポイントを削除しました。');
  };
  const searchUsers = async (term: string): Promise<Profile[]> => {
    const uid = requireUser();
    if (term.trim().length < 2) return [];
    if (term.trim().length > 20) throw new Error('検索名は2〜20文字で入力してください。');
    const { data, error: e } = await db().rpc('search_profiles', { search_term: term.trim() });
    if (e) throw e;
    if (uid !== uidRef.current) return [];
    return (data ?? []) as Profile[];
  };
  const requestFriend = async (id: string) => {
    const uid = requireUser();
    if (uid === id) throw new Error('自分には友人申請できません。');
    const { error: e } = await db().from('friendships').insert({ user_id: uid, friend_id: id, status: 'pending' });
    if (e) throw e;
    if (uid === uidRef.current) await changed('友人申請を送信しました。');
  };
  const respondFriend = async (id: string, status: 'accepted' | 'rejected') => {
    const uid = requireUser();
    const { data, error: e } = await db().from('friendships').update({ status }).eq('id', id).eq('friend_id', uid).eq('status', 'pending').select('id');
    if (e) throw e;
    if (!data.length) throw new Error('申請が見つからないか、応答権限がありません。');
    if (uid === uidRef.current) await changed(status === 'accepted' ? '友人になりました。' : '申請を拒否しました。');
  };
  const removeFriend = async (id: string) => {
    const uid = requireUser();
    const { data, error: e } = await db().from('friendships').delete().eq('id', id).select('id');
    if (e) throw e;
    if (!data.length) throw new Error('友人関係が見つかりません。');
    if (uid === uidRef.current) await changed('友人関係・申請を解除しました。');
  };
  const updateDisplayName = async (name: string) => {
    const uid = requireUser();
    if (!name.trim() || name.trim().length > 30) throw new Error('表示名は1〜30文字で入力してください。');
    const { error: e } = await db().from('profiles').update({ display_name: name.trim() }).eq('id', uid).select('id').single();
    if (e) throw e;
    if (uid === uidRef.current) await changed('表示名を更新しました。');
  };
  const importLegacy = async (id: string) => {
    const uid = requireUser();
    const p = LEGACY.find((v) => v.id === id);
    if (!p) throw new Error('旧ポイントが見つかりません。');
    // Deterministic per-user UUID makes retries idempotent without trusting arbitrary legacy IDs.
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ssn-v2:${uid}:${id}`))).slice(0, 16);
    hash[6] = (hash[6] & 15) | 80; hash[8] = (hash[8] & 63) | 128;
    const hex = [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
    const cloudId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    try {
      await insertPoint({ ...p, name: p.name.slice(0, 30), prefecture: p.prefecture || '未設定', region: p.region || 'custom', comment: loadUserMeta()[id]?.comment?.slice(0, 200) ?? '', visibility: 'private' }, uid, cloudId);
    } catch (e) {
      if (!e || typeof e !== 'object' || !('code' in e) || e.code !== '23505') throw e;
      const { data, error: checkError } = await db().from('user_surf_points').select('id').eq('id', cloudId).eq('created_by', uid).single();
      if (checkError || !data) throw e;
    }
    if (uid === uidRef.current) {
      const ids = [...new Set([...imported(uid), id])];
      try { localStorage.setItem(`ssn.imported.v2.${uid}`, JSON.stringify(ids)); } catch { /* ID ledger only; DB row is authoritative */ }
      setImportedIds(ids); await changed('旧ポイントを「自分のみ」で移行しました。');
    }
  };

  return { configured: cloudConfigured, user, authLoading, points, friendships, profiles, loading, error, notice, syncedAt, authEvent, sessionExpiresAt,
    login, logout, reload: async () => { if (!await reload()) throw new Error('クラウドを再取得できませんでした。通信環境を確認してください。'); }, createPoint, updatePoint, deletePoint, searchUsers, requestFriend, respondFriend, removeFriend, updateDisplayName,
    legacyPoints: LEGACY.filter((p) => !importedIds.includes(p.id)), importLegacy };
}
export type CloudState = ReturnType<typeof useCloud>;
