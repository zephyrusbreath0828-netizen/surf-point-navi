import type { SurfPoint } from '../types.ts';
import { supabase } from './supabase.ts';

export type Visibility = 'private' | 'friends' | 'public';
export const VISIBILITY_LABEL: Record<Visibility, string> = { private: '自分のみ', friends: '友人のみ', public: '全体公開' };
export interface CloudPoint {
  id: string; created_by: string; name: string; prefecture: string; region: string;
  lat: number; lon: number; comment: string; visibility: Visibility; created_at: string; updated_at: string;
}
export interface Profile { id: string; display_name: string }
export interface Friendship { id: string; user_id: string; friend_id: string; status: 'pending' | 'accepted' | 'rejected'; created_at: string }
export interface PointInput { name: string; prefecture: string; region: string; lat: number; lon: number; comment: string; visibility: Visibility }
export type PointPatch = Pick<PointInput, 'name' | 'comment' | 'visibility'>;
const COLUMNS = 'id,created_by,name,prefecture,region,lat,lon,comment,visibility,created_at,updated_at';
export function db() {
  if (!supabase) throw new Error('Supabaseが未設定です。管理者が環境変数とSQLを設定してください。');
  return supabase;
}
export function errorText(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) return String(err.message);
  return '通信に失敗しました。接続を確認して再試行してください。';
}
function validate(p: PointPatch) {
  if (!p.name.trim() || p.name.trim().length > 30) throw new Error('ポイント名は1〜30文字で入力してください。');
  if (p.comment.length > 200) throw new Error('コメントは200文字までです。');
  if (!['private', 'friends', 'public'].includes(p.visibility)) throw new Error('公開範囲を選択してください。');
}
export async function listCloudPoints(): Promise<CloudPoint[]> {
  // Range pagination avoids the default 1000-row response cap; RLS remains authoritative.
  const rows: CloudPoint[] = [];
  for (let start = 0; ; start += 500) {
    const { data, error } = await db().from('user_surf_points').select(COLUMNS).order('id').range(start, start + 499);
    if (error) throw error;
    rows.push(...(data as CloudPoint[]));
    if (data.length < 500) break;
  }
  return rows;
}
export async function listFriendships(): Promise<Friendship[]> {
  const rows: Friendship[] = [];
  for (let start = 0; ; start += 500) {
    const { data, error } = await db().from('friendships').select('id,user_id,friend_id,status,created_at').order('id').range(start, start + 499);
    if (error) throw error;
    rows.push(...(data as Friendship[]));
    if (data.length < 500) break;
  }
  return rows;
}
export async function visibleProfiles(ids: string[]): Promise<Record<string, Profile>> {
  const out: Record<string, Profile> = {};
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 100) {
    const { data, error } = await db().rpc('visible_profiles', { profile_ids: unique.slice(i, i + 100) });
    if (error) throw error;
    for (const p of (data ?? []) as Profile[]) out[p.id] = p;
  }
  return out;
}
export async function insertPoint(input: PointInput, uid: string, id?: string): Promise<CloudPoint> {
  validate(input);
  if (!input.prefecture.trim() || input.prefecture.length > 32 || !input.region.trim() || input.region.length > 100) throw new Error('地方・都道府県を設定してください。');
  if (!Number.isFinite(input.lat) || Math.abs(input.lat) > 90 || !Number.isFinite(input.lon) || Math.abs(input.lon) > 180) throw new Error('位置情報が不正です。');
  const row = { ...(id ? { id } : {}), created_by: uid, name: input.name.trim(), prefecture: input.prefecture,
    region: input.region, lat: input.lat, lon: input.lon, comment: input.comment.trim(), visibility: input.visibility };
  const { data, error } = await db().from('user_surf_points').insert(row).select(COLUMNS).single();
  if (error) throw error;
  return data as CloudPoint;
}
export async function editPoint(id: string, uid: string, patch: PointPatch, expectedUpdatedAt: string): Promise<CloudPoint> {
  validate(patch);
  if (!expectedUpdatedAt) throw new Error('編集元の更新日時がありません。再取得して編集し直してください。');
  const { data, error } = await db().from('user_surf_points').update({ name: patch.name.trim(), comment: patch.comment.trim(), visibility: patch.visibility })
    .eq('id', id).eq('created_by', uid).eq('updated_at', expectedUpdatedAt).select(COLUMNS).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('別の画面で更新されたか、ポイントが削除されています。再取得して編集し直してください。公開範囲は上書きしていません。');
  return data as CloudPoint;
}
export async function destroyPoint(id: string, uid: string) {
  const { data, error } = await db().from('user_surf_points').delete().eq('id', id).eq('created_by', uid).select('id');
  if (error) throw error;
  if (!data.length) throw new Error('ポイントが存在しないか削除権限がありません。');
}
export function cloudToSurfPoint(p: CloudPoint, author?: Profile): SurfPoint {
  return { id: p.id, name: p.name, prefecture: p.prefecture, region: p.region, lat: p.lat, lon: p.lon,
    goodWind: [], badWind: [], goodSwell: [], waveMin: 0.5, waveMax: 3, tidePreference: 'all', tideComment: '', level: 'beginner', bottom: 'sand',
    cloud: { createdBy: p.created_by, visibility: p.visibility, comment: p.comment, creatorName: author?.display_name ?? 'ユーザー', createdAt: p.created_at } };
}
