-- Truy vết lô: phiếu bán lấy hàng từ (những) lô thu hoạch nào; tra một mã lô ra khách đã mua; cảnh báo bán vượt sản lượng.
-- Liên kết CHỈ THÊM: đổi lô = đánh dấu hủy dòng cũ rồi thêm dòng mới. Ghi chỉ qua hàm set_sale_lots.

create table sale_lots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  sale_id uuid not null references sales_records(id) on delete cascade,
  harvest_id uuid not null references harvest_records(id) on delete cascade,
  lot_code text,                                   -- chép lại để người chỉ có quyền Doanh thu vẫn đọc được
  quantity numeric not null check (quantity > 0),
  created_by uuid references auth.users(id) default auth.uid(),
  created_at timestamptz not null default now(),
  voided_at timestamptz
);
create unique index sale_lots_one_active on sale_lots (sale_id, harvest_id) where voided_at is null;
create index sale_lots_harvest_idx on sale_lots (harvest_id) where voided_at is null;
create index sale_lots_org_idx on sale_lots (organization_id);
alter table sale_lots enable row level security;
create policy sale_lots_read on sale_lots for select to authenticated using (organization_id in (select perm_orgs('sales', 'view')));

-- Lý do vẫn bán nhiều hơn số đã thu hoạch (để có dấu vết)
create table sale_over_reasons (
  sale_id uuid primary key references sales_records(id) on delete cascade,
  organization_id uuid not null references organizations(id) on delete cascade,
  reason text not null check (length(reason) between 3 and 300),
  created_by uuid references auth.users(id) default auth.uid(),
  created_at timestamptz not null default now()
);
alter table sale_over_reasons enable row level security;
create policy sale_over_read on sale_over_reasons for select to authenticated using (organization_id in (select perm_orgs('sales', 'view')));

-- Số kg của một lô đã đi ra: bán (trừ lần bán p_exclude) + HTX thu mua của vụ RIÊNG của hộ.
-- Vụ do chính HTX đứng tên thì phiếu thu mua không tính, vì HTX còn ghi lần bán ra cho đúng lô đó.
create or replace function harvest_lot_used(p_harvest uuid, p_exclude uuid default null) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select sum(l.quantity) from sale_lots l join sales_records s on s.id = l.sale_id
                    where l.harvest_id = p_harvest and l.voided_at is null and s.voided_at is null
                      and l.sale_id is distinct from p_exclude), 0)
       + coalesce((select sum(r.quantity) from procurement_receipts r join harvest_records h on h.id = r.harvest_id
                    where r.harvest_id = p_harvest and r.voided_at is null and r.cooperative_org_id <> h.organization_id), 0);
$$;
revoke execute on function harvest_lot_used(uuid, uuid) from public, anon, authenticated;

-- Cho form bán hàng: các lô của vụ kèm số còn lại, và tổng thu / tổng đã ra của cả vụ
create or replace function sale_lot_options(p_cycle uuid, p_exclude uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_org uuid;
begin
  v_org := cycle_owner_org(p_cycle);
  if v_org is null or not has_perm(v_org, 'sales', 'view') then
    raise exception 'FORBIDDEN: Bạn không có quyền xem doanh thu của vụ này.';
  end if;
  return jsonb_build_object(
    'harvested', coalesce((select sum(greatest(quantity - coalesce(loss_quantity, 0), 0)) from harvest_records where cycle_id = p_cycle and voided_at is null), 0),
    'sold', coalesce((select sum(quantity) from sales_records where cycle_id = p_cycle and voided_at is null and id is distinct from p_exclude), 0)
          + coalesce((select sum(quantity) from procurement_receipts where cycle_id = p_cycle and voided_at is null and cooperative_org_id <> v_org), 0),
    'lots', coalesce((
      select jsonb_agg(jsonb_build_object('harvest_id', h.id, 'lot_code', h.lot_code, 'harvested_at', h.harvested_at, 'grade', h.grade,
                                          'net', greatest(h.quantity - coalesce(h.loss_quantity, 0), 0),
                                          'used', harvest_lot_used(h.id, p_exclude)) order by h.harvested_at, h.lot_code)
        from harvest_records h where h.cycle_id = p_cycle and h.voided_at is null), '[]'::jsonb));
end $$;

-- Đặt lại các lô của một lần bán. p_lots = [{harvest_id, quantity}]; p_prev = mã các dòng đang thấy trên máy (chống ghi đè nhau).
create or replace function set_sale_lots(p_sale uuid, p_lots jsonb, p_prev uuid[] default null, p_over_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare s sales_records; h harvest_records; x record; v_reason text := nullif(trim(coalesce(p_over_reason, '')), '');
        v_total numeric := 0; v_left numeric; v_same boolean;
begin
  select * into s from sales_records where id = p_sale for update;
  if s.id is null or not has_perm(s.organization_id, 'sales', 'edit') then
    raise exception 'FORBIDDEN: Bạn không có quyền sửa khoản bán này.';
  end if;
  if s.voided_at is not null then raise exception 'VOIDED: Khoản bán đã hủy.'; end if;
  if v_reason is not null and length(v_reason) < 3 then v_reason := null; end if;

  -- gửi lặp đúng nội dung đang có thì không đổi gì
  with want as (select (e->>'harvest_id')::uuid hid, (e->>'quantity')::numeric q from jsonb_array_elements(coalesce(p_lots, '[]'::jsonb)) e),
       have as (select harvest_id hid, quantity q from sale_lots where sale_id = p_sale and voided_at is null)
  select not exists (select * from want except select * from have) and not exists (select * from have except select * from want)
         and (select count(*) from want) = (select count(*) from have) into v_same;

  if not v_same then
    if p_prev is not null and exists (
         select 1 from sale_lots where sale_id = p_sale and voided_at is null and not (id = any (p_prev))) then
      raise exception 'CONFLICT: Lô của khoản bán này vừa được người khác sửa. Hãy tải lại rồi làm lại.';
    end if;
    update sale_lots set voided_at = now() where sale_id = p_sale and voided_at is null;
    for x in select (e->>'harvest_id')::uuid hid, (e->>'quantity')::numeric q from jsonb_array_elements(coalesce(p_lots, '[]'::jsonb)) e loop
      if x.q is null or x.q <= 0 then raise exception 'INVALID_QUANTITY: Số kg lấy từ mỗi lô phải lớn hơn 0.'; end if;
      select * into h from harvest_records where id = x.hid for update;
      if h.id is null or h.voided_at is not null or h.cycle_id <> s.cycle_id then
        raise exception 'INVALID_LOT: Lô không thuộc vụ của khoản bán này, hoặc phiếu thu hoạch đã hủy.';
      end if;
      v_left := greatest(h.quantity - coalesce(h.loss_quantity, 0), 0) - harvest_lot_used(h.id, p_sale);
      if x.q > v_left + 0.001 and v_reason is null then
        raise exception 'LOT_OVER: Lô % chỉ còn % kg. Giảm số kg, hoặc ghi lý do vẫn bán nhiều hơn.', coalesce(h.lot_code, ''), trim_scale(greatest(v_left, 0));
      end if;
      insert into sale_lots (organization_id, sale_id, harvest_id, lot_code, quantity)
        values (s.organization_id, p_sale, h.id, h.lot_code, x.q);
      v_total := v_total + x.q;
    end loop;
    if v_total > s.quantity + 0.001 then
      raise exception 'LOT_SUM: Tổng số kg lấy từ các lô (%) lớn hơn số kg của lần bán (%).', trim_scale(v_total), trim_scale(s.quantity);
    end if;
  end if;

  if v_reason is not null then
    insert into sale_over_reasons (sale_id, organization_id, reason) values (p_sale, s.organization_id, left(v_reason, 300))
      on conflict (sale_id) do update set reason = excluded.reason, created_by = auth.uid(), created_at = now();
  end if;
end $$;

-- TRA LÔ: nhập mã lô (hoặc số phiếu bán) ra nguồn gốc, khách đã mua, HTX đã thu mua và các lần bán của vụ chưa gắn lô.
create or replace function trace_lot(p_org uuid, p_query text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare q text := trim(coalesce(p_query, '')); can_sales boolean; can_coop boolean;
begin
  can_sales := has_perm(p_org, 'sales', 'view');
  can_coop := has_perm(p_org, 'coop', 'view');
  if not (can_sales or can_coop) then raise exception 'FORBIDDEN: Bạn cần quyền xem Doanh thu để tra lô.'; end if;
  if length(q) < 2 then raise exception 'INVALID_ARGUMENT: Hãy nhập ít nhất 2 ký tự của mã lô hoặc số phiếu bán.'; end if;
  q := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'harvest_id', t.id, 'lot_code', t.lot_code, 'harvested_at', t.harvested_at, 'grade', t.grade, 'voided', t.voided_at is not null,
      'net', greatest(t.quantity - coalesce(t.loss_quantity, 0), 0),
      'cycle_id', t.cycle_id, 'cycle', cycle_label(t.cycle_id), 'owner', o.name,
      'sales', case when can_sales and t.organization_id = p_org then coalesce((
          select jsonb_agg(jsonb_build_object('sale_id', s.id, 'date', s.sold_date, 'quantity', l.quantity, 'invoice_no', s.invoice_no,
                                              'customer', coalesce(p.name, s.buyer_note), 'phone', p.phone) order by s.sold_date, s.created_at)
            from sale_lots l join sales_records s on s.id = l.sale_id left join partners p on p.id = s.partner_id
           where l.harvest_id = t.id and l.voided_at is null and s.voided_at is null), '[]'::jsonb) else '[]'::jsonb end,
      'purchases', coalesce((
          select jsonb_agg(jsonb_build_object('date', r.receipt_date, 'quantity', r.quantity, 'invoice_no', r.invoice_no, 'coop', c.name) order by r.receipt_date)
            from procurement_receipts r join organizations c on c.id = r.cooperative_org_id
           where r.harvest_id = t.id and r.voided_at is null
             and ((r.cooperative_org_id = p_org and can_coop) or (r.household_org_id = p_org and can_sales))), '[]'::jsonb),
      -- lần bán cùng vụ, từ ngày thu lô này, chưa gắn lô nào: khi thu hồi hàng cần hỏi thêm những khách này
      'unlinked', case when can_sales and t.organization_id = p_org then coalesce((
          select jsonb_agg(jsonb_build_object('sale_id', s.id, 'date', s.sold_date, 'quantity', s.quantity, 'invoice_no', s.invoice_no,
                                              'customer', coalesce(p.name, s.buyer_note), 'phone', p.phone) order by s.sold_date, s.created_at)
            from sales_records s left join partners p on p.id = s.partner_id
           where s.cycle_id = t.cycle_id and s.voided_at is null and s.sold_date >= (t.harvested_at at time zone 'Asia/Ho_Chi_Minh')::date
             and not exists (select 1 from sale_lots l where l.sale_id = s.id and l.voided_at is null)), '[]'::jsonb) else '[]'::jsonb end
    ) order by t.harvested_at desc)
    from (
      select h.* from harvest_records h
       where ((h.organization_id = p_org and can_sales)
              or (can_coop and exists (select 1 from procurement_receipts r where r.harvest_id = h.id and r.cooperative_org_id = p_org and r.voided_at is null)))
         and (h.lot_code ilike q
              or (can_sales and exists (select 1 from sale_lots l join sales_records s on s.id = l.sale_id
                                         where l.harvest_id = h.id and l.voided_at is null and s.organization_id = p_org and s.invoice_no ilike q)))
       order by h.harvested_at desc limit 20
    ) t join organizations o on o.id = t.organization_id), '[]'::jsonb);
end $$;

revoke execute on function sale_lot_options(uuid, uuid), set_sale_lots(uuid, jsonb, uuid[], text), trace_lot(uuid, text) from public, anon;
grant execute on function sale_lot_options(uuid, uuid), set_sale_lots(uuid, jsonb, uuid[], text), trace_lot(uuid, text) to authenticated, service_role;
