import { requireOnline } from './serverWrite';
import { supabase } from './supabase';

/** Truy vết lô: phiếu bán lấy hàng từ lô thu hoạch nào (migration 0239). Tất cả cần mạng. */
export interface LotOption { harvest_id: string; lot_code: string | null; harvested_at: string; grade: string | null; net: number; used: number }
/** Các lô của một vụ, tổng đã thu và tổng đã ra (không tính lần bán đang sửa) */
export interface LotOptions { harvested: number; sold: number; lots: LotOption[] }
export interface SaleLot { id: string; sale_id: string; harvest_id: string; lot_code: string | null; quantity: number }

export interface TraceBuyer { sale_id: string; date: string; quantity: number; invoice_no: string | null; customer: string | null; phone: string | null }
export interface TraceLot {
  harvest_id: string; lot_code: string | null; harvested_at: string; grade: string | null; voided: boolean; net: number;
  cycle_id: string; cycle: string; owner: string;
  sales: TraceBuyer[];
  purchases: { date: string; quantity: number; invoice_no: string | null; coop: string }[];
  unlinked: TraceBuyer[];
}

function client() {
  if (!supabase) throw new Error('Chưa cấu hình máy chủ.');
  return supabase;
}

export async function fetchLotOptions(cycleId: string, saleId: string | null): Promise<LotOptions> {
  const { data, error } = await client().rpc('sale_lot_options', { p_cycle: cycleId, p_exclude: saleId });
  if (error) throw new Error(error.message);
  const d = data as LotOptions;
  return { harvested: Number(d.harvested), sold: Number(d.sold), lots: d.lots.map((l) => ({ ...l, net: Number(l.net), used: Number(l.used) })) };
}

/** Lô đã gắn của các lần bán */
export async function fetchSaleLots(saleIds: string[]): Promise<SaleLot[]> {
  if (saleIds.length === 0) return [];
  const { data, error } = await client().from('sale_lots').select('id, sale_id, harvest_id, lot_code, quantity').in('sale_id', saleIds).is('voided_at', null);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({ ...(r as SaleLot), quantity: Number((r as SaleLot).quantity) }));
}

export async function setSaleLots(saleId: string, lots: { harvest_id: string; quantity: number }[], prevIds: string[], overReason: string): Promise<void> {
  requireOnline('gắn lô cho khoản bán');
  const { error } = await client().rpc('set_sale_lots', { p_sale: saleId, p_lots: lots, p_prev: prevIds, p_over_reason: overReason.trim() || null });
  if (error) throw new Error(error.message);
}

export async function traceLot(orgId: string, query: string): Promise<TraceLot[]> {
  requireOnline('tra lô');
  const { data, error } = await client().rpc('trace_lot', { p_org: orgId, p_query: query.trim() });
  if (error) throw new Error(error.message);
  return (data ?? []) as TraceLot[];
}

const left = (l: LotOption) => Math.max(0, l.net - l.used);

/** Chia số kg bán vào các lô còn hàng, lô thu trước lấy trước */
export function autoSplit(lots: LotOption[], quantity: number): Record<string, string> {
  const out: Record<string, string> = {};
  let need = quantity;
  for (const l of lots) {
    const take = Math.round(Math.min(need, left(l)) * 1000) / 1000;
    if (take <= 0) continue;
    out[l.harvest_id] = String(take).replace('.', ',');
    need -= take;
    if (need <= 0.0005) break;
  }
  return out;
}
