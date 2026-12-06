/**
 * v2.1.1: 逆ジオコーディング（緯度経度 → 都道府県・地方区分）。
 *
 * - API: OpenStreetMap Nominatim /reverse（無料・APIキー不要）
 *   https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=..&lon=..&zoom=10&accept-language=ja
 * - 都道府県は Nominatim の address.state（東京都の島嶼部など一部は address.county）から
 *   国内47都道府県リストに一致するものだけ採用する。一致しなければ失敗扱い。
 * - 地方区分は regions.ts の REGION_PREFS（県 → 地方パックID）から判定する。
 * - 同一座標（小数点以下3桁≒111m四方）の結果はキャッシュして再問い合わせしない。
 */

export type RevGeoResult =
  | { ok: true; prefecture: string; regionId: string }
  | { ok: false; reason: 'network' | 'no-prefecture' };

/** 県名 → 地方パックID（regions.ts の REGION_PREFS と同じ対応を維持） */

const PREF_REGION_TABLE: readonly (readonly [string, string])[] = [
  ['北海道', 'japan-hokkaido'],
  ['青森県', 'japan-tohoku'], ['岩手県', 'japan-tohoku'], ['宮城県', 'japan-tohoku'], ['秋田県', 'japan-tohoku'], ['山形県', 'japan-tohoku'], ['福島県', 'japan-tohoku'],
  ['茨城県', 'japan-kanto'], ['栃木県', 'japan-kanto'], ['群馬県', 'japan-kanto'], ['埼玉県', 'japan-kanto'], ['千葉県', 'japan-kanto'], ['東京都', 'japan-kanto'], ['神奈川県', 'japan-kanto'],
  ['新潟県', 'japan-chubu'], ['富山県', 'japan-chubu'], ['石川県', 'japan-chubu'], ['福井県', 'japan-chubu'], ['山梨県', 'japan-chubu'], ['長野県', 'japan-chubu'], ['岐阜県', 'japan-chubu'], ['静岡県', 'japan-chubu'], ['愛知県', 'japan-chubu'], ['三重県', 'japan-chubu'],
  ['滋賀県', 'japan-kinki'], ['京都府', 'japan-kinki'], ['大阪府', 'japan-kinki'], ['兵庫県', 'japan-kinki'], ['奈良県', 'japan-kinki'], ['和歌山県', 'japan-kinki'],
  ['鳥取県', 'japan-chugoku'], ['島根県', 'japan-chugoku'], ['岡山県', 'japan-chugoku'], ['広島県', 'japan-chugoku'], ['山口県', 'japan-chugoku'],
  ['徳島県', 'japan-shikoku'], ['香川県', 'japan-shikoku'], ['愛媛県', 'japan-shikoku'], ['高知県', 'japan-shikoku'],
  ['福岡県', 'japan-kyushu'], ['佐賀県', 'japan-kyushu'], ['長崎県', 'japan-kyushu'], ['熊本県', 'japan-kyushu'], ['大分県', 'japan-kyushu'], ['宮崎県', 'japan-kyushu'], ['鹿児島県', 'japan-kyushu'],
  ['沖縄県', 'japan-okinawa'],
];

const PREF_TO_REGION_ID = new Map(PREF_REGION_TABLE);

/** 海外座標・帰属領域など県が取れない場合の再問い合わせ防止用 */
const cache = new Map<string, RevGeoResult>();

const cacheKey = (lat: number, lon: number) => `${lat.toFixed(3)},${lon.toFixed(3)}`;

interface NominatimAddress {
  state?: string;
  county?: string;
  city?: string;
  [key: string]: unknown;
}

export function regionForPrefecture(prefecture: string): string | null {
  return PREF_TO_REGION_ID.get(prefecture) ?? null;
}

/**
 * 緯度経度から都道府県・地方区分を判定する。
 * 失敗時（通信エラー・県名判定不能）は ok:false を返す。例外は投げない。
 */
export async function reverseGeocode(lat: number, lon: number): Promise<RevGeoResult> {
  const key = cacheKey(lat, lon);
  const hit = cache.get(key);
  if (hit) return hit;
  let result: RevGeoResult;
  try {
    const url = new URL('https://nominatim.openstreetmap.org/reverse');
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('lat', String(lat));
    url.searchParams.set('lon', String(lon));
    url.searchParams.set('zoom', '10'); // 都道府県レベルで止める（市区町村まで不要）
    url.searchParams.set('accept-language', 'ja');
    const res = await fetch(url.toString(), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) { result = { ok: false, reason: 'network' }; }
    else {
      const data = (await res.json()) as { address?: NominatimAddress };
      const addr = data?.address;
      // 日本の都道府県は通常 address.state。東京都島嶼部等は county に入る例がある。
      const pref = [addr?.state, addr?.county].find((v): v is string => !!v && PREF_TO_REGION_ID.has(v));
      const regionId = pref ? PREF_TO_REGION_ID.get(pref) : undefined;
      result = pref && regionId ? { ok: true, prefecture: pref, regionId } : { ok: false, reason: 'no-prefecture' };
    }
  } catch {
    result = { ok: false, reason: 'network' };
  }
  cache.set(key, result);
  return result;
}
