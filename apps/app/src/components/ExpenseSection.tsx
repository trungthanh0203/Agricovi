import { clearCycleJump, peekCycleJump } from '../lib/cycleJump';
import { CycleSelect } from './CycleSelect';
import { AreaFilterField, AreaPickField, useAreaFilter, useAreaPick } from './AreaPick';
import { exportFinanceCsv, useFinanceTotals, type ExpenseTotals, type SaleTotals } from '../lib/financeTotals';
import { LoadOlder, useShowMore } from './ShowMore';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useCatalog } from '../lib/catalog';
import { CYCLE_STATUS_LABEL_VI } from '@agriconnect/shared';
import { Collapsible } from './Collapsible';
import { AllocateAreaExpense } from './AllocateAreaExpense';
import { useAuth } from '../lib/auth';
import { db, type ExpenseRow } from '../lib/db';
import { friendlyError } from '../lib/errors';
import {
  editExpense, EXPENSE_CATEGORY_LABEL, EXPENSE_KIND_HINT, EXPENSE_KIND_LABEL, NEEDS_ASSUMPTION, recordExpense,
  validateExpense, voidExpense,
} from '../lib/finance';
import { todayLocal, useOnline } from '../lib/hooks';
import { formatMoney, parseNumber } from '../lib/inventory';
import { useOrgs } from '../lib/orgs';
import { canPerm } from '../lib/permissions';
import { useTable } from '../lib/tables';
import { CycleWord } from './CycleWord';
import { useConfig } from '../lib/config';
import { areaPath, areaName } from '../lib/areas';
import { cycleTitle, formCycles } from '../lib/cycles';

const LAST_CYCLE_KEY = 'agriconnect.lastCycle';

/** Chi phí: nhóm, loại, số tiền, ngày, vụ (không bắt buộc). Chỉ chủ và Kho & chi phí ghi/sửa/hủy; người khác chỉ xem. */
export function ExpenseSection() {
  const { session } = useAuth();
  const { active } = useOrgs();
  const online = useOnline();
  const expenses = useTable('expenses');
  const cycles = useTable('cycles');
  const areas = useTable('areas');
  const { cropTypes } = useCatalog();
  const cfg = useConfig();

  const [mode, setMode] = useState<{ kind: 'list' } | { kind: 'new' } | { kind: 'edit'; id: string }>({ kind: 'list' });
  // mở từ thẻ vụ thì lọc sẵn đúng vụ đó (và chọn Tất cả phân khu để danh sách hiện ngay)
  const [jump] = useState(() => peekCycleJump('expense'));
  useEffect(() => { clearCycleJump(); }, []);
  const [cycleFilter, setCycleFilter] = useState(jump?.cycleId ?? ''); // '' = tất cả, 'none' = chi phí chung
  const [showVoided, setShowVoided] = useState(false);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const canWrite = canPerm(active?.perms, 'expenses', 'edit');
  // chỉ vụ do chính cơ sở này sở hữu mới ghi được chi phí (quyền ghi theo chủ vụ)
  const ownCycles = useMemo(() => cycles.filter((c) => c.owner_org_id === active?.id), [cycles, active]);
  const allAreas = useTable('areas');
  const af = useAreaFilter(ownCycles, undefined, jump ? 'all' : '');   // chọn phân khu trước (D217)
  // khu để chia chi phí chung: ô có vụ của cơ sở và phân khu cha của các ô đó (D175)
  const sharedAreas = useMemo(() => {
    const mine = allAreas.filter((a) => a.organization_id === active?.id);
    const withCycle = new Set(mine.filter((a) => ownCycles.some((c) => c.area_id === a.id && c.status !== 'cancelled')).map((a) => a.id));
    const parents = new Set(mine.filter((a) => withCycle.has(a.id) && a.parent_id).map((a) => a.parent_id as string));
    return mine.filter((a) => withCycle.has(a.id) || parents.has(a.id));
  }, [allAreas, ownCycles, active]);
  const cycleLabel = (id: string | null) => {
    if (!id) return 'Chi phí chung của cơ sở';
    const c = cycles.find((x) => x.id === id);
    if (!c) return '';
    return `${cycleTitle(c, cropTypes.find((t) => t.id === c.crop_type_id)?.name ?? '')} · ${areaName(c.area_id, areas)}`;
  };

  const list = useMemo(
    () => expenses
      .filter((e) => e.organization_id === active?.id)
      .filter((e) => (af.pending ? false : e.cycle_id ? af.hasCycle(e.cycle_id) : af.all))   // khoản chung (không gắn vụ) chỉ hiện khi chọn Tất cả phân khu
      .filter((e) => !cycleFilter || (cycleFilter === 'none' ? e.cycle_id === null : e.cycle_id === cycleFilter))
      .filter((e) => (showVoided ? true : !e.voided_at))
      .sort((a, b) => b.expense_date.localeCompare(a.expense_date) || (b.received_at ?? '').localeCompare(a.received_at ?? '')),
    [expenses, active, cycleFilter, showVoided, af.pending, af.sel, af.gate],
  );
  const { visible: listShown, more: listMore } = useShowMore(list, `${cycleFilter}|${showVoided}`);
  const valid = list.filter((e) => !e.voided_at);
  // Không cộng gộp các loại khác nhau: báo cáo phải phân biệt tiền thực chi, vật tư ghi tay và ước tính/phân bổ (v1.1 mục 4.5)
  const localSum = (kinds: string[]) => valid.filter((e) => kinds.includes(e.kind)).reduce((s, e) => s + e.amount, 0);
  // tổng tính ở máy chủ trên TOÀN BỘ khoản (D142); chưa có thì tạm dùng số trên máy
  const srvAll = useFinanceTotals<ExpenseTotals>('expenses', af.pending ? undefined : active?.id, cycleFilter, `${expenses.length}|${expenses.filter((e) => e.voided_at).length}`);
  const srv = af.all || cycleFilter ? srvAll : null;   // chọn một phân khu mà chưa chọn vụ: tính trên danh sách đang hiện
  const sumKind = (kinds: string[]) => (srv ? (kinds[0] === 'cash_paid' ? srv.cash_paid : kinds[0] === 'material_used' ? srv.material_used : srv.allocated_estimated) : localSum(kinds));
  const totalN = srv ? srv.n : valid.length;
  const [csvBusy, setCsvBusy] = useState(false);

  /** Khoản mua vật tư chi tiền trực tiếp gắn vụ: chuyển sang "Vật tư đã dùng" để tính vào giá thành vụ (D174) */
  async function countAsUsed(e: ExpenseRow) {
    if (!window.confirm('Tính khoản này vào giá thành của vụ? Chỉ chọn nếu vật tư đã dùng cho vụ và KHÔNG nhập qua kho (nếu đã nhập kho thì tiền sẽ được tính khi xuất kho, chọn ở đây sẽ bị tính hai lần).')) return;
    try {
      await editExpense(e.id, { category: e.category, kind: 'material_used', amount: e.amount, date: e.expense_date, note: e.note ?? '' });
      setMsg(null);
    } catch (err) { setMsg(friendlyError(err)); }
  }

  async function confirmVoid(id: string) {
    if (reason.trim().length < 3) return setMsg('Hãy ghi lý do hủy (ít nhất 3 ký tự).');
    try {
      await voidExpense(id, reason);
      setVoiding(null);
      setReason('');
      setMsg(null);
    } catch (e) {
      setMsg(friendlyError(e));
    }
  }

  if (!active) return null;

  if (mode.kind !== 'list') {
    return (
      <ExpenseForm
        orgId={active.id}
        cycles={ownCycles.filter((c) => c.status !== 'cancelled')}
        cycleLabel={cycleLabel}
        editing={mode.kind === 'edit' ? expenses.find((e) => e.id === mode.id) ?? null : null}
        userId={session?.user.id ?? ''}
        onClose={() => setMode({ kind: 'list' })}
      />
    );
  }

  return (
    <>
      {canWrite ? (
        <>
          <button className="primary" onClick={() => setMode({ kind: 'new' })} disabled={!online}>Ghi chi phí</button>
          {online && sharedAreas.length > 0 && (
            <Collapsible inline title="＋ Chia chi phí chung cho các vụ" summary="điện, nước, thuê đất, khấu hao… theo diện tích">
              <AllocateAreaExpense orgId={active.id} areas={sharedAreas} onDone={setMsg} />
            </Collapsible>
          )}
        </>
      ) : (
        <p className="muted">Bạn chỉ được xem chi phí. Chủ cơ sở cấp quyền nhập liệu cho từng người.</p>
      )}

      <Collapsible inline defaultOpen={af.pending} title="Bộ lọc" summary={`${af.pending ? 'Chưa chọn phân khu · ' : ''}${cycleFilter === 'none' ? 'Chi phí chung' : cycleFilter ? cycleLabel(cycleFilter) : 'Tất cả'}${showVoided ? ' · cả khoản đã hủy' : ''}`}>
      <div className="filters">
          <AreaFilterField f={af} onPick={() => setCycleFilter('')} />
          {!af.pending && <CycleSelect label={<CycleWord cap />} cycles={af.cyclesIn(ownCycles)} value={cycleFilter} onChange={setCycleFilter} labelOf={cycleLabel}
            leading={[{ value: '', label: 'Tất cả' }, ...(af.all ? [{ value: 'none', label: 'Chi phí chung (không gắn vụ)' }] : [])]} />}
          <label className="check">
            <input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} />
            Hiện cả khoản đã hủy
          </label>
        </div>
      </Collapsible>

      {jump?.cost && cycleFilter === jump.cycleId && (
        <div className="card slim">
          <div className="row"><span>Tổng chi phí của vụ</span><strong>{formatMoney(jump.cost.total)}</strong></div>
          {jump.cost.material !== null && <div className="row"><span>Vật tư đã dùng</span><strong>{formatMoney(jump.cost.material)}</strong></div>}
          {jump.cost.labor !== null && <div className="row"><span>Tiền công</span><strong>{formatMoney(jump.cost.labor)}</strong></div>}
          {jump.cost.other !== null && <div className="row"><span>Chi khác</span><strong>{formatMoney(jump.cost.other)}</strong></div>}
          <p className="muted">Danh sách bên dưới chỉ gồm các khoản ghi ở sổ chi phí. Vật tư xuất kho xem ở Kho, tiền công xem ở Bảng lương.</p>
        </div>
      )}

      <div className="card slim">
        <div className="row"><span>Tiền thực chi</span><strong>{formatMoney(sumKind(['cash_paid']))}</strong></div>
        <div className="row"><span>Vật tư đã dùng (ghi tay)</span><strong>{formatMoney(sumKind(['material_used']))}</strong></div>
        <div className="row"><span>Phân bổ / ước tính</span><strong>{formatMoney(sumKind(['allocated', 'estimated']))}</strong></div>
        <p className="muted">{totalN} khoản chưa hủy (tính trên toàn bộ). Ba dòng trên tách riêng, không cộng gộp vì bản chất khác nhau.</p>
      </div>

      {!online && <p className="msg warn" role="status">Đang offline: chỉ xem được. Ghi, sửa và hủy cần có mạng.</p>}
      {msg && <p className="msg warn" role="status">{msg}</p>}
      {af.pending && <p className="muted">Chọn phân khu (hoặc Tất cả phân khu) ở Bộ lọc để xem danh sách chi phí.</p>}
      {!af.pending && list.length === 0 && <p className="muted">Chưa có khoản chi nào.</p>}

      {listShown.map((e) => (
        <div className={e.voided_at ? 'card slim voided' : 'card slim'} key={e.id}>
          <div className="row">
            <strong>{formatMoney(e.amount)}</strong>
            <span className="muted">{new Date(`${e.expense_date}T00:00:00`).toLocaleDateString('vi-VN')}</span>
          </div>
          <p>{cfg.expenseGroupLabel(e.category, e.category_item) || EXPENSE_CATEGORY_LABEL[e.category] || e.category} · {EXPENSE_KIND_LABEL[e.kind] ?? e.kind}</p>
          <p className="muted">{cycleLabel(e.cycle_id)}</p>
          {e.note && <p>{NEEDS_ASSUMPTION.has(e.kind) ? 'Giả định: ' : ''}{e.note}</p>}
          <div className="badges">
            {e.version > 1 && !e.voided_at && <span className="pill">Đã chỉnh sửa</span>}
            {e.voided_at && <span className="pill err">Đã hủy</span>}
          </div>
          {e.voided_at && e.void_reason && <p className="muted">Lý do hủy: {e.void_reason}</p>}

          {canWrite && online && !e.voided_at && voiding !== e.id && (
            <div className="actions">
              <button className="secondary" onClick={() => setMode({ kind: 'edit', id: e.id })}>Sửa</button>
              {e.kind === 'cash_paid' && e.category === 'material' && e.cycle_id && (
                <button className="secondary" title="Khoản mua vật tư này chưa tính vào giá thành vụ. Bấm nếu vật tư đã dùng cho vụ và không nhập qua kho." onClick={() => void countAsUsed(e)}>Tính vào giá thành vụ</button>
              )}
              <button className="secondary" onClick={() => { setVoiding(e.id); setReason(''); setMsg(null); }}>Hủy khoản chi</button>
            </div>
          )}
          {voiding === e.id && (
            <div className="inline-form">
              <label>
                Lý do hủy
                <input value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder="Ví dụ: nhập nhầm số tiền" />
              </label>
              <p className="muted">Khoản chi không bị xóa, chỉ được đánh dấu đã hủy và không khôi phục được.</p>
              <div className="actions">
                <button className="secondary" onClick={() => void confirmVoid(e.id)}>Xác nhận hủy</button>
                <button className="link" onClick={() => setVoiding(null)}>Không hủy</button>
              </div>
            </div>
          )}
        </div>
      ))}
      {listMore}
      <LoadOlder kind="expenses" online={online} loaded={expenses.length} />
      <button type="button" className="secondary" disabled={!online || csvBusy} onClick={async () => { setCsvBusy(true); try { await exportFinanceCsv('expenses', active.id, cycleFilter, (id) => cycleLabel(id)); } catch (e) { setMsg(e instanceof Error ? e.message : 'Không xuất được.'); } finally { setCsvBusy(false); } }}>{csvBusy ? 'Đang xuất…' : 'Xuất CSV tất cả'}</button>
    </>
  );
}

function ExpenseForm({ orgId, cycles, cycleLabel, editing, userId, onClose }: {
  orgId: string;
  cycles: { id: string; status: keyof typeof CYCLE_STATUS_LABEL_VI }[];
  cycleLabel: (id: string | null) => string;
  editing: ExpenseRow | null;
  userId: string;
  onClose: () => void;
}) {
  const online = useOnline();
  const cfg = useConfig();
  const allCycles = useTable('cycles');
  const remembered = (() => { try { return localStorage.getItem(LAST_CYCLE_KEY); } catch { return null; } })();

  // '' = chưa chọn (dùng vụ đã nhớ), 'none' = chi phí chung
  const [cycleId, setCycleId] = useState(editing ? editing.cycle_id ?? 'none' : '');
  const [category, setCategory] = useState(cfg.choiceOf('expense_groups', editing?.category ?? 'other', editing?.category_item)); // mã mục đang chọn
  const [kind, setKind] = useState(editing?.kind ?? 'cash_paid');
  // chi phí vật tư gắn vụ: mặc định "Vật tư đã dùng" để vào giá thành; mua nhập kho thì ghi ở Kho (D174)
  useEffect(() => {
    if (editing) return;
    if (cycleId && cycleId !== 'none' && cfg.resolve('expense_groups', category).base === 'material' && kind === 'cash_paid') setKind('material_used');
  }, [cycleId, category]); // eslint-disable-line react-hooks/exhaustive-deps
  const [amount, setAmount] = useState(editing ? String(editing.amount) : '');
  const [date, setDate] = useState(editing?.expense_date ?? todayLocal());
  const [note, setNote] = useState(editing?.note ?? '');
  const [capital, setCapital] = useState(editing?.is_capital ?? false);   // chi phí đầu tư vườn cây
  const [error, setError] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);

  const [showAllCycles, setShowAllCycles] = useState(false);
  const pick = useAreaPick(orgId, !editing);
  const ordered = pick.apply(formCycles(cycles, showAllCycles, editing?.cycle_id ?? cycleId));
  const effCycle = pick.pending ? '' : cycleId || (ordered.find((c) => c.id === remembered)?.id ?? 'none');

  const selCycle = effCycle === 'none' ? null : allCycles.find((c) => c.id === (editing ? editing.cycle_id : effCycle)) ?? null;
  const orchardSel = selCycle?.cycle_mode === 'perennial';
  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (pick.pending) return setError('Hãy chọn phân khu trước, rồi chọn vụ (hoặc Chi phí chung).');
    const a = parseNumber(amount);
    const bad = validateExpense(a, kind, note);
    if (bad) return setError(bad);
    setError(null);
    setBusy(true);
    try {
      if (editing) {
        const g = cfg.resolve('expense_groups', category);
        await editExpense(editing.id, { category: g.base, categoryItem: g.item ?? (editing.category_item ? null : undefined), kind, amount: a!, date, note, isCapital: orchardSel ? capital : undefined });
        onClose();
        return;
      }
      const cycle = effCycle === 'none' ? null : allCycles.find((c) => c.id === effCycle) ?? null;
      const g = cfg.resolve('expense_groups', category);
      const id = await recordExpense({ id: draftId, organizationId: orgId, cycle, category: g.base, categoryItem: g.item, kind, amount: a!, date, note, userId, isCapital: orchardSel && capital });
      setSavedId(id);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  function again() {
    setSavedId(null);
    setDraftId(crypto.randomUUID());
    setAmount('');
    setNote('');
    setError(null);
  }

  if (savedId) {
    return (
      <section>
        <h1>Đã ghi chi phí</h1>
        <p className="msg ok" role="status">Đã lưu lên máy chủ.</p>
        <button className="primary" onClick={again}>Ghi thêm khoản chi</button>
        <button className="secondary" onClick={onClose}>Xong</button>
      </section>
    );
  }

  return (
    <section>
      <h1>{editing ? 'Sửa khoản chi' : 'Ghi chi phí'}</h1>
      <form className="inline-form" onSubmit={onSubmit} noValidate>
        {editing ? (
          <p className="muted">{cycleLabel(editing.cycle_id)} — không đổi được vụ; muốn đổi hãy hủy khoản chi và ghi lại. Mọi thay đổi được lưu lịch sử.</p>
        ) : (
          <>
          <AreaPickField pick={pick} onPick={() => setCycleId('')} />
          {!pick.pending && <CycleSelect label="Thuộc vụ" cycles={ordered} value={effCycle} onChange={setCycleId} labelOf={cycleLabel}
            leading={[{ value: 'none', label: 'Chi phí chung (không gắn vụ)' }]} />}
          {!pick.pending && <small>Chi phí gắn vụ mới vào được tổng kết vụ.</small>}
          {!pick.pending && (cycles.length > ordered.length || showAllCycles) && (
            <label className="check"><input type="checkbox" checked={showAllCycles} onChange={(e) => setShowAllCycles(e.target.checked)} /> Hiện cả vụ không còn sản xuất</label>
          )}
          </>
        )}
        <label>
          Nhóm chi phí
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {cfg.expenseGroups(category).map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
          </select>
        </label>
        <label>
          Loại chi
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            {Object.entries(EXPENSE_KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <small>{EXPENSE_KIND_HINT[kind]}</small>
        </label>
        {cycleId && cycleId !== 'none' && kind === 'cash_paid' && cfg.resolve('expense_groups', category).base === 'material' && (
          <p className="msg warn" role="note">Khoản mua vật tư bằng tiền này <strong>chưa tính vào giá thành của vụ</strong> (vật tư chỉ tính khi xuất kho cho vụ). Với giống (heo, cá, cây), thức ăn, thuốc: hãy nhập kho rồi xuất cho vụ ở mục Kho nếu muốn tính vào giá thành.</p>
        )}
        {orchardSel && (
          <label className="check"><input type="checkbox" checked={capital} onChange={(e) => setCapital(e.target.checked)} /> <span>Chi phí đầu tư vườn cây (cây giống, làm đất, giàn, hệ thống tưới…): không tính vào lãi lỗ năm, app khấu hao dần theo số năm khấu hao</span></label>
        )}
        <label>
          Số tiền (đồng)
          <input value={amount} inputMode="numeric" onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label>
          Ngày
          <input type="date" value={date} max={todayLocal()} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          {NEEDS_ASSUMPTION.has(kind) ? (kind === 'estimated' ? 'Cách ước tính (bắt buộc)' : 'Cách phân bổ (bắt buộc)') : 'Ghi chú (không bắt buộc)'}
          <input value={note} onChange={(e) => setNote(e.target.value)}
            placeholder={NEEDS_ASSUMPTION.has(kind) ? 'Ví dụ: nhà/chuồng 50 triệu chia 10 vụ' : ''} />
        </label>
        {error && <p className="msg error" role="alert">{error}</p>}
        {!online && <p className="msg warn">Đang offline. Cần có mạng để lưu; hãy kết nối mạng rồi bấm Lưu.</p>}
        <div className="btnrow">
          <button type="submit" className="primary" disabled={!online || busy}>{editing ? 'Lưu thay đổi' : 'Lưu'}</button>
          <button type="button" className="secondary" onClick={onClose}>Hủy</button>
        </div>
      </form>
    </section>
  );
}
