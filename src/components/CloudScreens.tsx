import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { CloudState } from '../hooks/useCloud.ts';
import { authStorageKey } from '../lib/supabase.ts';
import type { Visibility, CloudPoint, Profile } from '../lib/cloud.ts';
import { VisibilityPicker } from './VisibilityPicker.tsx';

type ScreenProps = {
  cloud: CloudState;
  onManage?: () => void;
  onOpen?: (id: string) => void;
  initialEdit?: string;
};
type Friendship = CloudState['friendships'][number];

const cardCls = 'rounded-2xl border border-sand-300/60 bg-white p-4 shadow-sm';
const inputCls = 'w-full rounded-xl border border-sand-300 bg-sand-50 px-3 py-2.5 text-base text-ocean-950 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-lagoon-500 disabled:opacity-60';
const buttonCls = 'inline-flex min-h-11 items-center justify-center rounded-xl bg-ocean-900 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-ocean-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lagoon-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';
const secondaryCls = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-sand-300 bg-white px-3 py-2 text-xs font-bold text-ocean-800 hover:bg-sand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lagoon-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';
const dangerCls = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-coral-500/40 px-3 py-2 text-xs font-bold text-ocean-950 hover:bg-coral-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';
const visibilityLabels: Record<Visibility, string> = { private: '自分のみ', friends: '友人のみ', public: '全体公開' };

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return '通信に失敗しました。接続を確認して、もう一度お試しください。';
}

/** Lock synchronously against double taps; ignore completions after an account change or unmount. */
function useCloudAction(scope: string | null) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const locked = useRef(false);
  const sequence = useRef(0);

  useEffect(() => {
    sequence.current += 1;
    locked.current = false;
    setBusy(null);
    setError(null);
    setNotice(null);
    return () => { sequence.current += 1; };
  }, [scope]);

  const run = async (label: string, task: () => Promise<void>, success?: string): Promise<boolean> => {
    if (locked.current) return false;
    locked.current = true;
    const ticket = ++sequence.current;
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      await task();
      if (ticket !== sequence.current) return false;
      if (success) setNotice(success);
      return true;
    } catch (cause) {
      if (ticket === sequence.current) setError(errorMessage(cause));
      return false;
    } finally {
      if (ticket === sequence.current) {
        locked.current = false;
        setBusy(null);
      }
    }
  };

  return { busy, error, notice, run };
}

function Feedback({ error, notice }: { error?: string | null; notice?: string | null }) {
  return (
    <>
      {error && <p role="alert" className="break-words rounded-xl border border-coral-500/40 bg-white p-3 text-sm leading-relaxed text-ocean-950">{error}</p>}
      {!error && notice && <p role="status" className="break-words rounded-xl border border-lagoon-500/30 bg-foam-100 p-3 text-sm leading-relaxed text-ocean-800">{notice}</p>}
    </>
  );
}

function ScreenHeader({ eyebrow, title, children }: { eyebrow: string; title: string; children: ReactNode }) {
  return (
    <header className="rounded-b-3xl bg-gradient-to-br from-ocean-950 via-ocean-900 to-ocean-700 px-5 pb-10 pt-6 text-white">
      <p className="font-display text-[10px] font-bold tracking-[0.25em] text-foam-200">{eyebrow}</p>
      <h1 className="mt-1 text-2xl font-black">{title}</h1>
      <p className="mt-2 text-xs leading-relaxed text-foam-200">{children}</p>
    </header>
  );
}

function Unconfigured() {
  return (
    <section className={cardCls} aria-label="クラウド接続設定">
      <h2 className="font-bold text-ocean-950">Supabase未設定</h2>
      <p className="mt-2 text-sm leading-relaxed text-neutral-600">
        現在は標準ポイントを利用できます。公開投稿の閲覧・クラウドへの保存・友人機能を使うには、管理者による設定と再デプロイが必要です。
      </p>
      <p className="mt-3 break-words rounded-xl bg-sand-50 p-3 text-xs leading-relaxed text-ocean-800">
        環境変数 <code>VITE_SUPABASE_URL</code> と <code>VITE_SUPABASE_PUBLISHABLE_KEY</code>（または <code>VITE_SUPABASE_ANON_KEY</code>）を設定し、管理者が所定のSQL（テーブル・アクセス制御）を適用してください。Googleログインの認証設定とリダイレクト先の登録も必要です。
      </p>
      <p className="mt-2 text-xs leading-relaxed text-neutral-600">管理者用の秘密キーはアプリに設定しないでください。</p>
    </section>
  );
}

export function LoginNotice({ cloud }: { cloud: CloudState }) {
  const action = useCloudAction(cloud.user?.id ?? null);
  if (!cloud.configured) return <Unconfigured />;
  if (cloud.authLoading) return <p role="status" className={cardCls}>ログイン状態を確認中…</p>;
  if (cloud.user) return null;

  return (
    <section className={`${cardCls} space-y-3`} aria-label="ログインのご案内" aria-busy={!!action.busy}>
      <div>
        <h2 className="font-bold text-ocean-950">見るだけなら、ログイン不要</h2>
        <p className="mt-2 text-sm leading-relaxed text-neutral-600">公開ポイントはそのまま閲覧できます。投稿・自分のポイント管理・友人機能にはログインが必要です。</p>
      </div>
      <button type="button" disabled={!!action.busy} onClick={() => { void action.run('login', () => cloud.login()); }} className={`${buttonCls} w-full`}>
        {action.busy ? 'ログイン処理中…' : 'Googleでログイン'}
      </button>
      <Feedback error={action.error ?? cloud.error} notice={cloud.notice} />
    </section>
  );
}

function SyncControl({ cloud, busy, onReload }: { cloud: CloudState; busy: boolean; onReload: () => void }) {
  const date = cloud.syncedAt === null ? null : new Date(cloud.syncedAt);
  const label = date && Number.isFinite(date.getTime()) ? date.toLocaleString('ja-JP') : 'まだ同期していません';
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sand-300/60 bg-sand-50 p-3">
      <p className="text-xs leading-relaxed text-neutral-600">最終同期<br /><span className="text-ocean-800">{label}</span></p>
      <button type="button" className={secondaryCls} disabled={busy || cloud.loading || cloud.authLoading} onClick={onReload}>
        {cloud.loading || busy ? '処理中…' : '最新の情報に更新'}
      </button>
    </div>
  );
}

function profileName(profile: Profile | undefined): string {
  return profile?.display_name?.trim() || 'ニックネーム未設定';
}

function FriendList({ title, empty, rows, userId, profiles, disabled, onRespond, onRemove }: {
  title: string;
  empty: string;
  rows: Friendship[];
  userId: string;
  profiles: Record<string, Profile>;
  disabled: boolean;
  onRespond: (id: string, status: 'accepted' | 'rejected') => void;
  onRemove: (row: Friendship) => void;
}) {
  return (
    <section className={cardCls}>
      <h2 className="text-sm font-bold text-ocean-950">{title}<span className="ml-2 text-xs font-normal text-neutral-500">{rows.length}件</span></h2>
      {rows.length === 0 ? <p className="mt-3 text-xs leading-relaxed text-neutral-600">{empty}</p> : (
        <ul className="mt-1 divide-y divide-sand-100">
          {rows.map((row) => {
            const otherId = row.user_id === userId ? row.friend_id : row.user_id;
            const name = profileName(profiles[otherId]);
            const incoming = row.status === 'pending' && row.friend_id === userId;
            return (
              <li key={row.id} className="space-y-2 py-3 last:pb-0">
                <div className="min-w-0">
                  <p className="break-words text-sm font-bold text-ocean-950">{name}</p>
                  <p className="mt-0.5 text-[11px] text-neutral-500">ユーザーID: <span className="font-mono">{otherId.slice(0, 8)}</span></p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {incoming ? <>
                    <button type="button" disabled={disabled} className={buttonCls} aria-label={`${name}の友人申請を承認`} onClick={() => onRespond(row.id, 'accepted')}>承認</button>
                    <button type="button" disabled={disabled} className={secondaryCls} aria-label={`${name}の友人申請を拒否`} onClick={() => onRespond(row.id, 'rejected')}>拒否</button>
                  </> : (
                    <button type="button" disabled={disabled} className={row.status === 'accepted' ? dangerCls : secondaryCls} onClick={() => onRemove(row)} aria-label={`${name}との${row.status === 'accepted' ? '友人関係を解除' : row.status === 'pending' ? '申請を取り消す' : '申請履歴を削除'}`}>
                      {row.status === 'accepted' ? '友人を解除' : row.status === 'pending' ? '申請を取り消す' : '履歴を削除して再申請可能にする'}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function AccountScreen({ cloud, onManage }: ScreenProps) {
  const userId = cloud.user?.id ?? null;
  const ownName = userId ? cloud.profiles[userId]?.display_name ?? '' : '';
  const action = useCloudAction(userId);
  const [nickname, setNickname] = useState(ownName);
  const nicknameDirty = useRef(false);
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<Profile[]>([]);
  const [searchState, setSearchState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchSequence = useRef(0);
  const nicknameId = useId();
  const searchId = useId();

  // The parent keys this screen by account. Reloads temporarily clear profiles;
  // only hydrate an untouched draft from a finished, nonempty profile response.
  useEffect(() => {
    if (!cloud.loading && ownName.trim() && !nicknameDirty.current) setNickname(ownName);
  }, [cloud.loading, ownName]);
  useEffect(() => {
    searchSequence.current += 1;
    setTerm('');
    setResults([]);
    setSearchState('idle');
    setSearchError(null);
    return () => { searchSequence.current += 1; };
  }, [userId]);

  const disabled = !!action.busy || cloud.loading || cloud.authLoading;
  const relationships = userId ? cloud.friendships.filter((row) => row.user_id !== row.friend_id && (row.user_id === userId || row.friend_id === userId)) : [];
  const relationFor = (id: string) => {
    const matches = relationships.filter((row) => row.user_id === id || row.friend_id === id);
    return matches.find((row) => row.status === 'accepted') ?? matches.find((row) => row.status === 'pending') ?? matches[0];
  };

  const search = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!userId || !cloud.configured || cloud.authLoading) return;
    const query = term.trim();
    const ticket = ++searchSequence.current;
    setResults([]);
    setSearchError(null);
    if (query.length < 2 || query.length > 20) {
      setSearchState('error');
      setSearchError('ニックネームを2文字以上、最大20文字で入力してください。');
      return;
    }
    setSearchState('loading');
    try {
      const found = await cloud.searchUsers(query);
      if (ticket !== searchSequence.current) return;
      const seen = new Set<string>();
      setResults(found.filter((profile) => {
        if (profile.id === userId || seen.has(profile.id)) return false;
        seen.add(profile.id);
        return true;
      }).slice(0, 20));
      setSearchState('done');
    } catch (cause) {
      if (ticket !== searchSequence.current) return;
      setSearchError(errorMessage(cause));
      setSearchState('error');
    }
  };

  const saveNickname = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!userId || disabled) return;
    void action.run('nickname', async () => {
      const name = nickname.trim();
      if (!name || name.length > 30) throw new Error('ニックネームは1〜30文字で入力してください。');
      await cloud.updateDisplayName(name);
    }, 'ニックネームを保存しました。');
  };

  const requestFriend = (id: string) => {
    if (!userId || id === userId || relationFor(id) || disabled) return;
    void action.run(`request:${id}`, () => cloud.requestFriend(id), '友人申請を送信しました。');
  };

  const respondFriend = (id: string, status: 'accepted' | 'rejected') => {
    if (!userId || disabled || !relationships.some((row) => row.id === id && row.friend_id === userId && row.status === 'pending')) return;
    void action.run(`respond:${id}`, () => cloud.respondFriend(id, status), status === 'accepted' ? '友人申請を承認しました。' : '友人申請を拒否しました。');
  };

  const removeFriend = (row: Friendship) => {
    if (!userId || disabled || !relationships.some((item) => item.id === row.id)) return;
    const otherId = row.user_id === userId ? row.friend_id : row.user_id;
    const name = profileName(cloud.profiles[otherId]);
    const prompt = row.status === 'accepted'
      ? `「${name}」との友人関係を解除しますか？ 互いの「友人のみ」のポイントを閲覧できなくなります。`
      : row.status === 'pending' ? `「${name}」への友人申請を取り消しますか？` : `「${name}」との申請履歴を削除しますか？ 削除後は改めて申請できます。`;
    if (window.confirm(prompt)) void action.run(`remove:${row.id}`, () => cloud.removeFriend(row.id), row.status === 'accepted' ? '友人関係を解除しました。' : '申請履歴を削除しました。');
  };

  return (
    <div className="mx-auto w-full max-w-md bg-sand-50 pb-6">
      <ScreenHeader eyebrow="ACCOUNT & FRIENDS" title="設定・友人">自分の名前と、ポイントを共有する友人を管理できます。</ScreenHeader>
      <main className="relative -mt-6 space-y-3 px-4 pb-4">
        {!cloud.configured ? <Unconfigured /> : cloud.authLoading ? (
          <p role="status" className={cardCls}>ログイン状態を確認中…</p>
        ) : !cloud.user ? <LoginNotice cloud={cloud} /> : <>
          <Feedback error={action.error ?? cloud.error} notice={action.notice ?? cloud.notice} />
          <section className={`${cardCls} space-y-4`} aria-busy={!!action.busy}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-xs font-bold text-neutral-500">ログイン中のアカウント</h2>
                <p className="mt-1 break-words text-lg font-bold text-ocean-950">{profileName(cloud.profiles[cloud.user.id])}</p>
                <p className="mt-1 text-xs text-neutral-500">ユーザーID: <span className="font-mono">{cloud.user.id.slice(0, 8)}</span></p>
              </div>
              <span className="shrink-0 rounded-full bg-foam-100 px-2 py-1 text-[10px] font-bold text-ocean-800">Googleログイン</span>
            </div>
            <form onSubmit={saveNickname} className="space-y-2">
              <label htmlFor={nicknameId} className="block text-xs font-bold text-ocean-800">ニックネーム</label>
              <input id={nicknameId} value={nickname} onChange={(event) => {
                nicknameDirty.current = true;
                setNickname(event.target.value);
              }} required maxLength={30} disabled={disabled} autoComplete="nickname" aria-describedby={`${nicknameId}-help`} className={inputCls} />
              <p id={`${nicknameId}-help`} className="text-xs leading-relaxed text-neutral-600">1〜30文字。ニックネームはログインした利用者の検索対象になります。メールアドレスは表示しません。</p>
              <button type="submit" disabled={disabled || !nickname.trim() || nickname.trim() === ownName} className={buttonCls}>{action.busy === 'nickname' ? '保存中…' : '名前を保存'}</button>
            </form>
            <div className="flex flex-wrap gap-2 border-t border-sand-100 pt-3">
              <button type="button" disabled={disabled} onClick={() => {
                if (window.confirm('ログアウトしますか？ 公開ポイントの閲覧は引き続き利用できます。')) void action.run('logout', () => cloud.logout());
              }} className={secondaryCls}>{action.busy === 'logout' ? 'ログアウト中…' : 'ログアウト'}</button>
            </div>
          </section>

          <section className={`${cardCls} space-y-3`}>
            <div>
              <h2 className="text-sm font-bold text-ocean-950">友人を探す</h2>
              <p className="mt-1 text-xs leading-relaxed text-neutral-600">ニックネームを2文字以上、最大20文字で入力してください。検索結果は最大20件表示します。</p>
            </div>
            <form onSubmit={(event) => { void search(event); }} className="space-y-2" aria-busy={searchState === 'loading'}>
              <label htmlFor={searchId} className="block text-xs font-bold text-ocean-800">ニックネームで検索</label>
              <div className="flex gap-2">
                <input id={searchId} type="search" value={term} minLength={2} maxLength={20} className={`${inputCls} min-w-0 flex-1`} autoComplete="off" aria-describedby={`${searchId}-status`} onChange={(event) => {
                  searchSequence.current += 1;
                  setTerm(event.target.value);
                  setResults([]);
                  setSearchState('idle');
                  setSearchError(null);
                }} />
                <button type="submit" disabled={term.trim().length < 2 || term.trim().length > 20 || searchState === 'loading' || disabled} className={`${buttonCls} shrink-0`}>{searchState === 'loading' ? '検索中…' : '検索'}</button>
              </div>
            </form>
            <div id={`${searchId}-status`} role="status" className="text-xs leading-relaxed text-neutral-600">
              {searchState === 'loading' ? '利用者を検索しています…' : searchState === 'done' ? (results.length ? `${results.length}件の検索結果（自分以外）` : '一致する利用者は見つかりませんでした。別のニックネームでお試しください。') : '自分自身は検索結果に表示されません。'}
            </div>
            {searchError && <Feedback error={searchError} />}
            {results.length > 0 && <ul className="divide-y divide-sand-100">
              {results.map((profile) => {
                const relation = relationFor(profile.id);
                const statusLabel = relation?.status === 'accepted' ? '友人' : relation?.status === 'pending' ? (relation.user_id === userId ? '申請済み' : '受信した申請あり') : relation ? '拒否済み・履歴削除で再申請' : null;
                return (
                  <li key={profile.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-bold text-ocean-950">{profileName(profile)}</p>
                      <p className="mt-0.5 font-mono text-[11px] text-neutral-500">{profile.id.slice(0, 8)}</p>
                    </div>
                    {statusLabel ? <span className="max-w-full rounded-lg bg-foam-100 px-2 py-1 text-xs text-ocean-800">{statusLabel}</span> : <button type="button" disabled={disabled} className={secondaryCls} aria-label={`${profileName(profile)}に友人申請`} onClick={() => requestFriend(profile.id)}>{action.busy === `request:${profile.id}` ? '送信中…' : '友人申請'}</button>}
                  </li>
                );
              })}
            </ul>}
          </section>

          <FriendList title="届いた友人申請" empty="届いている申請はありません。" rows={relationships.filter((row) => row.status === 'pending' && row.friend_id === userId)} userId={cloud.user.id} profiles={cloud.profiles} disabled={disabled} onRespond={respondFriend} onRemove={removeFriend} />
          <FriendList title="送信した友人申請" empty="送信中の申請はありません。" rows={relationships.filter((row) => row.status === 'pending' && row.user_id === userId)} userId={cloud.user.id} profiles={cloud.profiles} disabled={disabled} onRespond={respondFriend} onRemove={removeFriend} />
          <FriendList title="承認済みの友人" empty="まだ友人はいません。ニックネームで検索して申請できます。" rows={relationships.filter((row) => row.status === 'accepted')} userId={cloud.user.id} profiles={cloud.profiles} disabled={disabled} onRespond={respondFriend} onRemove={removeFriend} />
          <FriendList title="拒否済みの申請" empty="拒否済みの申請はありません。" rows={relationships.filter((row) => row.status === 'rejected')} userId={cloud.user.id} profiles={cloud.profiles} disabled={disabled} onRespond={respondFriend} onRemove={removeFriend} />
          <SyncControl cloud={cloud} busy={!!action.busy} onReload={() => { void action.run('reload', () => cloud.reload()); }} />
        </>}
        {/* v2.0.2: 認証デバッグ表示（全認証状態で表示）。本番運用で不要になれば削除可能。 */}
        <section className={`${cardCls} space-y-1`} aria-label="認証デバッグ情報">
          <h2 className="text-xs font-bold text-neutral-500">デバッグ情報（認証状態）</h2>
          <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-sand-100/70 p-2 font-mono text-[11px] leading-relaxed text-neutral-700">{`Auth State: ${!cloud.configured ? 'not-configured' : cloud.authLoading ? 'loading' : cloud.user ? 'signed-in' : 'signed-out'}
Session: ${cloud.sessionExpiresAt ? `present (expires ${new Date(cloud.sessionExpiresAt * 1000).toLocaleString('ja-JP')})` : 'none'}
User: ${cloud.user?.id ?? 'none'}
Email: ${cloud.user?.email ?? 'none'}
Last event: ${cloud.authEvent ?? 'none'}
Storage: ${authStorageKey} (${localStorage.getItem(authStorageKey) ? 'saved' : 'empty'})`}</pre>
        </section>
        {onManage && <button type="button" onClick={onManage} className={`${secondaryCls} w-full`}>標準ポイントの条件を管理</button>}
        <p className="px-1 text-xs leading-relaxed text-neutral-600">写真や画像のアップロード・保存は行いません。</p>
        {/* 共通フッターにVersionを表示（設定画面でも同じ表示を使用）。 */}
      </main>
    </div>
  );
}

export function MyPointsScreen({ cloud, onManage, onOpen, initialEdit }: ScreenProps) {
  const userId = cloud.user?.id ?? null;
  const action = useCloudAction(userId);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingVersion, setEditingVersion] = useState('');
  const [name, setName] = useState('');
  const [comment, setComment] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('private');
  const handledInitial = useRef<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const commentId = useId();
  const ownPoints = userId ? cloud.points.filter((point) => point.created_by === userId) : [];
  const editing = ownPoints.find((point) => point.id === editingId);
  const disabled = !!action.busy || cloud.loading || cloud.authLoading;

  useEffect(() => {
    setEditingId(null);
    setEditingVersion('');
    setName('');
    setComment('');
    setVisibility('private');
    handledInitial.current = null;
  }, [userId]);

  useEffect(() => {
    if (!initialEdit) {
      handledInitial.current = null;
      return;
    }
    if (!userId || cloud.authLoading || handledInitial.current === initialEdit) return;
    const point = cloud.points.find((item) => item.id === initialEdit && item.created_by === userId);
    if (!point) return; // Points may still be loading when the screen is opened.
    handledInitial.current = initialEdit;
    setEditingId(point.id);
    setEditingVersion(point.updated_at);
    setName(point.name);
    setComment(point.comment ?? '');
    setVisibility(point.visibility);
  }, [initialEdit, userId, cloud.points, cloud.authLoading]);

  useEffect(() => {
    if (editingId && !cloud.authLoading && !cloud.loading) {
      formRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      nameRef.current?.focus({ preventScroll: true });
    }
  }, [editingId, cloud.authLoading, cloud.loading]);

  const beginEdit = (point: CloudPoint) => {
    if (!userId || point.created_by !== userId || disabled) return;
    setEditingId(point.id);
    setEditingVersion(point.updated_at);
    setName(point.name);
    setComment(point.comment ?? '');
    setVisibility(point.visibility);
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editing || !userId || editing.created_by !== userId || disabled) return;
    const id = editing.id;
    const saved = await action.run(`save:${id}`, async () => {
      const trimmed = name.trim();
      if (!trimmed || trimmed.length > 30) throw new Error('ポイント名は1〜30文字で入力してください。');
      if (comment.length > 200) throw new Error('コメントは200文字以内で入力してください。');
      await cloud.updatePoint(id, { name: trimmed, comment: comment.trim(), visibility }, editingVersion);
    }, 'ポイントを保存しました。');
    if (saved) setEditingId(null);
  };

  const remove = async (point: CloudPoint) => {
    if (!userId || point.created_by !== userId || disabled) return;
    if (!window.confirm(`「${point.name}」をクラウドから削除しますか？ この操作は取り消せません。`)) return;
    const removed = await action.run(`delete:${point.id}`, () => cloud.deletePoint(point.id), 'ポイントを削除しました。');
    if (removed) setEditingId((current) => current === point.id ? null : current);
  };

  const importLegacy = (id: string) => {
    if (!userId || !cloud.configured || disabled) return;
    const point = cloud.legacyPoints.find((item) => item.id === id);
    if (!point || !window.confirm(`「${point.name}」を「自分のみ」でクラウドに取り込みますか？ 自動公開はされず、端末内の元データはバックアップとして残ります。`)) return;
    void action.run(`import:${id}`, () => cloud.importLegacy(id), '「自分のみ」で取り込みました。端末内の元データは残しています。');
  };

  return (
    <div className="mx-auto w-full max-w-md bg-sand-50 pb-6">
      <ScreenHeader eyebrow="MY CLOUD POINTS" title="マイポイント">自分が登録したポイントの編集・削除と、公開範囲の設定。</ScreenHeader>
      <main className="relative -mt-6 space-y-3 px-4 pb-4">
        {!cloud.configured || cloud.authLoading || !cloud.user ? <LoginNotice cloud={cloud} /> : <>
          <Feedback error={action.error ?? cloud.error} notice={action.notice ?? cloud.notice} />
          <SyncControl cloud={cloud} busy={!!action.busy} onReload={() => { void action.run('reload', () => cloud.reload()); }} />
          {cloud.loading && <p role="status" className="px-1 text-xs text-neutral-600">クラウドのポイントを読み込み中…</p>}
          {editing && (
            <form ref={formRef} onSubmit={(event) => { void save(event); }} className={`${cardCls} scroll-mt-4 space-y-4`} aria-label="ポイントを編集" aria-busy={!!action.busy}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-bold text-ocean-950">ポイントを編集</h2>
                <button type="button" disabled={!!action.busy} onClick={() => setEditingId(null)} className={secondaryCls}>キャンセル</button>
              </div>
              <div className="space-y-1.5">
                <label htmlFor={nameId} className="block text-xs font-bold text-ocean-800">ポイント名 <span className="font-normal">（必須）</span></label>
                <input ref={nameRef} id={nameId} className={inputCls} value={name} onChange={(event) => setName(event.target.value)} maxLength={30} required disabled={disabled} aria-describedby={`${nameId}-count`} />
                <p id={`${nameId}-count`} className="text-right text-[11px] text-neutral-500">{name.length}/30文字</p>
              </div>
              <div className="space-y-1.5">
                <label htmlFor={commentId} className="block text-xs font-bold text-ocean-800">コメント</label>
                <textarea id={commentId} className={`${inputCls} resize-y`} value={comment} onChange={(event) => setComment(event.target.value)} maxLength={200} rows={4} disabled={disabled} aria-describedby={`${commentId}-count`} />
                <p id={`${commentId}-count`} className="text-right text-[11px] text-neutral-500">{comment.length}/200文字</p>
              </div>
              <VisibilityPicker value={visibility} onChange={setVisibility} disabled={disabled} />
              {visibility !== editing.visibility && visibility !== 'private' && <p className="rounded-xl bg-foam-100 p-3 text-xs leading-relaxed text-ocean-800">保存すると、{visibility === 'public' ? 'ログインしていない人を含む全員' : '承認済みの友人'}がこのポイントとコメントを閲覧できるようになります。</p>}
              <div className="flex gap-2">
                <button type="submit" disabled={disabled || !name.trim()} className={`${buttonCls} flex-1`}>{action.busy === `save:${editing.id}` ? '保存中…' : '変更を保存'}</button>
                <button type="button" disabled={disabled} onClick={() => { void remove(editing); }} className={dangerCls}>{action.busy === `delete:${editing.id}` ? '削除中…' : '削除'}</button>
              </div>
            </form>
          )}
          <section className={`${cardCls} space-y-3`} aria-busy={cloud.loading}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-ocean-950">クラウドに保存済み <span className="ml-1 text-xs font-normal text-neutral-500">{ownPoints.length}件</span></h2>
            </div>
            {ownPoints.length === 0 ? <p className="text-sm leading-relaxed text-neutral-600">{cloud.loading ? 'ポイントを確認しています…' : cloud.error ? 'ポイントを取得できませんでした。接続を確認して更新してください。' : 'クラウドに保存した自分のポイントはまだありません。'}</p> : (
              <ul className="divide-y divide-sand-100">
                {ownPoints.map((point) => (
                  <li key={point.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="break-words text-sm font-bold text-ocean-950">{point.name}</h3>
                        <p className="mt-1 text-xs text-neutral-500">{point.prefecture || point.region || '地域未設定'}</p>
                      </div>
                      <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-bold ${point.visibility === 'public' ? 'bg-foam-200 text-ocean-900' : 'bg-sand-100 text-ocean-800'}`}>{visibilityLabels[point.visibility]}</span>
                    </div>
                    {point.comment && <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-neutral-600">{point.comment}</p>}
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={disabled || editingId === point.id} onClick={() => beginEdit(point)} className={secondaryCls} aria-label={`${point.name}を編集`}>{editingId === point.id ? '編集中' : '編集'}</button>
                      {onOpen && <button type="button" disabled={!!action.busy} onClick={() => onOpen(point.id)} className={secondaryCls} aria-label={`${point.name}の詳細を開く`}>詳細を開く</button>}
                      <button type="button" disabled={disabled} onClick={() => { void remove(point); }} className={dangerCls} aria-label={`${point.name}を削除`}>{action.busy === `delete:${point.id}` ? '削除中…' : '削除'}</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={`${cardCls} space-y-3`} aria-label="端末内ポイントの取り込み">
            <div>
              <h2 className="text-sm font-bold text-ocean-950">端末内の旧ポイント <span className="ml-1 text-xs font-normal text-neutral-500">未取り込み {cloud.legacyPoints.length}件</span></h2>
              <p className="mt-2 text-xs leading-relaxed text-neutral-600">自動で取り込み・公開することはありません。確認したポイントだけを1件ずつ「自分のみ」で保存します。端末内の元データはバックアップとして残り、取り込み成功後はこの未取り込み一覧から外れます。</p>
            </div>
            {cloud.legacyPoints.length === 0 ? <p className="text-xs text-neutral-600">取り込み待ちのポイントはありません。</p> : <ul className="divide-y divide-sand-100">
              {cloud.legacyPoints.map((point) => (
                <li key={point.id} className="space-y-2 py-3 last:pb-0">
                  <div>
                    <h3 className="break-words text-sm font-bold text-ocean-950">{point.name}</h3>
                    <p className="mt-1 text-xs text-neutral-500">{point.prefecture || point.region || '地域未設定'}</p>
                  </div>
                  <button type="button" disabled={disabled} className={secondaryCls} aria-label={`${point.name}を自分のみで取り込む`} onClick={() => importLegacy(point.id)}>{action.busy === `import:${point.id}` ? '取り込み中…' : '「自分のみ」で取り込む'}</button>
                </li>
              ))}
            </ul>}
          </section>
        </>}
        {onManage && <button type="button" onClick={onManage} className={`${secondaryCls} w-full`}>標準ポイントの条件を管理</button>}
      </main>
    </div>
  );
}
