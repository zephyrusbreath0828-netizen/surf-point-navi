import exifr from 'exifr';

/**
 * v2.0.5: 写真からのGPS抽出を多段フォールバック方式に強化。
 *
 * 「GPSが存在しない」前提で処理せず、以下の全パターンを順に試す:
 *   1. latitude / longitude            （exifr翻訳済み10進角）
 *   2. lat / lon
 *   3. GPSLatitude / GPSLongitude + Ref（DMS配列 → 10進へ自前変換）
 *   4. gps.latitude / gps.longitude    （ネストブロック）
 *   5. location / coords               （XMP系・機種独自形式）
 *
 * 解析で起きうる結果は3状態に分類し、UIへそのまま出せる形で返す:
 *   success     GPS取得成功
 *   exif-no-gps EXIF解析は成功したがGPS項目なし（LINE・スクショ等でEXIF削除）
 *   read-failed HEIC等の形式でEXIF解析自体が失敗
 */

export type GpsDetection = 'success' | 'exif-no-gps' | 'read-failed';

export interface ExifGpsResult {
  status: GpsDetection;
  lat: number | null;
  lon: number | null;
  /** どの項目から座標を取れたか（デバッグ表示のGPS Source） */
  source: string;
  /** 「HEIC(.heic)」等の表示用形式ラベル */
  fileType: string;
}

const TYPE_LABELS: Record<string, string> = {
  heic: 'HEIC', heif: 'HEIF', jpeg: 'JPEG', jpg: 'JPEG',
  png: 'PNG', webp: 'WebP', tif: 'TIFF', tiff: 'TIFF',
};

export function describeFileType(file: File): string {
  const ext = file.name.includes('.') ? (file.name.split('.').pop() ?? '').toLowerCase() : '';
  if (ext && TYPE_LABELS[ext]) return `${TYPE_LABELS[ext]}(.${ext})`;
  const mime = file.type.startsWith('image/') ? file.type.slice('image/'.length).toUpperCase() : '';
  return ext ? `.${ext}` : (mime || '不明');
}

function toFiniteNumber(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

/** EXIFのDMS（度分秒）配列 + N/S/E/W参照を10進角へ変換 */
function dmsToDecimal(values: unknown, ref: unknown): number | null {
  if (!Array.isArray(values) || values.length < 3) return null;
  const [d, m, s] = values.map((v) => toFiniteNumber(v));
  if (d == null || m == null || s == null) return null;
  let dec = d + m / 60 + s / 3600;
  const r = typeof ref === 'string' ? ref.trim().toUpperCase() : '';
  if (r === 'S' || r === 'W') dec = -dec;
  return dec;
}

/** (0,0)は「null島」＝GPS未設定の典型値なので除外 */
function plausible(lat: number | null, lon: number | null): boolean {
  return lat != null && lon != null
    && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180
    && !(lat === 0 && lon === 0);
}

export async function extractExifGps(file: File): Promise<ExifGpsResult> {
  const fileType = describeFileType(file);
  let exif: Record<string, unknown> | null = null;
  try {
    exif = (await exifr.parse(file, { tiff: true, ifd0: true, exif: true, gps: true } as never)) as Record<string, unknown> | null;
  } catch (e) {
    console.log('[EXIF-GPS] EXIF解析エラー:', e instanceof Error ? `${e.name}: ${e.message}` : String(e));
    return { status: 'read-failed', lat: null, lon: null, source: '—', fileType };
  }
  // 確認項目①②: 取得できたEXIF全体を出力（latitude/GPSLatitude等どの形式か判別できる）
  console.log('[EXIF-GPS] EXIF全体:', JSON.stringify(exif));
  if (!exif) return { status: 'exif-no-gps', lat: null, lon: null, source: '—', fileType };

  const gpsBlock = (exif.gps ?? {}) as Record<string, unknown>;
  const candidates: Array<{ source: string; lat: number | null; lon: number | null }> = [
    { source: 'latitude / longitude', lat: toFiniteNumber(gpsBlock.latitude ?? exif.latitude), lon: toFiniteNumber(gpsBlock.longitude ?? exif.longitude) },
    { source: 'lat / lon', lat: toFiniteNumber(gpsBlock.lat ?? exif.lat), lon: toFiniteNumber(gpsBlock.lon ?? exif.lon) },
    {
      source: 'GPSLatitude / GPSLongitude（DMS変換）',
      lat: dmsToDecimal(gpsBlock.GPSLatitude ?? exif.GPSLatitude, gpsBlock.GPSLatitudeRef ?? exif.GPSLatitudeRef),
      lon: dmsToDecimal(gpsBlock.GPSLongitude ?? exif.GPSLongitude, gpsBlock.GPSLongitudeRef ?? exif.GPSLongitudeRef),
    },
  ];
  // gps / location / coords のネストオブジェクトも確認
  for (const key of ['gps', 'location', 'coords'] as const) {
    const nested = exif[key] ?? gpsBlock[key];
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const n = nested as Record<string, unknown>;
      candidates.push({
        source: `${key}.latitude / ${key}.longitude`,
        lat: toFiniteNumber(n.latitude ?? n.lat),
        lon: toFiniteNumber(n.longitude ?? n.lon),
      });
    }
  }
  for (const c of candidates) {
    if (plausible(c.lat, c.lon)) return { status: 'success', lat: c.lat, lon: c.lon, source: c.source, fileType };
  }
  return { status: 'exif-no-gps', lat: null, lon: null, source: '—', fileType };
}
