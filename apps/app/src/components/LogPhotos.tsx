import { useRef, useState } from 'react';
import { friendlyError } from '../lib/errors';
import { MAX_LOG_PHOTOS, newLogPhoto, photoRefs, type LogPhoto } from '../lib/logPhotos';
import { Img } from './ImagePicker';

/** Chụp/chọn tối đa 2 ảnh cho một lần ghi việc (không bắt buộc) */
export function LogPhotoPicker({ value, onChange, orgId }: { value: LogPhoto[]; onChange: (v: LogPhoto[]) => void; orgId: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function pick(f: File) {
    setErr(null);
    setBusy(true);
    try { onChange([...value, await newLogPhoto(f, orgId)]); } catch (e) { setErr(friendlyError(e)); } finally { setBusy(false); }
  }

  return (
    <div className="imgpick">
      <span className="lbl">Ảnh (không bắt buộc, tối đa {MAX_LOG_PHOTOS})</span>
      <div className="row log-photos">
        {value.map((p, i) => (
          <span key={p.ref} className="log-photo">
            <Img value={p.ref} alt={`Ảnh ${i + 1}`} className="thumb" />
            <button type="button" className="icon" aria-label={`Xóa ảnh ${i + 1}`} onClick={() => onChange(value.filter((x) => x.ref !== p.ref))}>✕</button>
          </span>
        ))}
        {value.length < MAX_LOG_PHOTOS && (
          <button type="button" className="secondary" style={{ width: 'auto', margin: 0, padding: '0 14px' }} disabled={busy} onClick={() => input.current?.click()}>
            {busy ? 'Đang xử lý ảnh…' : value.length ? 'Thêm ảnh' : 'Chụp / chọn ảnh'}
          </button>
        )}
      </div>
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pick(f); }} />
      {err && <p className="msg error" role="alert">{err}</p>}
    </div>
  );
}

/** Ảnh của một nhật ký: ảnh nhỏ, bấm để xem lớn, bấm lần nữa để đóng */
export function LogPhotoStrip({ data }: { data: Record<string, unknown> }) {
  const [open, setOpen] = useState<string | null>(null);
  const refs = photoRefs(data);
  if (refs.length === 0) return null;
  return (
    <div>
      <div className="row log-photos">
        {refs.map((r, i) => (
          <button key={r} type="button" className="photo-btn" aria-label={`Xem ảnh ${i + 1}`} aria-expanded={open === r} onClick={() => setOpen(open === r ? null : r)}>
            <Img value={r} alt={`Ảnh ${i + 1}`} className="thumb" />
          </button>
        ))}
      </div>
      {open && (
        <button type="button" className="photo-btn full" aria-label="Đóng ảnh lớn" onClick={() => setOpen(null)}>
          <Img key={open} value={open} size="f" alt="Ảnh ghi việc" className="photo-full" />
        </button>
      )}
    </div>
  );
}
