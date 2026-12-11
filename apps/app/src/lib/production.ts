import type { CycleStatus } from '@agriconnect/shared';
import { db, type AreaKind, type AreaRow, type CycleRow, type LogRow, type NoteRow, type StageRow } from './db';
import { syncFinanceDown } from './finance';
import { beginSyncMeasure } from './perf';
import { refreshCatalogIfStale } from './templates';
import { syncHarvestsDown } from './harvest';
import { syncCountEventsDown } from './counts';
import { syncMeasuresDown } from './measures';
import { syncMilestonesDown } from './milestones';
import { syncIncidentsDown, syncWithdrawalsDown } from './incidents';
import { toLocalInput } from './hooks';
import { syncInventoryDown } from './inventory';
import { enqueue, flushOutbox, PHOTO_UPLOAD } from './outbox';
import type { LogPhoto } from './logPhotos';
import { insertAndCache, requireOnline, updateAndCache } from './serverWrite';
import { supabase } from './supabase';

const CYCLE_COLUMNS_BASE =
  'id, owner_org_id, area_id, crop_type_id, status, start_date, expected_end_date, note, version, created_at, name, template_id, template_name, template_version';
// cột kế hoạch (D93) chỉ có sau khi CSDL được cập nhật; chưa cập nhật thì tải bản không có để KHÔNG làm hỏng đồng bộ cả danh sách vụ
const CYCLE_COLUMNS_PLAN = `${CYCLE_COLUMNS_BASE}, target_yield_kg, budget_amount, planted_area_m2, plant_count, variety_name, seed_source, seed_lot, sowing_date, planting_date`;
// cột mã vụ/đơn vị đếm/cán bộ phụ trách (D98) cũng chỉ có sau migration 0080
const CYCLE_COLUMNS_D98 = `${CYCLE_COLUMNS_PLAN}, code, count_unit, supervisor_name, supervisor_phone`;
// mô hình quản lý theo vụ (migration 0102)
const CYCLE_COLUMNS_MODEL = `${CYCLE_COLUMNS_D98}, mgmt_model`;
const CYCLE_COLUMNS_OPTIONS = `${CYCLE_COLUMNS_MODEL}, mgmt_options`; // mục tùy chọn của mô hình (migration 0104)
const CYCLE_COLUMNS_PREP = `${CYCLE_COLUMNS_OPTIONS}, prep_mode, prep_area_id, follows_cycle_id`; // công đoạn chuẩn bị và vụ nối tiếp (migration 0137)
const CYCLE_COLUMNS_MID = `${CYCLE_COLUMNS_PREP}, tracked_from, origin, origin_note`; // vụ bắt đầu giữa chừng (migration 0178)
const CYCLE_COLUMNS_CAP = `${CYCLE_COLUMNS_MID}, intercrop, over_capacity`; // trồng xen, vượt chỗ trống (migration 0179)
const CYCLE_COLUMNS = `${CYCLE_COLUMNS_CAP}, cycle_mode, maturity_years, amort_years`; // vườn cây, đàn (migration 0182)
const AREA_COLUMNS_BASE = 'id, organization_id, name, description, location, area_size, area_unit, image, is_active';
const AREA_COLUMNS_D98 = `${AREA_COLUMNS_BASE}, code, kind, housing`;
const AREA_COLUMNS_ITEM = `${AREA_COLUMNS_D98}, kind_item`;
const AREA_COLUMNS_PARENT = `${AREA_COLUMNS_ITEM}, parent_id`; // nhà màng dưới phân khu (migration 0136)
const AREA_COLUMNS = `${AREA_COLUMNS_PARENT}, province, ward`; // địa chỉ tỉnh/xã (migration 0176)

/** Tải vụ theo từng bậc cột: đầy đủ -> bản trước D98 -> bản gốc, để CSDL chưa cập nhật không làm hỏng đồng bộ */
async function selectCycles(id?: string) {
  const q = async (cols: string) => {
    const b = supabase!.from('production_cycles').select(cols);
    return id ? b.eq('id', id) : b;
  };
  let r = await q(CYCLE_COLUMNS);
  if (r.error && missingPlanColumns(r.error)) r = await q(CYCLE_COLUMNS_CAP);
  if (r.error && missingPlanColumns(r.error)) r = await q(CYCLE_COLUMNS_MID);
  if (r.error && missingPlanColumns(r.error)) r = await q(CYCLE_COLUMNS_PREP);
  if (r.error && missingPlanColumns(r.error)) r = await q(CYCLE_COLUMNS_OPTIONS);
  if (r.error && missingPlanColumns(r.error)) r = await q(CYCLE_COLUMNS_MODEL);
  if (r.error && missingPlanColumns(r.error)) r = await q(CYCLE_COLUMNS_D98);
  if (r.error && missingPlanColumns(r.error)) r = await q(CYCLE_COLUMNS_PLAN);
  if (r.error && missingPlanColumns(r.error)) r = await q(CYCLE_COLUMNS_BASE);
  return r;
}
const missingPlanColumns = (e: { message?: string; code?: string } | null) => !!e && (e.code === '42703' || /target_yield_kg|budget_amount|planted_area|variety_name|column/i.test(e.message ?? ''));
const STAGE_COLUMNS =
  'id, cycle_id, name, seq, work_type_id, duration_days, planned_start, planned_end, actual_start, actual_end, status, note';
/** Việc của vụ kèm công đoạn và mức độ quan trọng (migration 0109); CSDL chưa cập nhật thì dùng bộ cột cũ */
type PagedResult = { data: unknown[] | null; error: { message?: string; code?: string } | null };
/** Máy chủ chỉ trả tối đa 1000 dòng mỗi yêu cầu: tải từng trang cho tới khi hết để không bỏ sót giai đoạn khi có nhiều vụ */
async function pageStages(cols: string, cycleId?: string | string[]): Promise<PagedResult> {
  if (Array.isArray(cycleId)) {
    // nhiều vụ: tải theo nhóm 40 vụ để địa chỉ yêu cầu không quá dài
    const all: unknown[] = [];
    for (let i = 0; i < cycleId.length; i += 40) {
      const r = await pageStages(cols, cycleId.slice(i, i + 40).join(','));
      if (r.error) return r;
      all.push(...(r.data ?? []));
    }
    return { data: all, error: null };
  }
  const out: unknown[] = [];
  for (let from = 0; ; from += 1000) {
    let b = supabase!.from('production_stages').select(cols).order('id').range(from, from + 999);
    if (cycleId) b = cycleId.includes(',') ? b.in('cycle_id', cycleId.split(',')) : b.eq('cycle_id', cycleId);
    const r = await b;
    if (r.error) return { data: null, error: r.error };   // ví dụ thiếu cột: để bậc dự phòng bên dưới thử tiếp
    const rows = (r.data ?? []) as unknown[];
    out.push(...rows);
    if (rows.length < 1000) return { data: out, error: null };
  }
}
async function selectStages(cycleId?: string | string[]) {
  const q = (cols: string) => pageStages(cols, cycleId);
  const rp = await q(STAGE_COLUMNS + ', phase_code, phase_name, importance, repeat_every_days, guide, materials, log_waived_reason, source, period_id'); // kỳ của vườn cây / đàn (migration 0182)
  if (!rp.error) return rp;
  const rs = await q(STAGE_COLUMNS + ', phase_code, phase_name, importance, repeat_every_days, guide, materials, log_waived_reason, source'); // việc làm trước khi dùng app (migration 0178)
  if (!rs.error) return rs;
  const rw = await q(STAGE_COLUMNS + ', phase_code, phase_name, importance, repeat_every_days, guide, materials, log_waived_reason');
  if (!rw.error) return rw;
  const r0 = await q(STAGE_COLUMNS + ', phase_code, phase_name, importance, repeat_every_days, guide, materials'); // chưa db push 0126
  if (!r0.error) return r0;
  const r = await q(STAGE_COLUMNS + ', phase_code, phase_name, importance, repeat_every_days'); // chưa db push 0115
  if (!r.error) return r;
  const r2 = await q(STAGE_COLUMNS + ', phase_code, phase_name, importance'); // chưa db push 0114
  return r2.error ? q(STAGE_COLUMNS) : r2;
}

const NOTE_COLUMNS = 'id, cycle_id, organization_id, note_date, content, done, created_by, author_name, created_at';

const LOG_COLUMNS =
  'id, organization_id, cycle_id, area_id, work_type_id, stage_id, performed_at, data, note, voided_at, void_reason, version, created_by, performed_by, author_name, author_roles, received_at';

async function selectAreas() {
  let r = await supabase!.from('production_areas').select(AREA_COLUMNS);
  if (r.error && missingPlanColumns(r.error)) r = await supabase!.from('production_areas').select(AREA_COLUMNS_PARENT) as typeof r; // chưa db push 0176
  if (r.error && missingPlanColumns(r.error)) r = await supabase!.from('production_areas').select(AREA_COLUMNS_ITEM) as typeof r; // chưa db push 0136
  if (r.error && missingPlanColumns(r.error)) r = await supabase!.from('production_areas').select(AREA_COLUMNS_D98) as typeof r; // chưa db push 0098
  return r.error && missingPlanColumns(r.error) ? supabase!.from('production_areas').select(AREA_COLUMNS_BASE) : r;
}

/** Tải dữ liệu về thiết bị để dùng offline. Không ghi đè bản ghi đang chờ gửi hoặc đang xung đột. */
/** Đồng bộ xuống từ máy chủ, có đo thời gian và dung lượng (xem lib/perf.ts) */
export async function syncDown(): Promise<void> {
  if (!supabase || !navigator.onLine) return;
  const done = beginSyncMeasure();
  try {
    await syncDownRaw();
    await done(true);
  } catch (e) {
    await done(false, e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e));
    throw e;
  }
}

async function syncDownRaw(): Promise<void> {
  if (!supabase || !navigator.onLine) return;
  await flushOutbox().catch((e) => console.warn('Chưa gửi hết phần chờ', e)); // gửi phần còn chờ trước để dữ liệu nhìn thấy khớp máy chủ

  const pendingIds = new Set(
    (await db.outbox.where('state').notEqual('synced').toArray()).map((i) => i.payload.id as string),
  );
  const fresh = <T extends { id: string }>(rows: T[] | null) => (rows ?? []).filter((r) => !pendingIds.has(r.id));

  const cyclesP = selectCycles();
  // giai đoạn: chỉ của vụ chưa kết thúc/hủy; vụ đã xong tải khi mở chi tiết (D139)
  const stagesP = cyclesP.then((r) => {
    const ids = r.error ? [] : ((r.data ?? []) as unknown as CycleRow[]).filter((c) => c.status !== 'ended' && c.status !== 'cancelled').map((c) => c.id);
    return ids.length ? selectStages(ids) : Promise.resolve({ data: [] as unknown[], error: null } as PagedResult);
  });
  const [areas, cycles, logs, stages, notes] = await Promise.all([
    selectAreas(),
    cyclesP,
    supabase.from('activity_logs').select(LOG_COLUMNS).order('performed_at', { ascending: false }).limit(200),
    stagesP,
    supabase.from('cycle_notes').select(NOTE_COLUMNS).order('note_date', { ascending: false }).limit(1000),
  ]);
  const cyclesRes: { data: unknown; error: { message?: string; code?: string } | null } = cycles;
  // mỗi bảng độc lập: bảng nào tải được thì vẫn ghi vào máy, lỗi của bảng khác chỉ báo ở cuối (không để một bảng lỗi làm mất cả danh sách vụ)
  const firstErr = [areas, cyclesRes, logs].find((r) => r.error)?.error ?? null;
  // Các phần còn lại độc lập nhau nên tải song song (trước đây tải tuần tự, chậm hơn nhiều khi mạng yếu).
  // Vật tư/kho, thu hoạch, chi phí/doanh thu: lỗi ở đây không làm hỏng đồng bộ sản xuất.
  const extras = Promise.all([
    refreshCatalogIfStale(), // sản phẩm, loại việc và bản chỉnh của cơ sở (tải lại tối đa 12 giờ một lần)
    syncInventoryDown().catch((e) => console.warn('Không tải được vật tư/kho', e)),
    syncHarvestsDown().catch((e) => console.warn('Không tải được thu hoạch', e)),
    syncFinanceDown().catch((e) => console.warn('Không tải được chi phí/doanh thu', e)),
    syncIncidentsDown().catch((e) => console.warn('Không tải được sự cố', e)),
    syncCountEventsDown().catch((e) => console.warn('Không tải được số lượng', e)),
    syncMeasuresDown().catch((e) => console.warn('Không tải được số đo', e)),
    syncMilestonesDown().catch((e) => console.warn('Không tải được mốc an toàn', e)),
    syncWithdrawalsDown().catch((e) => console.warn('Không tải được thời gian cách ly', e)),
  ]);

  extras.catch(() => undefined); // lỗi được báo ở lệnh await cuối, tránh cảnh báo sớm

  await db.transaction('rw', [db.areas, db.cycles, db.logs, db.stages, db.notes], async () => {
    // giai đoạn chưa có (CSDL chưa cập nhật) thì bỏ qua, không làm hỏng phần còn lại
    if (!stages.error && !cyclesRes.error) {
      // giai đoạn đã xóa ở nơi khác thì bỏ khỏi máy; vụ đã kết thúc giữ nguyên bản đã tải (nếu có)
      const endedIds = new Set(((cyclesRes.data ?? []) as unknown as CycleRow[]).filter((c) => c.status === 'ended' || c.status === 'cancelled').map((c) => c.id));
      await db.stages.filter((s) => !endedIds.has(s.cycle_id)).delete();
      await db.stages.bulkPut(((stages.data ?? []) as unknown as StageRow[]));
    }
    if (!notes.error) {
      await db.notes.clear();
      await db.notes.bulkPut((notes.data ?? []) as NoteRow[]);
    }
    if (!areas.error) await db.areas.bulkPut(fresh(areas.data as AreaRow[]));
    if (!cyclesRes.error) await db.cycles.bulkPut(fresh(cyclesRes.data as CycleRow[]));
    if (!logs.error) await db.logs.bulkPut(fresh(logs.data as LogRow[]));
  });
  await extras;
  if (firstErr) throw new Error(firstErr.message ?? 'Không tải được dữ liệu sản xuất');
}

/**
 * Tải thêm nhật ký cũ hơn từ máy chủ (bộ nhớ trên máy chỉ giữ 200 bản ghi gần nhất).
 * Trả về số bản ghi mới tải được.
 */
export async function loadOlderLogs(beforeIso: string, limit = 100): Promise<number> {
  if (!supabase || !navigator.onLine) throw new Error('Cần có mạng để xem nhật ký cũ hơn.');
  const { data, error } = await supabase
    .from('activity_logs').select(LOG_COLUMNS)
    .lt('performed_at', beforeIso).order('performed_at', { ascending: false }).limit(limit);
  if (error) throw error;
  const pendingIds = new Set(
    (await db.outbox.where('state').notEqual('synced').toArray()).map((i) => i.payload.id as string),
  );
  const rows = ((data ?? []) as LogRow[]).filter((r) => !pendingIds.has(r.id));
  await db.logs.bulkPut(rows);
  return rows.length;
}

export interface QuotaContext {
  kind: 'own' | 'cooperative';
  org_id: string;
  org_name: string;
  plan_name: string | null;
  max_cycles: number | null;
  used_cycles: number;
  is_current: boolean;
  /** Được chọn để tạo vụ (hộ thuộc HTX chưa có gói trả phí riêng chỉ chọn được HTX) */
  allowed: boolean;
  /** Mặc định theo gói của hộ (D148) */
  is_default: boolean;
}

export async function fetchQuotaContexts(householdId: string): Promise<QuotaContext[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.rpc('quota_contexts', { p_household: householdId });
  if (error) throw error;
  return (data ?? []) as QuotaContext[];
}

/** Thêm phân khu (cần mạng, quyết định D24) */
export interface FarmInput {
  name: string;
  location?: string | null;
  province?: string | null;
  ward?: string | null;
  area_size?: number | null;
  area_unit?: 'm2' | 'ha';
  description?: string | null;
  image?: string | null;
  /** Mã khu/chuồng, loại khu và kiểu chuồng (D98) */
  code?: string | null;
  kind?: Exclude<AreaKind, 'growing'>;
  /** Mã mục tự thêm trong cấu hình Nhóm loại sản phẩm (kind là nhóm gốc); null/bỏ trống = mục có sẵn */
  kind_item?: string | null;
  housing?: string | null;
  /** Nhà màng / chuồng / ao thuộc phân khu cha này (D125) */
  parent_id?: string | null;
}

export async function createArea(organizationId: string, f: FarmInput): Promise<string> {
  const id = crypto.randomUUID();
  const row: AreaRow = {
    id, organization_id: organizationId, name: f.name.trim(), description: f.description?.trim() || null,
    location: f.location?.trim() || null, province: f.province?.trim() || null, ward: f.ward?.trim() || null, area_size: f.area_size ?? null, area_unit: f.area_unit ?? 'm2', image: f.image || null,
    code: f.code?.trim() || null, kind: f.kind ?? 'crop', housing: f.housing ?? null,
    ...(f.kind_item ? { kind_item: f.kind_item } : {}),
    ...(f.parent_id ? { parent_id: f.parent_id } : {}),
  };
  await insertAndCache('production_areas', { ...row }, { ...row }, 'thêm phân khu');
  return id;
}

/** Chia phân khu đang có vụ thành nhà màng: tạo nhà màng đầu tiên và chuyển các vụ hiện có sang đó (cần mạng, quyền khai báo) */
export async function splitAreaIntoCells(parentId: string, name: string): Promise<void> {
  requireOnline('chia phân khu thành nhà màng');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.rpc('split_area_into_cells', { p_parent: parentId, p_name: name });
  if (error) throw new Error(error.message);
  await syncDown().catch(() => undefined);
}

/** Đổi tên hoặc dừng/dùng lại phân khu (cần mạng). Phân khu đã dừng giữ lịch sử, không dùng để tạo vụ mới. */
export async function updateArea(id: string, c: Partial<FarmInput> & { is_active?: boolean }): Promise<void> {
  requireOnline('sửa phân khu');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const patch: Record<string, unknown> = {};
  if (c.name !== undefined) patch.name = c.name.trim();
  if (c.description !== undefined) patch.description = c.description?.trim() || null;
  if (c.location !== undefined) patch.location = c.location?.trim() || null;
  if (c.province !== undefined) patch.province = c.province?.trim() || null;
  if (c.ward !== undefined) patch.ward = c.ward?.trim() || null;
  if (c.area_size !== undefined) patch.area_size = c.area_size;
  if (c.area_unit !== undefined) patch.area_unit = c.area_unit;
  if (c.image !== undefined) patch.image = c.image || null;
  if (c.code !== undefined) patch.code = c.code?.trim() || null;
  if (c.kind !== undefined) patch.kind = c.kind;
  if (c.kind_item !== undefined) patch.kind_item = c.kind_item;
  if (c.housing !== undefined) patch.housing = c.housing;
  if (c.is_active !== undefined) patch.is_active = c.is_active;
  const { error } = await supabase.from('production_areas').update(patch).eq('id', id);
  if (error) throw new Error(error.message);
  await db.areas.update(id, patch);
}

export interface NewCycle {
  ownerOrgId: string;
  areaId: string;
  /** Quy trình mẫu của cơ sở sở hữu vụ (bắt buộc, P2): giai đoạn và ngày kế hoạch lấy từ mẫu */
  templateId: string;
  status: Extract<CycleStatus, 'preparing' | 'active'>;
  startDate: string | null;
  name?: string;
  /** Kế hoạch (không bắt buộc, D93) */
  targetYield?: number | null;
  budget?: number | null;
  /** Giống, diện tích, số lượng: BẮT BUỘC khi tạo vụ mới (migration 0179); các ô còn lại của thông tin vụ không bắt buộc */
  info?: CropInfo | null;
  /** Trồng xen: dùng chung diện tích với vụ khác, không tính vào chỗ đã dùng của ô */
  intercrop?: boolean;
  /** Chủ cơ sở xác nhận tạo vụ dù vượt diện tích còn trống của ô */
  confirmOver?: boolean;
  /** Kiểu vụ (migration 0182). Vườn cây cần ngày trồng; đàn cần số đầu tồn theo nhóm (tổng bằng số lượng); tên kỳ đầu tiên (mặc định "Kỳ 1") */
  mode?: 'batch' | 'perennial' | 'herd';
  plantingDate?: string | null;
  groups?: { group: string; count: number }[];
  periodLabel?: string;
  maturityYears?: number | null;
  amortYears?: number | null;
}

/** Giống và diện tích của vụ; diện tích theo m² (D94) */
export interface CropInfo {
  areaM2: number | null; plants: number | null; variety: string; seedSource: string; seedLot: string; sowingDate: string | null; plantingDate: string | null;
  /** Mã vụ/lô, đơn vị đếm (trống = theo loại sản phẩm), cán bộ kỹ thuật/thú y phụ trách (D98) */
  code: string; countUnit: string; supervisorName: string; supervisorPhone: string;
}

/** Đặt cách chuẩn bị ("whole" | "part" | "separate" + nơi chuẩn bị riêng) và "nối tiếp sau vụ" cho một vụ (cần mạng, người quản lý vụ). Chọn "part"/"separate" chỉ khi vụ còn Chuẩn bị (D126). */
export async function setCyclePrep(cycleId: string, mode: 'whole' | 'part' | 'separate', areaId: string | null, followsId: string | null): Promise<void> {
  requireOnline('lưu cách chuẩn bị');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.rpc('set_cycle_prep', { p_cycle: cycleId, p_mode: mode, p_area: areaId, p_follows: followsId });
  if (error) throw new Error(error.message);
  await refreshCycle(cycleId).catch(() => undefined);
}

/** Đặt thông tin giống và diện tích của vụ (cần mạng, người quản lý vụ); trống = bỏ */
export async function setCycleInfo(cycleId: string, i: CropInfo): Promise<void> {
  requireOnline('lưu thông tin giống và diện tích');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.rpc('set_cycle_info', {
    p_cycle: cycleId, p_area_m2: i.areaM2, p_plants: i.plants, p_variety: i.variety, p_seed_source: i.seedSource, p_seed_lot: i.seedLot,
    p_sowing: i.sowingDate, p_planting: i.plantingDate,
  });
  if (error) throw new Error(error.message);
  // phần quản lý (D98): chỉ gọi khi có giá trị hoặc vụ đang có giá trị cần xóa, để CSDL chưa cập nhật vẫn lưu được phần cũ
  const cur = await db.cycles.get(cycleId);
  const hadExt = !!(cur?.code || cur?.count_unit || cur?.supervisor_name || cur?.supervisor_phone);
  if (hadExt || i.code.trim() || i.countUnit.trim() || i.supervisorName.trim() || i.supervisorPhone.trim()) {
    const ext = await supabase.rpc('set_cycle_ext', {
      p_cycle: cycleId, p_code: i.code, p_count_unit: i.countUnit, p_supervisor_name: i.supervisorName, p_supervisor_phone: i.supervisorPhone,
    });
    if (ext.error) throw new Error(ext.error.message);
  }
  await refreshCycle(cycleId);
}

/** Tạo vụ theo quy trình mẫu (cần mạng): máy chủ kiểm hạn mức, sao chép giai đoạn và tính ngày kế hoạch */
export async function createCycle(c: NewCycle): Promise<string> {
  requireOnline('tạo vụ');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const id = crypto.randomUUID();
  const { error } = await supabase.rpc('create_cycle_checked', {
    p_id: id, p_owner_org: c.ownerOrgId, p_area: c.areaId, p_template: c.templateId,
    p_start: c.startDate, p_status: c.status, p_name: c.name?.trim() || null,
    p_variety: c.info?.variety ?? '', p_area_m2: c.info?.areaM2 ?? null, p_count: c.info?.plants ?? null,
    p_intercrop: c.intercrop ?? false, p_confirm_over: c.confirmOver ?? false,
    ...modeParams(c),
  });
  if (error) throw new Error(error.message);
  if ((c.targetYield ?? null) !== null || (c.budget ?? null) !== null) await setCyclePlan(id, c.targetYield ?? null, c.budget ?? null).catch(() => undefined);
  if (c.info && (c.info.areaM2 !== null || c.info.plants !== null || c.info.variety.trim() || c.info.seedSource.trim() || c.info.seedLot.trim() || c.info.sowingDate || c.info.plantingDate || c.info.code.trim() || c.info.countUnit.trim() || c.info.supervisorName.trim() || c.info.supervisorPhone.trim())) {
    await setCycleInfo(id, c.info).catch(() => undefined); // vụ đã tạo; nếu mã bị trùng thì sửa lại ở "Sửa vụ" (máy chủ báo lỗi rõ ở đó)
  }
  await refreshCycle(id);
  return id;
}

/** Tham số kiểu vụ gửi máy chủ; vụ theo mùa không gửi gì để chạy được cả khi CSDL chưa có migration 0182 */
const modeParams = (c: NewCycle): Record<string, unknown> => (!c.mode || c.mode === 'batch' ? {} : {
  p_mode: c.mode, p_planting: c.plantingDate ?? null, p_groups: c.groups && c.groups.length > 0 ? c.groups : null,
  p_period_label: c.periodLabel?.trim() || null, p_maturity: c.maturityYears ?? null, p_amort: c.amortYears ?? null,
});

/** Điểm bắt đầu giữa chừng (migration 0178): việc của quy trình mẫu đang làm, các việc đã làm trước đó, ngày việc hiện tại bắt đầu */
export interface MidstartInput {
  currentTplStageId: string;
  doneTplStageIds: string[];
  currentStart: string | null;
  origin: 'resume' | 'transfer';
  note: string;
}

/** Tạo vụ đang sản xuất bắt đầu từ giữa quy trình: các việc trước ghi nhận "làm trước khi dùng app" (không đòi nhật ký) */
export async function createCycleMidstart(c: NewCycle, m: MidstartInput): Promise<string> {
  requireOnline('tạo vụ');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const id = crypto.randomUUID();
  const { error } = await supabase.rpc('create_cycle_checked', {
    p_id: id, p_owner_org: c.ownerOrgId, p_area: c.areaId, p_template: c.templateId, p_start: c.startDate, p_status: 'active', p_name: c.name?.trim() || null,
    p_variety: c.info?.variety ?? '', p_area_m2: c.info?.areaM2 ?? null, p_count: c.info?.plants ?? null,
    p_intercrop: c.intercrop ?? false, p_confirm_over: c.confirmOver ?? false,
    p_current_tpl: m.currentTplStageId, p_done_tpl: m.doneTplStageIds, p_current_start: m.currentStart, p_origin: m.origin, p_origin_note: m.note.trim() || null,
  });
  if (error) throw new Error(error.message);
  if ((c.targetYield ?? null) !== null || (c.budget ?? null) !== null) await setCyclePlan(id, c.targetYield ?? null, c.budget ?? null).catch(() => undefined);
  if (c.info && (c.info.areaM2 !== null || c.info.plants !== null || c.info.variety.trim() || c.info.seedSource.trim() || c.info.seedLot.trim() || c.info.sowingDate || c.info.plantingDate || c.info.code.trim() || c.info.countUnit.trim() || c.info.supervisorName.trim() || c.info.supervisorPhone.trim())) {
    await setCycleInfo(id, c.info).catch(() => undefined);
  }
  await refreshCycle(id);
  return id;
}

/** Đổi quy trình mẫu của vụ chưa bắt đầu (migration 0181): tạo lại việc và mốc theo ngày bắt đầu hiện tại */
export async function changeCycleTemplate(cycleId: string, templateId: string): Promise<void> {
  requireOnline('đổi quy trình của vụ');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.rpc('change_cycle_template', { p_cycle: cycleId, p_template: templateId });
  if (error) throw new Error(error.message);
  await refreshCycle(cycleId);
}

/** Vụ đang sản xuất mà thực tế đang ở giữa: chuyển tới một việc; các việc đã chọn (chưa có nhật ký) thành "làm trước khi dùng app" */
export async function jumpCycleToStage(cycleId: string, stageId: string, doneStageIds: string[], date: string | null, note: string): Promise<void> {
  requireOnline('chuyển việc của vụ');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.rpc('jump_cycle_to_stage', { p_cycle: cycleId, p_stage: stageId, p_done: doneStageIds, p_date: date, p_origin_note: note.trim() || null });
  if (error) throw new Error(error.message);
  await refreshCycle(cycleId);
}

/** Chỗ trống của ô trong khoảng thời gian (migration 0179): sức chứa, các vụ đang chiếm chỗ, diện tích trống nhỏ nhất */
export interface AreaFree {
  capacity_m2: number | null; peak_used_m2: number; free_m2: number | null; unknown_area_cycles: number;
  cycles: { id: string; name: string | null; area_m2: number | null; status: string; intercrop: boolean; start: string; end: string | null }[];
}
export async function fetchAreaFree(areaId: string, from: string | null, to: string | null): Promise<AreaFree> {
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { data, error } = await supabase.rpc('area_free_m2', { p_area: areaId, p_from: from, p_to: to, p_exclude: null });
  if (error) throw new Error(error.message);
  return data as AreaFree;
}

/** Đặt sản lượng dự kiến (kg) và ngân sách dự kiến (đồng) của vụ; null = bỏ (cần mạng, người quản lý vụ) */
export async function setCyclePlan(cycleId: string, targetYield: number | null, budget: number | null): Promise<void> {
  requireOnline('đặt kế hoạch vụ');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.rpc('set_cycle_plan', { p_cycle: cycleId, p_target_yield: targetYield, p_budget: budget });
  if (error) throw new Error(error.message);
  await refreshCycle(cycleId);
}

/** Tải lại một vụ cùng giai đoạn của nó từ máy chủ vào bộ nhớ trên máy */
export async function refreshCycle(id: string): Promise<void> {
  if (!supabase) return;
  const [cyRes, st, lg] = await Promise.all([
    selectCycles(id),
    selectStages(id),
    // nhật ký của vụ: đồng bộ nền chỉ giữ 200 bản mới nhất của cả cơ sở nên vụ cũ/vụ đang chạy lâu thiếu nhật ký; mở vụ thì tải đủ (D145)
    supabase.from('activity_logs').select(LOG_COLUMNS).eq('cycle_id', id).order('performed_at', { ascending: false }).limit(1000),
  ]);
  if (cyRes.error) throw new Error(cyRes.error.message);
  const cyRow = (cyRes.data as unknown as CycleRow[] | null)?.[0];
  if (cyRow) await db.cycles.put(cyRow);
  if (!st.error) {
    await db.stages.where('cycle_id').equals(id).delete();
    await db.stages.bulkPut(((st.data ?? []) as unknown as StageRow[]));
  }
  if (!lg.error && lg.data) {
    const pending = new Set((await db.outbox.where('state').notEqual('synced').toArray()).map((i) => i.payload.id as string));
    await db.logs.bulkPut((lg.data as unknown as LogRow[]).filter((r) => !pending.has(r.id)));
  }
}

/** Sửa thông tin vụ (cần mạng): tên, ngày bắt đầu, ghi chú. Kèm phiên bản đã thấy, người khác sửa trước thì báo và tải lại. */
export async function editCycle(cycleId: string, c: { name?: string; start_date?: string | null; note?: string }): Promise<void> {
  const cur = await db.cycles.get(cycleId);
  if (!cur) return;
  await updateAndCache('production_cycles', cycleId, cur.version, { ...c }, 'sửa vụ');
  if (c.start_date !== undefined) await refreshCycle(cycleId).catch(() => undefined); // đổi ngày bắt đầu thì lịch các giai đoạn dời theo (máy chủ)
}

/** Xóa vụ (cần mạng). Chỉ xóa được vụ chưa có dữ liệu; máy chủ từ chối nếu đã có nhật ký, thu hoạch, chi phí… */
export async function deleteCycle(cycleId: string): Promise<void> {
  requireOnline('xóa vụ');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.rpc('delete_cycle', { p_id: cycleId });
  if (error) throw new Error(error.message);
  await db.transaction('rw', [db.cycles, db.stages, db.notes], async () => {
    await db.stages.where('cycle_id').equals(cycleId).delete();
    await db.notes.where('cycle_id').equals(cycleId).delete();
    await db.cycles.delete(cycleId);
  });
}

/** Vụ chưa bắt đầu làm sai ô sản xuất: đổi sang ô sản xuất khác cùng cơ sở, giữ nhật ký chuẩn bị đã ghi (D155; cần mạng) */
export async function changeCycleArea(cycleId: string, areaId: string): Promise<void> {
  requireOnline('đổi ô sản xuất của vụ');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.rpc('change_cycle_area', { p_cycle: cycleId, p_area: areaId });
  if (error) throw new Error(error.message);
  await refreshCycle(cycleId);
}

/**
 * Xóa vụ chưa bắt đầu làm sai (D155; cần mạng): hủy nhật ký chuẩn bị (kho tự hoàn lại), rồi xóa hẳn vụ hoặc chuyển "Đã hủy" nếu còn dấu vết phải giữ.
 * Trả 'deleted' hoặc 'cancelled'.
 */
export async function discardUnstartedCycle(cycleId: string, reason: string): Promise<'deleted' | 'cancelled'> {
  requireOnline('xóa vụ');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { data, error } = await supabase.rpc('discard_unstarted_cycle', { p_cycle: cycleId, p_reason: reason.trim() });
  if (error) throw new Error(error.message);
  if (data === 'deleted') {
    await db.transaction('rw', [db.cycles, db.stages, db.notes, db.logs], async () => {
      await db.stages.where('cycle_id').equals(cycleId).delete();
      await db.notes.where('cycle_id').equals(cycleId).delete();
      await db.logs.where('cycle_id').equals(cycleId).delete();
      await db.cycles.delete(cycleId);
    });
  } else {
    await refreshCycle(cycleId);
  }
  return data as 'deleted' | 'cancelled';
}

export interface StageEdit {
  name?: string;
  work_type_id?: string | null;
  planned_start?: string;
  planned_end?: string;
  note?: string;
  /** Công đoạn của việc (chuỗi rỗng = bỏ khỏi công đoạn); phase_code đi kèm phase_name */
  phase_name?: string;
  phase_code?: string;
}

async function stageRpc(fn: string, args: Record<string, unknown>, cycleId: string, action: string): Promise<void> {
  requireOnline(action);
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  await refreshCycle(cycleId); // ngày dự kiến xong của vụ cũng có thể đổi
}

/** Sửa thông tin một giai đoạn của vụ (tên, việc, ngày kế hoạch, ghi chú) */
export const updateCycleStage = (cycleId: string, stageId: string, c: StageEdit) =>
  stageRpc('update_cycle_stage', { p_stage: stageId, p_changes: c }, cycleId, 'sửa giai đoạn');

/** Đổi số thứ tự (mã) và tên một công đoạn của vụ: áp cho mọi việc trong công đoạn */
export const updateCyclePhase = (cycleId: string, oldName: string, code: string, name: string) =>
  stageRpc('update_cycle_phase', { p_cycle: cycleId, p_old_name: oldName, p_new_code: code, p_new_name: name }, cycleId, 'sửa công đoạn');

/** Xóa công đoạn khỏi vụ: giữ các việc (chỉ bỏ khỏi công đoạn) hoặc xóa luôn các việc */
export const deleteCyclePhase = (cycleId: string, name: string, withItems: boolean) =>
  stageRpc('delete_cycle_phase', { p_cycle: cycleId, p_name: name, p_with_items: withItems }, cycleId, 'xóa công đoạn');

/** Thêm giai đoạn vào cuối quy trình của vụ */
export const addCycleStage = (cycleId: string, s: { workTypeId: string | null; name: string; start: string; end: string; note?: string }) =>
  stageRpc('add_cycle_stage', { p_cycle: cycleId, p_work_type: s.workTypeId, p_name: s.name, p_start: s.start, p_end: s.end, p_note: s.note ?? null }, cycleId, 'thêm giai đoạn');

export const deleteCycleStage = (cycleId: string, stageId: string) =>
  stageRpc('delete_cycle_stage', { p_stage: stageId }, cycleId, 'xóa giai đoạn');

/** Thêm ghi chú cho một ngày của vụ (cần mạng) */
export async function addNote(cycle: CycleRow, userId: string, noteDate: string, content: string): Promise<void> {
  const row = { id: crypto.randomUUID(), cycle_id: cycle.id, note_date: noteDate, content: content.trim(), created_by: userId };
  requireOnline('thêm ghi chú');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.from('cycle_notes').insert(row);
  if (error) throw new Error(error.message);
  await db.notes.put({ ...row, organization_id: cycle.owner_org_id, done: false });
}

/** Đánh dấu đã xong / chưa xong một ghi chú */
export async function setNoteDone(id: string, done: boolean): Promise<void> {
  requireOnline('đổi ghi chú');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.from('cycle_notes').update({ done }).eq('id', id);
  if (error) throw new Error(error.message);
  await db.notes.update(id, { done });
}

export async function deleteNote(id: string): Promise<void> {
  requireOnline('xóa ghi chú');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { error } = await supabase.from('cycle_notes').delete().eq('id', id);
  if (error) throw new Error(error.message);
  await db.notes.delete(id);
}

/** Bắt đầu / hoàn thành / mở lại một giai đoạn của vụ (cần mạng, người quản lý vụ). Ngày thực tế mặc định là hôm nay. */
export async function advanceStage(stageId: string, action: 'start' | 'complete' | 'reopen', date?: string, waiverReason?: string): Promise<void> {
  requireOnline('đổi giai đoạn');
  if (!supabase) throw new Error('Supabase chưa được cấu hình');
  const { data, error } = await supabase.rpc('advance_stage', { p_stage: stageId, p_action: action, p_date: date ?? null, ...(waiverReason ? { p_reason: waiverReason } : {}) });
  if (error) throw new Error(error.message);
  const row = data as unknown as StageRow | null;
  if (row) await db.stages.put({ ...(await db.stages.get(stageId)), ...row });
  // bắt đầu/hoàn thành lệch kế hoạch thì các giai đoạn sau (và ngày dự kiến xong của vụ) dời theo
  const cyc = row?.cycle_id ?? (await db.stages.get(stageId))?.cycle_id;
  if (cyc) await refreshCycle(cyc).catch(() => undefined);
}

/** Đổi trạng thái vụ (cần mạng): kèm phiên bản đã thấy, người khác đổi trước thì báo và tải lại. */
export async function setCycleStatus(cycleId: string, status: CycleStatus): Promise<void> {
  const cur = await db.cycles.get(cycleId);
  if (!cur) return;
  await updateAndCache('production_cycles', cycleId, cur.version, { status }, 'đổi trạng thái vụ');
  // bắt đầu chạy vụ: máy chủ đặt ngày bắt đầu = hôm nay và dời lịch các giai đoạn theo; tải lại để thấy ngay
  if (status === 'active') await refreshCycle(cycleId).catch(() => undefined);
}

/** Vật tư đã dùng khi làm việc: mỗi dòng thành một giao dịch xuất kho gắn với nhật ký (FR-INV-003) */
export interface UsedMaterials {
  /** Cơ sở sở hữu kho và vật tư (cơ sở đang chọn) */
  organizationId: string;
  locationId: string;
  /** lotId: lô do người dùng chọn tay (trống = máy chủ tự gắn theo hạn gần nhất); reason: bắt buộc nếu lô đã hết hạn */
  items: { materialId: string; quantity: number; lotId?: string | null; reason?: string }[];
}

export interface NewLog {
  /** Vụ được ghi việc; null = ghi cho khu vực không gắn vụ (cần areaId và organizationId) */
  cycle: CycleRow | null;
  areaId?: string;
  organizationId?: string;
  workTypeId: string;
  performedAt: string; // ISO
  data: Record<string, unknown>;
  note: string;
  userId: string;
  used?: UsedMaterials;
  /** Giai đoạn của vụ mà việc này thuộc về (không bắt buộc) */
  stageId?: string | null;
}

/**
 * Ghi nhật ký. Nếu có vật tư đã dùng thì nhật ký và các giao dịch xuất kho được lưu trên thiết bị
 * trong MỘT giao dịch cục bộ (cùng có hoặc cùng không) và gửi theo đúng thứ tự: nhật ký trước, kho sau.
 */
export async function logActivity(l: NewLog): Promise<string> {
  return (await logActivities([l]))[0]!;
}

/**
 * Ghi CHUNG một việc cho nhiều vụ cùng ô (hoặc một vụ): mỗi vụ một nhật ký riêng (kèm vật tư đã chia của vụ đó), tất cả lưu trên thiết bị trong
 * MỘT giao dịch cục bộ (cùng có hoặc cùng không) rồi gửi lần lượt; dùng được khi mất mạng (D24).
 */
export async function logActivities(list: NewLog[], photos: LogPhoto[] = []): Promise<string[]> {
  const source = navigator.onLine ? 'online' : 'offline';
  const ids = list.map(() => crypto.randomUUID());
  await db.transaction('rw', db.logs, db.outbox, async () => {
    for (let k = 0; k < list.length; k++) {
      const l = list[k]!;
      const id = ids[k]!;
      const row = {
        id,
        organization_id: (l.cycle?.owner_org_id ?? l.organizationId)!, // có vụ thì máy chủ tự gán lại theo chủ vụ
        cycle_id: l.cycle?.id ?? null,
        area_id: l.cycle?.area_id ?? l.areaId ?? null,
        work_type_id: l.workTypeId,
        stage_id: l.stageId ?? null,
        performed_at: l.performedAt,
        data: l.data,
        note: l.note.trim() || null,
      };
      const day = toLocalInput(new Date(l.performedAt)).slice(0, 10);
      await db.logs.put({ ...row, version: 1, created_by: l.userId, received_at: new Date().toISOString() });
      await enqueue('activity_logs', { ...row, source, created_by: l.userId, performed_by: l.userId });
      for (const it of l.used?.items ?? []) {
        await enqueue('inventory_transactions', {
          id: crypto.randomUUID(),
          organization_id: l.used!.organizationId,
          location_id: l.used!.locationId,
          material_id: it.materialId,
          txn_type: 'issue',
          quantity_delta: -it.quantity,
          unit_cost: null, // giá vốn do máy chủ tính (bình quân gia quyền), người ghi việc không biết giá
          txn_date: day,
          cycle_id: l.cycle?.id ?? null,
          activity_log_id: id,
          reason: it.reason?.trim() || null,
          ...(it.lotId ? { lot_id: it.lotId } : {}),
          source,
        });
      }
    }
    // ảnh gửi sau cùng (mạng yếu thì nhật ký và kho vẫn đi trước); ghi chung nhiều vụ thì mỗi ảnh chỉ gửi một lần
    for (const p of photos) await enqueue(PHOTO_UPLOAD, { id: crypto.randomUUID(), activity_log_id: ids[0], ref: p.ref, full: p.full, thumb: p.thumb });
  });
  void flushOutbox();
  return ids;
}

/**
 * Chia số lượng vật tư dùng chung cho các vụ: theo diện tích (mặc định) hoặc chia đều. Làm tròn 3 chữ số thập phân, phần dư dồn vào vụ có phần lớn nhất
 * để tổng các phần đúng bằng số lượng nhập. Vụ nào chưa khai diện tích thì chia đều cả nhóm (trả `fallbackEqual = true` để báo người dùng).
 */
export function splitQuantity(total: number, areasM2: (number | null | undefined)[], mode: 'area' | 'equal'): { parts: number[]; fallbackEqual: boolean } {
  const n = areasM2.length;
  if (n === 0) return { parts: [], fallbackEqual: false };
  const useArea = mode === 'area' && areasM2.every((a) => (a ?? 0) > 0);
  const weights = useArea ? areasM2.map((a) => a as number) : areasM2.map(() => 1);
  const sum = weights.reduce((t, w) => t + w, 0);
  const unit = 1000;                                          // 3 chữ số thập phân
  const totalU = Math.round(total * unit);
  const raw = weights.map((w) => (totalU * w) / sum);
  const parts = raw.map((r) => Math.floor(r));
  let rest = totalU - parts.reduce((t, p) => t + p, 0);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const o of order) { if (rest <= 0) break; parts[o.i]!++; rest--; }
  return { parts: parts.map((p) => p / unit), fallbackEqual: mode === 'area' && !useArea };
}

export interface LogEdit {
  performedAt: string; // ISO
  data: Record<string, unknown>;
  note: string;
}

/** Sửa nhật ký (FR-LOG-005, cần mạng): kèm phiên bản để phát hiện xung đột. */
export async function editLog(logId: string, e: LogEdit): Promise<void> {
  const cur = await db.logs.get(logId);
  if (!cur) return;
  const note = e.note.trim() || null;
  await updateAndCache('activity_logs', logId, cur.version, { performed_at: e.performedAt, data: e.data, note }, 'sửa nhật ký');
}

/** Hủy nhật ký (không xóa, cần mạng): cần lý do; bản ghi đã hủy không khôi phục được. */
export async function voidLog(logId: string, reason: string): Promise<void> {
  const cur = await db.logs.get(logId);
  if (!cur) return;
  await updateAndCache('activity_logs', logId, cur.version, { voided_at: new Date().toISOString(), void_reason: reason.trim() }, 'hủy nhật ký');
}
