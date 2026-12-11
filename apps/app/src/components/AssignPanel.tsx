import { useEffect, useState } from 'react';
import { assignTasks } from '../lib/assignments';
import { friendlyError } from '../lib/errors';
import { useOnline } from '../lib/hooks';
import { loadTeams, type TeamRow, type WorkerRow } from '../lib/teams';

/** Chọn người hoặc tổ để giao các việc đã tích */
export function AssignPanel({ orgId, uid, stageIds, anyAssigned, onDone }: { orgId: string; uid: string; stageIds: string[]; anyAssigned: boolean; onDone: () => void }) {
  const online = useOnline();
  const [people, setPeople] = useState<{ teams: TeamRow[]; workers: WorkerRow[] } | null>(null);
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!online) return;
    let alive = true;
    loadTeams(orgId).then((d) => { if (alive) setPeople({ teams: d.teams, workers: d.workers }); }).catch((e) => { if (alive) setError(friendlyError(e)); });
    return () => { alive = false; };
  }, [orgId, online]);

  async function save(target: { worker?: string; team?: string }) {
    setBusy(true); setError(null);
    try { await assignTasks(orgId, uid, stageIds, target); onDone(); } catch (e) { setError(friendlyError(e)); setBusy(false); }
  }

  return (
    <div className="inline-form">
      <label>
        Giao cho
        <select value={to} onChange={(e) => setTo(e.target.value)} disabled={!people}>
          <option value="">{people ? 'Chọn người hoặc tổ' : online ? 'Đang tải danh sách…' : 'Cần có mạng'}</option>
          {people && people.teams.length > 0 && (
            <optgroup label="Tổ">
              {people.teams.map((t) => <option key={t.id} value={`t:${t.id}`}>{t.name}</option>)}
            </optgroup>
          )}
          {people && (
            <optgroup label="Người">
              {people.workers.map((w) => <option key={w.id} value={`w:${w.id}`}>{w.full_name}{w.user_id ? '' : ' (không dùng app)'}</option>)}
            </optgroup>
          )}
        </select>
        <small>Tích các việc ở danh sách bên dưới (có cả việc sắp tới trong 7 ngày).</small>
      </label>
      {error && <p className="msg error" role="alert">{error}</p>}
      {!online && <p className="msg warn" role="status">Cần có mạng để giao việc.</p>}
      <div className="btnrow">
        <button type="button" className="primary" disabled={busy || !online || !to || stageIds.length === 0}
          onClick={() => void save(to.startsWith('t:') ? { team: to.slice(2) } : { worker: to.slice(2) })}>
          {busy ? 'Đang lưu…' : `Giao ${stageIds.length} việc`}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onDone}>Hủy</button>
      </div>
      {anyAssigned && <button type="button" className="link" disabled={busy || !online} onClick={() => void save({})}>Bỏ giao các việc đã tích</button>}
    </div>
  );
}
