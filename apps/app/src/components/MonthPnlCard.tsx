import { useEffect, useState } from 'react';
import { cachedMonthPnl, fetchMonthPnl, type MonthPnl } from '../lib/monthPnl';
import { useTable } from '../lib/tables';

const money = (n: number) => `${n.toLocaleString('vi-VN')} đ`;

/** "▲ 12%" so với tháng trước; tăng là tốt hay xấu tùy khoản (thu tăng tốt, chi tăng xấu). Tháng trước bằng 0 thì không so. */
function Change({ cur, prev, upIsGood }: { cur: number; prev: number; upIsGood: boolean }) {
  if (prev <= 0) return null;
  const pct = Math.round(((cur - prev) / prev) * 100);
  if (pct === 0) return <span className="muted">bằng tháng trước</span>;
  return <span className={(pct > 0) === upIsGood ? 'pnl-good' : 'pnl-bad'}>{pct > 0 ? '▲' : '▼'} {Math.abs(pct).toLocaleString('vi-VN')}%</span>;
}

/** Thẻ Trang chủ: tháng này cả cơ sở thu, chi, lãi hay lỗ. Chỉ đặt cho người xem được Chi phí, Doanh thu và Tiền công. */
export function MonthPnlCard({ orgId }: { orgId: string }) {
  const [data, setData] = useState<{ org: string; p: MonthPnl } | null>(null);
  const expenses = useTable('expenses');
  const sales = useTable('sales');

  useEffect(() => {
    const saved = cachedMonthPnl(orgId);
    setData(saved ? { org: orgId, p: saved } : null);
    if (!navigator.onLine) return;
    let alive = true;
    fetchMonthPnl(orgId).then((p) => { if (alive) setData({ org: orgId, p }); }).catch(() => undefined); // lỗi (hoặc máy chủ chưa cập nhật) thì không hiện thẻ
    return () => { alive = false; };
  }, [orgId, expenses.length, sales.length]);

  if (!data || data.org !== orgId) return null;
  const { month, cur, prev, year } = data.p;
  const [y, m] = month.split('-');
  const parts: [string, number][] = [
    ['Vật tư đã dùng', cur.material],
    ['Tiền công (lương, khoán)', cur.labor],
    ['Thu mua từ hộ', cur.purchase],
    ['Chi khác (điện nước, thuê đất…)', cur.other],
  ];
  return (
    <div className="card pnl">
      <h2>Tháng {Number(m)}/{y}: {cur.profit < 0 ? 'đang lỗ' : 'đang lãi'}</h2>
      <div className="pnl-row">
        <span>Thu (bán hàng)</span>
        <strong>{money(cur.revenue)}</strong>
        <Change cur={cur.revenue} prev={prev.revenue} upIsGood />
      </div>
      <div className="pnl-row">
        <span>Chi</span>
        <strong>{money(cur.cost)}</strong>
        <Change cur={cur.cost} prev={prev.cost} upIsGood={false} />
      </div>
      {parts.filter(([, v]) => v !== 0).map(([label, v]) => (
        <div className="pnl-row sub" key={label}>
          <span>{label}</span>
          <span>{money(v)}</span>
        </div>
      ))}
      <div className="pnl-row total">
        <span>{cur.profit < 0 ? 'Lỗ' : 'Lãi'}</span>
        <strong className={cur.profit < 0 ? 'pnl-bad' : 'pnl-good'}>{money(Math.abs(cur.profit))}</strong>
        <span className="muted">tháng trước {prev.profit < 0 ? 'lỗ' : 'lãi'} {money(Math.abs(prev.profit))}</span>
      </div>
      <p>Từ đầu năm: <strong className={year.profit < 0 ? 'pnl-bad' : 'pnl-good'}>{year.profit < 0 ? 'lỗ' : 'lãi'} {money(Math.abs(year.profit))}</strong></p>
      <p className="muted">
        Vật tư tính khi xuất dùng, không tính lúc mua.
        {cur.labor_estimated && ' Tiền công chưa chốt lương là số tạm tính.'}
        {cur.issues_missing_cost > 0 && ` Còn ${cur.issues_missing_cost} lần xuất vật tư chưa có giá nên chưa cộng vào.`}
        {cur.capital > 0 && ` Chưa tính ${money(cur.capital)} đầu tư vườn cây.`}
        {cur.revenue === 0 && ' Chưa tới đợt bán thì tháng bị lỗ là bình thường.'}
      </p>
    </div>
  );
}
