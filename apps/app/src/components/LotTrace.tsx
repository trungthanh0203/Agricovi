import { useState, type FormEvent } from 'react';
import { fmtDate } from '../lib/dates';
import { friendlyError } from '../lib/errors';
import { useOnline } from '../lib/hooks';
import { formatQty } from '../lib/inventory';
import { traceLot, type TraceBuyer, type TraceLot } from '../lib/saleLots';

function Buyers({ rows }: { rows: TraceBuyer[] }) {
  return (
    <table className="grid">
      <thead><tr><th>Khách</th><th className="num">Số kg</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.sale_id}>
            <td>
              <strong>{r.customer || 'Bán lẻ (không ghi tên)'}</strong>
              <span className="sub">{fmtDate(r.date)}{r.invoice_no ? ` · phiếu ${r.invoice_no}` : ''}{r.phone ? <> · <a href={`tel:${r.phone}`}>{r.phone}</a></> : null}</span>
            </td>
            <td className="num">{formatQty(Number(r.quantity))}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Tra lô: nhập mã lô hoặc số phiếu bán, ra lô đó từ vụ nào và đã bán cho ai (dùng khi cần thu hồi hàng). */
export function LotTrace({ orgId, onClose }: { orgId: string; onClose: () => void }) {
  const online = useOnline();
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<TraceLot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function search(e: FormEvent) {
    e.preventDefault();
    if (query.trim().length < 2) return setError('Hãy nhập ít nhất 2 ký tự của mã lô hoặc số phiếu bán.');
    setBusy(true); setError(null);
    try { setRows(await traceLot(orgId, query)); } catch (err) { setError(friendlyError(err)); } finally { setBusy(false); }
  }

  return (
    <section>
      <div className="menubar">
        <button className="menu-back" onClick={onClose}>‹ Doanh thu</button>
        <strong className="menu-cur">Tra lô</strong>
      </div>
      <form className="inline-form" onSubmit={search} noValidate>
        <label>Mã lô hoặc số phiếu bán<input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Ví dụ: L03" /></label>
        <button type="submit" className="primary" disabled={busy || !online}>{busy ? 'Đang tìm…' : 'Tìm'}</button>
      </form>
      {error && <p className="msg error" role="alert">{error}</p>}
      {rows?.length === 0 && <p className="muted">Không tìm thấy lô nào.</p>}
      {rows?.map((t) => {
        const sold = t.sales.reduce((s, r) => s + Number(r.quantity), 0);
        return (
          <div className="card" key={t.harvest_id}>
            <strong>{t.lot_code ?? 'Lô chưa có mã'}</strong>{t.voided && <span className="pill err">Phiếu thu đã hủy</span>}
            <p className="muted">{t.cycle} · {t.owner} · thu {fmtDate(t.harvested_at.slice(0, 10))} · {formatQty(Number(t.net))} kg{t.grade ? ` · loại ${t.grade}` : ''}</p>
            {t.sales.length > 0
              ? <><p>Đã bán {formatQty(sold)} kg cho:</p><Buyers rows={t.sales} /></>
              : <p className="muted">Chưa có lần bán nào gắn với lô này.</p>}
            {t.purchases.map((p, i) => (
              <p key={i}>HTX thu mua: <strong>{p.coop}</strong> · {formatQty(Number(p.quantity))} kg · {fmtDate(p.date)}{p.invoice_no ? ` · phiếu ${p.invoice_no}` : ''}</p>
            ))}
            {t.unlinked.length > 0 && (
              <>
                <p className="msg warn" role="status">Còn {t.unlinked.length} lần bán của vụ này chưa ghi lô, có thể gồm hàng của lô trên. Nếu cần thu hồi, hãy hỏi cả những khách này.</p>
                <Buyers rows={t.unlinked} />
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
