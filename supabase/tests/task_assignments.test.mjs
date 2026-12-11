import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, addUser, asUser, expectError } from './harness.mjs';

// Migration 0244: giao việc (tính năng nâng cao) cho người hoặc tổ.
const id = (n) => `85000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('giao việc: phải bật tính năng; chỉ chủ, quản lý giao; nhân viên chỉ thấy việc của mình và của tổ mình', async () => {
  const db = await createDb();
  const owner = await addUser(db, 1), mgr = await addUser(db, 2), a = await addUser(db, 3), b = await addUser(db, 4), other = await addUser(db, 5);
  const org = (await asUser(db, owner, `select create_organization('household','Hộ A') id`)).rows[0].id;
  const org2 = (await asUser(db, other, `select create_organization('household','Hộ B') id`)).rows[0].id;
  await db.query(`insert into organization_memberships (organization_id,user_id,roles) values
    ($1,$2,array['manager']::member_role[]),($1,$3,array['worker']::member_role[]),($1,$4,array['worker']::member_role[])`, [org, mgr, a, b]);
  const worker = async (u, name, o = org) => {
    const had = (await db.query(`select id from worker_profiles where organization_id=$1 and user_id=$2`, [o, u])).rows[0];
    return had?.id ?? (await db.query(`insert into worker_profiles (organization_id,user_id,full_name,work_mode) values ($1,$2,$3,'leader_hourly') returning id`, [o, u, name])).rows[0].id;
  };
  const wa = await worker(a, 'An'), wb = await worker(b, 'Bình'), wx = await worker(other, 'Người ngoài', org2);
  const team = (await db.query(`insert into worker_teams (organization_id,name) values ($1,'Tổ tưới') returning id`, [org])).rows[0].id;
  await db.query(`insert into worker_team_memberships (team_id,worker_id) values ($1,$2)`, [team, wb]);
  const area = (await asUser(db, owner, `insert into production_areas (id,organization_id,name) values (gen_random_uuid(),$1,'T') returning id`, [org])).rows[0].id;
  const cyc = id(900);
  await db.query(`insert into production_cycles (id,owner_org_id,area_id,crop_type_id,status,name,created_by) values ($1,$2,$3,(select id from crop_types limit 1),'active','Vụ xuân',$4)`, [cyc, org, area, owner]);
  for (const [n, name] of [[1, 'Bón phân'], [2, 'Tưới']]) await db.query(`insert into production_stages (id,cycle_id,organization_id,name,seq) values ($1,$2,$3,$4,$5)`, [id(n), cyc, org, name, n]);

  const assign = (u, stages, w = null, t = null) => asUser(db, u, `select assign_tasks($1,$2::uuid[],$3,$4) n`, [org, stages, w, t]).then((x) => x.rows[0].n);
  const list = (u) => asUser(db, u, `select list_task_assignments($1) r`, [org]).then((x) => x.rows[0].r);

  assert.match(await expectError(assign(owner, [id(1)], wa)), /FEATURE_OFF/);
  await asUser(db, owner, `select set_org_feature($1,'assign',true)`, [org]);

  assert.equal(await assign(mgr, [id(1)], wa), 1);
  assert.equal(await assign(owner, [id(2)], null, team), 1);
  assert.match(await expectError(assign(a, [id(1)], wa)), /FORBIDDEN/);
  assert.match(await expectError(assign(owner, [id(1)], wx)), /INVALID_ASSIGNEE/);
  assert.match(await expectError(assign(owner, [id(999)], wa)), /INVALID_TASKS/);
  assert.match(await expectError(asUser(db, owner, `delete from task_assignments`)), /permission denied/i);
  assert.match(await expectError(list(other)), /FORBIDDEN/);

  assert.deepEqual((await list(a)).map((x) => [x.stage_id, x.assignee, x.mine]), [[id(1), 'An', true]]);
  assert.deepEqual((await list(b)).map((x) => [x.stage_id, x.assignee, x.mine]), [[id(2), 'Tổ tưới', true]]);
  assert.equal((await list(mgr)).length, 2);

  // giao lại thì thay người; bỏ giao thì mất
  await assign(owner, [id(1)], wb);
  assert.deepEqual(await list(a), []);
  assert.equal((await list(b)).length, 2);
  assert.equal(await assign(owner, [id(1), id(2)]), 2);
  assert.deepEqual(await list(owner), []);

  // tắt tính năng thì không còn thấy gì
  await assign(owner, [id(1)], wa);
  await asUser(db, owner, `select set_org_feature($1,'assign',false)`, [org]);
  assert.deepEqual(await list(a), []);
});
