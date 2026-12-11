import { PieceworkSection } from '../components/PieceworkSection';
import { MODE_LABEL } from '../lib/herd';
import { useEffect, useMemo, useState } from 'react';
import { useKeptState } from '../lib/keptState';
import { useCatalog } from '../lib/catalog';
import { CYCLE_STATUS_LABEL_VI, type CycleStatus } from '@agriconnect/shared';
import { StockPanel } from './StockPanel';
import { LogsScreen } from './LogsScreen';
import { AttendanceSection } from '../components/AttendanceSection';
import { ExpenseSection } from '../components/ExpenseSection';
import { HarvestSection } from '../components/HarvestSection';
import { SalesSection } from '../components/SalesSection';
import { pickSection, SubTabs } from '../components/SubTabs';
import { HelpButton } from '../components/HelpButton';
import { friendlyError } from '../lib/errors';
import { todayLocal, useOnline } from '../lib/hooks';
import { cycleProgress, cycleTitle, sortByDue } from '../lib/cycles';
import { AreaFilter, areaFilterId, areaFilterOptions, areaFilterPending, topAreaIdOf } from '../components/AreaFilter';
import { cancelTransferRequest, listTransferRequests, requestCycleToOwn, TRANSFER_STATUS_LABEL, type TransferRequest } from '../lib/cycleTransfer';
import { cycleCode } from '../lib/qr';
import { CycleQr } from '../components/CycleQr';
import { setCycleJump, type CycleJump, type CycleJumpSection } from '../lib/cycleJump';
import { ProcurementSection } from '../components/ProcurementSection';
import { ContractsSection } from '../components/ContractsSection';
import { useFeature } from '../lib/features';
import { CycleProfitReport } from '../components/CycleProfitReport';
import { CycleStatsStrip } from '../components/CycleStatsStrip';
import { CycleInfoFields, cropInfoToForm, formToCropInfo, type CropInfoForm } from '../components/CycleInfoFields';
import { fmtArea, getAreaUnit } from '../lib/areaUnits';
import { cachedCycleStats, type CycleStats } from '../lib/cycleStats';
import { CycleStatsLoader } from '../components/CycleStatsLoader';
import { hasAnyStat } from '../lib/cycleStatsLogic';
import { PublishCycle } from '../components/PublishCycle';
import { fmtDate } from '../lib/dates';
import { useOrgs } from '../lib/orgs';
import { canManageProduction, isOwner } from '../lib/roles';
import { changeCycleArea, deleteCycle, discardUnstartedCycle, editCycle, fetchQuotaContexts, setCycleInfo, setCyclePlan, setCycleStatus, type CropInfo, type QuotaContext } from '../lib/production';
import type { CycleRow } from '../lib/db';
import { cycleCountUnit } from '../lib/countUnit';
import { CycleWord } from '../components/CycleWord';
import { infoLabels } from '../lib/terms';
import { productionSections, type ProductionSection, type TabId } from '../lib/tabs';
import { useTable } from '../lib/tables';
import { prepLoggable, predecessorOf } from '../lib/prep';
import { areaPath, cycleAreas } from '../lib/areas';

interface Props {
  section?: string;
  onSection: (s: ProductionSection) => void;
  onCreateCycle: () => void;
  onOpenCycle: (id: string, opts?: { calendar?: boolean; notice?: string }) => void;
  /** Nhân bản một bản ghi việc: mở Ghi việc điền sẵn nội dung, chỉ cần chọn lại ngày */
  onClone?: (logId: string) => void;
  onLogFor: (cycleId: string | null) => void;
  onLog: () => void;
  onHistory: () => void;
  onGo: (tab: TabId, section?: string) => void;
}

/** Tab Sản xuất: Mùa vụ (trạng thái các vụ, ghi việc), Thu hoạch, Kho. Phân khu và danh mục nằm ở tab Khai báo. */
export function ProductionTab({ section, onSection, onCreateCycle, onOpenCycle, onLogFor, onLog, onHistory, onGo, onClone }: Props) {
  const { active } = useOrgs();
  useFeature(active?.id, 'contract'); // làm mới bản lưu để mục Hợp đồng hiện/ẩn đúng
  const items = productionSections(active);
  const current = pickSection(items, section);
  // đang xem Chi phí/Thu hoạch/Doanh thu do bấm từ thẻ vụ: hiện nút quay lại danh sách vụ
  const [fromCycle, setFromCycle] = useState(false);

  return (
    <section>
      <div className="row"><h1 className="grow">Sản xuất</h1>{current === null && <HelpButton topic="tab-production" />}</div>
      <SubTabs items={items} value={current} onChange={(id) => { setFromCycle(false); if (id === 'log') onLog(); else onSection(id); }} onBack={() => { setFromCycle(false); onSection('' as ProductionSection); }} label="Sản xuất" />
      {fromCycle && (current === 'expense' || current === 'harvest' || current === 'sales') && (
        <button type="button" className="link" onClick={() => { setFromCycle(false); onSection('cycles'); }}>‹ Quay lại danh sách vụ</button>
      )}
      {current === 'harvest' ? (
        <HarvestSection />
      ) : current === 'sales' ? (
        <SalesSection />
      ) : current === 'stock' ? (
        <StockPanel />
      ) : current === 'expense' ? (
        <ExpenseSection />
      ) : current === 'contracts' ? (
        <ContractsSection />
      ) : current === 'procure' ? (
        <ProcurementSection as="coop" view="entry" onGo={onGo} />
      ) : current === 'attendance' ? (
        <AttendanceSection onOpenCycle={onOpenCycle} onLogFor={onLogFor} />
      ) : current === 'piecework' ? (
        <PieceworkSection />
      ) : current === 'logs' ? (
        <LogsScreen embedded onClose={() => onSection('' as ProductionSection)} onClone={onClone} />
      ) : current === 'cycles' ? (
        <CyclesPanel onCreateCycle={onCreateCycle} onOpenCycle={(id) => onOpenCycle(id)} onLog={onLog} onHistory={onHistory} onGo={onGo}
          canOpenStat={(s) => items.some((i) => i.id === s)}
          onOpenStat={(j) => { setCycleJump(j); setFromCycle(true); onSection(j.section); window.scrollTo(0, 0); }} />
      ) : null}
    </section>
  );
}

type CycleGroup = 'active' | 'preparing' | 'paused' | 'ended';
const GROUPS: { id: CycleGroup; label: string; statuses: CycleStatus[] }[] = [
  { id: 'active', label: 'Đang sản xuất', statuses: ['active'] },
  { id: 'preparing', label: 'Chuẩn bị', statuses: ['preparing'] },
  { id: 'paused', label: 'Tạm dừng', statuses: ['paused'] },
  { id: 'ended', label: 'Kết thúc', statuses: ['ended', 'cancelled'] },
];

/** Sửa nhanh thông tin vụ: tên, ngày bắt đầu, ghi chú */
function CycleEditForm({ cycle, busy, defaultUnit, kind, onSave, onClose }: {
  cycle: CycleRow; busy: boolean; defaultUnit: string; kind?: 'crop' | 'livestock' | 'aquatic' | 'other';
  onSave: (v: { name: string; start_date: string | null; note: string; targetYield: number | null; budget: number | null; info: CropInfo }) => Promise<void>; onClose: () => void;
}) {
  const [name, setName] = useState(cycle.name ?? '');
  const [start, setStart] = useState(cycle.start_date ?? '');
  const [note, setNote] = useState(cycle.note ?? '');
  const [target, setTarget] = useState(cycle.target_yield_kg != null ? String(cycle.target_yield_kg) : '');
  const [budget, setBudget] = useState(cycle.budget_amount != null ? String(cycle.budget_amount) : '');
  const [info, setInfo] = useState<CropInfoForm>(() => cropInfoToForm(cycle));
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <div className="inline-form">
      <label>Tên vụ<input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></label>
      <label>Ngày bắt đầu<input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
      <label>Ghi chú<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <CycleInfoFields value={info} onChange={setInfo} defaultUnit={defaultUnit} kind={kind} />
      <div className="pair">
        <label>Sản lượng dự kiến (kg)<input value={target} inputMode="numeric" onChange={(e) => setTarget(e.target.value)} placeholder="Không bắt buộc" /></label>
        <label>Ngân sách dự kiến (đồng)<input value={budget} inputMode="numeric" onChange={(e) => setBudget(e.target.value)} placeholder="Không bắt buộc" /></label>
      </div>
      {err && <p className="msg error" role="alert">{err}</p>}
      <div className="btnrow">
        <button className="primary" disabled={busy || saving} onClick={() => {
          setSaving(true);
          setErr(null);
          const num = (v: string) => (v.trim() ? Number(v.replace(/[.,\s]/g, '')) : null);
          const t = num(target), b = num(budget);
          if ((t !== null && Number.isNaN(t)) || (b !== null && Number.isNaN(b))) { setSaving(false); return setErr('Sản lượng và ngân sách dự kiến phải là số.'); }
          const ci = formToCropInfo(info);
          if ('error' in ci) { setSaving(false); return setErr(ci.error); }
          onSave({ name, start_date: start || null, note, targetYield: t, budget: b, info: ci.info }).catch((e) => setErr(friendlyError(e))).finally(() => setSaving(false));
        }}>Lưu thay đổi</button>
        <button type="button" className="secondary" onClick={onClose}>Hủy</button>
      </div>
    </div>
  );
}

function CyclesPanel({ onCreateCycle, onOpenCycle, onLog, onHistory, onGo, canOpenStat, onOpenStat }: Pick<Props, 'onCreateCycle' | 'onOpenCycle' | 'onLog' | 'onHistory' | 'onGo'> & {
  canOpenStat: (section: CycleJumpSection) => boolean; onOpenStat: (j: CycleJump) => void;
}) {
  const { active } = useOrgs();
  const online = useOnline();
  const [actionError, setActionError] = useState<string | null>(null);
  const areas = useTable('areas');
  const cycles = useTable('cycles');
  const allStages = useTable('stages');
  const today = todayLocal();
  const { cropTypes } = useCatalog();
  const [contexts, setContexts] = useState<QuotaContext[]>([]);
  // bộ lọc giữ lại khi vào Quản lý vụ rồi Quay lại (D225)
  const [group, setGroup] = useKeptState<CycleGroup | null>(`${active?.id}|prod.group`, null);
  const [vn, setVn] = useKeptState(`${active?.id}|prod.vn`, 50);
  const [areaFilter, setAreaFilter] = useKeptState(`${active?.id}|prod.area`, '');   // lọc theo phân khu (D154)
  const [transfers, setTransfers] = useState<TransferRequest[]>([]);   // yêu cầu chuyển vụ theo HTX sang vụ riêng của hộ (D156)
  const [moveId, setMoveId] = useState<string | null>(null);   // vụ chưa bắt đầu đang đổi ô sản xuất (D155)
  const [moveTo, setMoveTo] = useState('');
  const [showCancelled, setShowCancelled] = useKeptState(`${active?.id}|prod.cancelled`, false);   // hiện cả vụ đã hủy (xóa vụ làm sai)
  const [editId, setEditId] = useState<string | null>(null);
  const [qrId, setQrId] = useState<string | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);
  const [pubId, setPubId] = useState<string | null>(null);
  const [stats, setStats] = useState<CycleStats | null>(() => (active ? cachedCycleStats(active.id) : null));

  const canManage = canManageProduction(active?.roles);

  // Mức dùng hạn mức (cần mạng); offline thì bỏ qua
  useEffect(() => {
    if (!active || active.type !== 'household' || !navigator.onLine || !canManage) return;
    fetchQuotaContexts(active.id).then(setContexts).catch(() => setContexts([]));
  }, [active, canManage]);

  // số liệu tóm tắt của các vụ (máy chủ tính, theo quyền): chỉ tải cho các vụ đang hiện (xem CycleStatsLoader, D173); mất mạng thì dùng bản đã lưu
  useEffect(() => { if (active) setStats(cachedCycleStats(active.id)); }, [active?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!active || active.type !== 'household' || !navigator.onLine) { setTransfers([]); return; }
    let live = true;
    listTransferRequests('household', active.id).then((r) => { if (live) setTransfers(r); }).catch(() => undefined);
    return () => { live = false; };
  }, [active?.id, active?.type, online]); // eslint-disable-line react-hooks/exhaustive-deps

  const statById = useMemo(() => new Map((stats?.cycles ?? []).map((s) => [s.cycle_id, s])), [stats]);
  const areaById = useMemo(() => new Map(areas.map((a) => [a.id, a])), [areas]);
  const cropName = (id: string) => cropTypes.find((c) => c.id === id)?.name ?? '—';

  if (!active) return null;

  // Vụ của cơ sở đang chọn: do cơ sở sở hữu, hoặc diễn ra trên phân khu của cơ sở
  const myCyclesAll = cycles
    .filter((c) => c.owner_org_id === active.id || areaById.get(c.area_id)?.organization_id === active.id)
    .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  const orgAreas = areas.filter((a) => a.organization_id === active.id);
  const areaPending = areaFilterPending(areaFilterOptions(orgAreas, myCyclesAll.map((c) => c.area_id)).length, areaFilter);   // chưa chọn phân khu: chưa hiện danh sách vụ
  const areaSel = areaFilterId(areaFilter);
  const byArea = areaPending ? [] : areaSel ? myCyclesAll.filter((c) => topAreaIdOf(c.area_id, areaById) === areaSel) : myCyclesAll;
  const cancelledCount = byArea.filter((c) => c.status === 'cancelled').length;
  const myCycles = showCancelled ? byArea : byArea.filter((c) => c.status !== 'cancelled');   // vụ đã hủy ẩn mặc định
  const hasAreas = areas.some((a) => a.organization_id === active.id);
  const inGroup = (g: CycleGroup) => myCycles.filter((c) => GROUPS.find((x) => x.id === g)!.statuses.includes(c.status));
  // mặc định mở nhóm đầu tiên có vụ (Đang sản xuất trước)
  const curGroup: CycleGroup = group ?? GROUPS.find((g) => inGroup(g.id).length > 0)?.id ?? 'active';
  // trong mỗi nhóm: ngày đến từ gần tới xa (vụ trễ ngày hoặc sắp đến hạn lên trước)
  const shownAll = sortByDue(inGroup(curGroup), (id) => allStages.filter((s) => s.cycle_id === id));
  const shown = shownAll.slice(0, vn); // vẽ từng 50 vụ (D142)
  const ownerLabel = (ownerId: string) => {
    if (ownerId === active.id) return null;
    return contexts.find((c) => c.org_id === ownerId)?.org_name ?? 'Vụ ghi theo HTX';
  };

  async function change(id: string, status: CycleStatus, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setActionError(null);
    try {
      await setCycleStatus(id, status);
    } catch (err) {
      setActionError(friendlyError(err));
    }
  }

  async function askOwn(c: CycleRow) {
    const note = window.prompt('Xin quản lý riêng vụ này (HTX sẽ xem và duyệt; chuyển rồi không đổi ngược lại). Ghi chú cho HTX (không bắt buộc):');
    if (note === null) return;
    setActionError(null);
    try { await requestCycleToOwn(c.id, note.trim()); setTransfers(await listTransferRequests('household', active!.id)); }
    catch (err) { setActionError(friendlyError(err)); }
  }
  async function cancelOwn(reqId: string) {
    setActionError(null);
    try { await cancelTransferRequest(reqId); setTransfers(await listTransferRequests('household', active!.id)); } catch (err) { setActionError(friendlyError(err)); }
  }

  // Vụ chưa bắt đầu làm sai: ghi lý do rồi xóa (hủy nhật ký chuẩn bị, hoàn kho); còn dấu vết phải giữ thì chuyển Đã hủy
  async function discard(c: CycleRow) {
    const title = cycleTitle(c, cropName(c.crop_type_id));
    const reason = window.prompt(`Xóa vụ làm sai "${title}"? Nhật ký chuẩn bị đã ghi sẽ bị hủy (kèm lý do) và vật tư đã xuất được hoàn lại kho.\n\nLý do xóa (ví dụ: chọn nhầm ô sản xuất):`);
    if (!reason || reason.trim().length < 3) return;
    setActionError(null);
    try {
      const r = await discardUnstartedCycle(c.id, reason);
      if (r === 'cancelled') setActionError('Vụ đã được chuyển sang "Đã hủy" vì còn dấu vết nhật ký đã hủy cần giữ. Bật "Hiện cả vụ đã hủy" ở nhóm Kết thúc nếu muốn xem lại.');
    } catch (err) { setActionError(friendlyError(err)); }
  }

  async function remove(c: CycleRow) {
    if (!window.confirm(`Xóa vụ "${cycleTitle(c, cropName(c.crop_type_id))}" cùng các việc và ghi chú? Không khôi phục được. Vụ đã có nhật ký, thu hoạch, chi phí… thì không xóa được, hãy chọn Kết thúc vụ.`)) return;
    setActionError(null);
    try { await deleteCycle(c.id); } catch (err) { setActionError(friendlyError(err)); }
  }

  return (
    <>
      {!areaPending && myCycles.length === 0 && <p className="muted">Tạo vụ trước để bắt đầu ghi nhật ký.</p>}
      {myCycles.length > 0 && !myCycles.some((c) => c.status === 'active') && (
        <p className="muted">Chỉ vụ đang sản xuất mới ghi việc được. Hãy bấm "Bắt đầu sản xuất" hoặc "Tiếp tục" ở vụ bên dưới.</p>
      )}

      {!online && canManage && <p className="msg warn" role="status">Đang offline: tạo vụ và đổi trạng thái cần có mạng.</p>}
      {actionError && <p className="msg error" role="alert">{actionError}</p>}
      <div className="sect-row">
        <h2 className="sect"><CycleWord cap />{areaPending ? '' : ` (${myCycles.length})`}</h2>
        {canManage && hasAreas && <button className="chip add" onClick={onCreateCycle} disabled={!online}>+ Tạo vụ mới</button>}
      </div>
      {!areaPending && myCycles.length === 0 && <p className="muted">Chưa có vụ nào.</p>}
      {areaPending && <p className="muted">Chọn phân khu (hoặc Tất cả phân khu) để xem danh sách vụ.</p>}
      {!areaPending && (myCycles.length > 0 || (canManage && hasAreas)) && (
        <div className="chips" role="tablist" aria-label="Nhóm vụ theo trạng thái">
          {GROUPS.map((g) => (
            <button key={g.id} role="tab" aria-selected={curGroup === g.id} className={curGroup === g.id ? 'chip active' : 'chip'} onClick={() => { setGroup(g.id); setVn(50); setEditId(null); }}>
              {g.label} ({inGroup(g.id).length})
            </button>
          ))}
        </div>
      )}
      <AreaFilter areas={orgAreas} usedAreaIds={myCyclesAll.map((c) => c.area_id)} value={areaFilter} onChange={(v) => { setAreaFilter(v); setVn(50); }} />
      <CycleStatsLoader orgId={active.id} ids={shown.filter((c) => c.owner_org_id === active.id).map((c) => c.id)} refreshKey={`${shown.map((c) => `${c.id}:${c.version}:${c.status}`).join(',')}|${online}`} onData={setStats} />
      {myCycles.length > 0 && shown.length === 0 && <p className="muted">Không có vụ nào ở nhóm này.</p>}
      {curGroup === 'ended' && cancelledCount > 0 && (
        <label className="check"><input type="checkbox" checked={showCancelled} onChange={(e) => { setShowCancelled(e.target.checked); setVn(50); }} /> Hiện cả vụ đã hủy ({cancelledCount})</label>
      )}
      {shown.map((c) => {
        const owner = ownerLabel(c.owner_org_id);
        const prog = cycleProgress(allStages.filter((s) => s.cycle_id === c.id), today);
        return (
          <div className="card slim" key={c.id}>
            <div className="row">
              <strong>{cycleTitle(c, cropName(c.crop_type_id))} - <span className="mono-code">{cycleCode(c.id)}</span></strong>
              <span className="pill">{CYCLE_STATUS_LABEL_VI[c.status]}{prepLoggable(c) ? ' · chuẩn bị trước' : ''}</span>
              {c.cycle_mode && c.cycle_mode !== 'batch' && <span className="pill ok">{MODE_LABEL[c.cycle_mode]}</span>}
            </div>
            {(() => {
              const pre = c.status === 'preparing' ? predecessorOf(c, cycles) : null;
              if (!pre) return null;
              const label = cycleTitle(pre.pred, cropName(pre.pred.crop_type_id));
              return pre.ended
                ? <p className="msg ok" role="status">Vụ trước ({label}) đã kết thúc. Bấm "Bắt đầu sản xuất" để chuyển vụ này sang sản xuất.</p>
                : <p className="muted">Nối tiếp sau vụ {label} (đang {CYCLE_STATUS_LABEL_VI[pre.pred.status].toLowerCase()}).</p>;
            })()}
            <p className="muted">
              Khu: {areaPath(c.area_id, areas) || '—'}
              {c.start_date && ` · Bắt đầu ${new Date(c.start_date).toLocaleDateString('vi-VN')}`}
            </p>
            {c.name && <p className="muted">Sản phẩm: {cropName(c.crop_type_id)}</p>}
            {(c.planted_area_m2 || c.variety_name || c.plant_count) && (
              <p className="muted">{[c.planted_area_m2 ? `Diện tích ${fmtArea(c.planted_area_m2, getAreaUnit())}` : '', c.plant_count ? `${c.plant_count.toLocaleString('vi-VN')} cây` : '', c.variety_name ? `Giống: ${c.variety_name}` : ''].filter(Boolean).join(' · ')}</p>
            )}
            {owner && <p className="muted">Ghi theo: {owner}</p>}
            {prog.total > 0 && (
              <>
                <div className="progress" role="progressbar" aria-valuenow={prog.percent} aria-valuemin={0} aria-valuemax={100} aria-label="Tiến độ vụ"><i style={{ width: `${prog.percent}%` }} /></div>
                <p className="muted">
                  {prog.done}/{prog.total} việc
                  {prog.current ? ` · Hiện tại: ${prog.current.name} (${fmtDate(prog.current.planned_start)} – ${fmtDate(prog.current.planned_end)})` : ' · Đã hoàn tất'}
                  {c.status === 'active' && prog.delay > 0 && <span className="pill warn"> Trễ {prog.delay} ngày</span>}
                </p>
              </>
            )}
            {hasAnyStat(statById.get(c.id)) && <CycleStatsStrip s={statById.get(c.id)!} countUnit={cycleCountUnit(c, cropTypes)} areaLabel={infoLabels(cropTypes.find((t) => t.id === c.crop_type_id)?.kind).area}
              report={{
                fileName: `thong-ke-${cycleCode(c.id)}-${today}.csv`,
                info: [
                  ['Cơ sở', active.name],
                  ['Vụ', cycleTitle(c, cropName(c.crop_type_id))],
                  ['Mã vụ', cycleCode(c.id)],
                  ['Sản phẩm', cropName(c.crop_type_id)],
                  ['Khu', areaPath(c.area_id, areas) || '—'],
                  ['Trạng thái', CYCLE_STATUS_LABEL_VI[c.status]],
                  ['Ngày bắt đầu', c.start_date ? new Date(c.start_date).toLocaleDateString('vi-VN') : '—'],
                  ['Ngày xuất báo cáo', fmtDate(today)],
                ],
              }}
              canOpen={canOpenStat} onOpen={(section) => {
                const st = statById.get(c.id)!;
                onOpenStat({ section, cycleId: c.id, cost: st.cost_total === null ? undefined : { total: st.cost_total, material: st.cost_material, labor: st.cost_labor, other: st.cost_other } });
              }} />}
            <div className="actions">
              <button className="secondary" onClick={() => onOpenCycle(c.id)}>Quản lý vụ</button>
              {canManage && c.status === 'preparing' && <button className="secondary" disabled={!online} onClick={() => void change(c.id, 'active')}>Bắt đầu sản xuất</button>}
              {canManage && (c.status === 'active' || c.status === 'paused') && (
                <button className="secondary" disabled={!online} onClick={() => void change(c.id, 'ended', 'Kết thúc vụ này? Nhật ký và số liệu vẫn được giữ lại.')}>Kết thúc vụ</button>
              )}
              {canManage && <button className="secondary" disabled={!online} onClick={() => setEditId(editId === c.id ? null : c.id)}>Sửa vụ</button>}
              {canManage && c.status === 'preparing' && <button className="secondary" disabled={!online} onClick={() => { setMoveId(moveId === c.id ? null : c.id); setMoveTo(''); }}>Đổi ô sản xuất</button>}
              {canManage && <button className="secondary" disabled={!online} onClick={() => void (c.status === 'preparing' ? discard(c) : remove(c))}>Xóa vụ</button>}
              <button className="secondary soft-toggle" aria-expanded={qrId === c.id} onClick={() => setQrId(qrId === c.id ? null : c.id)}><span>Mã QR vụ</span><i aria-hidden="true" /></button>
              {isOwner(active.roles) && c.owner_org_id === active.id && !active.simple && (
                <button className="secondary soft-toggle" aria-expanded={pubId === c.id} onClick={() => setPubId(pubId === c.id ? null : c.id)}><span>🌐 Mở công khai website</span><i aria-hidden="true" /></button>
              )}
              {statById.get(c.id)?.profit != null && (
                <button className="secondary soft-toggle" aria-expanded={reportId === c.id} onClick={() => setReportId(reportId === c.id ? null : c.id)}><span>Báo cáo lãi lỗ</span><i aria-hidden="true" /></button>
              )}
            </div>
            {pubId === c.id && <PublishCycle cycleId={c.id} />}
            {reportId === c.id && statById.get(c.id) && (
              <CycleProfitReport s={statById.get(c.id)!} info={{
                cycleId: c.id, title: cycleTitle(c, cropName(c.crop_type_id)), orgName: active.name, cropName: cropName(c.crop_type_id),
                areaPath: areaPath(c.area_id, areas) || '', startDate: c.start_date ?? null, endDate: c.expected_end_date ?? null,
                statusLabel: CYCLE_STATUS_LABEL_VI[c.status],
              }} />
            )}
            {qrId === c.id && <CycleQr cycleId={c.id} label={cycleTitle(c, cropName(c.crop_type_id))} />}
            {editId === c.id && (
              <CycleEditForm cycle={c} busy={!online} defaultUnit={cycleCountUnit({ crop_type_id: c.crop_type_id, count_unit: null }, cropTypes)} kind={cropTypes.find((t) => t.id === c.crop_type_id)?.kind} onClose={() => setEditId(null)}
                onSave={async (v) => {
                  await editCycle(c.id, { name: v.name, start_date: v.start_date, note: v.note });
                  if (v.targetYield !== (c.target_yield_kg ?? null) || v.budget !== (c.budget_amount ?? null)) await setCyclePlan(c.id, v.targetYield, v.budget);
                  await setCycleInfo(c.id, v.info);
                  setEditId(null);
                }} />
            )}
            {active.type === 'household' && c.owner_org_id !== active.id && isOwner(active.roles) && (() => {
              const mine = transfers.filter((t) => t.cycle_id === c.id);
              const pend = mine.find((t) => t.status === 'pending');
              const last = mine[0];
              return (
                <>
                  {pend && <p className="msg warn" role="status">{TRANSFER_STATUS_LABEL.pending}. <button type="button" className="link" disabled={!online} onClick={() => void cancelOwn(pend.id)}>Hủy yêu cầu</button></p>}
                  {!pend && last?.status === 'rejected' && <p className="muted">HTX đã từ chối xin quản lý riêng{last.decision_reason ? `: ${last.decision_reason}` : '.'}</p>}
                  {!pend && <div className="actions"><button className="secondary" disabled={!online} onClick={() => void askOwn(c)}>Xin chuyển thành vụ riêng</button></div>}
                </>
              );
            })()}
            {moveId === c.id && (() => {
              const curOrg = areaById.get(c.area_id)?.organization_id;
              const options = cycleAreas(areas.filter((a) => a.organization_id === curOrg && a.is_active !== false)).filter((a) => a.id !== c.area_id);
              return (
                <div className="inline-form">
                  <strong>Đổi ô sản xuất của vụ chưa bắt đầu</strong>
                  <p className="muted">Hiện ở: {areaPath(c.area_id, areas) || '—'}. Nhật ký chuẩn bị đã ghi được giữ nguyên và chuyển theo vụ.</p>
                  <label>Ô sản xuất mới
                    <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
                      <option value="">— Chọn —</option>
                      {options.map((a) => <option key={a.id} value={a.id}>{areaPath(a.id, areas)}</option>)}
                    </select>
                  </label>
                  <div className="actions">
                    <button className="primary" disabled={!online || !moveTo} onClick={async () => {
                      setActionError(null);
                      try { await changeCycleArea(c.id, moveTo); setMoveId(null); } catch (err) { setActionError(friendlyError(err)); }
                    }}>Lưu</button>
                    <button type="button" className="secondary" onClick={() => setMoveId(null)}>Hủy</button>
                  </div>
                </div>
              );
            })()}
          </div>
        );
      })}
      {shownAll.length > vn && <div className="btnrow"><button type="button" className="secondary" onClick={() => setVn((x) => x + 50)}>Xem thêm ({shownAll.length - vn} vụ nữa)</button></div>}
      {canManage && !hasAreas && (
        <div className="card">
          <p>Chưa có phân khu nên chưa tạo được vụ.</p>
          <button className="secondary" onClick={() => onGo('declare', 'areas')}>Thêm phân khu ở tab Khai báo</button>
        </div>
      )}
    </>
  );
}
