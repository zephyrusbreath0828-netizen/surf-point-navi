import { useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, Marker, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import { extractExifGps, type ExifGpsResult } from '../lib/exifGps.ts';
import { reverseGeocode, type RevGeoResult } from '../lib/revgeo.ts';
import { REGIONS, prefsForRegion } from '../lib/regions.ts';
import { haversineKm, fmtKm } from '../lib/distance.ts';
import { SHIKOKU_CENTER } from './MapScreen.tsx';
import { IconCamera } from './icons.tsx';
import type { Visibility } from '../lib/cloud.ts';
import type { CloudState } from '../hooks/useCloud.ts';
import { VisibilityPicker } from './VisibilityPicker.tsx';
import { LoginNotice } from './CloudScreens.tsx';

export interface RegisterInput {
  name: string;
  prefecture: string;
  region: string;
  lat: number;
  lon: number;
  comment: string;
  visibility: Visibility;
}

type Coord = { lat: number; lon: number };

/**
 * v2.1.0: 登録方法を3方式から選択できる。
 * - gps: 現在地GPS（navigator.geolocation・デフォルト・最も成功率が高い）
 * - photo: 写真EXIF（既存機能・v2.0.5の多段フォールバック抽出を維持）
 * - map: 地図タップ（端末・形式に依存しない確実な代替入力）
 */
type RegMethod = 'gps' | 'photo' | 'map';
/** 座標の取得元。登録方法の切替・修正で上書きされる。 */
type GpsFrom = 'gps' | 'exif' | 'map' | null;

const METHOD_LABEL: Record<RegMethod, string> = {
  gps: '📍 現在地から登録（推奨）',
  photo: '📷 写真から登録',
  map: '🗺 地図から登録',
};

/**
 * v2.1.3: 調査用デバッグ表示の切替フラグ。
 * - false（通常ユーザー）: EXIF Debug・Reverse Geocode Debug・詳細エラー解析を一切表示しない。
 * - true: 全診断表示を復帰させる（将来のトラブル調査用・内部処理は常に維持）。
 * - URLに ?debug を付けても一時的に表示できる（不具合報告時の調査に使用）。
 */
const DEBUG_MODE = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debug');

/** 選択位置マーカー */
function pickIcon(): L.DivIcon {
  return L.divIcon({
    className: 'ssn-marker',
    html: `<span style="display:block;width:22px;height:22px;border-radius:9999px;background:#2563eb;border:3px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.45)"></span>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

/** 地図タップで緯度経度を取得(地図からの登録・全方式共通の位置修正) */
function ClickPicker({ onPick }: { onPick: (c: Coord) => void }) {
  useMapEvents({
    click(e: L.LeafletMouseEvent) {
      onPick({ lat: e.latlng.lat, lon: e.latlng.lng });
    },
  });
  return null;
}

/** 位置が変わったら地図中心を追従 */
function Recenter({ coord }: { coord: Coord | null }) {
  const map = useMap();
  useEffect(() => {
    if (coord) map.setView([coord.lat, coord.lon], Math.max(map.getZoom(), 13));
  }, [map, coord]);
  return null;
}

export function RegisterScreen({ points, onSave, cloud }: {
  points: import('../types.ts').SurfPoint[];
  onSave: (input: RegisterInput) => Promise<unknown>;
  cloud: CloudState;
}) {
  const [method, setMethod] = useState<RegMethod>('gps'); // v2.1.0: デフォルトは「現在地から登録」
  const [locating, setLocating] = useState(false); // 現在地取得中
  const [geoError, setGeoError] = useState(false); // 現在地取得失敗
  const [photoName, setPhotoName] = useState('');
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [gpsFrom, setGpsFrom] = useState<GpsFrom>(null);
  const [coord, setCoord] = useState<Coord | null>(null);
  const [busy, setBusy] = useState(false);
  const [gpsWarn, setGpsWarn] = useState(false);
  // v2.0.5: EXIF診断用。多段フォールバック抽出の結果（形式・座標・検出ソース）を保持する。
  const [exifDebug, setExifDebug] = useState<ExifGpsResult | null>(null);
  const [name, setName] = useState('');
  const [region, setRegion] = useState('');
  const [prefecture, setPrefecture] = useState('');
  const [comment, setComment] = useState('');
  const [done, setDone] = useState(false);
  const [visibility, setVisibility] = useState<Visibility>('private');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileSequence = useRef(0);
  const saveLock = useRef(false);
  // v2.1.2: 逆ジオコーディング。座標が確定したら3方式共通で県・地方を自動入力し、
  // 試行ごとの診断情報（URL・HTTP Status・応答JSON・判定方法）を保持する。
  const [filling, setFilling] = useState(false); // 逆ジオコーディング中
  const [revgeo, setRevgeo] = useState<RevGeoResult | null>(null); // 最新の試行結果（診断含む）
  const revgeoSeq = useRef(0); // 古い応答の反映を防ぐ
  useEffect(() => () => { fileSequence.current++; }, []);
  useEffect(() => () => { if (photoUrl) URL.revokeObjectURL(photoUrl); }, [photoUrl]);

  /** 選択座標から500m以内の既存ポイント(重複警告) */
  const nearby = useMemo(() => {
    if (!coord) return [];
    return points
      .filter((p) => haversineKm(coord, p) <= 0.5)
      .map((p) => ({ name: p.name, km: haversineKm(coord, p) }))
      .slice(0, 3);
  }, [coord, points]);

  /** v2.1.2: 座標から都道府県・地方区分を逆ジオコーディングし、フォームへ自動入力する。
   *  Nominatim失敗時は都道府県境界判定にフォールバック。失敗時は手入力を案内する。
   *  試行結果（URL・HTTP Status・応答JSON・判定方法）はReverse Geocode Debugへ出力。 */
  const autoFill = async (c: Coord) => {
    const seq = ++revgeoSeq.current;
    setRevgeo(null);
    setFilling(true);
    const r = await reverseGeocode(c.lat, c.lon);
    if (seq !== revgeoSeq.current) return;
    setFilling(false);
    setRevgeo(r);
    if (r.ok && r.prefecture && r.regionId) {
      setRegion(r.regionId);
      setPrefecture(r.prefecture);
    }
  };

  const pickCoord = (c: Coord) => {
    setCoord(c);
    setGpsFrom('map'); // 地図タップは全方式で共通の「位置修正」としても働く
    setGpsWarn(false);
    setGeoError(false);
    void autoFill(c); // ③ 地図から登録: タップ地点から県・地方を自動入力
  };

  /** v2.1.0 ①: 現在地GPSを取得して座標へ反映 */
  const locate = () => {
    if (locating) return;
    if (!('geolocation' in navigator)) { setGeoError(true); return; }
    setLocating(true);
    setGeoError(false);
    setDone(false);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setCoord({ lat: pos.coords.latitude, lon: pos.coords.longitude });
        setGpsFrom('gps');
        setGpsWarn(false);
        setExifDebug(null);
        void autoFill({ lat: pos.coords.latitude, lon: pos.coords.longitude }); // ① 現在地: 県・地方を自動入力
      },
      () => { setLocating(false); setGeoError(true); },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    );
  };

  /** 登録方法の切替。座標は保持し、方式固有のエラー表示のみ初期化する。 */
  const switchMethod = (next: RegMethod) => {
    setMethod(next);
    setGeoError(false);
    setDone(false);
  };

  const reset = () => {
    if (photoUrl) URL.revokeObjectURL(photoUrl); // 写真は保存せず破棄
    setPhotoUrl(null);
    setPhotoName('');
    setGpsFrom(null);
    setCoord(null);
    setGpsWarn(false);
    setGeoError(false);
    setExifDebug(null);
    setName('');
    setRegion('');
    setPrefecture('');
    setComment('');
    setVisibility('private');
    setRevgeo(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    const seq = ++fileSequence.current;
    setCoord(null);
    setExifDebug(null);
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    setPhotoUrl(URL.createObjectURL(file));
    setPhotoName(file.name);
    setDone(false);
    setBusy(true);
    setGpsWarn(false);
    try {
      // EXIF GPS のみを読み取る(画像データ自体は保存しない)。
      // extractExifGps は内部で全例外を捕捉するため、ここでは結果の分岐のみ行う。
      const result = await extractExifGps(file);
      if (seq !== fileSequence.current) return;
      setExifDebug(result);
      if (result.status === 'success' && result.lat != null && result.lon != null) {
        setCoord({ lat: result.lat, lon: result.lon });
        setGpsFrom('exif');
        void autoFill({ lat: result.lat, lon: result.lon }); // ② 写真: EXIF座標から県・地方を自動入力
      } else {
        setGpsFrom(null);
        setGpsWarn(true);
      }
    } finally {
      if (seq === fileSequence.current) { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
    }
  };

  const canSubmit = !!cloud.user && !busy && !saving && !locating && name.trim() !== '' && region !== '' && prefecture !== '' && coord != null;

  const submit = async () => {
    if (!canSubmit || !coord || saveLock.current) return;
    saveLock.current = true;
    setSaving(true); setError(null); setDone(false);
    try {
      await onSave({ name: name.trim().slice(0, 30), prefecture, region, lat: coord.lat, lon: coord.lon, comment: comment.trim(), visibility });
      setDone(true); reset();
    } catch (e) { setError(e && typeof e === 'object' && 'message' in e ? String(e.message) : '保存に失敗しました。入力内容は保持しています。'); }
    finally { saveLock.current = false; setSaving(false); }
  };

  const prefs = region ? prefsForRegion(region) : [];
  const center: [number, number] = coord ? [coord.lat, coord.lon] : SHIKOKU_CENTER;

  return (
    <div className="pb-6">
      <header className="bg-gradient-to-br from-ocean-950 via-ocean-900 to-ocean-700 text-white px-5 pt-6 pb-10 rounded-b-3xl">
        <p className="text-[10px] tracking-[0.25em] text-foam-200/80 font-display font-bold">REGISTER</p>
        <h1 className="text-2xl font-black mt-1">ポイント登録</h1>
        <p className="text-xs text-foam-200/90 mt-2 leading-relaxed">
          現在地・写真・地図の3つの方法で位置を指定できます。写真自体は保存されず、位置の取得だけに使います。
        </p>
      </header>

      <main className="px-4 -mt-6 relative space-y-4 pb-4">
        {!cloud.user && <LoginNotice cloud={cloud} />}
        <fieldset disabled={!cloud.user || saving || cloud.authLoading} className="space-y-4 disabled:opacity-60">
        {cloud.error && <p role="alert" className="rounded-xl bg-white p-3 text-sm text-coral-500">{cloud.error}</p>}
        {error && <p role="alert" className="rounded-xl bg-white border border-coral-500 p-3 text-sm text-coral-500">{error}</p>}
        {done && (
          <section className="bg-white rounded-2xl border border-lagoon-500/40 p-4 text-sm font-bold text-lagoon-600">
            Supabaseへの保存が完了しました。ホーム・地図・ランキングは同期後に反映されます。
          </section>
        )}

        {/* 1. 登録方法 */}
        <section className="bg-white rounded-2xl border border-sand-300/60 shadow-sm p-4 space-y-3">
          <h2 className="font-bold text-sm text-ocean-950">1. 登録方法</h2>
          <div role="radiogroup" aria-label="登録方法" className="space-y-2">
            {(Object.keys(METHOD_LABEL) as RegMethod[]).map((m) => (
              <label
                key={m}
                className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-sm font-bold cursor-pointer ${
                  method === m ? 'border-ocean-700 bg-ocean-700/5 text-ocean-950' : 'border-sand-300 text-neutral-500'
                }`}
              >
                <input
                  type="radio"
                  name="reg-method"
                  value={m}
                  checked={method === m}
                  onChange={() => switchMethod(m)}
                  className="accent-ocean-800 w-4 h-4"
                />
                {METHOD_LABEL[m]}
              </label>
            ))}
          </div>

          {/* ① 現在地から登録 */}
          {method === 'gps' && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={locate}
                disabled={locating}
                className="w-full rounded-xl bg-ocean-900 text-white py-3 text-sm font-bold active:scale-[0.99] disabled:opacity-70"
              >
                {locating ? '現在地を取得中…' : '📍 現在地を取得'}
              </button>
              {locating && <p className="text-xs text-neutral-500">GPSの信号を待っています。屋外では数秒で取れます。</p>}
              {geoError && !DEBUG_MODE && (
                <p className="text-xs font-bold text-coral-500 bg-coral-500/10 rounded-xl px-3 py-2.5 leading-relaxed">
                  位置情報の取得に失敗しました
                  <span className="block font-normal text-neutral-500">端末の位置情報を許可すると、都道府県・地方区分も自動で設定されます。</span>
                </p>
              )}
              {geoError && DEBUG_MODE && (
                <p className="text-xs font-bold text-coral-500 bg-coral-500/10 rounded-xl px-3 py-2.5 leading-relaxed">
                  位置情報取得に失敗しました。ブラウザの位置情報利用を許可してください。
                </p>
              )}
              {gpsFrom === 'gps' && coord && !geoError && (
                <p className="text-xs font-bold text-lagoon-600 bg-lagoon-500/10 rounded-xl px-3 py-2.5">
                  現在地のGPSから位置を取得しました
                </p>
              )}
            </div>
          )}

          {/* ② 写真から登録（既存機能を維持） */}
          {method === 'photo' && (
            <div className="space-y-3">
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                className="hidden"
                id="photo-input"
                onChange={(e) => handleFile(e.target.files?.[0])}
              />
              <label
                htmlFor="photo-input"
                className="flex items-center justify-center gap-2 w-full border-2 border-dashed border-sand-300 rounded-xl py-5 text-sm font-bold text-ocean-800 cursor-pointer active:bg-sand-50"
              >
                <IconCamera className="w-5 h-5" />
                📷 {photoName ? '写真を変更する' : '写真を選択(カメラ撮影でもOK)'}
              </label>
              {photoUrl && (
                <div className="flex items-center gap-3">
                  <img src={photoUrl} alt="選択した写真" className="w-16 h-16 rounded-xl object-cover border border-sand-300" />
                  <p className="text-[11px] text-neutral-400 truncate flex-1">
                    {photoName}
                    <span className="block">登録時に写真は破棄されます(保存されません)</span>
                  </p>
                </div>
              )}
              {busy && <p className="text-xs text-neutral-500">EXIFを読み込み中…</p>}
              {gpsWarn && exifDebug && !DEBUG_MODE && (
                <p className="text-xs font-bold text-coral-500 bg-coral-500/10 rounded-xl px-3 py-2.5 leading-relaxed">
                  GPS情報を取得できませんでした
                  <span className="block font-normal text-neutral-500">「📍 現在地から登録」または「🗺 地図から登録」でも位置を指定できます。</span>
                </p>
              )}
              {gpsWarn && exifDebug && DEBUG_MODE && (
                <p className="text-xs font-bold text-coral-500 bg-coral-500/10 rounded-xl px-3 py-2.5 leading-relaxed">
                  EXIFからGPS情報を取得できませんでした。<br />
                  GPS情報検出失敗<br />
                  ファイル形式: {exifDebug.fileType}<br />
                  EXIF取得: {exifDebug.status === 'read-failed' ? '失敗' : '成功'}<br />
                  GPS座標: 未検出
                  {exifDebug.status === 'exif-no-gps' && (
                    <span className="block font-normal text-neutral-500">この写真にはGPS情報が含まれていません。LINE・スクリーンショット経由の画像はEXIFが削除されます。カメラで撮影した元画像をお試しください。</span>
                  )}
                  {exifDebug.status === 'read-failed' && (
                    <span className="block font-normal text-neutral-500">この形式のEXIF解析に失敗しました（HEIC等）。端末設定で「互換性のある形式」のJPEGに変換してからお試しください。</span>
                  )}
                  <span className="block font-normal text-neutral-500">「📍 現在地から登録」または「🗺 地図から登録」でも位置を指定できます。</span>
                </p>
              )}
              {gpsFrom === 'exif' && coord && (
                <p className="text-xs font-bold text-lagoon-600 bg-lagoon-500/10 rounded-xl px-3 py-2.5">
                  写真のEXIFから位置を取得しました
                </p>
              )}
            </div>
          )}

          {/* ③ 地図から登録 */}
          {method === 'map' && (
            <p className="text-xs text-neutral-600 bg-sand-100/70 rounded-xl px-3 py-2.5 leading-relaxed">
              下の地図をタップすると、タップした地点の緯度経度を取得してマーカーを置きます。
            </p>
          )}
        </section>

        {/* 2. 地図確認(共通ロジック: 現在地 / EXIF / タップ のいずれの座標もここに表示) */}
        <section className="bg-white rounded-2xl border border-sand-300/60 shadow-sm p-4 space-y-3">
          <h2 className="font-bold text-sm text-ocean-950">
            2. 位置の確認
            <span className="ml-2 text-[11px] font-normal text-neutral-400">地図をタップして位置を指定・修正できます</span>
          </h2>
          <div className="h-52 rounded-xl overflow-hidden border border-sand-300">
            <MapContainer center={center} zoom={coord ? 14 : 8} zoomControl={false} className="h-full w-full">
              <TileLayer
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              <ClickPicker onPick={pickCoord} />
              <Recenter coord={coord} />
              {coord && <Marker position={[coord.lat, coord.lon]} icon={pickIcon()} />}
            </MapContainer>
          </div>
          {coord == null ? (
            <p className="text-[11px] font-bold text-coral-500">地図上で地点を選択してください。</p>
          ) : (
            <p className="text-xs font-bold text-ocean-950 font-mono">
              {`Latitude: ${coord.lat.toFixed(6)}  Longitude: ${coord.lon.toFixed(6)}`}
            </p>
          )}
          {gpsFrom === 'map' && coord && (
            <p className="text-xs text-neutral-500 px-1">
              地図で選択した位置: {coord.lat.toFixed(5)}, {coord.lon.toFixed(5)}
            </p>
          )}
          {/* v2.1.2: 逆ジオコーディングの診断表示（DEBUG_MODE時のみ・内部処理は常時維持） */}
          {DEBUG_MODE && revgeo && (
            <div className="rounded-xl bg-sand-100/70 p-2 font-mono text-[11px] leading-relaxed text-neutral-700" aria-label="Reverse Geocode診断表示">
              <p className="font-sans font-bold text-neutral-500">Reverse Geocode Debug</p>
              <p>Latitude: {coord ? coord.lat.toFixed(6) : '—'}</p>
              <p>Longitude: {coord ? coord.lon.toFixed(6) : '—'}</p>
              <p>Reverse Geocode URL: {revgeo.debug.url}</p>
              <p>HTTP Status: {revgeo.debug.httpStatus ?? '—（未到達）'}</p>
              <p>Response JSON: <span className="break-all">{revgeo.debug.responseJson || '—（応答なし）'}</span></p>
              <p>Prefecture Result: {revgeo.prefecture ?? '—'}</p>
              <p>Region Result: {revgeo.regionId ? REGIONS.find((x) => x.id === revgeo.regionId)?.label ?? revgeo.regionId : '—'}</p>
              <p>Source: {revgeo.debug.source === 'nominatim' ? 'Nominatim' : '境界判定フォールバック'}</p>
              <p>Reason: {revgeo.debug.reason ?? '—'}</p>
            </div>
          )}
          {/* v2.0.5: EXIF診断表示（DEBUG_MODE時のみ・内部処理は常時維持）。 */}
          {DEBUG_MODE && method === 'photo' && (
            <div className="rounded-xl bg-sand-100/70 p-2 font-mono text-[11px] leading-relaxed text-neutral-700" aria-label="EXIF診断表示">
              <p className="font-sans font-bold text-neutral-500">EXIF Debug</p>
              {exifDebug ? (<>
                <p>File: {photoName || '—'}</p>
                <p>File Type: {exifDebug.fileType}</p>
                <p>Latitude: {exifDebug.lat === null ? '—' : exifDebug.lat.toFixed(6)}</p>
                <p>Longitude: {exifDebug.lon === null ? '—' : exifDebug.lon.toFixed(6)}</p>
                <p>GPS Source: {exifDebug.source}</p>
                <p>Detection: {exifDebug.status === 'success' ? 'SUCCESS' : exifDebug.status === 'exif-no-gps' ? 'FAIL（EXIF取得成功・GPS未検出）' : 'FAIL（EXIF読取失敗）'}</p>
                <p>Map Center: {center[0].toFixed(5)} / {center[1].toFixed(5)}</p>
                <p>Marker: {coord ? 'OK' : 'なし（座標未確定）'}</p>
              </>) : (
                <p>写真を選択するとEXIF取得結果を表示します。</p>
              )}
            </div>
          )}
          {nearby.length > 0 && (
            <p className="text-[11px] font-bold text-coral-500 bg-coral-500/10 rounded-xl px-3 py-2.5 leading-relaxed">
              ⚠ 既存ポイントの可能性があります: {nearby.map((n) => `${n.name}(${fmtKm(n.km)})`).join('・')}
              <span className="block font-normal text-neutral-500">このまま登録することも可能です。</span>
            </p>
          )}
        </section>

        {/* 3. ポイント情報入力 */}
        <section className="bg-white rounded-2xl border border-sand-300/60 shadow-sm p-4 space-y-3">
          <h2 className="font-bold text-sm text-ocean-950">3. ポイント情報</h2>
          {filling && (
            <p className="text-[11px] text-neutral-500 px-1">位置から都道府県・地方区分を判定中…</p>
          )}
          {revgeo?.ok && revgeo.prefecture && revgeo.regionId && (
            <p className="text-xs font-bold text-lagoon-600 bg-lagoon-500/10 rounded-xl px-3 py-2.5 leading-relaxed">
              GPS取得成功 都道府県 {revgeo.prefecture} 地方区分 {REGIONS.find((x) => x.id === revgeo.regionId)?.label} を自動設定しました。
              {DEBUG_MODE && <span className="block font-normal text-neutral-500">判定方法: {revgeo.debug.source === 'nominatim' ? 'Nominatim（逆ジオコーディングAPI）' : '都道府県境界判定フォールバック'}。プルダウンで修正できます。</span>}
              {!DEBUG_MODE && <span className="block font-normal text-neutral-500">プルダウンで修正できます。</span>}
            </p>
          )}
          {revgeo && !revgeo.ok && !DEBUG_MODE && (
            <p className="text-xs font-bold text-coral-500 bg-coral-500/10 rounded-xl px-3 py-2.5 leading-relaxed">
              都道府県を自動判定できませんでした。手動で選択してください。
            </p>
          )}
          {revgeo && !revgeo.ok && DEBUG_MODE && (
            <p className="text-xs font-bold text-coral-500 bg-coral-500/10 rounded-xl px-3 py-2.5 leading-relaxed">
              逆ジオコーディング失敗<br />
              HTTP Status: {revgeo.debug.httpStatus ?? '—（未到達）'}<br />
              Reason: {revgeo.debug.reason}
              <span className="block font-normal text-neutral-500">都道府県を手入力してください</span>
            </p>
          )}
          <label className="block">
            <span className="block text-[10px] font-bold text-neutral-400 mb-0.5">ポイント名(必須)</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例: 〇〇海岸"
              maxLength={30}
              className="w-full bg-white border border-sand-300 rounded-xl px-3 py-2 text-sm text-ocean-950 focus:outline-none focus:ring-2 focus:ring-ocean-700/30"
            />
          </label>
          <div className="grid grid-cols-2 gap-2.5">
            <label className="block">
              <span className="block text-[10px] font-bold text-neutral-400 mb-0.5">地方区分</span>
              <select
                value={region}
                onChange={(e) => {
                  setRegion(e.target.value);
                  setPrefecture('');
                }}
                className="w-full bg-white border border-sand-300 rounded-xl px-2.5 py-2 text-sm text-ocean-950 appearance-none"
              >
                <option value="">選択してください</option>
                {REGIONS.map((r) => (
                  <option key={r.id} value={r.id}>{r.label}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="block text-[10px] font-bold text-neutral-400 mb-0.5">都道府県</span>
              <select
                value={prefecture}
                onChange={(e) => setPrefecture(e.target.value)}
                disabled={!region}
                className="w-full bg-white border border-sand-300 rounded-xl px-2.5 py-2 text-sm text-ocean-950 appearance-none disabled:bg-sand-50"
              >
                <option value="">選択してください</option>
                {prefs.map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </label>
          </div>
          <label className="block">
            <span className="block text-[10px] font-bold text-neutral-400 mb-0.5">コメント(任意)</span>
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={2}
              maxLength={200}
              placeholder="メモ(潮回り・駐車場所など)"
              className="w-full bg-white border border-sand-300 rounded-xl px-3 py-2 text-sm text-ocean-950 focus:outline-none focus:ring-2 focus:ring-ocean-700/30"
            />
          </label>
          <p className="text-[11px] text-neutral-400">
            自動取得: 緯度 {coord ? coord.lat.toFixed(5) : '—'} / 経度 {coord ? coord.lon.toFixed(5) : '—'}(Open-Meteo評価対象になります)
          </p>
        </section>

        <section className="bg-white rounded-2xl border border-sand-300/60 p-4"><VisibilityPicker value={visibility} onChange={setVisibility} disabled={saving} /></section>
        <button
          onClick={submit}
          disabled={!canSubmit}
          className={`w-full rounded-2xl py-3.5 text-sm font-bold shadow-sm ${
            canSubmit ? 'bg-ocean-900 text-white active:scale-[0.99]' : 'bg-sand-100 text-neutral-400'
          }`}
        >
          {saving ? 'Supabaseへ保存中…' : 'この位置でポイントを登録'}
        </button>

        <p className="text-[10px] text-neutral-400 leading-relaxed px-1">
          ポイント情報のみSupabaseへ保存します。写真は端末内でEXIFを解析し、登録後にプレビューを破棄します。画像データは送信・保存しません。現在地はブラウザの位置情報機能を使用し、保存するのはポイントの緯度経度のみです。
        </p>
        </fieldset>
      </main>
    </div>
  );
}
