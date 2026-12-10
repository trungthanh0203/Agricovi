import { fmtDate } from '../lib/dates';
import { formatQty } from '../lib/inventory';
import { autoSplit, type LotOptions } from '../lib/saleLots';
import { Collapsible } from './Collapsible';

/** Ô chọn lô trong form bán hàng: nhập số kg lấy từ từng lô, hoặc bấm tự chia (lô thu trước lấy trước). Không bắt buộc. */
export function SaleLotFields({ options, values, onChange, quantity }: {
  options: LotOptions; values: Record<string, string>; onChange: (v: Record<string, string>) => void; quantity: number | null;
}) {
  const shown = options.lots.filter((l) => l.net - l.used > 0.0005 || values[l.harvest_id]);
  if (options.lots.length === 0) return <p className="muted">Vụ này chưa có phiếu thu hoạch nên chưa gắn được lô.</p>;
  const picked = Object.values(values).filter((v) => v.trim()).length;
  return (
    <Collapsible inline title="Lấy từ lô nào" summary={picked > 0 ? `đã chọn ${picked} lô` : 'chưa chọn · cần để truy xuất'}>
      {shown.length === 0 && <p className="muted">Các lô của vụ này đã bán hết.</p>}
      {shown.length > 0 && quantity !== null && quantity > 0 && (
        <button type="button" className="secondary" onClick={() => onChange(autoSplit(options.lots, quantity))}>Tự chia {formatQty(quantity)} kg vào lô</button>
      )}
      {shown.map((l) => (
        <label key={l.harvest_id}>
          {l.lot_code ?? 'Lô chưa có mã'} · thu {fmtDate(l.harvested_at.slice(0, 10))}{l.grade ? ` · loại ${l.grade}` : ''} · còn {formatQty(Math.max(0, l.net - l.used))} kg
          <input value={values[l.harvest_id] ?? ''} inputMode="decimal" placeholder="Số kg lấy từ lô này" onChange={(e) => onChange({ ...values, [l.harvest_id]: e.target.value })} />
        </label>
      ))}
    </Collapsible>
  );
}
