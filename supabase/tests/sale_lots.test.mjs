import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, addUser, asUser, expectError } from './harness.mjs';

// Migration 0239: phiếu bán gắn lô thu hoạch, cảnh báo bán vượt, tra lô ra khách đã mua.

const id = (k, n) => `${k}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AREA = id('2', 1), CYC = id('3', 1), CYC2 = id('3', 2);
const H1 = id('d', 1), H2 = id('d', 2), HX = id('d', 3), S1 = id('9', 1), S2 = id('9', 2), KH = id('7', 1);

async function setup() {
  const db = await createDb();
  const owner = await addUser(db, 1), worker = await addUser(db, 2), stranger = await addUser(db, 3);
  const org = (await asUser(db, owner, `select create_organization('household','Hộ A') id`)).rows[0].id;
  await db.query(`insert into organization_memberships (organization_id,user_id,roles) values ($1,$2,array['worker']::member_role[])`, [org, worker]);
  await db.query(`insert into production_areas (id,organization_id,name) values ($1,$2,'N1')`, [AREA, org]);
  for (const c of [CYC, CYC2]) await db.query(`insert into production_cycles (id,owner_org_id,area_id,crop_type_id,status) values ($1,$2,$3,(select id from crop_types limit 1),'active')`, [c, org, AREA]);
  for (const [h, c, q, loss] of [[H1, CYC, 100, 10], [H2, CYC, 50, 0], [HX, CYC2, 70, 0]]) {
    await db.query(`insert into harvest_records (id,organization_id,cycle_id,harvested_at,quantity,loss_quantity) values ($1,$2,$3,now() - interval '2 days',$4,$5)`, [h, org, c, q, loss]);
  }
  await db.query(`insert into partners (id,organization_id,name,phone,is_supplier,is_customer) values ($1,$2,'Anh Nam','0987654321',false,true)`, [KH, org]);
  const sale = (sid, qty, inv) => asUser(db, owner, `select * from record_sale($1,$2,$3,vn_today(),$4,1000,null,$5,$6,null,0,'cash')`, [sid, org, CYC, qty, KH, inv]);
  const lots = (u, sid, arr, prev = null, reason = null) => asUser(db, u, `select set_sale_lots($1,$2::jsonb,$3::uuid[],$4)`, [sid, JSON.stringify(arr.map(([harvest_id, quantity]) => ({ harvest_id, quantity }))), prev, reason]);
  const active = async (sid) => (await db.query(`select id, harvest_id, quantity::float q, lot_code from sale_lots where sale_id=$1 and voided_at is null order by quantity desc`, [sid])).rows;
  return { db, org, owner, worker, stranger, sale, lots, active };
}

test('gắn lô: lưu kèm mã lô, gửi lặp không nhân đôi, đổi thì giữ lịch sử, không ghi đè người khác', async () => {
  const c = await setup();
  await c.sale(S1, 80, 'BH-01');
  await c.lots(c.owner, S1, [[H1, 60], [H2, 20]]);
  await c.lots(c.owner, S1, [[H1, 60], [H2, 20]]);
  const first = await c.active(S1);
  assert.deepEqual(first.map((r) => r.q), [60, 20]);
  assert.match(first[0].lot_code, /L01$/);
  await c.lots(c.owner, S1, [[H1, 80]], first.map((r) => r.id));
  assert.deepEqual((await c.active(S1)).map((r) => r.q), [80]);
  assert.equal((await c.db.query(`select count(*)::int n from sale_lots`)).rows[0].n, 3);
  await expectError(c.lots(c.owner, S1, [[H2, 10]], first.map((r) => r.id)), /CONFLICT/);
});

test('ràng buộc: đúng vụ, tổng không vượt số bán, lấy quá số còn của lô phải ghi lý do', async () => {
  const c = await setup();
  await c.sale(S1, 80, 'BH-01');
  await c.sale(S2, 60, 'BH-02');
  await expectError(c.lots(c.owner, S1, [[HX, 10]]), /INVALID_LOT/);
  await expectError(c.lots(c.owner, S1, [[H1, 50], [H2, 40]]), /LOT_SUM/);
  await c.lots(c.owner, S1, [[H1, 80]]);                                   // lô 1 còn 90 - 80 = 10
  await expectError(c.lots(c.owner, S2, [[H1, 30]]), /LOT_OVER.*10 kg/);
  assert.equal((await c.active(S2)).length, 0);
  await c.lots(c.owner, S2, [[H1, 30]], null, 'Cân lại được nhiều hơn');
  assert.equal((await c.db.query(`select reason r from sale_over_reasons where sale_id=$1`, [S2])).rows[0].r, 'Cân lại được nhiều hơn');
  const o = (await asUser(c.db, c.owner, `select sale_lot_options($1,$2) j`, [CYC, S2])).rows[0].j;
  assert.equal(Number(o.harvested), 140);
  assert.equal(Number(o.sold), 80);                                        // không tính lần bán đang sửa
  assert.equal(Number(o.lots.find((l) => l.harvest_id === H1).used), 80);
});

test('tra lô: ra khách đã mua và lần bán chưa gắn lô; tìm được bằng số phiếu; hủy bán thì không còn', async () => {
  const c = await setup();
  await c.sale(S1, 40, 'BH-01');
  await c.sale(S2, 15, 'BH-02');
  await c.lots(c.owner, S1, [[H1, 40]]);
  const find = async (q) => (await asUser(c.db, c.owner, `select trace_lot($1,$2) j`, [c.org, q])).rows[0].j;
  const code = (await c.active(S1))[0].lot_code;
  const lot = (await find(code)).find((x) => x.harvest_id === H1);
  assert.deepEqual(lot.sales.map((s) => [s.customer, s.phone, Number(s.quantity)]), [['Anh Nam', '0987654321', 40]]);
  assert.deepEqual(lot.unlinked.map((s) => s.invoice_no), ['BH-02']);
  assert.equal((await find('BH-01'))[0].harvest_id, H1);
  assert.deepEqual(await find('%%'), []);
  await c.db.query(`update sales_records set voided_at = now(), void_reason = 'nhầm' where id = $1`, [S1]);
  assert.deepEqual((await find(code)).find((x) => x.harvest_id === H1).sales, []);
});

test('quyền: người không có quyền Doanh thu và người ngoài không gắn, không tra được; không ghi thẳng bảng', async () => {
  const c = await setup();
  await c.sale(S1, 40, 'BH-01');
  for (const u of [c.worker, c.stranger]) {
    await expectError(c.lots(u, S1, [[H1, 10]]), /FORBIDDEN/);
    await expectError(asUser(c.db, u, `select trace_lot($1,'L01')`, [c.org]), /FORBIDDEN/);
    await expectError(asUser(c.db, u, `select sale_lot_options($1)`, [CYC]), /FORBIDDEN/);
  }
  await expectError(asUser(c.db, c.owner, `insert into sale_lots (organization_id,sale_id,harvest_id,quantity) values ($1,$2,$3,1)`, [c.org, S1, H1]), /row-level|permission denied/i);
});
