import { useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, Marker, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import exifr from 'exifr';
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

/** 選択位置マーカー */
function pickIcon(): L.DivIcon {
  return L.divIcon({
    className: 'ssn-marker',
    html: `<span style="display:block;width:22px;height:22px;border-radius:9999px;background:#2563eb;border:3px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.45)"></span>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

/** 地図タップで緯度経度を取得(GPS未取得時の代替入力) */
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
  const [photoName, setPhotoName] = useState('');
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [gpsFrom, setGpsFrom] = useState<'exif' | 'map' | null>(null);
  const [coord, setCoord] = useState<Coord | null>(null);
  const [busy, setBusy] = useState(false);
  const [gpsWarn, setGpsWarn] = useState(false);
  // v2.0.4: EXIF診断用。取得したGPSの生値と取り込み状態を保持し画面へ表示する。
  const [exifDebug, setExifDebug] = useState<{ lat: number | null; lon: number | null; latType: string; lonType: string; applied: boolean } | null>(null);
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

  const pickCoord = (c: Coord) => {
    setCoord(c);
    setGpsFrom('map');
    setGpsWarn(false);
  };

  const reset = () => {
    if (photoUrl) URL.revokeObjectURL(photoUrl); // 写真は保存せず破棄
    setPhotoUrl(null);
    setPhotoName('');
    setGpsFrom(null);
    setCoord(null);
    setGpsWarn(false);
    setName('');
    setRegion('');
    setPrefecture('');
    setComment('');
    setVisibility('private');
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
      // EXIF GPS のみを読み取る(画像データ自体は保存しない)
      const g = await exifr.gps(file);
      if (seq !== fileSequence.current) return;
      // 診断ログ: exifrが返した構造と型をそのまま出力する(緯度経度・DMS等の判別用)
      console.log('[EXIF-GPS] 構造:', JSON.stringify(g), '| latitude型:', typeof g?.latitude, '| longitude型:', typeof g?.longitude);
      // 座標変換: exifrは通常numberを返すが、文字列で入る環境にも耐えるようNumberへ正規化する
      const lat = Number(g?.latitude);
      const lon = Number(g?.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        setCoord({ lat, lon });
        setGpsFrom('exif');
        setExifDebug({ lat, lon, latType: typeof g.latitude, lonType: typeof g.longitude, applied: true });
      } else {
        setGpsFrom(null);
        setGpsWarn(true);
        setExifDebug({ lat: Number.isFinite(lat) ? lat : null, lon: Number.isFinite(lon) ? lon : null, latType: typeof g?.latitude, lonType: typeof g?.longitude, applied: false });
      }
    } catch (e) {
      console.log('[EXIF-GPS] 読取エラー:', e instanceof Error ? e.message : String(e));
      if (seq === fileSequence.current) { setGpsFrom(null); setGpsWarn(true); setExifDebug({ lat: null, lon: null, latType: 'error', lonType: 'error', applied: false }); }
    } finally {
      if (seq === fileSequence.current) { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
    }
  };

  const canSubmit = !!cloud.user && !busy && !saving && name.trim() !== '' && region !== '' && prefecture !== '' && coord != null;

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
          写真のEXIFGPS情報から緯度経度を取得します。写真自体は保存されず、位置の取得だけに使います。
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

        {/* 1. 写真選択 */}
        <section className="bg-white rounded-2xl border border-sand-300/60 shadow-sm p-4 space-y-3">
          <h2 className="font-bold text-sm text-ocean-950">1. 写真を選択（任意）</h2>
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
            {photoName ? '写真を変更する' : '写真を選択(カメラ撮影でもOK)'}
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
          {gpsWarn && (
            <p className="text-xs font-bold text-coral-500 bg-coral-500/10 rounded-xl px-3 py-2.5 leading-relaxed">
              GPS情報が含まれていません。<br />地図上から場所を選択してください。
              <span className="block font-normal text-neutral-500">スクリーンショットやLINE保存写真はEXIFが削除されます。カメラで撮影した元画像をお試しください。</span>
            </p>
          )}
          {gpsFrom === 'exif' && coord && (
            <p className="text-xs font-bold text-lagoon-600 bg-lagoon-500/10 rounded-xl px-3 py-2.5">
              写真のEXIFから位置を取得しました
            </p>
          )}
          {gpsFrom === 'map' && coord && (
            <p className="text-xs text-neutral-500 px-1">
              地図で選択した位置: {coord.lat.toFixed(5)}, {coord.lon.toFixed(5)}
            </p>
          )}
        </section>

        {/* 2. 地図確認(GPS取得 or タップ選択) */}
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
          {coord == null && (
            <p className="text-[11px] text-neutral-400">位置が未選択です。写真からGPSを取るか、地図をタップしてください。</p>
          )}
          {/* v2.0.4: 一時的な認証・EXIF診断表示。原因特定後、次版で削除可能。 */}
          <div className="rounded-xl bg-sand-100/70 p-2 font-mono text-[11px] leading-relaxed text-neutral-700" aria-label="EXIF診断表示">
            <p className="font-sans font-bold text-neutral-500">EXIF診断</p>
            {exifDebug ? (<>
              <p>EXIF: Latitude {exifDebug.lat === null ? '—' : exifDebug.lat.toFixed(5)} / Longitude {exifDebug.lon === null ? '—' : exifDebug.lon.toFixed(5)}（型: {exifDebug.latType}/{exifDebug.lonType}）</p>
              <p>Map Center: {center[0].toFixed(5)} / {center[1].toFixed(5)}</p>
              <p>Marker: {coord ? 'OK' : 'なし（座標未確定）'}</p>
              <p>State反映: {exifDebug.applied ? '済（地図へ反映）' : '未（GPS不備のため座標は未設定）'}</p>
            </>) : (
              <p>写真を選択するとEXIF取得結果を表示します。</p>
            )}
          </div>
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
          ポイント情報のみSupabaseへ保存します。写真は端末内でEXIFを解析し、登録後にプレビューを破棄します。画像データは送信・保存しません。
        </p>
        </fieldset>
      </main>
    </div>
  );
}
