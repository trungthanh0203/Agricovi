import { useCallback, useEffect, useState } from 'react';
import { QrCard } from './QrCard';
import { PUBLISH_CONFIRM } from './PublishCycle';
import { friendlyError } from '../lib/errors';
import { useOnline } from '../lib/hooks';
import { useOrgs } from '../lib/orgs';
import { fetchCycleQr, type CycleQrData } from '../lib/qr';
import { isOwner } from '../lib/roles';
import { supabase } from '../lib/supabase';
import { useTable } from '../lib/tables';

/**
 * Mã QR truy xuất của một vụ. Vụ đã công khai: quét là mở trang truy xuất trên website. Chưa công khai: mã chứa chữ (vẫn đọc được khi quét)
 * và nhắc công khai; chủ cơ sở công khai được ngay tại đây. Lấy trạng thái và số liệu mới nhất từ máy chủ mỗi lần mở.
 */
export function CycleQr({ cycleId, label }: { cycleId: string; label: string }) {
  const online = useOnline();
  const { active } = useOrgs();
  const cycle = useTable('cycles').find((c) => c.id === cycleId);
  const canPublish = Boolean(active && isOwner(active.roles) && cycle?.owner_org_id === active.id && !active.simple);
  const [qr, setQr] = useState<CycleQrData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try { setQr(await fetchCycleQr(cycleId)); } catch (e) { setError(friendlyError(e)); } finally { setBusy(false); }
  }, [cycleId]);
  useEffect(() => { if (navigator.onLine) void load(); }, [load]);

  async function publish() {
    if (!window.confirm(PUBLISH_CONFIRM)) return;
    setBusy(true);
    setError(null);
    try {
      const { error: e } = await supabase!.rpc('publish_cycle', { p_cycle: cycleId });
      if (e) throw new Error(e.message);
      await load();
    } catch (e) { setError(friendlyError(e)); } finally { setBusy(false); }
  }

  const refresh = <button type="button" className="secondary" disabled={busy || !online} onClick={() => void load()}>{busy ? 'Đang tải…' : 'Cập nhật mã vụ'}</button>;
  return (
    <>
      {error && <p className="msg error" role="alert">{error}</p>}
      {!online && !qr && <p className="msg warn">Cần có mạng để lấy thông tin mới nhất của vụ.</p>}
      {qr?.state === 'public' && <p className="msg ok" role="status">Vụ đã công khai: người mua quét mã này là mở được trang truy xuất.</p>}
      {qr?.state === 'private' && (
        <div className="msg warn" role="status">
          <p style={{ margin: 0 }}>Vụ chưa công khai nên quét mã chỉ hiện chữ, chưa mở được trang web. Muốn in tem cho người mua, hãy công khai vụ trước rồi mới tải mã.</p>
          {canPublish
            ? <button type="button" className="primary" disabled={busy || !online} onClick={() => void publish()}>🌐 Công khai và tạo mã mở trang web</button>
            : <p style={{ margin: 0 }}>Chỉ chủ cơ sở được công khai vụ.</p>}
        </div>
      )}
      {qr?.state === 'hidden' && <p className="msg warn" role="status">Vụ đang bị quản trị viên tạm ẩn khỏi website nên mã chỉ chứa chữ. Hãy liên hệ để được xem xét.</p>}
      {qr
        ? <QrCard text={qr.text} filename={`qr-vu-${label.replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 30) || 'vu'}.png`} actions={refresh} />
        : <div className="btnrow">{refresh}</div>}
    </>
  );
}
