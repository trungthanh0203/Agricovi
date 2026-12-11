import { Fragment } from 'react';
import { Collapsible } from './Collapsible';
import { costParts, cycleStatsCsv, kg, money, statGroups } from '../lib/cycleStatsReport';
import { downloadCsv } from '../lib/summary';
import type { CycleJumpSection } from '../lib/cycleJump';
import { ProportionBar } from './charts';
import { shortMoney } from './HomeStats';
import { AREA_UNITS, fmtArea, getAreaUnit } from '../lib/areaUnits';
import { budgetTone, pctOf, profitPending, profitPendingText, statWarnings, type CycleStat } from '../lib/cycleStatsLogic';

function Tile({ label, value, tone, title, onClick }: { label: string; value: string; tone?: 'ok' | 'bad' | 'info' | 'neutral'; title?: string; onClick?: () => void }) {
  if (!onClick) return <div className={`mini-kpi ${tone ?? 'neutral'}`} title={title}><span>{label}</span><strong>{value}</strong></div>;
  return (
    <button type="button" className={`mini-kpi tappable ${tone ?? 'neutral'}`} title={title} onClick={onClick} aria-label={`${label} ${value}. Xem chi tiết`}>
      <span>{label} ›</span><strong>{value}</strong>
    </button>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return <div className="stat-row"><span>{label}</span><strong>{value}</strong></div>;
}

function Plan({ label, pct, text }: { label: string; pct: number; text: string }) {
  const tone = label.startsWith('Ngân sách') ? budgetTone(pct) : 'ok';
  return (
    <div className="plan-line">
      <span>{label}: <strong>{pct}%</strong> <span className="muted">({text})</span></span>
      <div className="progress" role="progressbar" aria-valuenow={Math.min(pct, 100)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <i style={{ width: `${Math.min(100, pct)}%`, background: `var(--c-${tone})` }} />
      </div>
    </div>
  );
}

/**
 * Dòng thống kê của một vụ trong danh sách mùa vụ (D93): 4 số chính (Chi phí · Thu hoạch · Doanh thu · Lãi/lỗ), thanh so với kế hoạch
 * (ngân sách, sản lượng), và "Xem thêm" chia nhóm Chi phí / Sản lượng / Hiệu quả / Tiến độ và công / Tiền chưa thu. Chỉ hiện số người xem có quyền.
 */
export function CycleStatsStrip({ s, countUnit = 'cây', areaLabel = 'Diện tích trồng', report, canOpen, onOpen }: {
  s: CycleStat; countUnit?: string; areaLabel?: string;
  /** Tên file và các dòng giới thiệu vụ ở đầu file khi bấm "Xuất báo cáo" */
  report: { fileName: string; info: [string, string][] };
  /** Mục nào người xem mở được; bấm ô tương ứng thì sang trang đó, lọc theo vụ này */
  canOpen?: (section: CycleJumpSection) => boolean; onOpen?: (section: CycleJumpSection) => void;
}) {
  const open = (section: CycleJumpSection) => (onOpen && canOpen?.(section) ? () => onOpen(section) : undefined);
  const budgetPct = pctOf(s.cost_total, s.budget_amount);
  const yieldPct = pctOf(s.harvest_net, s.target_yield_kg);
  const warns = statWarnings(s);
  // năng suất theo diện tích: đơn vị người dùng chọn (m² thì tính trên 1.000 m²)
  const unitId = getAreaUnit();
  const unit = AREA_UNITS.find((u) => u.id === unitId) ?? AREA_UNITS[0]!;
  const f = unit.id === 'm2' ? 1 : unit.m2 / 1000;
  const perLabel = unit.id === 'm2' ? '1.000 m²' : unit.short;
  const labels = { countUnit, areaLabel };
  return (
    <div className="cycle-stats">
      <div className="mini-kpis">
        {s.cost_total !== null && <Tile label="Chi phí" value={shortMoney(s.cost_total)} tone="bad" title={money(s.cost_total)} onClick={open('expense')} />}
        {s.harvest_net !== null && <Tile label="Thu hoạch" value={kg(s.harvest_net)} tone="info" onClick={open('harvest')} />}
        {s.revenue !== null && <Tile label="Doanh thu" value={shortMoney(s.revenue)} tone="ok" title={money(s.revenue)} onClick={open('sales')} />}
        {s.profit !== null && profitPending(s) && <Tile label="Lãi / lỗ" value={(s.seasons ?? 0) > 0 ? 'Xem từng mùa' : s.partial_out ? 'Chưa xuất hết' : 'Chưa bán'} tone="info" title={profitPendingText(s)} />}
        {s.profit !== null && !profitPending(s) && <Tile label={s.profit >= 0 ? 'Lãi tạm tính' : 'Lỗ tạm tính'} value={shortMoney(Math.abs(s.profit))} tone={s.profit >= 0 ? 'ok' : 'bad'} title={money(s.profit)} />}
      </div>
      {s.partial_out && <p className="muted yield-line">{profitPendingText(s)}.</p>}
      {(s.open_incidents ?? 0) > 0 && <p className="yield-line"><span className="pill warn">Sự cố</span> {s.open_incidents} đang mở{(s.overdue_actions ?? 0) > 0 ? `, ${s.overdue_actions} việc khắc phục quá hạn` : ''}</p>}
      {s.yield_per_1000m2 !== null && <p className="muted yield-line">Năng suất: <strong>{kg(s.yield_per_1000m2 * f)}/{perLabel}</strong>{s.area_m2 !== null ? ` · diện tích ${fmtArea(s.area_m2, unitId)}` : ''}</p>}
      <Collapsible inline title="Thống kê số liệu chi tiết" summary={warns.length > 0 ? `${warns.length} lưu ý` : undefined} warn={warns.length > 0}>
        {statGroups(s, labels).map((g) => (
          <Fragment key={g.title}>
            <h3 className="sub">{g.title}</h3>
            {g.title === 'Chi phí' && (
              <ProportionBar format={money} ariaLabel="Cơ cấu chi phí của vụ"
                segments={(costParts(s) ?? []).map(([label, value], i) => ({ label, value, tone: (['info', 'warn', 'other'] as const)[i]! }))} />
            )}
            {g.rows.map(([label, value]) => <Row key={label} label={label} value={value} />)}
          </Fragment>
        ))}
        {warns.length > 0 && <div className="msg warn" role="status">{warns.map((w) => <p key={w}>{w}</p>)}</div>}
        <button type="button" className="secondary" onClick={() => downloadCsv(report.fileName, cycleStatsCsv(s, report.info, labels))}>Xuất báo cáo</button>
      </Collapsible>
      {budgetPct !== null && s.budget_amount !== null && s.cost_total !== null && <Plan label="Ngân sách đã dùng" pct={budgetPct} text={`${shortMoney(s.cost_total)} / ${shortMoney(s.budget_amount)}`} />}
      {yieldPct !== null && s.target_yield_kg !== null && s.harvest_net !== null && <Plan label="Sản lượng so với dự kiến" pct={yieldPct} text={`${kg(s.harvest_net)} / ${kg(s.target_yield_kg)}`} />}
    </div>
  );
}
