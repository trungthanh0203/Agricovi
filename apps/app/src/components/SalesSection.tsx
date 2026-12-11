import { clearCycleJump, peekCycleJump } from '../lib/cycleJump';
import { CycleSelect } from './CycleSelect';
import { LotTrace } from './LotTrace';
import { SaleLotFields } from './SaleLotFields';
import { fetchLotOptions, fetchSaleLots, setSaleLots, type LotOptions, type SaleLot } from '../lib/saleLots';
import { AreaFilterField, AreaPickField, useAreaFilter, useAreaPick } from './AreaPick';
import { exportFinanceCsv, useFinanceTotals, type ExpenseTotals, type SaleTotals } from '../lib/financeTotals';
import { LoadOlder, useShowMore } from './ShowMore';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useCatalog } from '../lib/catalog';
import { CYCLE_STATUS_LABEL_VI } from '@agriconnect/shared';
import { Collapsible } from './Collapsible';
import { CustomerForm } from './CustomersSection';
import { useAuth } from '../lib/auth';
import { db, type SaleRow } from '../lib/db';
import { friendlyError } from '../lib/errors';
import { editSale, recordSale, validateSale, voidSale } from '../lib/finance';
import { WithdrawalNotice, useWithdrawalBlocked } from './WithdrawalNotice';
import { validReason } from '../lib/withdrawalLogic';
import { todayLocal, useOnline } from '../lib/hooks';
import { formatMoney, formatQty, parseNumber } from '../lib/inventory';
import { useOrgs } from '../lib/orgs';
import { createCustomer, fetchReceivables, listCustomers, recordSaleWithCustomer, RECEIVABLE_STATUS_LABEL, validateSaleCredit, type Customer, type ReceivableSale } from '../lib/partners';
import { fmtDate } from '../lib/dates';
import { putLocal } from '../lib/serverWrite';
import { canPerm } from '../lib/permissions';
import { useTable } from '../lib/tables';
import { CycleWord } from './CycleWord';
import { areaPath, areaName } from '../lib/areas';
import { cycleTitle, formCycles } from '../lib/cycles';
import { CycleStatsLoader } from './CycleStatsLoader';
import { saleCostHint, saleVsCost, type CycleStat } from '../lib/cycleStatsLogic';

const LAST_CYCLE_KEY = 'agriconnect.lastCycle';

/** Doanh thu bán hàng theo vụ (kg). Chỉ chủ và Kho & chi phí ghi/sửa/hủy; người khác chỉ xem. */
export function SalesSection() {
  const { session } = useAuth();
  const { active } = useOrgs();
  const online = useOnline();
  const sales = useTable('sales');
  const cycles = useTable('cycles');
  const areas = useTable('areas');
  const { cropTypes } = useCatalog();

  const [mode, setMode] = useState<{ kind: 'list' } | { kind: 'new' } | { kind: 'edit'; id: string } | { kind: 'trace' }>({ kind: 'list' });
  // mở từ thẻ vụ thì lọc sẵn đúng vụ đó (và chọn Tất cả phân khu để danh sách hiện ngay)
  const [jump] = useState(() => peekCycleJump('sales'));
  useEffect(() => { clearCycleJump(); }, []);
  const [cycleFilter, setCycleFilter] = useState(jump?.cycleId ?? '');
  const [showVoided, setShowVoided] = useState(false);
  const [custFilter, setCustFilter] = useState('');
  // khách mua, đã thu và còn nợ của từng lần bán (từ công nợ phải thu; cần mạng)
  const [debts, setDebts] = useState<Map<string, ReceivableSale>>(new Map());
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const canWrite = canPerm(active?.perms, 'sales', 'edit');
  useEffect(() => {
    if (!active?.id || !online) return;
    let live = true;
    fetchReceivables(active.id, false).then((rows) => { if (live) setDebts(new Map(rows.map((r) => [r.sale_id, r]))); }).catch(() => undefined);
    return () => { live = false; };
  }, [active?.id, online, sales.length]);
  const customersInSales = useMemo(() => {
    const m = new Map<string, string>();
    debts.forEach((d) => m.set(d.partner_id, d.partner_name));
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], 'vi'));
  }, [debts]);
  const ownCycles = useMemo(() => cycles.filter((c) => c.owner_org_id === active?.id), [cycles, active]);
  const af = useAreaFilter(ownCycles, undefined, jump ? 'all' : '');   // chọn phân khu trước (D217)
  const cycleLabel = (id: string | null) => {
    const c = cycles.find((x) => x.id === id);
    if (!c) return '';
    return `${cycleTitle(c, cropTypes.find((t) => t.id === c.crop_type_id)?.name ?? '')} · ${areaName(c.area_id, areas)}`;
  };

  const list = useMemo(
    () => sales
      .filter((s) => s.organization_id === active?.id)
      .filter((s) => !af.pending && af.hasCycle(s.cycle_id))
      .filter((s) => !cycleFilter || s.cycle_id === cycleFilter)
      .filter((s) => !custFilter || debts.get(s.id)?.partner_id === custFilter)
      .filter((s) => (showVoided ? true : !s.voided_at))
      .sort((a, b) => b.sold_date.localeCompare(a.sold_date) || (b.received_at ?? '').localeCompare(a.received_at ?? '')),
    [sales, active, cycleFilter, showVoided, custFilter, debts, af.pending, af.sel, af.gate],
  );
  const { visible: listShown, more: listMore } = useShowMore(list, `${cycleFilter}|${showVoided}|${custFilter}`);
  const valid = list.filter((s) => !s.voided_at);
  // tổng tính ở máy chủ trên TOÀN BỘ lần bán (D142); chưa có thì tạm dùng số trên máy
  const srvAll = useFinanceTotals<SaleTotals>('sales', af.pending ? undefined : active?.id, cycleFilter, `${sales.length}|${sales.filter((s) => s.voided_at).length}`);
  const srv = af.all || cycleFilter ? srvAll : null;   // chọn một phân khu mà chưa chọn vụ: tính trên danh sách đang hiện
  const qty = srv ? Number(srv.quantity) : valid.reduce((s, r) => s + r.quantity, 0);
  const revenue = srv ? Number(srv.amount) : valid.reduce((s, r) => s + r.amount, 0);
  const totalN = srv ? srv.n : valid.length;
  const [csvBusy, setCsvBusy] = useState(false);
  // giá thành của các vụ đang hiện trong danh sách, để so với giá từng lần bán (H7)
  const [lstats, setLstats] = useState<Map<string, CycleStat>>(new Map());
  const shownCycleIds = useMemo(() => [...new Set(listShown.filter((s) => !s.voided_at).map((s) => s.cycle_id))].slice(0, 60), [listShown]);

  // lô đã gắn của các lần bán đang hiện
  const [saleLots, setLots] = useState<SaleLot[]>([]);
  const shownSaleIds = listShown.map((s) => s.id).slice(0, 100).join(',');
  useEffect(() => {
    if (!online || mode.kind !== 'list' || !shownSaleIds) return;
    let live = true;
    fetchSaleLots(shownSaleIds.split(',')).then((r) => { if (live) setLots(r); }).catch(() => undefined);
    return () => { live = false; };
  }, [shownSaleIds, online, mode.kind]);

  async function confirmVoid(id: string) {
    if (reason.trim().length < 3) return setMsg('Hãy ghi lý do hủy (ít nhất 3 ký tự).');
    try {
      await voidSale(id, reason);
      setVoiding(null);
      setReason('');
      setMsg(null);
    } catch (e) {
      setMsg(friendlyError(e));
    }
  }

  if (!active) return null;

  if (mode.kind === 'trace') return <LotTrace orgId={active.id} onClose={() => setMode({ kind: 'list' })} />;

  if (mode.kind !== 'list') {
    return (
      <SaleForm
        cycles={ownCycles.filter((c) => c.status !== 'cancelled')}
        cycleLabel={cycleLabel}
        editing={mode.kind === 'edit' ? sales.find((s) => s.id === mode.id) ?? null : null}
        userId={session?.user.id ?? ''}
        onClose={() => setMode({ kind: 'list' })}
      />
    );
  }

  return (
    <>
      {canWrite ? (
        <button className="primary" onClick={() => setMode({ kind: 'new' })} disabled={ownCycles.length === 0 || !online}>Ghi bán hàng</button>
      ) : (
        <p className="muted">Bạn chỉ được xem doanh thu. Chủ cơ sở cấp quyền nhập liệu cho từng người.</p>
      )}
      <button type="button" className="secondary" disabled={!online} onClick={() => setMode({ kind: 'trace' })}>Tra lô: lô nào đã bán cho ai</button>
      {canWrite && ownCycles.length === 0 && <p className="msg warn">Chưa có vụ nào. Hãy tạo vụ ở màn hình Sản xuất trước.</p>}

      <Collapsible inline defaultOpen={af.pending} title="Bộ lọc" summary={`${af.pending ? 'Chưa chọn phân khu · ' : ''}${cycleFilter ? cycleLabel(cycleFilter) : 'Tất cả vụ'}${custFilter ? ` · khách ${customersInSales.find((c) => c[0] === custFilter)?.[1] ?? ''}` : ''}${showVoided ? ' · cả khoản đã hủy' : ''}`}>
      <div className="filters">
          <AreaFilterField f={af} onPick={() => setCycleFilter('')} />
          {!af.pending && <CycleSelect label={<CycleWord cap />} cycles={af.cyclesIn(ownCycles)} value={cycleFilter} onChange={setCycleFilter} labelOf={cycleLabel} emptyLabel="Tất cả vụ" />}
          {customersInSales.length > 0 && (
            <label>
              Khách mua
              <select value={custFilter} onChange={(e) => setCustFilter(e.target.value)}>
                <option value="">Tất cả khách</option>
                {customersInSales.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
          )}
          <label className="check">
            <input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} />
            Hiện cả khoản đã hủy
          </label>
        </div>
      </Collapsible>

      <div className="card slim">
        <div className="row"><span>Đã bán</span><strong>{formatQty(qty)} kg</strong></div>
        <div className="row"><span>Doanh thu đã ghi</span><strong>{formatMoney(revenue)}</strong></div>
        {qty > 0 && <div className="row"><span>Giá bán trung bình</span><strong>{formatMoney(Math.round(revenue / qty))}/kg</strong></div>}
        <p className="muted">{totalN} lần bán chưa hủy (tính trên toàn bộ). Đây là doanh thu đã ghi nhận, chưa phải lợi nhuận.</p>
      </div>

      {!online && <p className="msg warn" role="status">Đang offline: chỉ xem được. Ghi, sửa và hủy cần có mạng.</p>}
      {msg && <p className="msg warn" role="status">{msg}</p>}
      {af.pending && <p className="muted">Chọn phân khu (hoặc Tất cả phân khu) ở Bộ lọc để xem danh sách bán hàng.</p>}
      {!af.pending && list.length === 0 && <p className="muted">Chưa ghi lần bán nào.</p>}

      {active && shownCycleIds.length > 0 && <CycleStatsLoader orgId={active.id} ids={shownCycleIds} refreshKey={`${shownCycleIds.join(',')}|${sales.length}`} onData={(st) => setLstats(new Map(st.cycles.map((x) => [x.cycle_id, x])))} />}
      {listShown.map((s) => (
        <div className={s.voided_at ? 'card slim voided' : 'card slim'} key={s.id}>
          <div className="row">
            <strong>{formatMoney(s.amount)}</strong>
            <span className="muted">{new Date(`${s.sold_date}T00:00:00`).toLocaleDateString('vi-VN')}</span>
          </div>
          <p>{formatQty(s.quantity)} kg{s.quantity > 0 ? ` · ${formatMoney(Math.round(s.amount / s.quantity))}/kg` : ''}</p>
          <p className="muted">{cycleLabel(s.cycle_id)}</p>
          {saleLots.some((l) => l.sale_id === s.id) && (
            <p className="muted">Lô: {saleLots.filter((l) => l.sale_id === s.id).map((l) => `${l.lot_code ?? 'chưa có mã'} (${formatQty(l.quantity)} kg)`).join(', ')}</p>
          )}
          {(() => {
            const h = !s.voided_at && s.quantity > 0 ? saleCostHint(lstats.get(s.cycle_id)) : null;
            if (!h) return null;
            const c = saleVsCost(s.amount / s.quantity, s.quantity, h.perKg);
            return <p className="muted">{c.diffPerKg < 0 ? 'Thấp' : 'Cao'} hơn giá thành {h.estimated ? 'tạm tính ' : ''}{formatMoney(Math.abs(c.diffPerKg))}/kg ({c.total < 0 ? 'lỗ' : 'lãi'} khoảng {formatMoney(Math.abs(c.total))}).</p>;
          })()}
          {(() => {
            const d = debts.get(s.id);
            if (!d) return s.buyer_note ? <p>{s.buyer_note}</p> : null;
            return (
              <>
                <p>Khách: <strong>{d.partner_name}</strong>{d.invoice_no ? ` · phiếu ${d.invoice_no}` : ''}</p>
                <p className="muted">
                  Đã thu {formatMoney(d.collected)} · {d.remaining > 0 ? `còn nợ ${formatMoney(d.remaining)}${d.due_date ? ` (hạn ${fmtDate(d.due_date)})` : ''}` : 'đã thu đủ'}{' '}
                  <span className={d.status === 'overdue' ? 'pill err' : d.status === 'paid' ? 'pill ok' : 'pill warn'}>{RECEIVABLE_STATUS_LABEL[d.status]}</span>
                </p>
                {s.buyer_note && s.buyer_note !== d.partner_name && <p className="muted">{s.buyer_note}</p>}
              </>
            );
          })()}
          <div className="badges">
            {s.version > 1 && !s.voided_at && <span className="pill">Đã chỉnh sửa</span>}
            {s.voided_at && <span className="pill err">Đã hủy</span>}
          </div>
          {s.voided_at && s.void_reason && <p className="muted">Lý do hủy: {s.void_reason}</p>}

          {canWrite && online && !s.voided_at && voiding !== s.id && (
            <div className="actions">
              <button className="secondary" onClick={() => setMode({ kind: 'edit', id: s.id })}>Sửa</button>
              <button className="secondary" onClick={() => { setVoiding(s.id); setReason(''); setMsg(null); }}>Hủy khoản bán</button>
            </div>
          )}
          {voiding === s.id && (
            <div className="inline-form">
              <label>
                Lý do hủy
                <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ví dụ: ghi nhầm vụ" />
              </label>
              <p className="muted">Khoản bán không bị xóa, chỉ được đánh dấu đã hủy và không khôi phục được.</p>
              <div className="actions">
                <button className="secondary" onClick={() => void confirmVoid(s.id)}>Xác nhận hủy</button>
                <button className="link" onClick={() => setVoiding(null)}>Không hủy</button>
              </div>
            </div>
          )}
        </div>
      ))}
      {listMore}
      <LoadOlder kind="sales" online={online} loaded={sales.length} />
      <button type="button" className="secondary" disabled={!online || csvBusy} onClick={async () => { setCsvBusy(true); try { await exportFinanceCsv('sales', active.id, cycleFilter, (id) => cycleLabel(id)); } catch (e) { setMsg(e instanceof Error ? e.message : 'Không xuất được.'); } finally { setCsvBusy(false); } }}>{csvBusy ? 'Đang xuất…' : 'Xuất CSV tất cả'}</button>
    </>
  );
}

function SaleForm({ cycles, cycleLabel, editing, userId, onClose }: {
  cycles: { id: string; status: keyof typeof CYCLE_STATUS_LABEL_VI }[];
  cycleLabel: (id: string | null) => string;
  editing: SaleRow | null;
  userId: string;
  onClose: () => void;
}) {
  const online = useOnline();
  const allCycles = useTable('cycles');
  const remembered = (() => { try { return localStorage.getItem(LAST_CYCLE_KEY); } catch { return null; } })();
  const [showAllCycles, setShowAllCycles] = useState(false);
  const { active: activeOrg } = useOrgs();
  const pick = useAreaPick(activeOrg?.id, !editing);
  const ordered = pick.apply([...formCycles(cycles, showAllCycles, editing?.cycle_id)].sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active')));

  const [cycleId, setCycleId] = useState('');
  const [date, setDate] = useState(editing?.sold_date ?? todayLocal());
  const [qty, setQty] = useState(editing ? String(editing.quantity) : '');
  const [amount, setAmount] = useState(editing ? String(editing.amount) : '');
  const [buyer, setBuyer] = useState(editing?.buyer_note ?? '');
  const [wReason, setWReason] = useState('');
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  // Khách hàng và công nợ phải thu (G2-4): chỉ khi ghi lần bán mới
  const { active } = useOrgs();
  const orgId = active?.id;
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [partnerId, setPartnerId] = useState('');
  const [quickAdd, setQuickAdd] = useState(false);
  const [invoice, setInvoice] = useState('');
  const [collectMode, setCollectMode] = useState<'full' | 'none' | 'part'>('full');
  const [partText, setPartText] = useState('');
  const [method, setMethod] = useState<'cash' | 'transfer'>('cash');
  const [due, setDue] = useState(''); // hạn thu tiền do người dùng tự nhập
  const [saved, setSaved] = useState<{ customer: string; amount: number; collected: number; due: string | null } | null>(null);
  const reloadCustomers = useCallback(async () => {
    if (!orgId || editing || !navigator.onLine) return;
    try { setCustomers((await listCustomers(orgId)).filter((c) => c.is_active)); } catch { /* không có quyền hoặc máy chủ chưa cập nhật: bán như thường, không chọn khách */ }
  }, [orgId, editing]);
  useEffect(() => { void reloadCustomers(); }, [reloadCustomers]);
  const [error, setError] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const effCycle = editing ? editing.cycle_id : cycleId || (ordered.find((c) => c.id === remembered)?.id ?? ordered[0]?.id ?? '');
  const q = parseNumber(qty);
  const a = parseNumber(amount);
  const inWithdrawal = useWithdrawalBlocked(effCycle, date);
  // lô thu hoạch của vụ (cần mạng; không lấy được thì form bán vẫn dùng bình thường)
  const [lotOpts, setLotOpts] = useState<LotOptions | null>(null);
  const [lotValues, setLotValues] = useState<Record<string, string>>({});
  const [prevLots, setPrevLots] = useState<SaleLot[]>([]);
  const [overReason, setOverReason] = useState('');
  const [lotWarn, setLotWarn] = useState<string | null>(null);
  const editingId = editing?.id ?? null;
  useEffect(() => {
    setLotOpts(null); setLotValues({}); setPrevLots([]); setOverReason('');
    if (!effCycle || !navigator.onLine) return;
    let live = true;
    Promise.all([fetchLotOptions(effCycle, editingId), fetchSaleLots(editingId ? [editingId] : [])])
      .then(([o, mine]) => {
        if (!live) return;
        setLotOpts(o); setPrevLots(mine);
        setLotValues(Object.fromEntries(mine.map((l) => [l.harvest_id, String(l.quantity).replace('.', ',')])));
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [effCycle, editingId, draftId]); // không theo trạng thái mạng: mạng chập chờn không xóa số đang nhập
  const picked = Object.entries(lotValues).filter(([, v]) => v.trim() !== '').map(([harvest_id, v]) => ({ harvest_id, quantity: parseNumber(v) ?? NaN }));
  const overLot = lotOpts?.lots.find((l) => (picked.find((p) => p.harvest_id === l.harvest_id)?.quantity ?? 0) > l.net - l.used + 0.001);
  const overCycle = lotOpts !== null && lotOpts.harvested > 0 && q !== null && q > 0 && lotOpts.sold + q > lotOpts.harvested + 0.001;
  const isOver = Boolean(overLot) || overCycle;

  /** Lưu lô sau khi khoản bán đã lưu; trả về lời nhắc nếu không gắn được */
  async function saveLots(saleId: string): Promise<string | null> {
    if (!lotOpts || (picked.length === 0 && prevLots.length === 0 && !isOver)) return null;
    try { await setSaleLots(saleId, picked, prevLots.map((l) => l.id), isOver ? overReason : ''); return null; }
    catch (err) { return friendlyError(err); }
  }
  const perKg = q && q > 0 && a !== null && !Number.isNaN(a) ? Math.round(a / q) : null;
  const [fstats, setFstats] = useState<CycleStat | undefined>();
  const hint = saleCostHint(fstats?.cycle_id === effCycle ? fstats : undefined);
  const cmp = hint && perKg !== null && q ? saleVsCost(perKg, q, hint.perKg) : null;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (pick.pending) return setError('Hãy chọn phân khu trước, rồi chọn vụ.');
    const bad = validateSale(q, a);
    if (bad) return setError(bad);
    const cycle = allCycles.find((c) => c.id === effCycle);
    if (!cycle) return setError('Hãy chọn vụ.');
    if (inWithdrawal && !editing && !validReason(wReason)) return setError('Vụ còn trong thời gian cách ly: hãy ghi lý do vẫn bán vào ngày này (ít nhất 3 ký tự), hoặc đổi sang ngày đã hết cách ly.');
    if (picked.some((p) => Number.isNaN(p.quantity) || p.quantity <= 0)) return setError('Số kg lấy từ mỗi lô phải là số lớn hơn 0 (không lấy thì để trống).');
    if (picked.reduce((s, p) => s + p.quantity, 0) > q! + 0.001) return setError('Tổng số kg lấy từ các lô đang lớn hơn số kg bán.');
    if (isOver && !validReason(overReason)) return setError('Đang bán nhiều hơn số đã thu hoạch: hãy ghi lý do (ít nhất 3 ký tự), hoặc kiểm tra lại số kg.');
    setError(null);
    setLotWarn(null);
    setBusy(true);
    try {
      if (editing) {
        await editSale(editing.id, { date, quantity: q!, amount: a!, buyerNote: buyer });
        const bad = await saveLots(editing.id);
        if (bad) { setError(`Đã lưu khoản bán nhưng chưa gắn được lô: ${bad}`); return; }
        onClose();
        return;
      }
      if (partnerId) {
        const partName = customers.find((c) => c.id === partnerId)?.name ?? '';
        const part = parseNumber(partText);
        const collected = collectMode === 'full' ? a! : collectMode === 'none' ? 0 : part === null || Number.isNaN(part) ? NaN : part;
        const credit = {
          id: draftId, orgId: cycle.owner_org_id, cycleId: cycle.id, date, quantity: q!, amount: a!, buyerNote: buyer.trim() || partName, partnerId,
          invoiceNo: invoice, dueDate: due || null, collected, method, withdrawalReason: inWithdrawal ? wReason : undefined,
        };
        const badCredit = validateSaleCredit(credit, todayLocal());
        if (badCredit) { setError(badCredit); return; }
        const row = await recordSaleWithCustomer(credit);
        await putLocal('sales_records', row);
        setLotWarn(await saveLots(draftId));
        setSaved({ customer: partName, amount: a!, collected, due: due || null });
        setSavedId(draftId);
        return;
      }
      const newId = await recordSale({ id: draftId, cycle, date, quantity: q!, amount: a!, buyerNote: buyer, userId, withdrawalReason: inWithdrawal ? wReason : undefined });
      setLotWarn(await saveLots(newId));
      setSavedId(newId);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  function again() {
    setSavedId(null);
    setDraftId(crypto.randomUUID());
    setQty('');
    setAmount('');
    setBuyer('');
    setInvoice('');
    setCollectMode('full');
    setPartText('');
    setDue('');
    setSaved(null);
    setWReason('');
    setLotWarn(null);
    setError(null);
  }

  if (savedId) {
    return (
      <section>
        <h1>Đã ghi bán hàng</h1>
        <p className="msg ok" role="status">Đã lưu lên máy chủ.</p>
        {lotWarn && <p className="msg warn" role="alert">Chưa gắn được lô: {lotWarn} Hãy bấm Sửa ở khoản bán để chọn lại lô.</p>}
        {saved && (saved.amount - saved.collected > 0
          ? <p className="msg warn" role="status">{saved.customer} còn nợ {formatMoney(saved.amount - saved.collected)}{saved.due ? `, hạn thu ${fmtDate(saved.due)}` : ''}. Xem ở Báo cáo → Công nợ → Phải thu.</p>
          : <p className="msg ok" role="status">{saved.customer} đã thanh toán đủ.</p>)}
        <button className="primary" onClick={again}>Ghi thêm lần bán</button>
        <button className="secondary" onClick={onClose}>Xong</button>
      </section>
    );
  }

  return (
    <section>
      <h1>{editing ? 'Sửa khoản bán' : 'Ghi bán hàng'}</h1>
      <form className="inline-form" onSubmit={onSubmit} noValidate>
        {editing ? (
          <p className="muted">{cycleLabel(editing.cycle_id)} — không đổi được vụ; muốn đổi hãy hủy khoản bán và ghi lại. Mọi thay đổi được lưu lịch sử.</p>
        ) : (
          <>
          <AreaPickField pick={pick} onPick={() => setCycleId('')} empty={ordered.length === 0} />
          {!pick.pending && <CycleSelect label={<CycleWord cap />} cycles={ordered} value={effCycle} onChange={setCycleId} labelOf={cycleLabel} />}
          {!pick.pending && (cycles.length > ordered.length || showAllCycles) && (
            <label className="check"><input type="checkbox" checked={showAllCycles} onChange={(e) => setShowAllCycles(e.target.checked)} /> Hiện cả vụ không còn sản xuất</label>
          )}
          </>
        )}
        <label>
          Ngày bán
          <input type="date" value={date} max={todayLocal()} onChange={(e) => setDate(e.target.value)} />
        </label>
        <WithdrawalNotice cycleId={effCycle} date={date} reason={wReason} onReason={setWReason} />
        <label>
          Số lượng bán (kg)
          <input value={qty} inputMode="decimal" onChange={(e) => setQty(e.target.value)} />
        </label>
        {lotOpts && <SaleLotFields options={lotOpts} values={lotValues} onChange={setLotValues} quantity={q !== null && !Number.isNaN(q) ? q : null} />}
        {isOver && lotOpts && (
          <div className="msg warn" role="status">
            <p style={{ margin: 0 }}>
              {overLot
                ? `Lô ${overLot.lot_code ?? ''} chỉ còn ${formatQty(Math.max(0, overLot.net - overLot.used))} kg.`
                : `Vụ này đã thu ${formatQty(lotOpts.harvested)} kg, đã bán ${formatQty(lotOpts.sold)} kg: bán thêm ${formatQty(q!)} kg là vượt số đã thu.`}
              {' '}Có thể còn thiếu phiếu thu hoạch.
            </p>
            <label>Lý do vẫn ghi (bắt buộc)<input value={overReason} maxLength={300} onChange={(e) => setOverReason(e.target.value)} placeholder="Ví dụ: cân lại được nhiều hơn" /></label>
          </div>
        )}
        <label>
          Số tiền thu được (đồng)
          <input value={amount} inputMode="numeric" onChange={(e) => setAmount(e.target.value)} />
          {perKg !== null && <small>Tương đương {formatMoney(perKg)}/kg.</small>}
        </label>
        {orgId && effCycle && !editing && <CycleStatsLoader orgId={orgId} ids={[effCycle]} refreshKey={effCycle} onData={(st) => setFstats(st.cycles.find((x) => x.cycle_id === effCycle))} />}
        {hint && (
          <p className={cmp && cmp.diffPerKg < 0 ? 'msg warn' : 'muted'} role="status">
            Giá thành {hint.estimated ? 'tạm tính ' : ''}{formatMoney(hint.perKg)}/kg ({hint.note}).
            {cmp && (cmp.diffPerKg < 0 ? ` Giá bán này thấp hơn giá thành ${formatMoney(-cmp.diffPerKg)}/kg, lỗ khoảng ${formatMoney(-cmp.total)} cho lần bán này.` : ` Giá bán này cao hơn giá thành ${formatMoney(cmp.diffPerKg)}/kg, lãi khoảng ${formatMoney(cmp.total)} cho lần bán này.`)}
          </p>
        )}
        {!editing && orgId && (
          <fieldset className="roles">
            <legend>Khách hàng và công nợ (không bắt buộc)</legend>
            <label>
              Khách hàng
              <select value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
                <option value="">— Bán lẻ, không ghi khách (thu tiền ngay) —</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            {!quickAdd && <button type="button" className="link" onClick={() => setQuickAdd(true)}>+ Thêm khách hàng mới</button>}
            {quickAdd && orgId && (
              <CustomerForm title="Thêm khách hàng" busy={busy || !online} onClose={() => setQuickAdd(false)}
                onSave={async (f) => {
                  try { const nid = await createCustomer(orgId, f); await reloadCustomers(); setPartnerId(nid); setQuickAdd(false); } catch (err) { setError(friendlyError(err)); }
                }} />
            )}
            {partnerId && (
              <>
                <label>Số phiếu bán (nếu có)<input value={invoice} maxLength={60} onChange={(e) => setInvoice(e.target.value)} /></label>
                <div className="pair">
                  <button type="button" className={collectMode === 'full' ? 'primary' : 'secondary'} onClick={() => setCollectMode('full')}>Thu đủ ngay</button>
                  <button type="button" className={collectMode === 'none' ? 'primary' : 'secondary'} onClick={() => setCollectMode('none')}>Chưa thu (nợ)</button>
                </div>
                <button type="button" className={collectMode === 'part' ? 'primary' : 'secondary'} onClick={() => setCollectMode('part')}>Thu một phần</button>
                {collectMode === 'part' && <label>Đã thu (đ)<input value={partText} inputMode="numeric" onChange={(e) => setPartText(e.target.value)} /></label>}
                {collectMode !== 'none' && (
                  <label>Hình thức thu
                    <select value={method} onChange={(e) => setMethod(e.target.value as 'cash' | 'transfer')}>
                      <option value="cash">Tiền mặt</option>
                      <option value="transfer">Chuyển khoản</option>
                    </select>
                  </label>
                )}
                {(() => {
                  const part = parseNumber(partText);
                  const got = collectMode === 'full' ? (a ?? 0) : collectMode === 'none' ? 0 : part === null || Number.isNaN(part) ? 0 : part;
                  const owed = Math.max(0, (a ?? 0) - got);
                  return <p className={owed > 0 ? 'msg warn' : 'msg ok'} role="status">{owed > 0 ? `Khách còn nợ: ${formatMoney(owed)}` : 'Khách đã thanh toán đủ, không còn nợ.'}</p>;
                })()}
                <label>
                  Hạn thu tiền (bạn nhập)
                  <input type="date" value={due} min={date} onChange={(e) => setDue(e.target.value)} />
                  <small>Ngày khách phải trả hết nợ; để trống nếu không có hạn (app sẽ không nhắc quá hạn).</small>
                </label>
              </>
            )}
          </fieldset>
        )}
        <label>
          {editing ? 'Người mua, ghi chú (không bắt buộc)' : 'Ghi chú (không bắt buộc; bán lẻ không ghi khách thì ghi người mua ở đây)'}
          <input value={buyer} onChange={(e) => setBuyer(e.target.value)} />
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
