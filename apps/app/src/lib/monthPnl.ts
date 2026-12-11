import { supabase } from './supabase';

/** Thu, chi, lãi của cả cơ sở trong một khoảng (máy chủ tính: get_month_pnl, migration 0243) */
export interface PnlRange {
  revenue: number; cost: number; profit: number;
  material: number; labor: number; purchase: number; other: number;
  /** chi phí đầu tư vườn cây, không tính vào lãi lỗ */
  capital: number;
  labor_estimated: boolean;
  issues_missing_cost: number;
}
export interface MonthPnl { month: string; cur: PnlRange; prev: PnlRange; year: PnlRange }

const cacheKey = (orgId: string) => `agriconnect.monthPnl.${orgId}`;

export async function fetchMonthPnl(orgId: string): Promise<MonthPnl> {
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { data, error } = await supabase.rpc('get_month_pnl', { p_org: orgId });
  if (error) throw new Error(error.message);
  const p = data as MonthPnl;
  try { localStorage.setItem(cacheKey(orgId), JSON.stringify(p)); } catch { /* bỏ qua */ }
  return p;
}

/** Bản đã lưu lần trước, chỉ dùng nếu đúng tháng hiện tại (để xem được khi mất mạng) */
export function cachedMonthPnl(orgId: string): MonthPnl | null {
  try {
    const raw = localStorage.getItem(cacheKey(orgId));
    const p = raw ? (JSON.parse(raw) as MonthPnl) : null;
    const now = new Date();
    return p && p.month === `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}` ? p : null;
  } catch { return null; }
}
