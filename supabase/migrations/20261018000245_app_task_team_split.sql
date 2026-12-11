-- GIAO VIỆC, đợt 2: (1) tổ trưởng chia việc của tổ cho từng người; (2) số liệu cho màn "Tình hình giao việc".
-- Việc của tổ được chia thì dòng giao việc có CẢ team_id và worker_id (tổ nào, ai làm).

alter table task_assignments drop constraint task_assignments_check;
alter table task_assignments add constraint task_assignments_target check (worker_id is not null or team_id is not null);

-- Tổ trưởng (hoặc chủ, quản lý) chọn người trong tổ làm việc đã giao cho tổ; p_worker trống = trả về cả tổ
create or replace function split_team_task(p_stage uuid, p_worker uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare t task_assignments; tm worker_teams;
begin
  select * into t from task_assignments where stage_id = p_stage for update;
  if t.stage_id is null or t.team_id is null then raise exception 'INVALID_TASKS: Việc này không còn giao cho tổ. Hãy tải lại.'; end if;
  select * into tm from worker_teams where id = t.team_id;
  if not (is_workforce_admin(t.organization_id) or (tm.leader_worker_id is not null and is_worker_self(tm.leader_worker_id))) then
    raise exception 'FORBIDDEN: Chỉ tổ trưởng của tổ, chủ cơ sở hoặc quản lý chia việc được.';
  end if;
  if not exists (select 1 from org_features where organization_id = t.organization_id and feature = 'assign' and enabled) then
    raise exception 'FEATURE_OFF: Cơ sở chưa bật tính năng Giao việc.';
  end if;
  if p_worker is not null and not (p_worker = tm.leader_worker_id or exists (
      select 1 from worker_team_memberships m join worker_profiles w on w.id = m.worker_id and w.status = 'active'
       where m.team_id = t.team_id and m.worker_id = p_worker and m.valid_from <= current_date and (m.valid_to is null or m.valid_to >= current_date))) then
    raise exception 'INVALID_ASSIGNEE: Người này không ở trong tổ.';
  end if;
  update task_assignments set worker_id = p_worker, assigned_by = auth.uid(), assigned_at = now() where stage_id = p_stage;
end $$;
revoke execute on function split_team_task(uuid, uuid) from public, anon;
grant execute on function split_team_task(uuid, uuid) to authenticated, service_role;

-- Thêm: tên tổ, và danh sách người trong tổ cho tổ trưởng (để chia việc).
-- "Của tôi": giao đích danh cho tôi; việc của tổ tôi chưa chia; hoặc tôi là tổ trưởng của tổ được giao.
create or replace function list_task_assignments(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me uuid; adm boolean; res jsonb;
begin
  if not is_org_member(p_org) then raise exception 'FORBIDDEN: Bạn không thuộc cơ sở này.'; end if;
  if not exists (select 1 from org_features where organization_id = p_org and feature = 'assign' and enabled) then return '[]'::jsonb; end if;
  adm := is_workforce_admin(p_org);
  select id into me from worker_profiles where organization_id = p_org and user_id = auth.uid() and status = 'active';
  select coalesce(jsonb_agg(jsonb_build_object(
           'stage_id', x.stage_id, 'worker_id', x.worker_id, 'team_id', x.team_id, 'team_name', x.team_name,
           'assignee', case when x.worker_name is null then x.team_name when x.team_name is null then x.worker_name else x.worker_name || ' (' || x.team_name || ')' end,
           'mine', x.mine, 'leader', x.leader,
           'members', case when x.leader then (
              select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.full_name) order by w.full_name), '[]'::jsonb)
                from worker_profiles w
               where w.status = 'active' and (w.id = me or exists (
                       select 1 from worker_team_memberships m
                        where m.team_id = x.team_id and m.worker_id = w.id and m.valid_from <= current_date and (m.valid_to is null or m.valid_to >= current_date)))
           ) end)), '[]'::jsonb)
    into res
    from (
      select t.stage_id, t.worker_id, t.team_id, w.full_name as worker_name, tm.name as team_name,
             coalesce(tm.leader_worker_id = me, false) as leader,
             coalesce(t.worker_id = me, false)
             or coalesce(tm.leader_worker_id = me, false)
             or (t.team_id is not null and t.worker_id is null and me is not null and exists (
                  select 1 from worker_team_memberships m
                   where m.team_id = t.team_id and m.worker_id = me and m.valid_from <= current_date and (m.valid_to is null or m.valid_to >= current_date))) as mine
        from task_assignments t
        join production_stages s on s.id = t.stage_id and s.status <> 'done'
        left join worker_profiles w on w.id = t.worker_id
        left join worker_teams tm on tm.id = t.team_id
       where t.organization_id = p_org
    ) x
   where adm or x.mine;
  return res;
end $$;

-- Tình hình giao việc (chủ, quản lý): việc đã giao chưa xong, và việc xong trong 7 ngày gần đây; kèm lần ghi việc gần nhất kể từ ngày giao.
create or replace function get_assignment_status(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date; res jsonb;
begin
  if not is_workforce_admin(p_org) then raise exception 'FORBIDDEN: Chỉ chủ cơ sở hoặc quản lý xem được tình hình giao việc.'; end if;
  if not exists (select 1 from org_features where organization_id = p_org and feature = 'assign' and enabled) then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'stage_id', s.id, 'cycle_id', s.cycle_id, 'task', s.name,
           'planned_start', s.planned_start, 'planned_end', s.planned_end, 'done', s.status = 'done',
           'worker_id', t.worker_id, 'team_id', t.team_id, 'worker_name', w.full_name, 'team_name', tm.name,
           'logged_at', l.performed_at, 'logged_by', l.author_name,
           'logged_today', coalesce((l.performed_at at time zone 'Asia/Ho_Chi_Minh')::date = today, false)
         ) order by s.planned_end nulls last, s.seq), '[]'::jsonb)
    into res
    from task_assignments t
    join production_stages s on s.id = t.stage_id
    join production_cycles c on c.id = s.cycle_id and can_read_cycle(c.id)
    left join worker_profiles w on w.id = t.worker_id
    left join worker_teams tm on tm.id = t.team_id
    left join lateral (
      select a.performed_at, a.author_name from activity_logs a
       where a.stage_id = s.id and a.voided_at is null
         and (a.performed_at at time zone 'Asia/Ho_Chi_Minh')::date >= least((t.assigned_at at time zone 'Asia/Ho_Chi_Minh')::date, coalesce(s.planned_start, today))
       order by a.performed_at desc limit 1) l on true
   where t.organization_id = p_org
     and ((s.status <> 'done' and c.status = 'active') or (s.status = 'done' and s.actual_end >= today - 7));
  return res;
end $$;
revoke execute on function get_assignment_status(uuid) from public, anon;
grant execute on function get_assignment_status(uuid) to authenticated, service_role;
