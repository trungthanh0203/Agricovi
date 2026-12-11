import { useState } from 'react';
import { splitTeamTask, useAssignments } from '../lib/assignments';
import { friendlyError } from '../lib/errors';
import { useAuth } from '../lib/auth';
import { diffDays, fmtDate } from '../lib/dates';
import { useFeature } from '../lib/features';
import { todayLocal, toLocalInput, useOnline } from '../lib/hooks';
import { useTable } from '../lib/tables';
import { useCycleTitle } from '../lib/useCycleTitle';
import type { LogPreset } from '../screens/CycleDetailScreen';

const SHORT = 8;

/** "Việc của tôi": việc được giao cho tôi hoặc tổ tôi ở vụ đang sản xuất. Bấm để ghi việc, đã điền sẵn vụ và loại việc. */
export function MyTasks({ orgId, cycleIds, onLog }: { orgId: string; cycleIds: Set<string>; onLog: (p: LogPreset) => void }) {
  const { session } = useAuth();
  const on = useFeature(orgId, 'assign');
  const mine = useAssignments(orgId, session?.user.id, on).filter((a) => a.mine);
  const cycles = useTable('cycles');
  const stages = useTable('stages');
  const logs = useTable('logs');
  const titleOf = useCycleTitle();
  const [all, setAll] = useState(false);
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function split(stageId: string, worker: string | null) {
    if (!session) return;
    setBusy(true); setError(null);
    try { await splitTeamTask(orgId, session.user.id, stageId, worker); } catch (e) { setError(friendlyError(e)); } finally { setBusy(false); }
  }
  const today = todayLocal();
  const byStage = new Map(mine.map((a) => [a.stage_id, a]));
  const running = new Map(cycles.filter((c) => c.status === 'active' && cycleIds.has(c.id)).map((c) => [c.id, c]));
  const tasks = stages
    .filter((s) => byStage.has(s.id) && s.status !== 'done' && running.has(s.cycle_id))
    .sort((a, b) => (a.planned_end ?? '9999').localeCompare(b.planned_end ?? '9999'));
  if (tasks.length === 0) return null;
  const loggedToday = new Set(logs.filter((l) => !l.voided_at && l.stage_id && toLocalInput(new Date(l.performed_at)).startsWith(today)).map((l) => l.stage_id));

  return (
    <div className="card">
      <h2>Việc của tôi ({tasks.length})</h2>
      {error && <p className="msg error" role="alert">{error}</p>}
      {(all ? tasks : tasks.slice(0, SHORT)).map((s) => {
        const a = byStage.get(s.id)!;
        const late = s.planned_end ? diffDays(s.planned_end.slice(0, 10), today) : null;
        const notYet = !!s.planned_start && s.planned_start > today;
        return (
          <div key={s.id}>
          <div className="note-row">
            <button type="button" className="link grow" style={{ textAlign: 'left' }} onClick={() => onLog({ cycleId: s.cycle_id, workTypeId: s.work_type_id, stageId: s.id })}>
              {s.name}
              <small className="muted"> — {titleOf(running.get(s.cycle_id)!)}{s.planned_end ? ` · ${s.planned_start ? `${fmtDate(s.planned_start)} – ` : 'đến '}${fmtDate(s.planned_end)}` : ''}{a.team_id ? ` · việc của ${a.team_name ?? a.assignee}` : ''}</small>
            </button>
            {loggedToday.has(s.id) ? <span className="pill ok">Đã ghi hôm nay</span>
              : late !== null && late > 0 ? <span className="pill err">Trễ {late} ngày</span>
              : late === 0 ? <span className="pill warn">Hạn hôm nay</span>
              : notYet ? <span className="pill">Sắp tới</span>
              : <span className="pill">Cần làm</span>}
          </div>
          {a.leader && a.members && (
            <label className="split-row">
              Ai làm
              <select value={a.worker_id ?? ''} disabled={busy || !online} onChange={(e) => void split(s.id, e.target.value || null)}>
                <option value="">Cả tổ</option>
                {a.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
          )}
          </div>
        );
      })}
      {tasks.length > SHORT && <button type="button" className="link" onClick={() => setAll(!all)}>{all ? 'Thu gọn' : `Xem cả ${tasks.length} việc`}</button>}
      <p className="muted">Bấm vào việc để ghi việc vừa làm.</p>
    </div>
  );
}
