import { useEffect, useState } from 'react';
import { requireOnline } from './serverWrite';
import { supabase } from './supabase';

/**
 * Giao việc (tính năng nâng cao 'assign', migration 0244). Giao cần có mạng; danh sách đã tải được lưu trên máy để xem khi mất mạng.
 * Chủ, quản lý nhận mọi việc đã giao; người khác chỉ nhận việc của mình và của tổ mình.
 */
export interface Assignment {
  stage_id: string;
  worker_id: string | null;
  team_id: string | null;
  /** tên người hoặc tổ được giao */
  assignee: string;
  mine: boolean;
}

const cacheKey = (orgId: string, uid: string) => `agriconnect.assignments.${orgId}.${uid}`;
const listeners = new Set<() => void>();

function cached(key: string): Assignment[] {
  try { return JSON.parse(localStorage.getItem(key) ?? '[]') as Assignment[]; } catch { return []; }
}

async function refresh(orgId: string, key: string): Promise<void> {
  if (!supabase || !navigator.onLine) return;
  const { data, error } = await supabase.rpc('list_task_assignments', { p_org: orgId });
  if (error) return; // chưa db push 0244 hoặc mạng lỗi: giữ bản đã lưu
  try { localStorage.setItem(key, JSON.stringify(data ?? [])); } catch { /* bỏ qua */ }
  listeners.forEach((l) => l());
}

/** Việc đã giao của cơ sở. `enabled` = cơ sở đã bật tính năng; tắt thì luôn rỗng. */
export function useAssignments(orgId: string | undefined, uid: string | undefined, enabled: boolean): Assignment[] {
  const [, bump] = useState(0);
  const key = orgId && uid ? cacheKey(orgId, uid) : null;
  useEffect(() => {
    if (!orgId || !key || !enabled) return;
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    void refresh(orgId, key);
    const again = () => void refresh(orgId, key);
    window.addEventListener('online', again);
    return () => { listeners.delete(l); window.removeEventListener('online', again); };
  }, [orgId, key, enabled]);
  return enabled && key ? cached(key) : [];
}

/** Giao các việc cho một người (`worker`) hoặc một tổ (`team`); cả hai trống = bỏ giao */
export async function assignTasks(orgId: string, uid: string, stageIds: string[], to: { worker?: string; team?: string }): Promise<void> {
  requireOnline('giao việc');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.rpc('assign_tasks', { p_org: orgId, p_stages: stageIds, p_worker: to.worker ?? null, p_team: to.team ?? null });
  if (error) throw new Error(error.message);
  await refresh(orgId, cacheKey(orgId, uid));
}
