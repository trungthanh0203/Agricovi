import { CycleSelect } from './CycleSelect';
import { WithdrawalNotice } from './WithdrawalNotice';
import { needleMessage, validReason, withdrawalMessage } from '../lib/withdrawalLogic';
import { useEffect, useMemo, useRef, useState } from 'react';
import { friendlyError } from '../lib/errors';
import { todayLocal, useOnline } from '../lib/hooks';
import { formatMoney, formatQty, parseNumber } from '../lib/inventory';
import { createCustomer, listCustomers, type Customer } from '../lib/partners';
import { putLocal } from '../lib/serverWrite';
import { useTable } from '../lib/tables';
import { fetchOrderContext, normPhone, recordOrderSale, type OrderContext } from '../lib/webSite';
import { useCycleTitle } from '../lib/useCycleTitle';

interface Line { itemId: string; name: string; unit: string | null; cycleId: string; qty: string; amount: string }

/**
 * Ghi doanh thu cho đơn đã giao/hoàn tất (G2-5 R4). Điền sẵn từ đơn: vụ (theo sản phẩm niêm yết), số kg, số tiền, khách (nối khách trùng
 * số điện thoại hoặc tạo từ người nhận), số phiếu = mã đơn, số đã thu theo tình trạng thanh toán. Mỗi vụ là một lần bán. Phí giao mặc định không cộng.
 * Chỉ người có quyền sửa Doanh thu dùng (máy chủ kiểm lại).
 */
export function OrderSaleForm({ orderId, onClose, onDone }: { orderId: string; onClose: () => void; onDone: () => void }) {
  const titleOf = useCycleTitle();
  const online = useOnline();
  const cyclesAll = useTable('cycles');
  const areasAll = useTable('areas');
  const withdrawals = useTable('withdrawals');
  const incidents = useTable('incidents');
  const [reasons, setReasons] = useState<Record<string, string>>({});   // lý do vẫn bán khi còn cách ly, theo từng vụ
  const [lineArea, setLineArea] = useState<Record<string, string>>({});   // phân khu đã chọn cho từng dòng ('' = chưa chọn)
  const [ctx, setCtx] = useState<OrderContext | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [partnerId, setPartnerId] = useState(''); // '' = tạo khách mới từ người nhận
  const [invoice, setInvoice] = useState('');
  const [date, setDate] = useState(todayLocal());
  const [mode, setMode] = useState<'full' | 'none' | 'part'>('full');
  const [partText, setPartText] = useState('');
  const [method, setMethod] = useState<'cash' | 'transfer'>('transfer');
  const [due, setDue] = useState(''); // hạn thu tiền do người dùng tự nhập
  const [withShip, setWithShip] = useState(false);
  const [again, setAgain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ total: number; collected: number; count: number } | null>(null);
  const saleIds = useRef(new Map<string, string>()); // mã lần bán theo vụ: thử lại không tạo trùng

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const c = await fetchOrderContext(orderId);
        const cust = await listCustomers(c.organization_id).catch(() => [] as Customer[]);
        if (!alive) return;
        setCtx(c);
        setCustomers(cust.filter((x) => x.is_active));
        setInvoice(c.code);
        setLines(c.items.map((i) => {
          const q = i.agreed_quantity ?? i.quantity;
          const isKg = (i.unit ?? i.listing_unit ?? '').toLowerCase() === 'kg';
          return { itemId: i.id, name: i.name, unit: i.unit, cycleId: i.cycle_id ?? '', qty: isKg ? String(q) : '', amount: i.unit_price != null ? String(Math.round(i.unit_price * q)) : '' };
        }));
        const hit = cust.find((x) => x.is_active && normPhone(x.phone) !== '' && normPhone(x.phone) === normPhone(c.recipient_phone));
        setPartnerId(hit?.id ?? '');
        setMode(c.payment_status === 'paid' ? 'full' : c.payment_status === 'partial' ? 'part' : 'none');
        setAgain(false);
      } catch (e) { if (alive) setError(friendlyError(e)); }
    })();
    return () => { alive = false; };
  }, [orderId]);

  const cycles = useMemo(() => cyclesAll.filter((c) => c.owner_org_id === ctx?.organization_id), [cyclesAll, ctx]);
  const topOf = (areaId: string) => areasAll.find((a) => a.id === areaId)?.parent_id ?? areaId;
  const tops = areasAll.filter((a) => a.organization_id === ctx?.organization_id && !a.parent_id).sort((x, y) => x.name.localeCompare(y.name, 'vi'));
  /** Phân khu của dòng: đã chọn, hoặc suy ra từ vụ đã điền sẵn theo sản phẩm niêm yết */
  const areaOfLine = (l: Line) => lineArea[l.itemId] ?? (l.cycleId ? topOf(cyclesAll.find((c) => c.id === l.cycleId)?.area_id ?? '') : '');
  const cyclesOfLine = (l: Line) => { const a = areaOfLine(l); return a === '' ? [] : a === 'all' ? cycles : cycles.filter((c) => topOf(c.area_id) === a); };
  const cycleName = (id: string) => { const c = cycles.find((x) => x.id === id); return c ? titleOf(c) : '—'; };

  if (!ctx) {
    return (
      <div className="card">
        {error ? <p className="msg error" role="alert">{error}</p> : <p className="muted">Đang tải…</p>}
        <button className="secondary" onClick={onClose}>Đóng</button>
      </div>
    );
  }

  const goods = lines.reduce((s, l) => s + (parseNumber(l.amount) || 0), 0);
  const total = goods + (withShip ? ctx.shipping_fee : 0);
  const part = parseNumber(partText);
  const collectedTotal = mode === 'full' ? total : mode === 'none' ? 0 : part === null || Number.isNaN(part) ? 0 : part;
  const owed = Math.max(0, total - collectedTotal);
  const blocked = (cycleId: string) => withdrawalMessage(withdrawals.find((r) => r.cycle_id === cycleId)?.items, date) !== null || needleMessage(incidents, cycleId) !== null;
  const lineCycles = [...new Set(lines.map((l) => l.cycleId).filter(Boolean))];

  async function submit() {
    setError(null);
    if (!ctx) return;
    if (ctx.sales.length > 0 && !again) return setError('Đơn này đã được ghi doanh thu trước đó. Hãy tích ô xác nhận nếu vẫn muốn ghi thêm (ví dụ đơn có hàng của vụ khác).');
    // gom theo vụ: mỗi vụ một lần bán
    const groups = new Map<string, { qty: number; amount: number }>();
    for (const l of lines) {
      const q = parseNumber(l.qty);
      const a = parseNumber(l.amount);
      if (!l.cycleId) return setError(`Hãy chọn vụ cho dòng "${l.name}".`);
      if (q === null || Number.isNaN(q) || q <= 0) return setError(`Hãy nhập số kg (lớn hơn 0) cho dòng "${l.name}".`);
      if (a === null || Number.isNaN(a) || a < 0 || !Number.isInteger(a)) return setError(`Số tiền của dòng "${l.name}" phải là số đồng không có phần lẻ.`);
      const g = groups.get(l.cycleId) ?? { qty: 0, amount: 0 };
      g.qty += q;
      g.amount += a;
      groups.set(l.cycleId, g);
    }
    for (const cycleId of groups.keys()) {
      if (blocked(cycleId) && !validReason(reasons[cycleId] ?? '')) return setError(`Vụ ${cycleName(cycleId)} còn trong thời gian cách ly: hãy ghi lý do vẫn bán vào ngày này (ít nhất 3 ký tự), hoặc đổi sang ngày đã hết cách ly.`);
    }
    if (withShip && ctx.shipping_fee > 0) { const first = groups.values().next().value as { qty: number; amount: number }; first.amount += ctx.shipping_fee; }
    if (!Number.isInteger(collectedTotal) || collectedTotal < 0 || collectedTotal > total) return setError('Số tiền đã thu phải là số đồng không âm và không lớn hơn tổng tiền.');
    if (date > todayLocal()) return setError('Ngày bán không được sau ngày hôm nay.');
    if (due && due < date) return setError('Hạn thu tiền không được trước ngày bán.');
    setBusy(true);
    try {
      let pid = partnerId;
      if (!pid) pid = await createCustomer(ctx.organization_id, { name: ctx.recipient, phone: ctx.recipient_phone, note: `Từ đơn website ${ctx.code}` });
      let left = collectedTotal;
      let sold = 0;
      for (const [cycleId, g] of groups) {
        const take = Math.min(left, g.amount);
        left -= take;
        let sid = saleIds.current.get(cycleId);
        if (!sid) { sid = crypto.randomUUID(); saleIds.current.set(cycleId, sid); }
        const row = await recordOrderSale({
          orderId, saleId: sid, orgId: ctx.organization_id, cycleId, date, quantity: g.qty, amount: g.amount, partnerId: pid,
          invoiceNo: groups.size > 1 ? `${invoice}-${sold + 1}` : invoice, dueDate: due || null, collected: take, method,
          withdrawalReason: blocked(cycleId) ? reasons[cycleId] : undefined,
        });
        await putLocal('sales_records', row);
        sold++;
      }
      setDone({ total, collected: collectedTotal, count: groups.size });
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="card">
        <h2>Đã ghi doanh thu</h2>
        <p className="msg ok" role="status">Đã ghi {done.count} lần bán, tổng {formatMoney(done.total)}, đã thu {formatMoney(done.collected)}.</p>
        {done.total - done.collected > 0 && <p className="msg warn" role="status">Khách còn nợ {formatMoney(done.total - done.collected)}. Xem ở Báo cáo → Công nợ → Phải thu.</p>}
        <button className="primary" onClick={onDone}>Xong</button>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Ghi doanh thu cho đơn {ctx.code}</h2>
      {ctx.sales.length > 0 && (
        <div className="msg warn" role="alert">
          <p style={{ margin: 0 }}>Đơn này đã được ghi doanh thu {ctx.sales.length} lần. Ghi thêm có thể làm doanh thu bị tính hai lần.</p>
          <label className="check"><input type="checkbox" checked={again} onChange={(e) => setAgain(e.target.checked)} /> Tôi hiểu, vẫn ghi thêm</label>
        </div>
      )}
      <div className="inline-form">
        <label>Ngày bán<input type="date" value={date} max={todayLocal()} onChange={(e) => setDate(e.target.value)} /></label>

        {lines.map((l) => (
          <div className="member" key={l.itemId}>
            <strong>{l.name}</strong>{l.unit && <span className="muted"> (đơn đặt tính theo {l.unit})</span>}
            {tops.length > 0 && (
              <label>Phân khu
                <select value={areaOfLine(l)} onChange={(e) => { setLineArea((m) => ({ ...m, [l.itemId]: e.target.value })); setLines((s) => s.map((x) => (x.itemId === l.itemId ? { ...x, cycleId: '' } : x))); }}>
                  <option value="" disabled>Chọn phân khu</option>
                  <option value="all">Tất cả phân khu</option>
                  {tops.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </label>
            )}
            {(tops.length === 0 || areaOfLine(l) !== '') && (
              <CycleSelect label="Vụ" cycles={tops.length === 0 ? cycles : cyclesOfLine(l)} value={l.cycleId} emptyLabel="— Chọn vụ —"
                onChange={(v) => setLines((s) => s.map((x) => (x.itemId === l.itemId ? { ...x, cycleId: v } : x)))}
                labelOf={(id) => { const c = cycles.find((x) => x.id === id); return c ? titleOf(c) : ''; }} />
            )}
            <div className="pair">
              <label>Số kg<input value={l.qty} inputMode="decimal" onChange={(e) => setLines((s) => s.map((x) => (x.itemId === l.itemId ? { ...x, qty: e.target.value } : x)))} /></label>
              <label>Số tiền (đ)<input value={l.amount} inputMode="numeric" onChange={(e) => setLines((s) => s.map((x) => (x.itemId === l.itemId ? { ...x, amount: e.target.value } : x)))} /></label>
            </div>
            {!l.cycleId && <small className="warn">Không suy ra được vụ từ sản phẩm niêm yết, hãy chọn vụ đã sản xuất hàng này.</small>}
          </div>
        ))}
        {lineCycles.filter(blocked).map((id) => (
          <div key={id}>
            <strong>{cycleName(id)}</strong>
            <WithdrawalNotice cycleId={id} date={date} reason={reasons[id] ?? ''} onReason={(v) => setReasons((m) => ({ ...m, [id]: v }))} />
          </div>
        ))}
        {ctx.shipping_fee > 0 && (
          <label className="check"><input type="checkbox" checked={withShip} onChange={(e) => setWithShip(e.target.checked)} /> Cộng phí giao hàng {formatMoney(ctx.shipping_fee)} vào doanh thu</label>
        )}

        <label>Khách hàng
          <select value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
            <option value="">+ Tạo khách mới từ người nhận ({ctx.recipient})</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}{normPhone(c.phone) === normPhone(ctx.recipient_phone) ? ' (trùng số điện thoại)' : ''}</option>)}
          </select>
        </label>
        <label>Số phiếu<input value={invoice} maxLength={50} onChange={(e) => setInvoice(e.target.value)} /></label>

        <div className="pair">
          <button type="button" className={mode === 'full' ? 'primary' : 'secondary'} onClick={() => setMode('full')}>Thu đủ</button>
          <button type="button" className={mode === 'none' ? 'primary' : 'secondary'} onClick={() => setMode('none')}>Chưa thu (nợ)</button>
        </div>
        <button type="button" className={mode === 'part' ? 'primary' : 'secondary'} onClick={() => setMode('part')}>Thu một phần</button>
        {mode === 'part' && <label>Đã thu (đ)<input value={partText} inputMode="numeric" onChange={(e) => setPartText(e.target.value)} /></label>}
        {mode !== 'none' && (
          <label>Hình thức thu
            <select value={method} onChange={(e) => setMethod(e.target.value as 'cash' | 'transfer')}>
              <option value="transfer">Chuyển khoản</option>
              <option value="cash">Tiền mặt</option>
            </select>
          </label>
        )}
        <label>
          Hạn thu tiền (bạn nhập)
          <input type="date" value={due} min={date} onChange={(e) => setDue(e.target.value)} />
          <small>Để trống nếu không có hạn (app sẽ không nhắc quá hạn).</small>
        </label>

        <p className={owed > 0 ? 'msg warn' : 'msg ok'} role="status">
          Tổng ghi doanh thu: <strong>{formatMoney(total)}</strong>{lines.length > 0 && ` (${formatQty(lines.reduce((s, l) => s + (parseNumber(l.qty) || 0), 0))} kg)`} · {owed > 0 ? `khách còn nợ ${formatMoney(owed)}` : 'khách đã thanh toán đủ'}
        </p>
        {error && <p className="msg error" role="alert">{error}</p>}
        <div className="btnrow">
          <button type="button" className="primary" disabled={busy || !online} onClick={() => void submit()}>{busy ? 'Đang lưu…' : 'Ghi doanh thu'}</button>
          <button type="button" className="secondary" onClick={onClose}>Hủy</button>
        </div>
        <small className="muted">Vụ: {lines.map((l) => cycleName(l.cycleId)).join(', ')}. Mỗi vụ được ghi thành một lần bán.</small>
      </div>
    </div>
  );
}

