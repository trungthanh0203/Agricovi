import { shortMoney } from '../components/HomeStats';
import { AREA_UNITS, fmtArea, getAreaUnit } from './areaUnits';
import { budgetTone, pctOf, profitPending, profitPendingText, statWarnings, type CycleStat } from './cycleStatsLogic';
import { toCsv } from './logbook/csv';

/**
 * "Thống kê số liệu chi tiết" của một vụ: MỘT nơi dựng các dòng số liệu, dùng cho cả màn hình và file Excel (CSV)
 * để hai bên không lệch nhau. Số nào người xem không có quyền (null) thì không có dòng.
 */
export const money = (n: number) => `${Math.round(n).toLocaleString('vi-VN')} đ`;
export const kg = (n: number) => `${n.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} kg`;

export interface StatGroup { title: string; rows: [string, string][] }
export interface StatLabels { countUnit: string; areaLabel: string }

/** Cơ cấu chi phí (màn hình vẽ thanh tỉ lệ, file ghi thành dòng) */
export function costParts(s: CycleStat): [string, number][] | null {
  if (s.cost_total === null || s.cost_material === null || s.cost_labor === null || s.cost_other === null) return null;
  return [['Vật tư đã dùng', s.cost_material], ['Tiền công', s.cost_labor], ['Chi khác', s.cost_other]];
}

export function statGroups(s: CycleStat, { countUnit, areaLabel }: StatLabels): StatGroup[] {
  // năng suất theo diện tích: đơn vị người dùng chọn (m² thì tính trên 1.000 m²)
  const unitId = getAreaUnit();
  const unit = AREA_UNITS.find((u) => u.id === unitId) ?? AREA_UNITS[0]!;
  const f = unit.id === 'm2' ? 1 : unit.m2 / 1000;
  const per = unit.id === 'm2' ? '1.000 m²' : unit.short;
  const lossPct = s.harvest_gross && s.harvest_gross > 0 && s.harvest_loss !== null ? Math.round((s.harvest_loss / s.harvest_gross) * 1000) / 10 : null;
  const out: StatGroup[] = [];
  const group = (title: string, rows: ([string, string] | null | false)[]) => out.push({ title, rows: rows.filter((r): r is [string, string] => !!r) });

  if (costParts(s)) group('Chi phí', [
    ['Tổng chi phí', money(s.cost_total!)],
    (s.orchard_depreciation ?? 0) > 0 && ['Trong đó khấu hao đầu tư vườn cây', money(s.orchard_depreciation!)],
  ]);
  if ((s.capital_total ?? 0) > 0 && s.cycle_mode === 'perennial') group('Đầu tư vườn cây', [
    ['Tổng chi phí đầu tư', money(s.capital_total!)],
    s.depreciated_to_date !== null && s.depreciated_to_date !== undefined && ['Đã khấu hao đến nay', money(s.depreciated_to_date)],
    (s.seasons ?? 0) > 0 && ['Số mùa vụ đã mở', String(s.seasons)],
  ]);
  if (s.harvest_net !== null || s.sold !== null) group('Sản lượng', [
    s.harvest_gross !== null && ['Thu hoạch gộp', kg(s.harvest_gross)],
    s.harvest_loss !== null && ['Hao hụt', `${kg(s.harvest_loss)}${lossPct !== null ? ` (${lossPct}%)` : ''}`],
    s.harvest_net !== null && ['Thu hoạch sau hao hụt', kg(s.harvest_net)],
    s.sold !== null && ['Đã bán', kg(s.sold)],
    s.unsold !== null && ['Còn tồn chưa bán', `${kg(Math.max(0, s.unsold))}${s.avg_price !== null && s.unsold > 0 ? ` (ước ${shortMoney(s.unsold * s.avg_price)} theo giá bán TB)` : ''}`],
    s.avg_price !== null && ['Giá bán trung bình', `${money(s.avg_price)}/kg`],
  ]);
  if (s.cost_per_kg !== null || s.profit_per_kg !== null) group('Hiệu quả', [
    s.cost_per_kg !== null && [s.status === 'active' ? 'Giá thành mỗi kg (tạm tính, vụ còn đang thu)' : 'Giá thành mỗi kg', `${money(s.cost_per_kg)}/kg`],
    s.profit_per_kg !== null && [s.profit_per_kg >= 0 ? 'Lãi mỗi kg' : 'Lỗ mỗi kg', `${money(Math.abs(s.profit_per_kg))}/kg`],
  ]);
  if (s.area_m2 !== null) group('Diện tích và năng suất', [
    [areaLabel, fmtArea(s.area_m2, unitId)],
    s.plant_count !== null && [`Số ${countUnit}`, `${s.plant_count.toLocaleString('vi-VN')}${s.density_per_1000m2 !== null ? ` (${s.density_per_1000m2.toLocaleString('vi-VN')} ${countUnit}/1.000 m²)` : ''}`],
    !!s.variety && ['Giống', s.variety],
    s.yield_per_1000m2 !== null && [`Năng suất / ${per}`, kg(s.yield_per_1000m2 * f)],
    s.kg_per_plant !== null && ['Thu hoạch mỗi cây', kg(s.kg_per_plant)],
    s.cost_per_1000m2 !== null && [`Chi phí / ${per}`, money(s.cost_per_1000m2 * f)],
    s.revenue_per_1000m2 !== null && [`Doanh thu / ${per}`, money(s.revenue_per_1000m2 * f)],
    s.profit_per_1000m2 !== null && [s.profit_per_1000m2 >= 0 ? `Lãi / ${per}` : `Lỗ / ${per}`, money(Math.abs(s.profit_per_1000m2 * f))],
  ]);
  if (s.labor_hours !== null) group('Tiến độ và công', [
    s.days_elapsed !== null && s.days_planned !== null && ['Số ngày đã chạy', `${s.days_elapsed}/${s.days_planned} ngày`],
    s.delay_days !== null && s.delay_days > 0 && ['Đang trễ tiến độ', `${s.delay_days} ngày`],
    ['Giờ công', `${s.labor_hours.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} giờ`],
    s.workers !== null && ['Số người đã làm', String(s.workers)],
    s.logs !== null && ['Số nhật ký việc', String(s.logs)],
  ]);
  if (s.receivable !== null && s.receivable > 0) group('Tiền chưa thu', [['Khách còn nợ của vụ này', money(s.receivable)]]);
  return out;
}

/** File Excel (CSV): thông tin vụ, số tổng quan, toàn bộ số liệu chi tiết và các lưu ý */
export function cycleStatsCsv(s: CycleStat, info: [string, string][], labels: StatLabels): string {
  const rows: string[][] = [];
  const add = (g: string, list: [string, string][]) => list.forEach(([label, value]) => rows.push([g, label, value]));
  add('Thông tin vụ', info);

  const overview: [string, string][] = [];
  if (s.cost_total !== null) overview.push(['Chi phí', money(s.cost_total)]);
  if (s.harvest_net !== null) overview.push(['Thu hoạch', kg(s.harvest_net)]);
  if (s.revenue !== null) overview.push(['Doanh thu', money(s.revenue)]);
  if (s.profit !== null) overview.push(profitPending(s) ? ['Lãi / lỗ', profitPendingText(s)] : [s.profit >= 0 ? 'Lãi tạm tính' : 'Lỗ tạm tính', money(Math.abs(s.profit))]);
  const budgetPct = pctOf(s.cost_total, s.budget_amount);
  if (budgetPct !== null && s.budget_amount !== null && s.cost_total !== null) overview.push(['Ngân sách đã dùng', `${budgetPct}% (${money(s.cost_total)} / ${money(s.budget_amount)})${budgetTone(budgetPct) === 'bad' ? ', vượt ngân sách' : ''}`]);
  const yieldPct = pctOf(s.harvest_net, s.target_yield_kg);
  if (yieldPct !== null && s.target_yield_kg !== null && s.harvest_net !== null) overview.push(['Sản lượng so với dự kiến', `${yieldPct}% (${kg(s.harvest_net)} / ${kg(s.target_yield_kg)})`]);
  if ((s.open_incidents ?? 0) > 0) overview.push(['Sự cố đang mở', String(s.open_incidents)]);
  if ((s.overdue_actions ?? 0) > 0) overview.push(['Việc khắc phục quá hạn', String(s.overdue_actions)]);
  add('Tổng quan', overview);

  for (const g of statGroups(s, labels)) {
    if (g.title === 'Chi phí') add(g.title, (costParts(s) ?? []).map(([label, v]) => [label, money(v)]));
    add(g.title, g.rows);
  }
  statWarnings(s).forEach((w, i) => rows.push(['Lưu ý', String(i + 1), w]));
  return toCsv(['Nhóm', 'Chỉ tiêu', 'Giá trị'], rows);
}
