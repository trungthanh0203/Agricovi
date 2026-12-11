import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, addUser, asUser, expectError } from './harness.mjs';

// Migration 0245: tổ trưởng chia việc của tổ; tình hình giao việc.
const id = (n) => `86000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('tổ trưởng chia việc cho người trong tổ; chủ, quản lý xem tình hình kèm lần ghi việc gần nhất', async () => {
  const db = await createDb();
  const owner = await addUser(db, 1), lead = await addUser(db, 2), a = await addUser(db, 3), b = await addUser(db, 4), out = await addUser(db, 5);
  const org = (await asUser(db, owner, `select create_organization('household','Hộ A') id`)).rows[0].id;
  await db.query(`insert into organization_memberships (organization_id,user_id,roles) values
    ($1,$2,array['worker']::member_role[]),($1,$3,array['worker']::member_role[]),($1,$4,array['worker']::member_role[]),($1,$5,array['worker']::member_role[])`, [org, lead, a, b, out]);
  const worker = async (u, name) => {
    const had = (await db.query(`select id from worker_profiles where organization_id=$1 and user_id=$2`, [org, u])).rows[0];
    if (had) { await db.query(`update worker_profiles set full_name=$2 where id=$1`, [had.id, name]); return had.id; }
    return (await db.query(`insert into worker_profiles (organization_id,user_id,full_name,work_mode) values ($1,$2,$3,'leader_hourly') returning id`, [org, u, name])).rows[0].id;
  };
  const wl = await worker(lead, 'Trưởng'), wa = await worker(a, 'An'), wb = await worker(b, 'Bình'), wo = await worker(out, 'Út');
  const team = (await db.query(`insert into worker_teams (organization_id,name,leader_worker_id) values ($1,'Tổ tưới',$2) returning id`, [org, wl])).rows[0].id;
  for (const w of [wa, wb]) await db.query(`insert into worker_team_memberships (team_id,worker_id) values ($1,$2)`, [team, w]);
  const area = (await asUser(db, owner, `insert into production_areas (id,organization_id,name) values (gen_random_uuid(),$1,'T') returning id`, [org])).rows[0].id;
  const cyc = id(900);
  await db.query(`insert into production_cycles (id,owner_org_id,area_id,crop_type_id,status,name,created_by) values ($1,$2,$3,(select id from crop_types limit 1),'active','Vụ xuân',$4)`, [cyc, org, area, owner]);
  await db.query(`insert into production_stages (id,cycle_id,organization_id,name,seq,planned_start,planned_end) values ($1,$2,$3,'Tưới',1,current_date - 2,current_date + 2)`, [id(1), cyc, org]);
  await asUser(db, owner, `select set_org_feature($1,'assign',true)`, [org]);
  await asUser(db, owner, `select assign_tasks($1,$2::uuid[],null,$3)`, [org, [id(1)], team]);

  const list = (u) => asUser(db, u, `select list_task_assignments($1) r`, [org]).then((x) => x.rows[0].r);
  const split = (u, w) => asUser(db, u, `select split_team_task($1,$2)`, [id(1), w]);
  const [l0] = await list(lead);
  assert.equal(l0.leader, true);
  assert.deepEqual(l0.members.map((m) => m.name).sort(), ['An', 'Bình', 'Trưởng']);
  assert.equal((await list(a))[0].members, null); // tổ viên không chia được

  assert.match(await expectError(split(a, wa)), /FORBIDDEN/);
  assert.match(await expectError(split(lead, wo)), /INVALID_ASSIGNEE/);
  await split(lead, wa);
  assert.equal((await list(a))[0].assignee, 'An (Tổ tưới)');
  assert.deepEqual(await list(b), []); // đã chia cho An thì Bình không còn thấy
  assert.equal((await list(lead)).length, 1);

  const status = (u) => asUser(db, u, `select get_assignment_status($1) r`, [org]).then((x) => x.rows[0].r);
  assert.match(await expectError(status(lead)), /FORBIDDEN/);
  let [s] = await status(owner);
  assert.deepEqual([s.task, s.worker_name, s.team_name, s.logged_at, s.done], ['Tưới', 'An', 'Tổ tưới', null, false]);
  await db.query(`insert into activity_logs (id,organization_id,cycle_id,work_type_id,stage_id,performed_at,note,created_by) values
    ($1,$2,$3,(select id from work_types where code='irrigation'),$4,now(),'đã tưới',$5)`, [id(50), org, cyc, id(1), a]);
  [s] = await status(owner);
  assert.equal(s.logged_today, true);

  await split(lead, null);
  assert.equal((await list(b))[0].assignee, 'Tổ tưới');
});
