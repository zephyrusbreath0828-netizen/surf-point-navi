import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { PointData, Ranked, SurfPoint } from './types.ts';
import { fetchPointData } from './lib/openmeteo.ts';
import { loadForecastCache, loadStandardPoints, saveForecastCache, saveStandardPoints } from './lib/storage.ts';
import { currentForecast, evaluatePoint } from './lib/score.ts';
import { haversineKm } from './lib/distance.ts';
import { useGeolocation } from './hooks/useGeolocation.ts';
import { usePointFilters } from './hooks/usePointFilters.ts';
import { useCloud } from './hooks/useCloud.ts';
import { cloudToSurfPoint } from './lib/cloud.ts';
import { HomeScreen } from './components/HomeScreen.tsx';
import { DetailScreen } from './components/DetailScreen.tsx';
import { MapScreen } from './components/MapScreen.tsx';
import { ManageScreen } from './components/ManageScreen.tsx';
import { RegisterScreen } from './components/RegisterScreen.tsx';
import { AccountScreen, MyPointsScreen } from './components/CloudScreens.tsx';
import { OAuthCallback } from './components/OAuthCallback.tsx';
import { TabBar, type Tab } from './components/TabBar.tsx';
import { buildTideInfo } from './lib/tide.ts';
import { evFromSnapshot, isFresh, loadRankCache, saveRankCache, type RankCache } from './lib/cache.ts';
import { loadPointStatuses, savePointStatuses, type PointStatus } from './lib/pointStatus.ts';
import { APP_VERSION } from './lib/version.ts';

type View = { name: Tab; edit?: string } | { name: 'detail'; id: string };
const EMPTY_META = {};

export default function App() {
  const cloud = useCloud();
  const [standard, setStandard] = useState<SurfPoint[]>(loadStandardPoints);
  // Never load shared points from a persistent browser cache. Server RLS decides every load.
  const points = useMemo(() => [...standard, ...cloud.points.map((p) => cloudToSurfPoint(p, cloud.profiles[p.created_by]))], [standard, cloud.points, cloud.profiles]);
  const [view, setView] = useState<View>({ name: 'home' });
  const [byId, setById] = useState<Record<string, PointData>>({});
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading');
  const [stale, setStale] = useState(false);
  const [lastFetched, setLastFetched] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const geo = useGeolocation();
  const [statuses, setStatuses] = useState<Record<string, PointStatus>>(loadPointStatuses);
  const [snap, setSnap] = useState<RankCache | null>(null);
  const [cacheCount, setCacheCount] = useState(0);
  const pointsRef = useRef(points);
  pointsRef.current = points;
  const geoRef = useRef(geo.loc);
  geoRef.current = geo.loc;
  const dataRef = useRef<Record<string, PointData>>({});
  const busyRef = useRef(false);
  const attempted = useRef(new Set<string>());

  const refresh = useCallback(async (force = false) => {
    if (busyRef.current) return;
    const targets = pointsRef.current.filter((p) => force || !isFresh(dataRef.current[p.id]?.fetchedAt));
    if (!targets.length) return;
    busyRef.current = true; setRefreshing(true);
    for (const p of targets) attempted.current.add(p.id);
    try {
      const loc = geoRef.current;
      const near = loc ? targets.filter((p) => haversineKm(loc, p) <= 300) : targets;
      const nearIds = new Set(near.map((p) => p.id));
      const far = targets.filter((p) => !nearIds.has(p.id));
      const phases = [near, far].filter((list) => list.length > 0);
      for (const phase of phases) {
        const fetched = await fetchPointData(phase);
        // A logout/revalidation during a weather request must not reintroduce removed cloud rows.
        const allowed = new Set(pointsRef.current.map((p) => p.id));
        const combined = { ...dataRef.current, ...fetched };
        for (const id of Object.keys(combined)) if (!allowed.has(id)) attempted.current.delete(id);
        const merged = Object.fromEntries(Object.entries(combined).filter(([id]) => allowed.has(id)));
        dataRef.current = merged; setById(merged); setStatus('ok'); setLastFetched(Date.now());
        saveForecastCache({ fetchedAt: Date.now(), data: merged });
      }
      setStale(false); setCacheCount(0);
    } catch {
      if (!Object.keys(dataRef.current).length) setStatus('error');
      else setStale(true);
    } finally { busyRef.current = false; setRefreshing(false); }
  }, []);

  useEffect(() => {
    const cached = loadForecastCache();
    if (cached) {
      const ids = new Set(pointsRef.current.filter((p) => !p.cloud).map((p) => p.id));
      const data = Object.fromEntries(Object.entries(cached.data).filter(([id]) => ids.has(id)));
      dataRef.current = data; setById(data); setCacheCount(Object.keys(data).length);
      if (Object.keys(data).length) { setStatus('ok'); setStale(!isFresh(cached.fetchedAt)); setLastFetched(cached.fetchedAt); }
    } else {
      const rc = loadRankCache();
      if (rc) { setSnap(rc); setStatus('ok'); setStale(true); setLastFetched(rc.fetchedAt); }
    }
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 30 * 60 * 1000);
    const watchdog = window.setTimeout(() => setStatus((s) => s === 'loading' ? 'error' : s), 30_000);
    return () => { window.clearInterval(timer); window.clearTimeout(watchdog); };
  }, [refresh]);

  useEffect(() => {
    const allowed = new Set(points.map((p) => p.id));
    const removed = Object.keys(dataRef.current).filter((id) => !allowed.has(id));
    if (removed.length && !cloud.loading) {
      // Temporary revalidation hides rows, but keep their weather in memory until the result.
      // Otherwise every 60-second permission check would unnecessarily refetch all cloud forecasts.
      for (const id of removed) { delete dataRef.current[id]; attempted.current.delete(id); }
      setById({ ...dataRef.current });
    }
    // Cloud rows arriving later need their own forecast even with a fresh standard-point cache.
    if (!busyRef.current && points.some((p) => !dataRef.current[p.id] && !attempted.current.has(p.id))) void refresh();
  }, [points, refreshing, refresh, cloud.loading]);

  const updatePoints = useCallback((pts: SurfPoint[]) => {
    // Management keeps only standard tuning. New posts always go through authenticated cloud registration.
    const next = pts.filter((p) => !p.cloud);
    setStandard(next); saveStandardPoints(next);
  }, []);
  const changeStatus = useCallback((id: string, s: PointStatus) => {
    setStatuses((prev) => { const next = { ...prev, [id]: s }; savePointStatuses(next); return next; });
  }, []);
  const changeStatuses = useCallback((ids: string[], s: PointStatus) => {
    setStatuses((prev) => { const next = { ...prev }; for (const id of ids) next[id] = s; savePointStatuses(next); return next; });
  }, []);
  const clearStatuses = useCallback(() => { setStatuses({}); savePointStatuses({}); }, []);

  const rankedAll = useMemo<Ranked[]>(() => points.map((p) => {
    const pd = byId[p.id];
    const tide = pd ? buildTideInfo(pd.series, pd.curIdx) : null;
    const saved = !pd && !p.cloud ? snap?.items.find((s) => s.id === p.id) : null;
    return { point: p, ev: pd ? evaluatePoint(p, currentForecast(pd), tide) : saved ? evFromSnapshot(saved) : null,
      dist: geo.loc ? haversineKm(geo.loc, p) : null };
  }).sort((a, b) => (b.ev?.score ?? -1) - (a.ev?.score ?? -1)), [points, byId, geo.loc, snap]);
  const ranked = useMemo(() => rankedAll.filter((r) => (statuses[r.point.id] ?? 'active') !== 'hidden'), [rankedAll, statuses]);
  const standardRanked = useMemo(() => rankedAll.filter((r) => !r.point.cloud), [rankedAll]);
  useEffect(() => {
    const real = rankedAll.filter((r) => r.ev && r.ev.reasons.length > 0 && !r.point.cloud);
    if (lastFetched && real.length) saveRankCache(real, lastFetched);
  }, [rankedAll, lastFetched]);
  const filters = usePointFilters(ranked, geo.loc != null);
  const detailPoint = view.name === 'detail' ? points.find((p) => p.id === view.id) : undefined;
  const open = (id: string) => setView({ name: 'detail', id });
  const navigate = (tab: Tab) => { setView({ name: tab }); window.scrollTo(0, 0); };
  // Unmount sensitive dialogs/forms at account boundaries, but not at periodic revalidation.
  const accountKey = cloud.user?.id ?? 'guest';
  let content: ReactNode;
  if (view.name === 'detail') {
    content = detailPoint ? <DetailScreen key={detailPoint.id} point={detailPoint} pd={byId[detailPoint.id]}
      dist={geo.loc ? haversineKm(geo.loc, detailPoint) : null} onBack={() => navigate('home')}
      onEdit={!detailPoint.cloud ? () => setView({ name: 'manage', edit: detailPoint.id })
        : detailPoint.cloud.createdBy === cloud.user?.id ? () => setView({ name: 'mypoints', edit: detailPoint.id }) : undefined}
      geoStatus={geo.status} onLocate={geo.request} userLoc={geo.loc} />
      : <main className="p-6 pb-28"><h1 className="font-bold text-xl">ポイントを表示できません</h1><p className="text-sm mt-3">再確認中、削除済み、または閲覧権限がありません。</p><button className="mt-4 underline" onClick={() => navigate('home')}>ホームに戻る</button></main>;
  } else if (view.name === 'map') {
    content = <MapScreen ranked={filters.filtered} location={geo.loc} geoStatus={geo.status} onLocate={geo.request} onOpen={open} />;
  } else if (view.name === 'register') {
    content = <RegisterScreen key={accountKey} points={points} onSave={cloud.createPoint} cloud={cloud} />;
  } else if (view.name === 'mypoints') {
    content = <MyPointsScreen key={accountKey} cloud={cloud} onOpen={open} initialEdit={view.edit} />;
  } else if (view.name === 'settings') {
    content = <AccountScreen key={accountKey} cloud={cloud} onManage={() => navigate('manage')} />;
  } else if (view.name === 'manage') {
    content = <><button className="m-4 text-sm underline" onClick={() => navigate('settings')}>設定・友人に戻る</button><ManageScreen
      points={standard} rankedAll={standardRanked} statuses={statuses} userMeta={EMPTY_META}
      onChangeStatus={changeStatus} onChangeStatuses={changeStatuses} onClearStatuses={clearStatuses}
      geoLoc={geo.loc} onSaveAll={updatePoints} initialEdit={view.edit} geoStatus={geo.status} onLocate={geo.request}
      onAdd={() => navigate('register')} /></>;
  } else {
    content = <HomeScreen ranked={ranked} filters={filters} status={status} stale={stale} lastFetched={lastFetched}
      refreshing={refreshing} onRefresh={() => { void refresh(true); void cloud.reload().catch(() => { /* cloud.error is displayed on Home */ }); }} onOpen={open}
      geoStatus={geo.status} onLocate={geo.request} cloud={cloud}
      debug={{ evalTargets: filters.filtered.length, fetched: Object.keys(byId).length, cached: cacheCount }} />;
  }
  // v2.0.3: 専用OAuthコールバック経路。/auth/callback ではPKCE交換だけを行い、
  // 完了後にホームへ遷移する（TabBar/フッターは表示しない）。
  if (typeof window !== 'undefined' && window.location.pathname === `${import.meta.env.BASE_URL}auth/callback`) {
    return <div className="mx-auto max-w-md min-h-screen bg-sand-50 shadow-md"><OAuthCallback onDone={() => navigate('home')} /></div>;
  }
  return <div className="mx-auto max-w-md min-h-screen bg-sand-50 shadow-md">
    {content}
    <footer className="px-4 pb-24 text-center text-xs text-neutral-500">Version v{APP_VERSION}</footer>
    <TabBar tab={view.name === 'detail' ? 'home' : view.name} onTab={navigate} />
  </div>;
}
