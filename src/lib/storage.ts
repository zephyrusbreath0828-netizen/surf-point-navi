import type { Bottom, Level, PointData, SurfPoint, UserLocation } from '../types.ts';
import { loadAllPoints } from './loadPoints.ts';
import { normalizePoint } from './normalize.ts';

const POINTS_KEY = 'ssn.points.v2'; // v2: 地方JSONスキーマ(goodWind/badWind/goodSwell/waveMin/waveMax)
const CACHE_KEY = 'ssn.cache.v1';
const LOC_KEY = 'ssn.loc.v1';

export function loadPoints(): SurfPoint[] {
  try {
    const raw = localStorage.getItem(POINTS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length > 0) {
        const pts = arr.filter((x) => !x?.cloud).map((x) => normalizePoint(x)).filter((x): x is SurfPoint => x != null);
        if (pts.length > 0) return pts;
      }
    }
  } catch {
    /* 壊れていれば地方JSONの初期値へ */
  }
  return loadAllPoints();
}

/** v2: standard-point local tuning stays separate from the untouched v1 migration backup. */
export function loadStandardPoints(): SurfPoint[] {
  const standard = loadAllPoints();
  try {
    const raw = localStorage.getItem('ssn.standard.v2');
    const saved = raw ? JSON.parse(raw) : loadPoints();
    if (!Array.isArray(saved)) return standard;
    const byId = new Map(saved.map((p: unknown) => normalizePoint(p)).filter((p): p is SurfPoint => !!p).map((p) => [p.id, p]));
    return standard.map((p) => byId.get(p.id) ?? p);
  } catch { return standard; }
}
export function saveStandardPoints(points: SurfPoint[]): void {
  const ids = new Set(loadAllPoints().map((p) => p.id));
  try { localStorage.setItem('ssn.standard.v2', JSON.stringify(points.filter((p) => ids.has(p.id) && !p.cloud))); } catch { /* local tuning only */ }
}

export function savePoints(points: SurfPoint[]): void {
  try {
    localStorage.setItem(POINTS_KEY, JSON.stringify(points.filter((p) => !p.cloud)));
  } catch {
    /* 保存できなくても動作は続行 */
  }
}

export interface ForecastCache {
  fetchedAt: number;
  data: Record<string, PointData>;
}

export function loadForecastCache(): ForecastCache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw) as ForecastCache;
    if (!j || typeof j.fetchedAt !== 'number' || !j.data) return null;
    return j;
  } catch {
    return null;
  }
}

export function saveForecastCache(c: ForecastCache): void {
  try {
    const standardIds = new Set(loadAllPoints().map((p) => p.id));
    const data = Object.fromEntries(Object.entries(c.data).filter(([id]) => standardIds.has(id)));
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ...c, data }));
  } catch {
    /* 容量オーバー等は無視 */
  }
}

export function isSameTokyoDay(ts: number): boolean {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' });
  return f.format(new Date(ts)) === f.format(new Date());
}

export function loadLocation(): UserLocation | null {
  try {
    const raw = localStorage.getItem(LOC_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw);
    const lat = Number(j?.lat);
    const lon = Number(j?.lon ?? j?.lng); // 旧形式も読み替え
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      return { lat, lon, accuracy: Number(j.accuracy) || 0, ts: Number(j.ts) || Date.now() };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveLocation(l: UserLocation): void {
  try {
    localStorage.setItem(LOC_KEY, JSON.stringify(l));
  } catch {
    /* 無視 */
  }
}
