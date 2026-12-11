import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDb, addUser, asUser } from './harness.mjs';

// Dữ liệu mẫu phải đúng quy tắc của app (người dùng thử không hiểu lầm là app cho phép sai):
// không vượt hạn mức gói và diện tích, vật tư có hoạt chất, không bán vượt sản lượng, kho không âm, không thu hoạch khi còn cách ly.
const seed = (file, email) => readFileSync(new URL(`../maintenance/${file}`, import.meta.url), 'utf8').replace(`'${email}'`, "'u1@test.local'");

async function checkRules(db, name) {
  const none = async (what, sql) => {
    const rows = (await db.query(sql)).rows;
    assert.equal(rows.length, 0, `${name}: ${what} (${rows.length} dòng) ${JSON.stringify(rows.slice(0, 3))}`);
  };
  await none('vượt hạn mức vụ', `select o.name, count(*)::int used, (current_subscription(o.id)).max_cycles mx
    from production_cycles c join organizations o on o.id = c.owner_org_id where c.status in ('active','paused')
    group by o.id, o.name having count(*) > (current_subscription(o.id)).max_cycles`);
  await none('vụ trồng quá diện tích ô', `select c.name from production_cycles c join production_areas a on a.id = c.area_id where c.planted_area_m2 > a.area_size`);
  await none('hai vụ đang chạy chung một ô', `select area_id from production_cycles where status = 'active' group by area_id having count(*) > 1`);
  await none('vật tư thiếu hoạt chất', `select name from materials m where coalesce(active_ingredient, '') = '' and exists (select 1 from inventory_transactions t where t.material_id = m.id)`);
  await none('bán và thu mua vượt sản lượng của vụ riêng', `with h as (select cycle_id, sum(quantity - coalesce(loss_quantity, 0)) q from harvest_records where voided_at is null group by 1),
    s as (select cycle_id, sum(quantity) q from sales_records where voided_at is null group by 1)
    select s.cycle_id, s.q sold, h.q harvested from s left join h using (cycle_id) where s.q > coalesce(h.q, 0) + 0.001`);
  await none('tồn kho âm tại một ngày nào đó', `select * from (select location_id, material_id, txn_date,
      sum(sum(quantity_delta)) over (partition by location_id, material_id order by txn_date) bal
    from inventory_transactions group by 1, 2, 3) x where bal < 0`);
  await none('thu hoạch khi còn trong thời gian cách ly', `select h.cycle_id, h.harvested_at, t.txn_date, m.name
    from harvest_records h join inventory_transactions t on t.cycle_id = h.cycle_id and t.txn_type = 'issue'
    join materials m on m.id = t.material_id and m.withdrawal_days > 0
    where (h.harvested_at at time zone 'Asia/Ho_Chi_Minh')::date >= t.txn_date
      and (h.harvested_at at time zone 'Asia/Ho_Chi_Minh')::date < t.txn_date + m.withdrawal_days`);
}

async function coop() {
  const db = await createDb();
  const u = await addUser(db, 1);
  await asUser(db, u, `select create_organization('cooperative','HTX Thử') id`);
  return db;
}

for (const [file, email] of [['seed_sample_htx.sql', 'trungthanhfx23@gmail.com'], ['seed_sample_htx_coso_lon.sql', 'plaumai.tnb@gmail.com'], ['seed_sample_htx_ho.sql', 'plaumai.tnb@gmail.com']]) {
  test(`${file}: đúng quy tắc`, async () => {
    const db = await coop();
    await db.exec(seed(file, email));
    await checkRules(db, file);
  });
}
