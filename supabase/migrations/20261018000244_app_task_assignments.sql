-- GIAO VIỆC (tính năng nâng cao, MẶC ĐỊNH TẮT; chủ bật ở Cấu hình → Tính năng nâng cao, khóa 'assign' của org_features).
-- Giao một việc trong quy trình của vụ (production_stages) cho MỘT người hoặc MỘT tổ; giao lại thì thay người cũ.
-- Chủ, quản lý giao; ghi chỉ qua hàm assign_tasks. Người được giao (và tổ viên, tổ trưởng của tổ được giao) thấy việc của mình.

create table task_assignments (
  stage_id uuid primary key references production_stages(id) on delete cascade,
  organization_id uuid not null references organizations(id) on delete cascade,
  worker_id uuid references worker_profiles(id) on delete cascade,
  team_id uuid references worker_teams(id) on delete cascade,
  assigned_by uuid references auth.users(id) default auth.uid(),
  assigned_at timestamptz not null default now(),
  check (num_nonnulls(worker_id, team_id) = 1)
);
create index on task_assignments (organization_id);
alter table task_assignments enable row level security;
-- đọc thẳng bảng: chỉ chủ, quản lý; người được giao đọc qua list_task_assignments
create policy task_assignments_read on task_assignments for select to authenticated using (is_workforce_admin(organization_id));
revoke insert, update, delete on task_assignments from authenticated, anon;

-- p_worker và p_team đều trống = bỏ giao
create or replace function assign_tasks(p_org uuid, p_stages uuid[], p_worker uuid default null, p_team uuid default null) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not is_workforce_admin(p_org) then raise exception 'FORBIDDEN: Chỉ chủ cơ sở hoặc quản lý giao việc được.'; end if;
  if not exists (select 1 from org_features where organization_id = p_org and feature = 'assign' and enabled) then
    raise exception 'FEATURE_OFF: Cơ sở chưa bật tính năng Giao việc. Chủ cơ sở bật ở Cấu hình → Tính năng nâng cao.';
  end if;
  if coalesce(cardinality(p_stages), 0) = 0 or cardinality(p_stages) > 200 then raise exception 'INVALID_TASKS: Hãy chọn từ 1 đến 200 việc.'; end if;
  if p_worker is not null and p_team is not null then raise exception 'INVALID_ASSIGNEE: Chỉ giao cho một người hoặc một tổ.'; end if;
  if p_worker is not null and not exists (select 1 from worker_profiles where id = p_worker and organization_id = p_org and status = 'active') then
    raise exception 'INVALID_ASSIGNEE: Người này không còn làm ở cơ sở.';
  end if;
  if p_team is not null and not exists (select 1 from worker_teams where id = p_team and organization_id = p_org and is_active) then
    raise exception 'INVALID_ASSIGNEE: Tổ này không còn dùng.';
  end if;
  if exists (
    select 1 from unnest(p_stages) as x(sid)
     where not exists (
       select 1 from production_stages s
         join production_cycles c on c.id = s.cycle_id
         left join production_areas a on a.id = c.area_id
        where s.id = x.sid and (c.owner_org_id = p_org or a.organization_id = p_org) and can_read_cycle(c.id))
  ) then
    raise exception 'INVALID_TASKS: Có việc không thuộc vụ bạn đang quản lý. Hãy tải lại rồi chọn lại.';
  end if;

  if p_worker is null and p_team is null then
    delete from task_assignments where organization_id = p_org and stage_id = any (p_stages);
  else
    insert into task_assignments (stage_id, organization_id, worker_id, team_id)
      select distinct x.sid, p_org, p_worker, p_team from unnest(p_stages) as x(sid)
    on conflict (stage_id) do update
      set organization_id = excluded.organization_id, worker_id = excluded.worker_id, team_id = excluded.team_id, assigned_by = auth.uid(), assigned_at = now();
  end if;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function assign_tasks(uuid, uuid[], uuid, uuid) from public, anon;
grant execute on function assign_tasks(uuid, uuid[], uuid, uuid) to authenticated, service_role;

-- Việc đã giao: chủ, quản lý thấy tất cả; người khác chỉ thấy việc của mình hoặc của tổ mình. Tính năng tắt thì trả rỗng.
create or replace function list_task_assignments(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me uuid; adm boolean; res jsonb;
begin
  if not is_org_member(p_org) then raise exception 'FORBIDDEN: Bạn không thuộc cơ sở này.'; end if;
  if not exists (select 1 from org_features where organization_id = p_org and feature = 'assign' and enabled) then return '[]'::jsonb; end if;
  adm := is_workforce_admin(p_org);
  select id into me from worker_profiles where organization_id = p_org and user_id = auth.uid() and status = 'active';
  select coalesce(jsonb_agg(jsonb_build_object(
           'stage_id', x.stage_id, 'worker_id', x.worker_id, 'team_id', x.team_id, 'assignee', x.assignee, 'mine', x.mine)), '[]'::jsonb)
    into res
    from (
      select t.stage_id, t.worker_id, t.team_id, coalesce(w.full_name, tm.name) as assignee,
             coalesce(t.worker_id = me, false)
             or (t.team_id is not null and me is not null and (tm.leader_worker_id = me or exists (
                  select 1 from worker_team_memberships m
                   where m.team_id = t.team_id and m.worker_id = me and m.valid_from <= current_date and (m.valid_to is null or m.valid_to >= current_date)))) as mine
        from task_assignments t
        join production_stages s on s.id = t.stage_id and s.status <> 'done'
        left join worker_profiles w on w.id = t.worker_id
        left join worker_teams tm on tm.id = t.team_id
       where t.organization_id = p_org
    ) x
   where adm or x.mine;
  return res;
end $$;
revoke execute on function list_task_assignments(uuid) from public, anon;
grant execute on function list_task_assignments(uuid) to authenticated, service_role;
