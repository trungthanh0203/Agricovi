-- Trang truy xuất công khai thêm danh sách LÔ THU HOẠCH: mã lô, ngày thu, tình trạng thời gian cách ly thuốc (chủ sản phẩm duyệt 10/12/2026).
-- KHÔNG đưa ra sản lượng, khách mua, giá hay lý do nội bộ khi thu sớm.
-- Bản đã công khai trước đó KHÔNG tự đổi: chủ cơ sở bấm "Cập nhật bản công khai" thì mới có.

-- withdrawal: 'early' = thu khi còn trong thời gian cách ly; 'ok' = đã dùng thuốc có cách ly và đã đủ ngày;
--             'none' = tới ngày thu không ghi nhận thuốc nào cần cách ly.
create or replace function cycle_trace_lots(p_cycle uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'code', x.lot_code, 'date', x.d,
           'withdrawal', case
              when exists (select 1 from cycle_withdrawal_uses(p_cycle) u where u.used_on <= x.d and u.safe_on > x.d) then 'early'
              when exists (select 1 from cycle_withdrawal_uses(p_cycle) u where u.used_on <= x.d) then 'ok'
              else 'none' end
         ) order by x.d, x.lot_seq), '[]'::jsonb)
    from (select h.lot_code, h.lot_seq, (h.harvested_at at time zone 'Asia/Ho_Chi_Minh')::date as d
            from harvest_records h
           where h.cycle_id = p_cycle and h.voided_at is null and h.lot_code is not null) x;
$$;
revoke execute on function cycle_trace_lots(uuid) from public, anon, authenticated;

do $$
declare d text; k text := '''harvest'', hv,';
begin
  d := pg_get_functiondef('cycle_trace_json(uuid)'::regprocedure);
  if position(k in d) = 0 then raise exception 'cycle_trace_json: không tìm thấy đoạn cần thay'; end if;
  d := replace(d, k, '''harvest'', hv, ''lots'', cycle_trace_lots(p_cycle),');
  execute d;
end $$;
