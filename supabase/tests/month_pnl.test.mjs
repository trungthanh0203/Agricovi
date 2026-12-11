import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, addUser, asUser, expectError } from './harness.mjs';

// Migration 0243: thu, chi, lãi cả cơ sở theo tháng (thẻ Trang chủ).
const id = (n) => `84000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('lãi lỗ tháng: mua vật tư chưa là chi, xuất dùng mới tính; bỏ vốn đầu tư; cộng tiền công; chỉ người đủ quyền xem', async () => {
  const db = await createDb();
  const owner = await addUser(db, 1), mgr = await addUser(db, 2);
  const org = (await asUser(db, owner, `select create_organization('household','Hộ A') id`)).rows[0].id;
  await db.query(`insert into organization_memberships (organization_id,user_id,roles) values ($1,$2,array['manager']::member_role[])`, [org, mgr]);

  const area = (await asUser(db, owner, `insert into production_areas (id,organization_id,name) values (gen_random_uuid(),$1,'T') returning id`, [org])).rows[0].id;
  const cyc = id(900);
  await db.query(`insert into production_cycles (id,owner_org_id,area_id,crop_type_id,status,name,created_by,start_date) values ($1,$2,$3,(select id from crop_types limit 1),'active','Vụ xuân',$4,'2026-01-01')`, [cyc, org, area, owner]);
  // Tháng đang xét: 03/2026; tháng trước: 02/2026
  await db.query(`insert into expense_records (id,organization_id,category,kind,amount,expense_date,is_capital) values
    ($1,$4,'utility','cash_paid',100000,'2026-03-05',false),
    ($2,$4,'material','cash_paid',999999,'2026-03-05',false),
    ($3,$4,'utility','cash_paid',5000000,'2026-03-06',true)`, [id(1), id(2), id(3), org]);
  await db.query(`insert into sales_records (id,organization_id,cycle_id,sold_date,quantity,amount) values
    ($1,$3,$4,'2026-03-10',50,2500000), ($2,$3,$4,'2026-02-10',10,400000)`, [id(10), id(11), org, cyc]);
  const loc = (await db.query(`insert into inventory_locations (id,organization_id,name) values ($1,$2,'Kho') returning id`, [id(20), org])).rows[0].id;
  const mat = (await db.query(`select id from materials where organization_id=$1 and name='Urê'`, [org])).rows[0].id;
  await db.query(`insert into inventory_transactions (id,organization_id,location_id,material_id,txn_type,quantity_delta,unit_cost,txn_date) values
    ($1,$5,$2,$3,'receipt',10,20000,'2026-03-01'),($4,$5,$2,$3,'issue',-4,20000,'2026-03-02')`, [id(21), loc, mat, id(22), org]);
  const w = (await db.query(`insert into worker_profiles (organization_id,full_name,work_mode) values ($1,'Bác Tư','leader_hourly') returning id`, [org])).rows[0].id;
  await db.query(`insert into work_rates (organization_id,rate_type,worker_id,amount,valid_from) values ($1,'hour',$2,30000,'2020-01-01')`, [org, w]);
  await db.query(`insert into attendance_records (id,worker_id,work_date,started_at,ended_at,source,status,approved_minutes) values
    ($1,$2,'2026-03-03','2026-03-03T01:00:00Z','2026-03-03T05:00:00Z','admin','confirmed',240)`, [id(30), w]);

  const get = (u) => asUser(db, u, `select get_month_pnl($1,'2026-03-15') r`, [org]).then((x) => x.rows[0].r);
  const r = await get(owner);
  assert.equal(r.month, '2026-03');
  const { revenue, cost, profit, material, labor, other, capital, labor_estimated } = r.cur;
  assert.deepEqual({ revenue, cost, profit, material, labor, other, capital, labor_estimated },
    { revenue: 2500000, cost: 300000, profit: 2200000, material: 80000, labor: 120000, other: 100000, capital: 5000000, labor_estimated: true });
  assert.equal(r.prev.revenue, 400000);
  assert.equal(r.year.revenue, 2900000);

  assert.match(await expectError(get(mgr)), /FORBIDDEN/);
  await db.query(`update organization_memberships set permissions = '{"expenses":"view","sales":"view","payroll":"view"}'::jsonb where user_id=$1`, [mgr]);
  assert.equal((await get(mgr)).cur.profit, 2200000);
  assert.match(await expectError(asUser(db, owner, `select org_pnl_range($1,'2026-03-01','2026-03-31')`, [org])), /permission denied/i);
});
