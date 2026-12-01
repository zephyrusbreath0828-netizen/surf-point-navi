import { useEffect, useState } from 'react';
import { authCallbackPath, cloudConfigured, supabase } from '../lib/supabase.ts';

/**
 * v2.0.3: 専用OAuthコールバック画面。
 * Googleはここへ ?code=... 付きで戻り、この画面だけでPKCE交換を行う。
 * 交換完了後にトップへ戻るため、ルート画面でコードが未処理のまま
 * リダイレクトされる競合を構造的に排除する。
 */
export function OAuthCallback({ onDone }: { onDone: () => void }) {
  const [state, setState] = useState<'working' | 'error'>('working');
  const [message, setMessage] = useState('Googleログインを完了しています…');

  useEffect(() => {
    let alive = true;
    const params = new URLSearchParams(window.location.search);
    if (params.has('error') || params.has('error_description')) {
      setState('error');
      setMessage(params.get('error_description') || 'Googleログインがキャンセルされたか失敗しました。');
      return;
    }
    if (!cloudConfigured || !supabase) {
      setState('error');
      setMessage('Supabaseが設定されていません。環境変数を確認してください。');
      return;
    }
    const code = params.get('code');
    if (!code) {
      // コードなしの直接アクセス: そのままトップへ戻す。
      window.history.replaceState(null, '', import.meta.env.BASE_URL);
      onDone();
      return;
    }
    // Supabase v2: PKCEコードを明示的に交換してセッションを生成・永続化する。
    void supabase.auth.exchangeCodeForSession(code).then(({ error }) => {
      if (!alive) return;
      if (error) {
        setState('error');
        setMessage('セッションを確立できませんでした。確認コードの有効期限切れ・再利用の可能性があります。恐れ入りますが、もう一度ログインしてください。');
        return;
      }
      // ワンタイムコードをアドレスバーから除去してからホームへ遷移する。
      window.history.replaceState(null, '', import.meta.env.BASE_URL);
      onDone();
    });
    return () => { alive = false; };
  }, [onDone]);

  return (
    <main className="p-6 pb-28" aria-live="polite">
      <h1 className="text-lg font-bold text-ocean-950">{state === 'working' ? 'ログイン処理中…' : 'ログインできませんでした'}</h1>
      <p role={state === 'error' ? 'alert' : 'status'} className="mt-3 text-sm leading-relaxed text-neutral-600">{message}</p>
      {state === 'error' && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={() => { window.location.href = new URL(import.meta.env.BASE_URL, window.location.origin).href; }}
            className="rounded-full bg-ocean-900 px-4 py-2 text-sm font-bold text-white">ホームへ戻る</button>
          <button type="button" onClick={() => { window.location.reload(); }}
            className="rounded-full border border-sand-300 px-4 py-2 text-sm font-bold text-ocean-800">再読み込み</button>
        </div>
      )}
    </main>
  );
}
