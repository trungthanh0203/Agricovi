-- Sửa lỗi sau đợt người dùng thử (12/2026).
-- 1. Mã QR / truy xuất vụ ghi diện tích CỦA VỤ (planted_area_m2), không phải diện tích cả ô; vụ chưa khai diện tích thì vẫn lấy của ô.
-- 2. Ghi doanh thu từ đơn website cũng phải có lý do nếu vụ còn trong thời gian cách ly (bỏ ngoại lệ ở 0078).

do $$
declare d text; k text := '''area_size'', a.area_size, ''area_unit'', a.area_unit,';
begin
  d := pg_get_functiondef('cycle_trace_json(uuid)'::regprocedure);
  if position(k in d) = 0 then raise exception 'cycle_trace_json: không tìm thấy đoạn cần thay'; end if;
  d := replace(d, k, '''area_size'', coalesce(c.planted_area_m2, a.area_size), ''area_unit'', case when c.planted_area_m2 is null then a.area_unit::text else ''m2'' end,');
  execute d;
end $$;

do $$
declare d text; k text := 'perform set_config(''agri.withdrawal_exempt'', ''1'', true);';
begin
  d := pg_get_functiondef('record_order_sale(uuid, uuid, uuid, uuid, date, numeric, bigint, text, uuid, text, date, bigint, text)'::regprocedure);
  if position(k in d) = 0 then raise exception 'record_order_sale: không tìm thấy đoạn cần thay'; end if;
  d := replace(d, k, '');
  execute d;
end $$;

-- Bản có thêm lý do vẫn bán trong thời gian cách ly (cùng cách làm với record_sale ở 0078)
create or replace function record_order_sale(
  p_order uuid, p_sale uuid, p_org uuid, p_cycle uuid, p_date date, p_qty numeric, p_amount bigint, p_buyer_note text,
  p_partner uuid, p_invoice text, p_due date, p_paid bigint, p_method text, p_withdrawal_reason text)
returns sales_records
language plpgsql security invoker set search_path = public as $$
begin
  perform set_config('agri.withdrawal_reason', coalesce(p_withdrawal_reason, ''), true);
  return record_order_sale(p_order, p_sale, p_org, p_cycle, p_date, p_qty, p_amount, p_buyer_note, p_partner, p_invoice, p_due, p_paid, p_method);
end $$;
revoke execute on function record_order_sale(uuid, uuid, uuid, uuid, date, numeric, bigint, text, uuid, text, date, bigint, text, text) from public, anon;
grant execute on function record_order_sale(uuid, uuid, uuid, uuid, date, numeric, bigint, text, uuid, text, date, bigint, text, text) to authenticated, service_role;
