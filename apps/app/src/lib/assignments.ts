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
  /** tên người hoặc tổ được giao; việc của tổ đã chia thì "Tên (Tổ)" */
  assignee: string;
  team_name?: string | null;
  mine: boolean;
  /** tôi là tổ trưởng của tổ được giao: chia việc cho người trong tổ được */
  leader?: boolean;
  members?: { id: string; name: string }[] | null;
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

/** Tổ trưởng chọn người trong tổ làm một việc của tổ; `worker` trống = trả về cả tổ */
export async function splitTeamTask(orgId: string, uid: string, stageId: string, worker: string | null): Promise<void> {
  requireOnline('chia việc');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.rpc('split_team_task', { p_stage: stageId, p_worker: worker });
  if (error) throw new Error(error.message);
  await refresh(orgId, cacheKey(orgId, uid));
}

export interface AssignmentStatus {
  stage_id: string; cycle_id: string; task: string;
  planned_start: string | null; planned_end: string | null; done: boolean;
  worker_id: string | null; team_id: string | null; worker_name: string | null; team_name: string | null;
  /** lần ghi việc gần nhất kể từ khi giao */
  logged_at: string | null; logged_by: string | null; logged_today: boolean;
}

/** Tình hình giao việc (chủ, quản lý; cần mạng) */
export async function fetchAssignmentStatus(orgId: string): Promise<AssignmentStatus[]> {
  requireOnline('xem tình hình giao việc');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { data, error } = await supabase.rpc('get_assignment_status', { p_org: orgId });
  if (error) throw new Error(error.message);
  return (data ?? []) as AssignmentStatus[];
}

/** Giao các việc cho một người (`worker`) hoặc một tổ (`team`); cả hai trống = bỏ giao */
export async function assignTasks(orgId: string, uid: string, stageIds: string[], to: { worker?: string; team?: string }): Promise<void> {
  requireOnline('giao việc');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.rpc('assign_tasks', { p_org: orgId, p_stages: stageIds, p_worker: to.worker ?? null, p_team: to.team ?? null });
  if (error) throw new Error(error.message);
  await refresh(orgId, cacheKey(orgId, uid));
}
