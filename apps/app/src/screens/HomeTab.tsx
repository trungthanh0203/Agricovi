import { LogPhotoStrip } from '../components/LogPhotos';
import { MonthPnlCard } from '../components/MonthPnlCard';
import { MyTasks } from '../components/MyTasks';
import type { LogPreset } from './CycleDetailScreen';
import { seesPnl } from '../lib/permissions';
import { useEffect, useState } from 'react';
import { addDays, diffDays, fmtDate } from '../lib/dates';
import { friendlyError } from '../lib/errors';
import { setNoteDone } from '../lib/production';
import { useCatalog } from '../lib/catalog';
import { ExpiringLots } from '../components/ExpiringLots';
import { AssetReminders } from '../components/AssetReminders';
import { HrReminders } from '../components/HrReminders';
import { LossAlerts } from '../components/LossAlerts';
import { HomeReminders } from '../components/MilestonePanels';
import { HomeStats } from '../components/HomeStats';
import { CycleProgressList } from '../components/CycleProgressList';
import { TodayPlan } from '../components/TodayPlan';
import { HomeLinks } from '../components/HomeLinks';
import { useMyName } from '../lib/profile';
import { WebInboxCard } from '../components/WebInboxCard';
import { SyncBadge } from '../components/SyncBadge';
import { todayLocal, useOnline, useRecordSync } from '../lib/hooks';
import { useOrgs } from '../lib/orgs';
import type { TabId } from '../lib/tabs';
import { useAuth } from '../lib/auth';
import { authorLabel, canManageProduction, hasRole } from '../lib/roles';
import { retryFailed } from '../lib/outbox';
import { useTable } from '../lib/tables';
import { setIncidentActionDone } from '../lib/incidents';
import { dueActions } from '../lib/incidentsLogic';
import { areaPath, areaName } from '../lib/areas';
import { cycleTitle } from '../lib/cycles';

export function HomeTab({ onGo, onOpenCycle, onLogTask }: { onGo: (tab: TabId, section?: string) => void; onOpenCycle: (id: string) => void; onLogTask: (p: LogPreset) => void }) {
  const { active, fetchUsage } = useOrgs();
  const sync = useRecordSync();
  const { session } = useAuth();
  const uid = session?.user.id;
  const myName = useMyName(uid, session?.user.email ?? undefined);
  const logs = useTable('logs');
  const cycles = useTable('cycles');
  const areas = useTable('areas');
  const notes = useTable('notes');
  const incidents = useTable('incidents');
  const incidentActions = useTable('incidentActions');
  const online = useOnline();
  const [noteError, setNoteError] = useState<string | null>(null);
  const [todoSlot, setTodoSlot] = useState<HTMLDivElement | null>(null); // chỗ đầu trang cho khối "Tôi cần làm"
  const { workTypes, cropTypes } = useCatalog();
  // Hạn dùng gói (chỉ chủ cơ sở xem được), hiện cạnh ngày ở đầu Trang chủ
  const [planEnd, setPlanEnd] = useState<{ text: string; expired: boolean } | null>(null);
  const planOrg = active && hasRole(active.roles, 'owner') ? active.id : null;
  useEffect(() => {
    if (!planOrg || !navigator.onLine) { setPlanEnd(null); return; }
    let live = true;
    fetchUsage(planOrg).then((u) => { if (live && u) setPlanEnd({ text: new Date(u.period_end).toLocaleDateString('vi-VN'), expired: !u.is_current }); }).catch(() => undefined);
    return () => { live = false; };
  }, [planOrg, fetchUsage]);
  if (!active) return null;
  const canManage = canManageProduction(active.roles);

  const mine = cycles.filter(
    (c) => c.owner_org_id === active.id || areas.find((a) => a.id === c.area_id)?.organization_id === active.id,
  );
  // Chỉ vụ ĐANG SẢN XUẤT mới ghi việc được (vụ chuẩn bị hoặc tạm dừng thì chưa)
  const running = mine.filter((c) => c.status === 'active');
  const notStarted = mine.filter((c) => c.status === 'preparing' || c.status === 'paused');
  const mineIds = new Set(mine.map((c) => c.id));
  const today = new Date().toDateString();
  const todayLogs = logs
    .filter((l) => l.cycle_id && mineIds.has(l.cycle_id) && !l.voided_at && new Date(l.performed_at).toDateString() === today)
    .sort((a, b) => b.performed_at.localeCompare(a.performed_at));
  // Nhắc việc: ghi chú chưa xong của vụ trong cơ sở, quá hạn hoặc trong 3 ngày tới
  const todayIso = todayLocal();
  const limit = addDays(todayIso, 3);
  const reminders = notes
    .filter((n) => !n.done && mineIds.has(n.cycle_id) && n.note_date <= limit)
    .sort((a, b) => a.note_date.localeCompare(b.note_date));
  // việc khắc phục sự cố (D95): người quản lý thấy mọi việc đến hạn của vụ trong cơ sở, nhân viên chỉ thấy việc được giao cho mình
  const actionReminders = dueActions(incidentActions.filter((a) => mineIds.has(a.cycle_id) && (canManage || a.assignee_id === uid)), incidents, limit);
  const failed = [...sync.values()].filter((s) => s.state === 'needs_attention').length;

  return (
    <section>
      <div className="hero">
        <h1>Xin chào{myName ? `, ${myName}` : ''}</h1>
        <div className="hero-top">
          <small>
            {new Date().toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })}
            {planEnd && <span className={planEnd.expired ? 'hero-exp warn' : 'hero-exp'}> → Hạn: {planEnd.text}{planEnd.expired ? ' (đã hết hạn)' : ''}</span>}
          </small>
        </div>
      </div>

      {/* Luồng công việc LUÔN ở trên cùng, ngay dưới lời chào: khối mới của Trang chủ đặt bên dưới nó */}
      <HomeLinks org={active} onGo={onGo} />

      <div ref={setTodoSlot} />

      <MyTasks orgId={active.id} cycleIds={mineIds} onLog={onLogTask} />

      {active && seesPnl(active.perms) && <MonthPnlCard orgId={active.id} />}

      <TodayPlan cycleIds={mineIds} onOpenCycle={onOpenCycle} onOpenStatus={() => onGo('reports', 'assigned')} />

      {reminders.length + actionReminders.length > 0 && (
        <div className="card">
          <h2>Ghi chú cần nhớ ({reminders.length + actionReminders.length})</h2>
          {noteError && <p className="msg error" role="alert">{noteError}</p>}
          {actionReminders.map((a) => {
            const c = cycles.find((x) => x.id === a.cycle_id);
            const d = diffDays(todayIso, a.due_date!);
            const when = d < 0 ? `Quá hạn ${-d} ngày` : d === 0 ? 'Hôm nay' : d === 1 ? 'Ngày mai' : `Còn ${d} ngày`;
            return (
              <div className="note-row" key={a.id}>
                <label className="check">
                  <input type="checkbox" checked={false} disabled={!online} aria-label={`Đánh dấu xong: ${a.content}`}
                    onChange={() => { setNoteError(null); setIncidentActionDone(a.id, true).catch((e) => setNoteError(friendlyError(e))); }} />
                  <span>
                    Khắc phục sự cố: {a.content}
                    <small className="muted"> — {c ? cycleTitle(c, cropTypes.find((t) => t.id === c?.crop_type_id)?.name ?? '') : 'Vụ'} · {a.assignee_name ?? 'chưa giao ai'} · {fmtDate(a.due_date!)}</small>
                  </span>
                </label>
                <span className={d < 0 ? 'pill err' : d === 0 ? 'pill warn' : 'pill'}>{when}</span>
              </div>
            );
          })}
          {reminders.map((n) => {
            const c = cycles.find((x) => x.id === n.cycle_id);
            const d = diffDays(todayIso, n.note_date);
            const when = d < 0 ? `Quá hạn ${-d} ngày` : d === 0 ? 'Hôm nay' : d === 1 ? 'Ngày mai' : `Còn ${d} ngày`;
            return (
              <div className="note-row" key={n.id}>
                <label className="check">
                  <input type="checkbox" checked={false} disabled={!online} aria-label={`Đánh dấu xong: ${n.content}`}
                    onChange={() => { setNoteError(null); setNoteDone(n.id, true).catch((e) => setNoteError(friendlyError(e))); }} />
                  <span>
                    {n.content}
                    <small className="muted"> — {c ? cycleTitle(c, cropTypes.find((t) => t.id === c?.crop_type_id)?.name ?? '') : 'Vụ'} · {fmtDate(n.note_date)}</small>
                  </span>
                </label>
                <span className={d < 0 ? 'pill err' : d === 0 ? 'pill warn' : 'pill'}>{when}</span>
              </div>
            );
          })}
        </div>
      )}

      <WebInboxCard onGo={onGo} />

      <h2 className="sect band">Việc đã ghi hôm nay</h2>
      {todayLogs.length === 0 && <p className="muted">Hôm nay chưa ghi việc nào.</p>}
      {todayLogs.map((l) => {
        const c = cycles.find((x) => x.id === l.cycle_id);
        return (
          <div className="card slim" key={l.id}>
            <div className="row">
              <strong>
                {workTypes.find((w) => w.id === l.work_type_id)?.name ?? 'Việc'}
                {(authorLabel(l.author_name, l.author_roles) || (uid && l.created_by === uid ? 'Bạn' : '')) ? ` - ${authorLabel(l.author_name, l.author_roles) || 'Bạn'}` : ''}
              </strong>
              <span className="muted">{new Date(l.performed_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</span>
            </div>
            <p className="muted">
              {c ? `${cycleTitle(c, cropTypes.find((t) => t.id === c.crop_type_id)?.name ?? '')} · ${areaName(c.area_id, areas)}` : ''}
              {l.note ? ` — ${l.note}` : ''}
            </p>
            <LogPhotoStrip data={l.data} />
            <SyncBadge sync={sync.get(l.id)} />
          </div>
        );
      })}

      {running.length === 0 && (
        <div className="card">
          <p>Chưa có vụ nào đang sản xuất nên chưa ghi việc được.</p>
          {notStarted.length > 0 && (
            <p className="muted">Vụ đang chuẩn bị hoặc tạm dừng chỉ ghi việc được sau khi bấm "Bắt đầu sản xuất" hoặc "Tiếp tục" ở màn Sản xuất.</p>
          )}
          {canManage ? (
            mine.length === 0 && (
              <button className="primary" onClick={() => onGo(areas.every((a) => a.organization_id !== active.id) ? 'declare' : 'production', areas.every((a) => a.organization_id !== active.id) ? 'areas' : 'cycles')}>
                {areas.some((a) => a.organization_id === active.id) ? 'Tạo vụ đầu tiên' : 'Thêm phân khu đầu tiên'}
              </button>
            )
          ) : (
            <p className="muted">Hãy nhờ chủ cơ sở hoặc quản lý {mine.length === 0 ? 'tạo vụ nuôi trồng' : 'bắt đầu sản xuất'}.</p>
          )}
        </div>
      )}

      {failed > 0 && (
        <div className="card">
          <p className="msg error" role="alert">Có {failed} bản ghi cần xử lý (chưa gửi được lên máy chủ).</p>
          <button className="secondary" onClick={() => void retryFailed()}>Thử gửi lại</button>
        </div>
      )}

      <HomeReminders />
      <ExpiringLots />
      <AssetReminders onGo={onGo} />
      <HrReminders onGo={onGo} />
      <LossAlerts cycleIds={mineIds} onOpenCycle={onOpenCycle} />
      <CycleProgressList cycleIds={mineIds} onOpenCycle={onOpenCycle} />
      <HomeStats cycleIds={mineIds} onGo={onGo} todoSlot={todoSlot} />

    </section>
  );
}
