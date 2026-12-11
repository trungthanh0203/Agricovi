import { db } from './db';
import { fileToBlobs, LOG_PHOTO } from './image';
import { supabase } from './supabase';

/**
 * Ảnh đính kèm khi ghi việc. Nhật ký giữ tham chiếu trong data.photos ("storage:<cơ sở>/logs/<mã>.jpg").
 * Ghi việc mới dùng được khi mất mạng: ảnh được lưu trên máy ngay, gửi lên sau qua hàng đợi (outbox) sau khi nhật ký đã gửi.
 */
export const MAX_LOG_PHOTOS = 2;
const PREFIX = 'storage:';
const BUCKET = 'org-media';

/** `full`/`thumb` chỉ có ở ảnh vừa chọn, chưa gửi; ảnh đã lưu chỉ có `ref` */
export interface LogPhoto { ref: string; full?: Blob; thumb?: Blob }

export function photoRefs(data: Record<string, unknown> | null | undefined): string[] {
  const p = data?.photos;
  return Array.isArray(p) ? p.filter((x): x is string => typeof x === 'string' && x.startsWith(PREFIX)) : [];
}

/** Thu nhỏ ảnh vừa chọn và giữ trên máy để xem được ngay, kể cả khi chưa gửi */
export async function newLogPhoto(file: File, orgId: string): Promise<LogPhoto> {
  const { full, thumb } = await fileToBlobs(file, LOG_PHOTO);
  const path = `${orgId}/logs/${crypto.randomUUID()}.jpg`;
  await db.media.put({ key: `${path}|t`, blob: thumb, at: Date.now() });
  await db.media.put({ key: `${path}|f`, blob: full, at: Date.now() });
  return { ref: PREFIX + path, full, thumb };
}

/** Đưa một ảnh (bản đầy đủ và bản nhỏ) lên kho. Gửi lại lần nữa mà ảnh đã có sẵn thì coi như xong. */
export async function uploadLogPhoto(p: LogPhoto): Promise<{ error: { message: string } | null }> {
  if (!supabase) return { error: { message: 'Supabase chưa được cấu hình' } };
  const path = p.ref.slice(PREFIX.length);
  const opts = { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false };
  for (const [name, blob] of [[path, p.full], [path.replace(/\.jpg$/, '_t.jpg'), p.thumb]] as const) {
    if (!blob) continue;
    const { error } = await supabase.storage.from(BUCKET).upload(name, blob, opts);
    if (error && !/already exists|duplicate/i.test(error.message)) return { error: { message: error.message } };
  }
  return { error: null };
}
