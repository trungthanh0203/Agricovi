import { LogPhotoStrip } from '../components/LogPhotos';
import { CycleSelect } from '../components/CycleSelect';
import { AreaFilterField, useAreaFilter } from '../components/AreaPick';
import { useMemo, useState } from 'react';
import { useKeptState } from '../lib/keptState';
import { fieldsForKind, productKindOfArea, useCatalog } from '../lib/catalog';
import { CYCLE_STATUS_LABEL_VI } from '@agriconnect/shared';
import { SyncBadge } from '../components/SyncBadge';
import { useAuth } from '../lib/auth';
import { db, type LogRow, type WorkTypeRow } from '../lib/db';
import { friendlyError } from '../lib/errors';
import { isPendingUpload, useOnline, useRecordSync } from '../lib/hooks';
import { useOrgs } from '../lib/orgs';
import { authorLabel, canManageProduction } from '../lib/roles';
import { loadOlderLogs, voidLog } from '../lib/production';
import { EditLogScreen } from './EditLogScreen';
import { summarizeFields } from '../lib/fieldsLogic';
import { fieldAlerts } from '../lib/fieldAlerts';
import { useTable } from '../lib/tables';
import { CycleWord } from '../components/CycleWord';
import { areaPath, areaName } from '../lib/areas';
import { cycleTitle } from '../lib/cycles';

const PAGE = 30;
const OWN_EDIT_WINDOW_MS = 24 * 60 * 60 * 1000; // khớp chính sách logs_update_own ở máy chủ

function summarize(wt: WorkTypeRow | undefined, data: Record<string, unknown>, orgId: string | undefined, kind: string | undefined): string {
  return wt ? summarizeFields(fieldsForKind(wt, orgId, kind), data) : ''; // nhãn trường theo loại của vụ (điểm 2)
}

/** Lịch sử nhật ký có lọc theo vụ / loại việc / ngày; sửa và hủy theo quyền (FR-LOG-004/005). */
export function LogsScreen({ onClose, embedded, onClone }: { onClose: () => void; embedded?: boolean; onClone?: (logId: string) => void }) {
  const { session } = useAuth();
  const { active } = useOrgs();
  const sync = useRecordSync();
  const online = useOnline();
  const logs = useTable('logs');
  const cycles = useTable('cycles');
  const areas = useTable('areas');
  const { workTypes, cropTypes } = useCatalog();
  const typeRows = useTable('workTypes');
  const kindOfLog = (l: LogRow) => (l.cycle_id ? cropTypes.find((c) => c.id === cycles.find((x) => x.id === l.cycle_id)?.crop_type_id)?.kind : productKindOfArea(areas.find((a) => a.id === l.area_id)?.kind));

  // bộ lọc giữ lại khi bấm sao chép việc / mở màn khác rồi Quay lại (D225)
  const [cycleId, setCycleId] = useKeptState(`${active?.id}|logs.cycle`, '');
  const [typeId, setTypeId] = useKeptState(`${active?.id}|logs.type`, '');
  const [person, setPerson] = useKeptState(`${active?.id}|logs.person`, '');
  const [from, setFrom] = useKeptState(`${active?.id}|logs.from`, '');
  const [to, setTo] = useKeptState(`${active?.id}|logs.to`, '');
  const [showVoided, setShowVoided] = useKeptState(`${active?.id}|logs.voided`, false);
  const [limit, setLimit] = useKeptState(`${active?.id}|logs.limit`, PAGE);
  const [editing, setEditing] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [loadingOld, setLoadingOld] = useState(false);

  const uid = session?.user.id;
  const manager = canManageProduction(active?.roles);

  const myCycles = useMemo(
    () => cycles.filter((c) => c.owner_org_id === active?.id || areas.find((a) => a.id === c.area_id)?.organization_id === active?.id),
    [cycles, areas, active],
  );
  const af = useAreaFilter(myCycles, `${active?.id}|logs`);
  const myCycleIds = useMemo(() => new Set(myCycles.map((c) => c.id)), [myCycles]);
  const myAreaIds = useMemo(() => new Set(areas.filter((a) => a.organization_id === active?.id).map((a) => a.id)), [areas, active]);

  const cycleLabel = (id: string | null, areaId?: string | null) => {
    const c = cycles.find((x) => x.id === id);
    if (!c) return areaPath(areaId, areas) ? `Khu vực · ${areaPath(areaId, areas)}` : '';
    return `${cycleTitle(c, cropTypes.find((t) => t.id === c.crop_type_id)?.name ?? '')} · ${areaName(c.area_id, areas)}`;
  };

  const personKey = (l: LogRow) => l.performed_by ?? l.created_by ?? l.author_name ?? '';
  // người làm có trong nhật ký đã tải về, để lọc "ai làm gì"
  const people = useMemo(() => {
    const m = new Map<string, string>();
    for (const l of logs) {
      if (!(l.cycle_id ? myCycleIds.has(l.cycle_id) : !!l.area_id && myAreaIds.has(l.area_id))) continue;
      const key = personKey(l);
      if (!key) continue;
      if (l.author_name) m.set(key, l.author_name);
      else if (key === uid && !m.has(key)) m.set(key, 'Bạn');
    }
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], 'vi'));
  }, [logs, myCycleIds, myAreaIds, uid]);

  const filtered = useMemo(() => {
    const fromT = from ? new Date(`${from}T00:00:00`).getTime() : null;
    const toT = to ? new Date(`${to}T23:59:59`).getTime() : null;
    return logs
      .filter((l) => (l.cycle_id ? myCycleIds.has(l.cycle_id) : !!l.area_id && myAreaIds.has(l.area_id))) // gồm cả việc ghi cho khu vực không gắn vụ
      .filter((l) => !af.pending && (l.cycle_id ? af.hasCycle(l.cycle_id) : af.hasArea(l.area_id)))   // chọn phân khu trước (D217)
      .filter((l) => !cycleId || l.cycle_id === cycleId)
      .filter((l) => !typeId || l.work_type_id === typeId)
      .filter((l) => !person || personKey(l) === person)
      .filter((l) => (showVoided ? true : !l.voided_at))
      .filter((l) => {
        const t = new Date(l.performed_at).getTime();
        return (fromT === null || t >= fromT) && (toT === null || t <= toT);
      })
      .sort((a, b) => b.performed_at.localeCompare(a.performed_at));
  }, [logs, myCycleIds, myAreaIds, cycleId, typeId, person, from, to, showVoided, af.pending, af.sel, af.gate]);

  const visible = filtered.slice(0, limit);

  /** Người làm (vai trò); việc mình vừa ghi offline chưa có bản chụp từ máy chủ thì hiện "Bạn" */
  const whoLabel = (l: LogRow) => authorLabel(l.author_name, l.author_roles) || (uid && l.created_by === uid ? 'Bạn' : '');

  function canEdit(l: LogRow): boolean {
    if (l.voided_at) return false;
    if (!online) return false; // sửa/hủy cần mạng (D24)
    if (isPendingUpload(sync, l.id)) return false; // chưa lên máy chủ thì chưa sửa/hủy được
    if (manager) return true;
    if (!uid || l.created_by !== uid) return false;
    const base = l.received_at ? new Date(l.received_at).getTime() : Date.now();
    return Date.now() - base < OWN_EDIT_WINDOW_MS;
  }

  async function loadMore() {
    setMsg(null);
    if (limit < filtered.length) return setLimit((n) => n + PAGE);
    const oldest = logs.map((l) => l.performed_at).sort()[0];
    if (!oldest) return;
    setLoadingOld(true);
    try {
      const n = await loadOlderLogs(oldest);
      if (n === 0) setMsg('Đã tải hết nhật ký.');
      else setLimit((x) => x + PAGE);
    } catch (e) {
      setMsg(friendlyError(e));
    } finally {
      setLoadingOld(false);
    }
  }

  async function confirmVoid(id: string) {
    if (reason.trim().length < 3) return setMsg('Hãy ghi lý do hủy (ít nhất 3 ký tự).');
    try {
      await voidLog(id, reason);
      setVoiding(null);
      setReason('');
      setMsg(null);
    } catch (e) {
      setMsg(friendlyError(e));
    }
  }

  if (editing) return <EditLogScreen logId={editing} onClose={() => setEditing(null)} />;

  return (
    <main className={embedded ? '' : 'auth wide'}>
      {!embedded && (
        <div className="row">
          <h1>Nhật ký</h1>
          <button className="link" onClick={onClose}>Đóng</button>
        </div>
      )}

      <AreaFilterField f={af} onPick={() => { setCycleId(''); setLimit(PAGE); }} />
      {!af.pending && <CycleSelect label={<CycleWord cap />} cycles={af.cyclesIn(myCycles)} value={cycleId} onChange={(v) => { setCycleId(v); setLimit(PAGE); }} labelOf={cycleLabel} emptyLabel="Tất cả vụ" />}
      <div className="filters">
        <label>
          Loại việc
          <select value={typeId} onChange={(e) => { setTypeId(e.target.value); setLimit(PAGE); }}>
            <option value="">Tất cả loại việc</option>
            {workTypes.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </label>
        {(people.length > 1 || person) && (
          <label>
            Người làm
            <select value={person} onChange={(e) => { setPerson(e.target.value); setLimit(PAGE); }}>
              <option value="">Tất cả mọi người</option>
              {people.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
        )}
        <div className="two">
          <label>Từ ngày<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>Đến ngày<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <label className="check">
          <input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} />
          Hiện cả bản ghi đã hủy
        </label>
      </div>

      {!online && <p className="muted">Đang offline: vẫn ghi được việc mới (tự gửi khi có mạng); sửa và hủy cần có mạng.</p>}
      {msg && <p className="msg warn" role="status">{msg}</p>}
      {!af.pending && <p className="muted">{filtered.length} bản ghi</p>}
      {af.pending && <p className="muted">Chọn phân khu (hoặc Tất cả phân khu) để xem nhật ký.</p>}
      {!af.pending && filtered.length === 0 && <p className="muted">Không có nhật ký nào khớp bộ lọc.</p>}

      {visible.map((l) => {
        const wt = workTypes.find((w) => w.id === l.work_type_id);
        const wtRaw = typeRows.find((w) => w.id === l.work_type_id);
        const s = sync.get(l.id);
        return (
          <div className={l.voided_at ? 'card slim voided' : 'card slim'} key={l.id}>
            <div className="row">
              <strong>{wt?.name ?? 'Việc'}{whoLabel(l) ? ` - ${whoLabel(l)}` : ''}</strong>
              <span className="muted">
                {new Date(l.performed_at).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' })}
                {typeof l.data?.ended_at === 'string' ? ` → ${new Date(l.data.ended_at).toLocaleTimeString('vi-VN', { timeStyle: 'short' })}` : ''}
              </span>
            </div>
            <p className="muted">{cycleLabel(l.cycle_id, l.area_id)}</p>
            {summarize(wtRaw, l.data, active?.id, kindOfLog(l)) && <p>{summarize(wtRaw, l.data, active?.id, kindOfLog(l))}</p>}
            {wtRaw && fieldAlerts(fieldsForKind(wtRaw, active?.id, kindOfLog(l)), l.data).map((a) => <span key={a.key} className="pill warn">⚠ {a.text}</span>)}
            {l.note && <p>{l.note}</p>}
            <LogPhotoStrip data={l.data} />
            <div className="badges">
              {l.version > 1 && !l.voided_at && <span className="pill">Đã chỉnh sửa</span>}
              {(() => { const g = typeof l.data?.shared_group === 'string' ? l.data.shared_group : null; const n = g ? logs.filter((x) => x.id !== l.id && !x.voided_at && x.data?.shared_group === g).length : 0; return n > 0 ? <span className="pill">Làm chung với {n} vụ khác</span> : null; })()}
              {l.voided_at && <span className="pill err">Đã hủy</span>}
              <SyncBadge sync={s} />
            </div>
            {l.voided_at && l.void_reason && <p className="muted">Lý do hủy: {l.void_reason}</p>}

            {onClone && !l.voided_at && voiding !== l.id && (
              <div className="actions">
                <button className="secondary" onClick={() => onClone(l.id)}>Nhân bản</button>
              </div>
            )}
            {canEdit(l) && voiding !== l.id && (
              <div className="actions">
                <button className="secondary" onClick={() => setEditing(l.id)}>Sửa</button>
                <button className="secondary" onClick={() => { setVoiding(l.id); setReason(''); setMsg(null); }}>Hủy bản ghi</button>
              </div>
            )}
            {voiding === l.id && (
              <div className="inline-form">
                <label>
                  Lý do hủy
                  <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ví dụ: ghi nhầm vụ" />
                </label>
                <p className="muted">Bản ghi không bị xóa, chỉ được đánh dấu đã hủy và không khôi phục được.</p>
                <div className="actions">
                  <button className="secondary" onClick={() => void confirmVoid(l.id)}>Xác nhận hủy</button>
                  <button className="link" onClick={() => setVoiding(null)}>Không hủy</button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {filtered.length > 0 && (
        <button className="secondary" disabled={loadingOld} onClick={() => void loadMore()}>
          {limit < filtered.length ? 'Xem thêm' : loadingOld ? 'Đang tải…' : 'Tải nhật ký cũ hơn từ máy chủ'}
        </button>
      )}
    </main>
  );
}
