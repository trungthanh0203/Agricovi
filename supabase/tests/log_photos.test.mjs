// Ảnh đính kèm khi ghi việc (migration 0242): quyền đưa ảnh lên kho, và thứ tự gửi trong hàng đợi offline (nhật ký trước, ảnh sau).
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, addUser, asUser, expectError } from './harness.mjs';
import { createOutbox, PHOTO_UPLOAD } from '../../apps/app/src/lib/outbox.ts';
import { LocalDb } from '../../apps/app/src/lib/db.ts';

const U = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const put = (db, u, name) => asUser(db, u, `insert into storage.objects (bucket_id, name) values ('org-media', $1)`, [name]);

test('nhân viên đưa được ảnh ghi việc của cơ sở mình, không đưa được loại ảnh khác; người ngoài không được', async () => {
  const db = await createDb();
  const owner = await addUser(db, 1), worker = await addUser(db, 2), stranger = await addUser(db, 3);
  const org = (await asUser(db, owner, `select create_organization('household','Hộ A') id`)).rows[0].id;
  await db.query(`insert into organization_memberships (organization_id,user_id,roles) values ($1,$2,array['worker']::member_role[])`, [org, worker]);
  await put(db, worker, `${org}/logs/${U(1)}.jpg`);
  await put(db, worker, `${org}/logs/${U(1)}_t.jpg`);
  await expectError(put(db, worker, `${org}/areas/${U(2)}.jpg`), /row-level security/i);
  await expectError(put(db, stranger, `${org}/logs/${U(3)}.jpg`), /row-level security/i);
  await put(db, owner, `${org}/areas/${U(4)}.jpg`); // các loại cũ vẫn như trước
});

test('hàng đợi: ảnh chỉ gửi sau khi nhật ký đã gửi; gửi xong thì bỏ dữ liệu ảnh khỏi máy; nhật ký lỗi thì ảnh chờ', async () => {
  const db = new LocalDb(`photos-${Date.now()}`);
  const sent = [];
  let failLog = true;
  const box = createOutbox({
    db,
    online: () => true,
    client: () => ({ from: (table) => ({ upsert: async () => { if (failLog) return { error: { message: 'mất mạng' } }; sent.push(table); return { error: null }; } }) }),
    uploadPhoto: async (p) => { sent.push(`ảnh ${p.ref}`); return { error: null }; },
  });
  await box.enqueue('activity_logs', { id: U(10) });
  await box.enqueue(PHOTO_UPLOAD, { id: U(11), activity_log_id: U(10), ref: 'storage:x', full: 'dữ liệu ảnh', thumb: 'ảnh nhỏ' });
  await box.flush();
  assert.deepEqual(sent, []);
  failLog = false;
  await box.retryFailed();
  assert.deepEqual(sent, ['activity_logs', 'ảnh storage:x']);
  const item = await db.outbox.get(U(11));
  assert.equal(item.state, 'synced');
  assert.equal(item.payload.full, undefined);
});
