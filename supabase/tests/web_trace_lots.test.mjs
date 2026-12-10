import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, addUser, asUser } from './harness.mjs';

// Migration 0240: bản công khai truy xuất có danh sách lô thu hoạch và tình trạng cách ly; không lộ sản lượng, lý do nội bộ.

const id = (k, n) => `${k}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AREA = id('2', 1), CYC = id('3', 1);

test('bản công khai: mỗi lô có mã, ngày, tình trạng cách ly; bỏ phiếu đã hủy; không có sản lượng hay lý do', async () => {
  const db = await createDb();
  const owner = await addUser(db, 1);
  const org = (await asUser(db, owner, `select create_organization('household','Hộ A') id`)).rows[0].id;
  await db.query(`insert into production_areas (id,organization_id,name) values ($1,$2,'N1')`, [AREA, org]);
  await db.query(`insert into production_cycles (id,owner_org_id,area_id,crop_type_id,status) values ($1,$2,$3,(select id from crop_types limit 1),'active')`, [CYC, org, AREA]);
  const unit = (await db.query(`select id from units_of_measure limit 1`)).rows[0].id;
  const mat = (await db.query(`insert into materials (organization_id,name,base_unit_id,withdrawal_days) values ($1,'Radiant 60SC',$2,7) returning id`, [org, unit])).rows[0].id;
  const loc = (await db.query(`insert into inventory_locations (organization_id,name) values ($1,'Kho') returning id`, [org])).rows[0].id;
  await db.query(`insert into inventory_transactions (id,organization_id,location_id,material_id,txn_type,quantity_delta,txn_date) values ($1,$2,$3,$4,'receipt',10,'2026-10-01')`, [id('a', 1), org, loc, mat]);
  await db.query(`insert into inventory_transactions (id,organization_id,location_id,material_id,txn_type,quantity_delta,txn_date,cycle_id) values ($1,$2,$3,$4,'issue',-1,'2026-10-20',$5)`, [id('a', 2), org, loc, mat, CYC]);
  const harvest = (n, date, reason = null) => asUser(db, owner, `insert into harvest_records (id,organization_id,cycle_id,harvested_at,quantity,withdrawal_reason) values ($1,$2,$3,$4::timestamptz,123,$5)`, [id('d', n), org, CYC, `${date} 07:00+07`, reason]);
  await harvest(1, '2026-10-19');                          // trước lần phun
  await harvest(2, '2026-10-25', 'Lý do nội bộ bí mật');   // còn cách ly
  await harvest(3, '2026-10-27');                          // vừa đủ ngày
  await harvest(4, '2026-10-28');
  await db.query(`update harvest_records set voided_at = now(), void_reason = 'nhầm' where id = $1`, [id('d', 4)]);

  await asUser(db, owner, `select publish_cycle($1)`, [CYC]);
  const snap = (await db.query(`select snapshot s from public_cycles where cycle_id = $1`, [CYC])).rows[0].s;
  assert.deepEqual(snap.lots.map((l) => [l.date, l.withdrawal]), [['2026-10-19', 'none'], ['2026-10-25', 'early'], ['2026-10-27', 'ok']]);
  assert.match(snap.lots[0].code, /\/L01$/);
  assert.deepEqual(Object.keys(snap.lots[0]).sort(), ['code', 'date', 'withdrawal']);
  assert.doesNotMatch(JSON.stringify(snap), /bí mật/);
});
