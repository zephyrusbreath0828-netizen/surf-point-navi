/**
 * v2.1.2: 逆ジオコーディング（緯度経度 → 都道府県・地方区分）。
 *
 * 【一次】OpenStreetMap Nominatim /reverse（無料・APIキー不要）
 *   https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=..&lon=..&zoom=10&accept-language=ja
 *   - 都道府県は address.state（東京都島嶼部等は address.county）を47都道府県リストと照合。
 *   - タイムアウトは AbortController で実装（AbortSignal.timeout は古い Safari等で
 *     未対応のため、v2.1.1 では未対応環境で即例外→常に失敗する恐れがあった）。
 *
 * 【フォールバック】都道府県境界判定（オフライン・Nominatim失敗時のみ）
 *   - src/data/pref-bounds.json（47県の簡略化ポリゴン・約370KB・ remote-origin
 *     dataofjapan/land の japan.geojson を Douglas-Peucker で簡略化）を動的 import。
 *   - bbox 前選別 + 偶奇ルールの point-in-polygon で県を判定し、対応表で地方区分へ。
 *
 * 【診断】全試行の URL / HTTP Status / 応答JSON / 判定結果 / 失敗理由を debug に記録し、
 *   登録画面の Reverse Geocode Debug パネルへ出力する。
 */

export interface RevGeoDebug {
  /** 実際に呼び出したURL */
  url: string;
  /** Nominatim の HTTP ステータスコード（未到達は null） */
  httpStatus: number | null;
  /** レスポンスJSON（先頭600文字） */
  responseJson: string;
  /** 判定方法 */
  source: 'nominatim' | 'boundary-fallback';
  /** 失敗理由（成功時は null） */
  reason: string | null;
}

export interface RevGeoResult {
  ok: boolean;
  prefecture: string | null;
  regionId: string | null;
  debug: RevGeoDebug;
}

/** 県名 → 地方パックID（regions.ts の REGION_PREFS と同じ対応を維持） */
const PREF_TO_REGION_ID = new Map<string, string>([
  ['北海道', 'japan-hokkaido'],
  ['青森県', 'japan-tohoku'], ['岩手県', 'japan-tohoku'], ['宮城県', 'japan-tohoku'], ['秋田県', 'japan-tohoku'], ['山形県', 'japan-tohoku'], ['福島県', 'japan-tohoku'],
  ['茨城県', 'japan-kanto'], ['栃木県', 'japan-kanto'], ['群馬県', 'japan-kanto'], ['埼玉県', 'japan-kanto'], ['千葉県', 'japan-kanto'], ['東京都', 'japan-kanto'], ['神奈川県', 'japan-kanto'],
  ['新潟県', 'japan-chubu'], ['富山県', 'japan-chubu'], ['石川県', 'japan-chubu'], ['福井県', 'japan-chubu'], ['山梨県', 'japan-chubu'], ['長野県', 'japan-chubu'], ['岐阜県', 'japan-chubu'], ['静岡県', 'japan-chubu'], ['愛知県', 'japan-chubu'], ['三重県', 'japan-chubu'],
  ['滋賀県', 'japan-kinki'], ['京都府', 'japan-kinki'], ['大阪府', 'japan-kinki'], ['兵庫県', 'japan-kinki'], ['奈良県', 'japan-kinki'], ['和歌山県', 'japan-kinki'],
  ['鳥取県', 'japan-chugoku'], ['島根県', 'japan-chugoku'], ['岡山県', 'japan-chugoku'], ['広島県', 'japan-chugoku'], ['山口県', 'japan-chugoku'],
  ['徳島県', 'japan-shikoku'], ['香川県', 'japan-shikoku'], ['愛媛県', 'japan-shikoku'], ['高知県', 'japan-shikoku'],
  ['福岡県', 'japan-kyushu'], ['佐賀県', 'japan-kyushu'], ['長崎県', 'japan-kyushu'], ['熊本県', 'japan-kyushu'], ['大分県', 'japan-kyushu'], ['宮崎県', 'japan-kyushu'], ['鹿児島県', 'japan-kyushu'],
  ['沖縄県', 'japan-okinawa'],
]);

/** 海外座標・帰属領域など判定不能な場合の再問い合わせ防止用（3桁≒111m四方） */
const cache = new Map<string, RevGeoResult>();
const cacheKey = (lat: number, lon: number) => `${lat.toFixed(3)},${lon.toFixed(3)}`;

interface NominatimAddress {
  state?: string;
  county?: string;
  [key: string]: unknown;
}

interface PrefBounds {
  pref: string;
  bbox: [number, number, number, number];
  rings: [number, number][][];
}

let boundsCache: PrefBounds[] | null = null;

async function loadBounds(): Promise<PrefBounds[]> {
  if (!boundsCache) {
    // フォールバックが必要になった時点でだけ読み込む（メインバンドルに含めない）
    const mod = await import('../data/pref-bounds.json');
    boundsCache = mod.default as PrefBounds[];
  }
  return boundsCache;
}

/** 偶奇ルールの point-in-polygon（全リングの内外を反転集計） */
function pointInRings(lon: number, lat: number, rings: [number, number][][]): boolean {
  let inside = false;
  for (const ring of rings) {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) c = !c;
    }
    if (c) inside = !inside;
  }
  return inside;
}

/** 海域のポイント（サーフポイントは沖合座標が多い）に備え、海岸線からこの緯度以内（≒11km）なら近接県へスナップ */
const SNAP_TOLERANCE = 0.1;

function segDist(lon: number, lat: number, a: [number, number], b: [number, number]): number {
  const [ax, ay] = a; const [bx, by] = b;
  const dx = bx - ax; const dy = by - ay;
  const L2 = dx * dx + dy * dy;
  let t = L2 === 0 ? 0 : ((lon - ax) * dx + (lat - ay) * dy) / L2;
  t = Math.max(0, Math.min(1, t));
  const gx = ax + t * dx; const gy = ay + t * dy;
  return Math.hypot(lon - gx, lat - gy);
}

/** 都道府県境界判定によるフォールバック（オフライン）。判定できなければ null。
 *  海上の座標は SNAP_TOLERANCE 以内の最寄り県へスナップする。 */
async function boundaryLookup(lat: number, lon: number): Promise<{ prefecture: string; regionId: string } | null> {
  const bounds = await loadBounds();
  let best: { pref: string; dist: number } | null = null;
  for (const p of bounds) {
    const [minLon, minLat, maxLon, maxLat] = p.bbox;
    const near = lon >= minLon - SNAP_TOLERANCE && lon <= maxLon + SNAP_TOLERANCE && lat >= minLat - SNAP_TOLERANCE && lat <= maxLat + SNAP_TOLERANCE;
    if (!near) continue;
    if (pointInRings(lon, lat, p.rings)) {
      const regionId = PREF_TO_REGION_ID.get(p.pref);
      if (regionId) return { prefecture: p.pref, regionId };
      continue;
    }
    let d = Infinity;
    for (const ring of p.rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        d = Math.min(d, segDist(lon, lat, ring[j], ring[i]));
      }
    }
    if (d <= SNAP_TOLERANCE && (!best || d < best.dist)) best = { pref: p.pref, dist: d };
  }
  if (best) {
    const regionId = PREF_TO_REGION_ID.get(best.pref);
    if (regionId) return { prefecture: best.pref, regionId };
  }
  return null;
}

function buildUrl(lat: number, lon: number): string {
  const url = new URL('https://nominatim.openstreetmap.org/reverse');
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('lat', String(lat));
  url.searchParams.set('lon', String(lon));
  url.searchParams.set('zoom', '10'); // 都道府県レベルで止める（市区町村まで不要）
  url.searchParams.set('accept-language', 'ja');
  return url.toString();
}

/**
 * 緯度経度から都道府県・地方区分を判定する。
 * Nominatim → 失敗時は都道府県境界判定へフォールバック。
 * いかなる場合も例外を投げない（結果の debug に診断情報を格納する）。
 */
export async function reverseGeocode(lat: number, lon: number): Promise<RevGeoResult> {
  const key = cacheKey(lat, lon);
  const hit = cache.get(key);
  if (hit) return hit;

  const url = buildUrl(lat, lon);
  const fail = (reason: string, httpStatus: number | null, responseJson: string, source: 'nominatim' | 'boundary-fallback' = 'nominatim'): RevGeoResult => ({
    ok: false, prefecture: null, regionId: null,
    debug: { url, httpStatus, responseJson, source, reason },
  });

  // --- 一次: Nominatim ---
  let nominatim: RevGeoResult;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal });
    const text = await res.text();
    const responseJson = text.slice(0, 600);
    if (!res.ok) {
      nominatim = fail(`HTTP ${res.status}`, res.status, responseJson);
    } else {
      const data = JSON.parse(text) as { address?: NominatimAddress };
      const addr = data?.address;
      // 日本の都道府県は通常 address.state。東京都島嶼部等は county に入る例がある。
      const pref = [addr?.state, addr?.county].find((v): v is string => !!v && PREF_TO_REGION_ID.has(v));
      const regionId = pref ? PREF_TO_REGION_ID.get(pref) : undefined;
      nominatim = pref && regionId
        ? { ok: true, prefecture: pref, regionId, debug: { url, httpStatus: res.status, responseJson, source: 'nominatim', reason: null } }
        : fail('Address Data Missing', res.status, responseJson);
    }
  } catch (e) {
    // fetch は CORS エラーとネットワーク断を区別できないため、両方の可能性を表示する。
    const reason = e instanceof DOMException && e.name === 'AbortError' ? 'タイムアウト' : 'CORS Error / Network Error';
    nominatim = fail(reason, null, '');
  } finally {
    clearTimeout(timer);
  }

  if (nominatim.ok) {
    cache.set(key, nominatim);
    return nominatim;
  }

  // --- フォールバック: 都道府県境界判定（オフライン） ---
  try {
    const fb = await boundaryLookup(lat, lon);
    if (fb) {
      const result: RevGeoResult = {
        ok: true, prefecture: fb.prefecture, regionId: fb.regionId,
        debug: { ...nominatim.debug, source: 'boundary-fallback', reason: null },
      };
      cache.set(key, result);
      return result;
    }
    const result = fail('日本国外の座標', nominatim.debug.httpStatus, nominatim.debug.responseJson, 'boundary-fallback');
    cache.set(key, result);
    return result;
  } catch {
    // 境界データの読み込み自体に失敗した場合は Nominatim の失敗理由を優先表示
    cache.set(key, nominatim);
    return nominatim;
  }
}
