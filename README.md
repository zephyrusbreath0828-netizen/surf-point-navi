# サーフポイントナビ (surf-point-navi)

「今日はどこのポイントへ行けば良いか」を素早く判断する、サーフポイント推薦 PWA。
気象データの羅列ではなく、**各ポイントの「おすすめ度」をスコアとコメントで提示**するのがコンセプトです。

ポイントデータは**地方別の JSON ファイル**で管理され、四国から全国・海外へそのまま拡張できる構造です。

- 技術: React + TypeScript + Vite + Tailwind CSS v4 + Leaflet / react-leaflet + PWA(手書き Service Worker)
- v2.1.0: ポイント登録画面に「登録方法」を追加。①現在地から登録（navigator.geolocation・デフォルト）／②写真から登録（EXIF・従来機能）／③地図から登録（タップ地点の緯度経度）の3方式に対応。位置指定に失敗した場合のエラーメッセージを改善。
- v2.1.1: GPS座標確定時に逆ジオコーディング（OpenStreetMap Nominatim）で都道府県・地方区分を自動入力。現在地・写真・地図の3方式すべてに共通。失敗時は手入力を案内。自動入力後もプルダウンで修正可能。
- v2.1.2: 逆ジオコーディングの自動入力失敗を修正。タイムアウト制御をAbortController方式へ変更（AbortSignal.timeout未対応環境での恒常失敗を解消）。Nominatim失敗時は都道府県境界判定（オフライン・47県ポリゴン）へフォールバック。試行ごとのURL・HTTP Status・応答JSON・判定方法をReverse Geocode Debugパネルに表示し、失敗時はHTTP StatusとReason（CORS/Network・タイムアウト・HTTP番号・Address Data Missing・日本国外）を表示。
- v2.1.3: 調査用デバッグ表示（EXIF Debug・Reverse Geocode Debug・詳細エラー解析）をDEBUG_MODEフラグで非表示化。通常ユーザーには簡潔なエラー表示のみ。内部処理・診断ロジックは維持し、URLに ?debug を付けると再表示できる（将来のトラブル調査用）。
- **Version v2.1.3** / Supabase Database + Supabase Auth（Googleログイン）
- v2.0.5: Googleログインの戻り先を専用の `/auth/callback` へ変更。コールバック画面で `exchangeCodeForSession()` を明示実行してセッションを生成・永続化してからホームへ遷移。storageKeyはSDK既定の `sb-<project-ref>-auth-token` を使用（設定画面のデバッグ表示で確認可能）。Supabase Redirect URLs には `https://<app>/auth/callback` を登録すること。
- ユーザー投稿はSupabaseへ保存。標準ポイントの調整・現在地・標準ポイントの予報キャッシュのみlocalStorageに保存。共有ポイント・共有ランキングは永続キャッシュしません。認証セッションはSupabase SDKがブラウザ内で管理します。
- 予報 API: [Open-Meteo](https://open-meteo.com/)(気象 API + Marine API / CC BY 4.0)
- 開発・検証環境: Node.js 22以上を推奨（テストでNode標準のTypeScript型消去を使用）
- 地図: OpenStreetMap タイル + React-Leaflet

## 機能

| 画面 | 内容 |
|------|------|
| ホーム | 今日のおすすめランキング(1〜3位をカード、4位以降はリスト)。総合評価・星評価・風/波のサマリー・一言コメント+**現在地からの直線距離** |
| ポイント詳細 | 総合評価(スコア+星)、現在予報(風向・風速・波高・うねり方向・気温)、本日の推移チャート(6〜19時の波高/風速+ベストタイム)、評価理由のコメント |
| 地図 | ホームと同じ検索条件・共有範囲で絞り込んだポイントをマーカー表示(**評価点で色分け: 90+緑 / 70〜89青 / 50〜69黄 / 〜49赤**)、現在地(青+精度円)。マーカークリックで詳細へ。Geolocation 失敗時は四国中央を初期中心に表示 |
| 登録 | Googleログイン必須。写真のEXIF GPSまたは地図で位置指定。公開範囲は「自分のみ」が既定。写真は端末内で解析・一時プレビューのみ、投稿成功・画面終了で破棄 |
| マイポイント | 自分の投稿一覧。ポイント名・コメント・公開範囲を編集、自分の投稿のみ削除。旧ブラウザ登録点を明示的に「自分のみ」で移行 |
| 設定・友人 | Googleログイン／ログアウト、表示名、ユーザー検索→申請→承認／拒否、友人解除、Version v2.1.3 |
| 標準ポイント管理 | 設定画面から開く既存管理画面。標準データの条件編集・非表示・一括操作・地図確認を維持。新規追加はクラウド登録画面へ集約 |

## ポイントデータの構造(地方別 JSON)

`src/data/packs/` 配下に地域ごとの JSON(パック)を置きます(起動時に全ファイル自動読み込み・結合)。

```text
src/data/packs/
  japan-hokkaido.json   北海道（14 点）
  japan-tohoku.json     東北（55 点）
  japan-kanto.json      関東（71 点）
  japan-chubu.json      中部（60 点）
  japan-kinki.json      近畿（51 点）
  japan-chugoku.json    中国（50 点）
  japan-shikoku.json    四国（33 点）
  japan-kyushu.json     九州（56 点）
  japan-okinawa.json    沖縄（30 点）
```






JSON 形式(1 ファイル = 1 地方の配列):

```json
[
  {
    "id": "ikumi",
    "name": "生見海岸",
    "prefecture": "高知県",
    "lat": 33.525,
    "lon": 134.288,
    "goodWind": ["N", "NW"],
    "badWind": ["S", "SE"],
    "goodSwell": ["SE", "E"],
    "waveMin": 0.8,
    "waveMax": 2.5
  }
]
```

- `goodWind` / `badWind` / `goodSwell` は 16 方位の方位記号(`N, NNE, NE, ENE, E, ESE, SE, SSE, S, SSW, SW, WSW, W, WNW, NW, NNW`)。8方位表記でも可
- `level` / `bottom`(レベル帯・底質)は省略可能(既定値: beginner / sand)

### 新しい地域の追加方法

**コード変更は不要**です。`src/data/packs/` に新しい JSON を置くだけ。

```text
src/data/packs/usa-california.json   ← 追加するだけ
src/data/packs/usa-hawaii.json
src/data/packs/indonesia-bali.json
src/data/packs/australia-east.json
```

読み込みは `src/lib/loadPoints.ts` の `loadAllPoints()` が `import.meta.glob` で全パック JSON を自動検出し、1 つの配列に結合します(`[...japanHokkaido, ...japanTohoku, ...]` 相当)。型は `src/types.ts` の `SurfPoint` が単一定義で、ロード時に値が検証・正規化されるため JSON 側の誤記も起動時に無害化されます。表示名を付けたい場合は `loadPoints.ts` の `PACK_LABELS` に 1 行追加します(未登録の場合はファイル名がそのまま表示)。

## スコアリング仕様(独自ロジック)

0〜100 点 = **風 40 点**(goodWind/badWind への近さ×風速) + **うねり 45 点**(goodSwell 入射 50%・なじみサイズ 35%・周期 15%)。

- 風: 風向が `goodWind` に一致→満点、1 方位隣→高め、`badWind` に一致→ほぼ 0 点、1 方位隣→低め、それ以外→中間。風速 3m/s 未満は「無風」として高評価
- うねり: `goodSwell` への一致度 × `waveMin〜waveMax` への収まり × 周期(10 秒以上を高評価)
- ガード: 波高 0.25m 未満はフラット扱いで上限 42 点、`waveMax` の 2 倍超は上限 48 点
- 星: 85+ = 5 / 70+ = 4 / 53+ = 3 / 36+ = 2 / 未満 = 1

評価理由(「北東風(N)はこのポイントの良い風向。面が整いやすい」など)は判定と同時に生成されます。
"ベストタイム"は本日 6〜19 時の各時刻に同じ計算を適用し、最大スコアの時刻を表示します。

## 現在地・地図

- ブラウザの Geolocation API で現在地を取得(起動時 1 回+地図画面のボタンで再取得)。最終位置は localStorage に保存
- 現在地→各ポイントの直線距離(haversine)をランキング・詳細・地図チップに表示
- 現在地取得に失敗した場合は四国中央付近(33.6, 133.55)を初期中心に表示
- 地図タイルは OpenStreetMap(画面内に帰属表示)

## PWA

- `public/manifest.webmanifest` … アイコン・テーマカラー等
- `public/sw.js` … アプリシェルのキャッシュ(オフライン起動可)。予報 API はキャッシュせず、最新の予報は localStorage に保存してオフライン時はそれを表示
- HTTPS でホストすればホーム画面に追加可能(PWA インストール)

## 開発

```bash
npm install
npm run dev        # ローカル開発
npm run typecheck  # 型チェックのみ
npm run build      # 型チェック + 本番ビルド(dist/)
npm run build:demo # 全 JS/CSS を 1 ファイルにインライン化したデモ(dist-demo/)。Google認証・PWAの本番配備にはdist/を使用
```

検証スクリプト:

```bash
node --experimental-strip-types scripts/score-check.ts  # スコアリングの単体確認
node --experimental-strip-types scripts/dist-check.ts   # 距離計算の確認
node --experimental-strip-types scripts/e2e-check.ts    # 実API+地方JSON+ランキングの通し確認
```

アイコン再生成: `python3 scripts/make_icons.py`(Pillow が必要)

## v2.0.0 セットアップ（GitHub / Vercelを維持）

このZIPはソースコードです。実Supabaseプロジェクト・Google OAuth・本番Vercelへの設定は管理者が以下を実施してください。環境変数なしでも標準420点の閲覧・ランキング・潮汐・地図は起動しますが、クラウド投稿・友人機能は無効です。

### 1. Supabase Database

1. Supabaseプロジェクトを作成します。
2. SQL Editorで `supabase/migrations/202611250001_cloud_sharing.sql` を一度実行します（新規テーブル用のマイグレーション）。
3. `user_surf_points` / `friendships` / `profiles` とRLSが作成されます。標準420点は引き続きJSONから読み込み、DBへ投入しません。
4. 既存Supabaseテーブルが同名で存在する場合は、先にスキーマの互換性を確認してください。SQLを繰り返し適用するのではなく、追加変更は新しいマイグレーションにします。

### 2. Googleログイン

1. Google Auth PlatformでWebアプリ用OAuthクライアントを作成し、同意画面・対象ユーザーを設定します。開発中のテスト公開では利用するGoogleアカウントをテストユーザーへ追加します。
2. JavaScript生成元にVercel本番のオリジン（開発時は `http://localhost:5173`）を登録します。
3. 承認済みリダイレクトURIに **Supabase DashboardのGoogle Provider画面に表示されるCallback URLをそのまま** 登録します（Vercel URLではありません）。
4. Supabase Authentication → Providers → Googleを有効化し、Google Client ID / Client SecretをSupabase側へ設定します。
5. Supabase Authentication → URL Configurationで、Site URLをVercel本番URLにし、Redirect URLsに本番のルートURLと開発用 `http://localhost:5173/` を追加します。Vercelプレビューを使う場合はそのURLも明示的に許可します。
6. 必要なGoogleスコープはopenid / email / profileのみ。Googleの追加API権限は要求しません。ブラウザSDKのPKCE処理でルートURLへ復帰します。

### 3. 環境変数とビルド

`.env.example` を `.env.local` としてコピーし、次の値を設定します。

```text
VITE_SUPABASE_URL=（SupabaseのProject URL）
VITE_SUPABASE_PUBLISHABLE_KEY=（ブラウザ公開用Publishable key）
```

旧anonキーを使う場合は `VITE_SUPABASE_ANON_KEY` も対応しています。`service_role`、`sb_secret_`、DBパスワード、Google Client Secretは絶対にVITE変数へ入れないでください。ブラウザに配布されるキーであることが前提で、機密データはRLSで守ります。

```bash
npm ci
npm run test:core
npm run test:rls
npm run build
```

VercelのEnvironment Variablesにも同じ2変数を登録し、GitHubへソースをpushして再デプロイします。Framework: Vite / Build Command: `npm run build` / Output Directory: `dist`。環境変数はビルド時に埋め込まれるため、変更後は再ビルドが必要です。`.env.local` はGitへコミットしません。

### 4. 共有ルール・移行・キャッシュ

- `private`：作成者だけ。`friends`：作成者と承認済み友人だけ（申請方向に依存しない）。`public`：未ログインを含む全員。
- 友人申請は受信者だけがpendingからaccepted/rejectedへ変更可能。申請者による自己承認、相手UUIDの書換え、逆方向の重複申請は禁止。解除・取消後に再申請できます。
- 表示名は認証済みユーザーによる2文字以上の検索対象です。同名ユーザーは短縮IDで区別してください。メールアドレスは検索・プロフィールAPIへ公開しません。
- 旧 `ssn.points.v2` と `ssn.usermeta.v1` は移行バックアップとして残します。マイポイント画面から本人が確認して1件ずつ「自分のみ」で取り込みます。自動公開はしません。成功済みIDの台帳だけを端末へ保存し、通信再試行時はユーザー・旧ID由来の固定UUIDで二重登録を防ぎます。
- クラウドの投稿内容・友人データはメモリだけに保持。ログアウト・別アカウント・オフライン・再取得エラーで消去します。画面復帰／オンライン復帰／手動更新／60秒間隔でRLSを再確認します。Realtime課金やStorageは使いません。既に画面に出た内容を取り消したり、スクリーンショットを防ぐことはできません。
- 権限変更は次回のサーバー要求から反映され、開いたままの画面は最長おおむね60秒＋通信時間で再確認します。オフラインでは共有ポイントを表示せず、標準データとその予報キャッシュのみ利用可能です。
- 写真バイナリを送信する処理、画像保存先、Cloudinary・Supabase Storage・AWS S3の設定はありません。
- RLSにより他人のポイントのUPDATE/DELETEを拒否。ポイント名・コメント・公開範囲だけを所有者が更新可能で、登録者や位置の後付け変更もDB側で拒否します。編集開始時のupdated_atも更新条件に入れ、別タブで非公開に変更した投稿を古い編集画面から再公開する競合を検出します。競合時は再取得・編集し直しが必要です。

### 5. 検証の範囲

```bash
npm run test:rls   # PGlite上のPostgreSQLにauthスキーマのテスト用代替を作り、実マイグレーションの権限/RLSを検証
npx playwright install chromium --only-shell
npm run test:ui    # Supabase/Open-Meteoをモックしたブラウザ回帰テスト。Google本番接続テストではありません
npm run test:production # 環境変数未設定の本番distをブラウザで起動し、ゲスト閲覧・設定・登録制限を確認
```

納品時点では実Supabase接続先が未提供のため、Google同意→リダイレクト→本番セッション、実プロジェクトのREST設定、Vercel本番・スマートフォンでのPWAインストールは未検証です。ローカル本番ビルドではService Workerのキャッシュ作成とオフラインでのアプリシェル再読込を確認しています。配備後、GoogleアカウントA/B/Cとログアウト状態で、private/friends/publicの表示、承認前後、友人解除、所有者以外の更新・削除を確認してください。SDKモックのテスト合格は本番OAuth成功の証明ではありません。

### 無料プラン

必要な機能はSupabaseのPostgres・Auth・Social OAuthのみで、画像Storage・Edge Functions・有料拡張・Realtimeは不要です。無料プランの使用量上限内で運用してください。無料枠の容量・MAU・転送量や非アクティブ時の停止条件は変更されるため、配備時に公式料金表で確認してください。無料プランで無制限に動くことは保証しません。

参考（2026-11-25参照）:
- https://supabase.com/docs/guides/auth/social-sign-in/auth-google
- https://supabase.com/docs/guides/database/postgres/row-level-security
- https://supabase.com/pricing

サブパス配備は別途Vite base・PWA manifest・Service Workerパスの調整が必要です。本構成はVercelルート配備を対象にしています。

## データ・免責

- 収録ポイントは実在する地点名を地名ジオコード（OpenStreetMap / Photon）で確認した緯度経度です。風向・うねりの方向設定（goodWind / badWind / goodSwell）は未設定で出荷されるため、ポイント管理画面から好みで編集してください


- 予報は Open-Meteo(気象 API / Marine API)。出典表記 (CC BY 4.0) をアプリ内に含みます
- 地図タイルは © OpenStreetMap contributors
- 海況の判定はあくまで目安です。実海況・現地の警告を優先し、入水は自己責任で判断してください
