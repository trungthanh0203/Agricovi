-- Ảnh đính kèm khi ghi việc: thêm loại 'logs' vào kho ảnh 'org-media'. Tham chiếu ảnh nằm trong activity_logs.data -> 'photos'.
-- Mọi người trong cơ sở (kể cả nhân viên) đưa được ảnh ghi việc lên; xóa ảnh vẫn chỉ chủ, quản lý (chính sách xóa có sẵn).

create or replace function media_org(p_name text) returns uuid
language sql immutable set search_path = public as $$
  select case when p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(areas|crops|materials|licenses|overrides|receipts|logs)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(_t)?\.jpg$'
              then split_part(p_name, '/', 1)::uuid end;
$$;

create policy org_media_insert_logs on storage.objects for insert to authenticated
  with check (bucket_id = 'org-media' and media_org(name) is not null and split_part(name, '/', 2) = 'logs' and is_org_member(media_org(name)));
