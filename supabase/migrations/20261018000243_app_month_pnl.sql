-- THẺ "THÁNG NÀY LÃI HAY LỖ" Ở TRANG CHỦ: thu, chi, lãi của CẢ cơ sở theo tháng, kèm tháng trước và cộng dồn từ đầu năm.
-- Cách tính giống tổng kết vụ: mua vật tư chưa là chi, XUẤT DÙNG mới tính; chi phí đầu tư vườn cây (is_capital) không vào lãi lỗ.
--  * Thu  = bán hàng + (hộ bán cho HTX theo phiếu thu mua).
--  * Chi  = vật tư đã dùng + tiền công (chấm công, lương tháng, khoán, thưởng trừ phạt; KHÔNG tính tạm ứng; cộng công ghi tay)
--           + thu mua từ hộ (HTX) + chi khác.
-- Cần cả ba quyền xem Chi phí, Doanh thu, Tiền công (chủ luôn đủ).

create or replace function org_pnl_range(p_org uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_sales bigint; v_to_coop bigint; v_from_house bigint;
  v_mat bigint; v_mat_missing integer; v_mat_manual bigint;
  v_wage bigint; v_wage_est boolean; v_wage_manual bigint;
  v_other bigint; v_capital bigint;
  v_rev bigint; v_cost bigint;
begin
  select coalesce(sum(amount), 0) into v_sales from sales_records
   where organization_id = p_org and voided_at is null and sold_date between p_from and p_to;
  select coalesce(sum(amount) filter (where household_org_id = p_org), 0), coalesce(sum(amount) filter (where cooperative_org_id = p_org), 0)
    into v_to_coop, v_from_house from procurement_receipts
   where (household_org_id = p_org or cooperative_org_id = p_org) and voided_at is null and receipt_date between p_from and p_to;

  select coalesce(sum(cost) filter (where cost_known), 0), count(*) filter (where not cost_known)::integer
    into v_mat, v_mat_missing from inventory_issue_costs
   where organization_id = p_org and txn_date between p_from and p_to;

  select coalesce(sum(amount) filter (where not is_capital and kind = 'material_used'), 0),
         coalesce(sum(amount) filter (where not is_capital and category = 'labor' and kind in ('cash_paid', 'allocated', 'estimated')), 0),
         coalesce(sum(amount) filter (where not is_capital and category <> 'labor' and ((kind = 'cash_paid' and category <> 'material') or kind in ('allocated', 'estimated'))), 0),
         coalesce(sum(amount) filter (where is_capital), 0)
    into v_mat_manual, v_wage_manual, v_other, v_capital
    from expense_records where organization_id = p_org and voided_at is null and expense_date between p_from and p_to;

  select coalesce(round(sum(i.amount)), 0), coalesce(bool_or(i.status in ('estimate', 'calculated') and i.amount <> 0), false)
    into v_wage, v_wage_est
    from pay_items(p_org, p_from, p_to, array(select id from worker_profiles where organization_id = p_org)) i
   where i.kind in ('hours', 'salary', 'bonus', 'piece', 'deduction');

  v_rev := v_sales + v_to_coop;
  v_cost := v_mat + v_mat_manual + v_wage + v_wage_manual + v_from_house + v_other;
  return jsonb_build_object(
    'from', p_from, 'to', p_to,
    'revenue', v_rev, 'cost', v_cost, 'profit', v_rev - v_cost,
    'material', v_mat + v_mat_manual, 'labor', v_wage + v_wage_manual, 'purchase', v_from_house, 'other', v_other,
    'sold_to_coop', v_to_coop, 'capital', v_capital,
    'labor_estimated', v_wage_est, 'issues_missing_cost', v_mat_missing);
end $$;
revoke execute on function org_pnl_range(uuid, date, date) from public, anon, authenticated;

create or replace function get_month_pnl(p_org uuid, p_month date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  m date := date_trunc('month', coalesce(p_month, today)::timestamp)::date;
  m_end date;
begin
  if auth.uid() is null or not (has_perm(p_org, 'expenses', 'view') and has_perm(p_org, 'sales', 'view') and has_perm(p_org, 'payroll', 'view')) then
    raise exception 'FORBIDDEN: Cần quyền xem Chi phí, Doanh thu và Tiền công để xem lãi lỗ.';
  end if;
  if m > today then raise exception 'INVALID_DATE: Chưa tới tháng này.'; end if;
  m_end := (m + interval '1 month - 1 day')::date;
  return jsonb_build_object(
    'month', to_char(m, 'YYYY-MM'),
    'cur', org_pnl_range(p_org, m, m_end),
    'prev', org_pnl_range(p_org, (m - interval '1 month')::date, m - 1),
    'year', org_pnl_range(p_org, date_trunc('year', m::timestamp)::date, m_end),
    'generated_at', now());
end $$;
revoke execute on function get_month_pnl(uuid, date) from public, anon;
grant execute on function get_month_pnl(uuid, date) to authenticated, service_role;
