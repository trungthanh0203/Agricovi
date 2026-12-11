-- Báo cáo "Giờ công và tiền công": quản lý vẫn xem được giờ công, nhưng TIỀN công chỉ trả cho người được xem mục Tiền công (payroll).
-- Trước đây ai có vai trò quản lý cũng thấy tiền công, trái với phần cấp quyền theo mục (D83).

alter function run_report(uuid, text, jsonb) rename to run_report_full;
revoke execute on function run_report_full(uuid, text, jsonb) from public, anon, authenticated;

create function run_report(p_org uuid, p_type text, p_params jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb := run_report_full(p_org, p_type, p_params);   -- kiểm quyền theo loại báo cáo nằm trong hàm này
begin
  if p_type <> 'labor' or has_perm(p_org, 'payroll', 'view') then return r; end if;
  return r || jsonb_build_object(
    'title', replace(r ->> 'title', ' và tiền công', ''),
    'columns', (select coalesce(jsonb_agg(c order by i), '[]') from jsonb_array_elements(r -> 'columns') with ordinality x(c, i) where c ->> 'key' <> 'pay'),
    'rows', (select coalesce(jsonb_agg(e - 'pay' order by i), '[]') from jsonb_array_elements(r -> 'rows') with ordinality y(e, i)));
end $$;

revoke execute on function run_report(uuid, text, jsonb) from public, anon;
grant execute on function run_report(uuid, text, jsonb) to authenticated, service_role;
