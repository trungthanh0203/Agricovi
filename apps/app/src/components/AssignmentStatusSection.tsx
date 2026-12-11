import { useEffect, useState } from 'react';
import { fetchAssignmentStatus, type AssignmentStatus } from '../lib/assignments';
import { diffDays, fmtDate } from '../lib/dates';
import { friendlyError } from '../lib/errors';
import { todayLocal, toLocalInput, useOnline } from '../lib/hooks';
import { useOrgs } from '../lib/orgs';
import { useTable } from '../lib/tables';
import { useCycleTitle } from '../lib/useCycleTitle';
import { Collapsible } from './Collapsible';

type State = 'late' | 'waiting' | 'logged' | 'upcoming' | 'done';
const STATE: Record<State, { label: string; pill: string }> = {
  late: { label: 'Trễ hạn', pill: 'pill err' },
  waiting: { label: 'Chưa ghi', pill: 'pill warn' },
  logged: { label: 'Đã ghi', pill: 'pill ok' },
  upcoming: { label: 'Sắp tới', pill: 'pill' },
  done: { label: 'Đã xong', pill: 'pill ok' },
};
const ORDER: State[] = ['late', 'waiting', 'logged', 'upcoming', 'done'];

function stateOf(r: AssignmentStatus, today: string): State {
  if (r.done) return 'done';
  if (r.planned_end && r.planned_end < today) return 'late';
  if (r.logged_at) return 'logged';
  return r.planned_start && r.planned_start > today ? 'upcoming' : 'waiting';
}

/** Báo cáo → Tình hình giao việc: theo từng tổ, từng người — việc nào trễ, chưa ghi, đã ghi, đã xong (7 ngày gần đây). */
export function AssignmentStatusSection() {
  const { active } = useOrgs();
  const online = useOnline();
  const cycles = useTable('cycles');
  const titleOf = useCycleTitle();
  const [rows, setRows] = useState<AssignmentStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [only, setOnly] = useState<State | null>(null);
  const today = todayLocal();

  useEffect(() => {
    if (!active?.id || !online) return;
    let alive = true;
    setError(null);
    fetchAssignmentStatus(active.id).then((r) => { if (alive) setRows(r); }).catch((e) => { if (alive) setError(friendlyError(e)); });
    return () => { alive = false; };
  }, [active?.id, online]);

  if (!online && !rows) return <p className="msg warn" role="status">Cần có mạng để xem tình hình giao việc.</p>;
  if (error) return <p className="msg error" role="alert">{error}</p>;
  if (!rows) return <p className="muted">Đang tải…</p>;
  if (rows.length === 0) return <p className="muted">Chưa giao việc nào. Vào Trang chủ → Nhắc việc hôm nay → Giao cho…</p>;

  const count = (s: State) => rows.filter((r) => stateOf(r, today) === s).length;
  // gom theo tổ (việc của tổ, kể cả đã chia cho người), còn lại theo người; nhóm có việc trễ lên đầu
  const groups = new Map<string, { name: string; list: AssignmentStatus[] }>();
  for (const r of rows) {
    if (only && stateOf(r, today) !== only) continue;
    const key = r.team_id ?? r.worker_id ?? '';
    const g = groups.get(key) ?? { name: (r.team_id ? r.team_name : r.worker_name) ?? '?', list: [] };
    g.list.push(r);
    groups.set(key, g);
  }
  const lateIn = (list: AssignmentStatus[]) => list.filter((r) => stateOf(r, today) === 'late').length;
  const sorted = [...groups.entries()].sort((a, b) => lateIn(b[1].list) - lateIn(a[1].list) || a[1].name.localeCompare(b[1].name, 'vi'));

  return (
    <>
      <div className="chips" role="group" aria-label="Lọc theo tình trạng">
        <button type="button" className={only === null ? 'chip active' : 'chip'} onClick={() => setOnly(null)}>Tất cả ({rows.length})</button>
        {ORDER.filter((s) => count(s) > 0).map((s) => (
          <button key={s} type="button" className={only === s ? 'chip active' : 'chip'} onClick={() => setOnly(only === s ? null : s)}>{STATE[s].label} ({count(s)})</button>
        ))}
      </div>
      {sorted.map(([key, g]) => (
        <Collapsible key={key} title={g.name} summary={`${g.list.length} việc${lateIn(g.list) ? ` · ${lateIn(g.list)} trễ hạn` : ''}`}>
          {[...g.list].sort((a, b) => ORDER.indexOf(stateOf(a, today)) - ORDER.indexOf(stateOf(b, today))).map((r) => {
            const s = stateOf(r, today);
            const cycle = cycles.find((c) => c.id === r.cycle_id);
            return (
              <div className="note-row" key={r.stage_id}>
                <span className="grow">
                  {r.task}
                  <small className="muted">
                    {cycle ? ` — ${titleOf(cycle)}` : ''}{r.planned_end ? ` · hạn ${fmtDate(r.planned_end)}` : ''}
                    {r.team_id ? ` · ${r.worker_name ?? 'cả tổ'}` : ''}
                    {r.logged_at ? ` · ghi gần nhất ${r.logged_today ? 'hôm nay' : fmtDate(toLocalInput(new Date(r.logged_at)).slice(0, 10))}${r.logged_by ? ` (${r.logged_by})` : ''}` : ''}
                  </small>
                </span>
                <span className={STATE[s].pill}>{s === 'late' ? `Trễ ${diffDays(r.planned_end!, today)} ngày` : STATE[s].label}</span>
              </div>
            );
          })}
        </Collapsible>
      ))}
    </>
  );
}
