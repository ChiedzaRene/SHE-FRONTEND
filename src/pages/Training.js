import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Upload, CalendarCheck, CalendarX, Clock, Eye, Download, Plus, X, Users, CheckCircle2, AlertTriangle, Lock, PlayCircle, Hourglass, Undo2, ShieldCheck } from "lucide-react";
import { safetyTalksApi, sitesApi, trainingsApi } from "../api/endpoints";
import { useAuth } from "../context/AuthContext";
import { isReadOnly } from "../utils/roles";
import { useFeedback } from "../components/Feedback";
import FileViewer from "../components/FileViewer";
import LoadingScreen from "../components/LoadingScreen";
import useNewItems from "../hooks/useNewItems";

const ACCEPT = ".pdf,.png,.jpg,.jpeg,.gif,.webp,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt";
const MAX_BYTES = 10 * 1024 * 1024;
const PERIODS = [
  { value: "month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "3m", label: "Last 3 months" },
  { value: "quarter", label: "This quarter" },
  { value: "6m", label: "Last 6 months" },
  { value: "ytd", label: "Year to date" },
  { value: "12m", label: "Last 12 months" },
];
// may verify the trainings sites record (the same people the backend allows)
const TEAM_ROLES = ["super_admin", "admin", "she_team", "she_officer"];
const TRAINING_SUGGESTIONS = ["Fire fighting", "First aid", "Spill response", "Emergency evacuation", "PPE", "Manual handling", "Site induction", "Toolbox training"];

// "2026-10-19" -> "Mon 19 Oct 2026" (dates are calendar days, so build them locally, not from UTC)
const day = (iso, opts = { weekday: "short", day: "numeric", month: "short", year: "numeric" }) => {
  if (!iso) return "";
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, opts);
};
const fmtPct = (n) => (n === null || n === undefined ? "—" : `${Math.round(n)}%`);

const rateTone = (rate) => (rate == null ? "" : rate >= 90 ? "good" : rate >= 70 ? "warn" : "bad");
// The next Sunday, when the next submission window opens
const nextSunday = () => {
  const d = new Date();
  d.setDate(d.getDate() + ((7 - d.getDay()) % 7 || 7));
  return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" });
};

// Deadline passed without a talk: one card per site, most missed weeks first
function MissedPanel({ missed }) {
  const bySite = Object.values(
    missed.reduce((acc, m) => {
      if (!acc[m.site_id]) acc[m.site_id] = { ...m, weeks: [] };
      acc[m.site_id].weeks.push(m.week_of);
      return acc;
    }, {}),
  ).sort((a, b) => b.weeks.length - a.weeks.length || a.name.localeCompare(b.name));
  return (
    <section className="tt-panel tt-panel-missed" aria-label="Missed talks">
      <h3 className="tt-panel-head">
        <AlertTriangle size={18} aria-hidden="true" /> Missed
        <span className="tt-panel-count">{bySite.length} site{bySite.length === 1 ? "" : "s"}</span>
      </h3>
      <p className="tt-panel-note">
        The deadline passed without a talk ({missed.length} week{missed.length === 1 ? "" : "s"} in this period).
        The next week opens on {nextSunday()}.
      </p>
      {bySite.length ? (
        <ul className="tt-wanting-list tt-wanting-row">
          {bySite.map((s) => (
            <li key={s.site_id}>
              <div className="tt-wanting-site">
                <strong>{s.name}</strong>
                <span className="tt-wanting-tag">{s.weeks.length} missed</span>
              </div>
              <div className="tt-muted">{s.managers.join(", ") || "No manager assigned"}{s.region ? ` · ${s.region}` : ""}</div>
              <div className="tt-weeks">{s.weeks.map((w) => <span key={w}>Week of {day(w, { day: "numeric", month: "short" })}</span>)}</div>
            </li>
          ))}
        </ul>
      ) : <div className="tt-panel-empty"><CheckCircle2 size={16} aria-hidden="true" /> No missed talks in this period.</div>}
    </section>
  );
}

// Before the deadline: this week's talk is not in yet
function PendingPanel({ week }) {
  const pending = week?.open ? week.pending : [];
  return (
    <section className="tt-panel tt-panel-pending" aria-label="Still to submit">
      <h3 className="tt-panel-head">
        <Clock size={18} aria-hidden="true" /> Still to submit
        <span className="tt-panel-count">{pending.length} site{pending.length === 1 ? "" : "s"}</span>
      </h3>
      <p className="tt-panel-note">
        {week?.open
          ? <>Week of {day(week.week_of, { day: "numeric", month: "short" })} · closes at the end of <strong>{day(week.deadline, { weekday: "long", day: "numeric", month: "short" })}</strong></>
          : <>No week is open. The next one opens on {nextSunday()}.</>}
      </p>
      {pending.length ? (
        <ul className="tt-wanting-list tt-wanting-row">
          {pending.map((p) => (
            <li key={p.site_id}>
              <div className="tt-wanting-site"><strong>{p.name}</strong><span className="tt-wanting-tag">Not in yet</span></div>
              <div className="tt-muted">{p.managers.join(", ") || "No manager assigned"}{p.region ? ` · ${p.region}` : ""}</div>
            </li>
          ))}
        </ul>
      ) : week?.open
        ? <div className="tt-panel-empty"><CheckCircle2 size={16} aria-hidden="true" /> Every site has submitted this week's talk.</div>
        : <div className="tt-panel-empty">Nothing waiting until the next week opens.</div>}
    </section>
  );
}
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const errorText = async (err, fallback) => {
  let detail = err?.response?.data?.detail;
  const data = err?.response?.data;
  if (!detail && data instanceof Blob) {
    try {
      detail = JSON.parse(await data.text()).detail;
    } catch (e) {
      // not JSON
    }
  }
  if (Array.isArray(detail)) detail = detail.map((d) => d.msg).join(", ");
  return typeof detail === "string" ? detail : fallback;
};

const timeLeft = (deadline) => {
  const ms = new Date(deadline).getTime() - Date.now();
  if (ms <= 0) return "closing now";
  const h = Math.floor(ms / 3600000);
  if (h >= 24) return `${Math.floor(h / 24)} day${h >= 48 ? "s" : ""} ${h % 24} h left`;
  return h ? `${h} h ${Math.floor((ms % 3600000) / 60000)} min left` : `${Math.ceil(ms / 60000)} min left`;
};

function RateMeter({ rate, done, due, label = "Completion rate" }) {
  return (
    <div className="tt-meter">
      <div className="tt-meter-top">
        <span className="tt-meter-label">{label}</span>
        <span className="tt-meter-value">{fmtPct(rate)}</span>
      </div>
      <div className="tt-meter-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={rate ?? 0}>
        <div className="tt-meter-fill" style={{ width: `${rate ?? 0}%` }} />
      </div>
      <div className="tt-meter-sub">{due ? `${done} of ${due} weekly SHE talks submitted` : "No SHE talks due yet"}</div>
    </div>
  );
}

function DocButtons({ name, viewable, onOpen, onDownload, title }) {
  return (
    <span className="tt-doc">
      {viewable && (
        <button type="button" className="btn btn-outline btn-sm" onClick={onOpen} aria-label={`Open ${title}`}>
          <Eye size={14} /> Open
        </button>
      )}
      <button type="button" className="btn btn-outline btn-sm" onClick={onDownload} aria-label={`Download ${title}`}
        title={name}>
        <Download size={14} />{viewable ? "" : " Download"}
      </button>
    </span>
  );
}

// ---------------- Site manager: this week's talk ----------------

function TalkForm({ existing, onSaved, onCancel }) {
  const { notify } = useFeedback();
  const [title, setTitle] = useState(existing?.title || "");
  const [attendees, setAttendees] = useState(existing ? String(existing.attendees) : "");
  const [notes, setNotes] = useState(existing?.notes || "");
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    if (!title.trim()) return setError("Enter the title of the talk.");
    if (!/^\d+$/.test(attendees) || Number(attendees) < 1) return setError("Enter how many people were present.");
    if (!file) return setError("Attach the document for the talk (e.g. the signed attendance register).");
    if (file.size > MAX_BYTES) return setError("The file is too large (the limit is 10 MB).");
    const form = new FormData();
    form.append("title", title.trim());
    form.append("attendees", attendees);
    if (notes.trim()) form.append("notes", notes.trim());
    if (file) form.append("file", file);
    setBusy(true);
    try {
      const res = await safetyTalksApi.submit(form);
      notify(existing ? "Talk updated" : "Talk submitted", "success");
      onSaved(res.data);
    } catch (err) {
      setError(await errorText(err, "The talk couldn't be submitted."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="tt-form" onSubmit={submit} aria-label="Submit this week's talk">
      <div className="tt-form-grid">
        <div className="form-group tt-wide">
          <label className="form-label" htmlFor="talk-title">Title of the talk</label>
          <input id="talk-title" className="form-control" maxLength={200} value={title}
            onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Safe refuelling procedures" />
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="talk-attendees">People present</label>
          <input id="talk-attendees" className="form-control" type="number" min="1" step="1" value={attendees}
            onChange={(e) => setAttendees(e.target.value)} placeholder="e.g. 14" />
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="talk-file">Document</label>
          <input id="talk-file" className="form-control" type="file" accept={ACCEPT}
            onChange={(e) => setFile(e.target.files[0] || null)} />
          <small className="share-hint">The attendance register or talk notes · up to 10 MB</small>
        </div>
        <div className="form-group tt-wide">
          <label className="form-label" htmlFor="talk-notes">Notes (optional)</label>
          <textarea id="talk-notes" className="form-control" rows={2} maxLength={2000} value={notes}
            onChange={(e) => setNotes(e.target.value)} />
        </div>
      </div>
      {error && <div className="share-error" role="alert" style={{ margin: "0 0 12px" }}>{error}</div>}
      <div className="tt-form-actions">
        {onCancel && <button type="button" className="btn btn-outline" onClick={onCancel} disabled={busy}>Cancel</button>}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          <Upload size={16} /> {busy ? "Submitting…" : existing ? "Replace talk" : "Submit talk"}
        </button>
      </div>
    </form>
  );
}

function ManagerTalks() {
  const [current, setCurrent] = useState(null);
  const [history, setHistory] = useState(null);
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(null);
  const { notify } = useFeedback();

  const load = useCallback(async () => {
    const [cur, hist] = await Promise.all([
      safetyTalksApi.current().catch(() => ({ data: null })),
      safetyTalksApi.overview({ period: "12m" }).catch(() => ({ data: null })),
    ]);
    setCurrent(cur.data);
    setHistory(hist.data);
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!current) return <LoadingScreen message="Loading talks..." />;
  const talk = current.talk;
  const cum = current.cumulative || {};
  const download = (t) => safetyTalksApi.download(t.id, t.filename).catch(async (err) => notify(await errorText(err, "The file couldn't be downloaded."), "error"));

  return (
    <div className="tt-stack">
      <section className={`card tt-week ${current.open ? (talk ? "done" : "due") : "closed"}`} aria-label="This week's talk">
        <div className="tt-week-head">
          {current.open ? (talk ? <CheckCircle2 size={22} aria-hidden="true" /> : <Clock size={22} aria-hidden="true" />)
            : <Lock size={22} aria-hidden="true" />}
          <div>
            {current.open ? (
              <>
                <h2>{talk ? "This week's talk is in" : "This week's talk is due"}</h2>
                <p>
                  Week of {day(current.week_of)} · submissions close at the end of {day(current.deadline, { weekday: "long", day: "numeric", month: "long" })}
                  {" "}({timeLeft(current.deadline)})
                </p>
              </>
            ) : (
              <>
                <h2>Submissions are closed</h2>
                <p>Talks can be submitted from Sunday until the end of Tuesday. The next window opens on {day(current.next_open, { weekday: "long", day: "numeric", month: "long" })}.</p>
              </>
            )}
          </div>
        </div>
        {current.open && talk && !editing && (
          <div className="tt-week-talk">
            <div>
              <strong>{talk.title}</strong>
              <div className="tt-muted">{talk.attendees} present · {talk.filename}{talk.updated_at ? " · updated" : ""}</div>
            </div>
            <div className="tt-week-actions">
              <DocButtons name={talk.filename} viewable={talk.can_view} title={talk.title} onOpen={() => setOpen(talk)}
                onDownload={() => download(talk)} />
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditing(true)}>Replace</button>
            </div>
          </div>
        )}
        {current.open && (!talk || editing) && (
          <TalkForm existing={editing ? talk : null} onCancel={editing ? () => setEditing(false) : null}
            onSaved={() => { setEditing(false); load(); }} />
        )}
      </section>

      <div className="tt-two">
        <section className="card tt-pad" aria-label="Completion rate">
          <RateMeter rate={cum.rate} done={cum.done || 0} due={cum.due || 0} label="Your completion rate" />
          <p className="tt-muted" style={{ marginTop: 8 }}>Since {day(current.tracking_since)}. The more weeks with a talk, the higher it goes.</p>
        </section>
        <section className="card tt-pad" aria-label="Missed weeks">
          <h3 className="tt-h3">Missed weeks</h3>
          {cum.missed_weeks?.length ? (
            <ul className="tt-chips">{cum.missed_weeks.map((w) => <li key={w}><CalendarX size={13} aria-hidden="true" /> {day(w)}</li>)}</ul>
          ) : <p className="tt-muted">None. Keep it up.</p>}
        </section>
      </div>

      <section className="card" aria-label="Your talks">
        <div className="card-header"><div className="card-title">Your talks (last 12 months)</div></div>
        {history?.talks?.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Week of</th><th>Talk</th><th>People present</th><th>Document</th></tr></thead>
              <tbody>
                {history.talks.map((t) => (
                  <tr key={t.id}>
                    <td>{day(t.week_of)}</td>
                    <td><strong>{t.title}</strong>{t.notes && <div className="tt-muted">{t.notes}</div>}</td>
                    <td>{t.attendees}</td>
                    <td><DocButtons name={t.filename} viewable={t.can_view} title={t.title} onOpen={() => setOpen(t)} onDownload={() => download(t)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <div className="files-empty">No talks submitted yet.</div>}
      </section>

      {open && (
        <FileViewer file={{ ...open, can_download: true }} onClose={() => setOpen(null)} onDownload={download}
          load={() => safetyTalksApi.view(open.id)} />
      )}
    </div>
  );
}

// ---------------- SHE team / admins: every site's submissions ----------------

function TalksTracker() {
  const { notify } = useFeedback();
  const [params, setParams] = useSearchParams();
  const period = PERIODS.some((p) => p.value === params.get("period")) ? params.get("period") : "month";
  const siteId = params.get("site") || "";
  const region = params.get("region") || "";
  const [sites, setSites] = useState([]);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(null);

  useEffect(() => { sitesApi.getAll().then((r) => setSites(r.data || [])).catch(() => setSites([])); }, []);
  useEffect(() => {
    let live = true;
    setError("");
    safetyTalksApi
      .overview({ period, ...(siteId ? { site_id: siteId } : {}), ...(region ? { region } : {}) })
      .then((r) => live && setData(r.data))
      .catch(async (err) => live && setError(await errorText(err, "Could not load the talks.")));
    return () => { live = false; };
  }, [period, siteId, region]);

  const setFilter = (key, value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key === "region") next.delete("site");
    setParams(next, { replace: true });
  };
  const siteChoices = useMemo(() => sites.filter((s) => !region || s.region === region), [sites, region]);
  const download = (t) => safetyTalksApi.download(t.id, t.filename).catch(async (err) => notify(await errorText(err, "The file couldn't be downloaded."), "error"));

  if (!data && !error) return <LoadingScreen message="Loading talks..." />;
  const t = data?.totals || {};
  const week = data?.this_week;

  return (
    <div className="tt-stack">
      <div className="tt-filters" role="group" aria-label="Talk filters">
        <div className="form-group">
          <label className="form-label" htmlFor="tt-region">Region</label>
          <select id="tt-region" className="form-control" value={region} onChange={(e) => setFilter("region", e.target.value)}>
            <option value="">All regions</option>
            {(data?.regions || []).map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="tt-site">Site</label>
          <select id="tt-site" className="form-control" value={siteId} onChange={(e) => setFilter("site", e.target.value)}>
            <option value="">All sites</option>
            {siteChoices.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="tt-period">Period</label>
          <select id="tt-period" className="form-control" value={period}
            onChange={(e) => setFilter("period", e.target.value === "month" ? "" : e.target.value)}>
            {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
        </div>
      </div>

      {error && <div className="card" role="alert" style={{ padding: 16, color: "#991B1B" }}>{error}</div>}
      {data && (
        <>
          <div className="dash-kpis">
            <div className="dash-kpi"><RateMeter rate={t.rate} done={t.done} due={t.due} /></div>
            <div className="dash-kpi">
              <div className="dash-kpi-label">Talks submitted</div>
              <div className="dash-kpi-value">{t.done}</div>
              <div className="dash-kpi-sub">of {t.due} due across {t.sites} site{t.sites === 1 ? "" : "s"}</div>
            </div>
            <div className="dash-kpi">
              <div className="dash-kpi-label">Missed weeks</div>
              <div className="dash-kpi-value">{t.missed}</div>
              <div className="dash-kpi-sub">Windows that closed without a talk</div>
            </div>
            <div className="dash-kpi">
              <div className="dash-kpi-label">People reached</div>
              <div className="dash-kpi-value">{(t.attendees || 0).toLocaleString()}</div>
              <div className="dash-kpi-sub">Attendance across the talks</div>
            </div>
          </div>

          {/* before the deadline: who still has to submit this week; after it: who missed */}
          {week?.open ? <PendingPanel week={week} /> : <MissedPanel missed={data.missed} />}

          <section className="card" aria-label="Completion by site">
            <div className="card-header">
              <div className="card-title">Completion by site</div>
              <span className="tt-muted">Weeks with a talk submitted, of the weeks due · worst first</span>
            </div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Site</th><th>Region</th><th>Site manager</th><th>Talks submitted</th></tr></thead>
                <tbody>
                  {[...data.sites]
                    .sort((a, b) => (a.rate ?? 101) - (b.rate ?? 101) || a.name.localeCompare(b.name))
                    .map((s) => {
                      const missed = s.missed_weeks?.length || 0;
                      return (
                        <tr key={s.site_id} className={missed ? "tt-row-missed" : undefined}>
                          <td><strong>{s.name}</strong></td>
                          <td>{s.region || "—"}</td>
                          <td>{s.managers.join(", ") || "—"}</td>
                          <td>
                            <div className="tt-cellbar">
                              <div className="tt-meter-track"><div className={`tt-meter-fill ${rateTone(s.rate)}`} style={{ width: `${s.rate ?? 0}%` }} /></div>
                              <span>{s.due ? `${s.done} of ${s.due} · ${fmtPct(s.rate)}` : "None due yet"}</span>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card" aria-label="Submitted talks">
            <div className="card-header"><div className="card-title">Submitted talks ({data.talks.length})</div></div>
            {data.talks.length ? (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Week of</th><th>Site</th><th>Talk</th><th>People present</th><th>Submitted by</th><th>Document</th></tr></thead>
                  <tbody>
                    {data.talks.map((tk) => (
                      <tr key={tk.id}>
                        <td>{day(tk.week_of)}</td>
                        <td>{tk.site_name}{tk.region && <div className="tt-muted">{tk.region}</div>}</td>
                        <td><strong>{tk.title}</strong>{tk.notes && <div className="tt-muted">{tk.notes}</div>}</td>
                        <td>{tk.attendees}</td>
                        <td>{tk.submitted_by_name}</td>
                        <td><DocButtons name={tk.filename} viewable={tk.can_view} title={tk.title} onOpen={() => setOpen(tk)} onDownload={() => download(tk)} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <div className="files-empty">No talks submitted in this period.</div>}
          </section>
        </>
      )}
      {open && (
        <FileViewer file={{ ...open, can_download: true }} onClose={() => setOpen(null)} onDownload={download}
          load={() => safetyTalksApi.view(open.id)} />
      )}
    </div>
  );
}

// ---------------- SHE trainings (fire fighting, first aid...) ----------------

// fixedSite: a site manager records a training for their own site only (no site picker).
// editing: a training the SHE team sent back, which the site fixes and sends again.
function TrainingForm({ sites, fixedSite, editing, onSaved, onCancel }) {
  const { notify } = useFeedback();
  const [f, setF] = useState(() => editing ? {
    date: String(editing.date || "").slice(0, 10) || todayIso(), training_module: editing.training_module || "",
    trainer_name: editing.trainer_name || "", personnel: editing.personnel || "", type: editing.type || "",
    comments: editing.comments || "", video_link: editing.video_link || "",
  } : { date: todayIso(), training_module: "", trainer_name: "", personnel: "", type: "", comments: "", video_link: "" });
  // one training can be given to several sites at once; each site has its own number trained
  const [counts, setCounts] = useState(() => {
    if (editing) return { [editing.site_id]: String(editing.trained_employees || "") };
    return fixedSite ? { [fixedSite.id]: "" } : {};
  });
  const bySite = Boolean(fixedSite || editing);
  const [find, setFind] = useState("");
  const chosen = bySite ? [fixedSite || { id: editing.site_id, name: "" }] : sites.filter((s) => s.id in counts);
  const toggleSite = (id) => setCounts((c) => {
    const next = { ...c };
    if (id in next) delete next[id];
    else next[id] = "";
    return next;
  });
  const shown = sites.filter((s) => !find.trim() || `${s.name} ${s.region || ""}`.toLowerCase().includes(find.trim().toLowerCase()));
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    if (!chosen.length) return setError("Choose the site or sites trained.");
    if (!f.training_module.trim() || !f.trainer_name.trim() || !f.personnel.trim()) return setError("Fill in the training, the trainer and the people trained.");
    const missing = chosen.find((s) => !/^\d+$/.test(String(counts[s.id])) || Number(counts[s.id]) < 1);
    if (missing) return setError(chosen.length > 1 ? `Enter how many people were trained at ${missing.name}.` : "Enter how many people were trained.");
    const link = f.video_link.trim();
    if (link && !/^https:\/\/\S+$/.test(link)) return setError("The recording link must be a full web address starting with https://");
    if (!file && !link && !editing?.has_document) return setError("Attach the supporting document (e.g. the attendance register), or give the link to the recording.");
    if (file && file.size > MAX_BYTES) return setError("The file is too large (the limit is 10 MB).");
    const form = new FormData();
    Object.entries(f).forEach(([k, v]) => { if (String(v).trim()) form.append(k, String(v).trim()); });
    chosen.forEach((s) => {
      if (!editing) form.append("site_id", String(s.id));
      form.append("trained_employees", String(counts[s.id]));
    });
    if (file) form.append("file", file);
    setBusy(true);
    try {
      const res = editing ? await trainingsApi.resubmit(editing.id, form) : await trainingsApi.record(form);
      notify(bySite ? "Training sent to the SHE team to verify" : "Training recorded", "success");
      onSaved(res.data);
    } catch (err) {
      setError(await errorText(err, "The training couldn't be recorded."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card tt-pad" onSubmit={submit} aria-label={editing ? "Fix and resend the training" : "Record a training"}>
      <div className="card-header" style={{ padding: 0, border: 0, marginBottom: 12 }}>
        <div className="card-title">{editing ? "Fix and resend the training" : "Record a training"}</div>
        <button type="button" className="btn btn-outline btn-sm" onClick={onCancel} aria-label="Close the training form"><X size={16} /></button>
      </div>
      {editing?.review_note && (
        <div className="tr-review-note" role="note"><Undo2 size={15} aria-hidden="true" /> <span><strong>The SHE team asked you to fix:</strong> {editing.review_note}</span></div>
      )}
      {bySite && (
        <p className="tt-muted" style={{ marginTop: 0 }}>
          For a training given at {fixedSite?.name || "your site"} (an induction, a drill, a toolbox training…). It counts straight
          away, and the SHE team checks the details and verifies it.
        </p>
      )}
      <div className="tt-form-grid">
        <div className="form-group">
          <label className="form-label" htmlFor="tr-date">Date</label>
          <input id="tr-date" type="date" className="form-control" max={todayIso()} value={f.date} onChange={set("date")} />
        </div>
        {!bySite && <fieldset className="form-group tt-wide tr-sites">
          <legend className="form-label">Sites trained <span className="tt-muted">(choose every site that attended)</span></legend>
          {sites.length > 8 && (
            <input type="search" className="form-control" aria-label="Find a site" placeholder="Find a site or region"
              value={find} onChange={(e) => setFind(e.target.value)} />
          )}
          <div className="tr-site-list">
            {shown.map((s) => (
              <label key={s.id} className={`inc-check${s.id in counts ? " on" : ""}`}>
                <input type="checkbox" checked={s.id in counts} onChange={() => toggleSite(s.id)} />
                {s.name}{s.region && <span className="tt-muted"> · {s.region}</span>}
              </label>
            ))}
            {!shown.length && <span className="tt-muted">No site matches.</span>}
          </div>
        </fieldset>}
        <div className="form-group">
          <label className="form-label" htmlFor="tr-name">Name of training</label>
          <input id="tr-name" className="form-control" list="tr-suggestions" maxLength={200} value={f.training_module}
            onChange={set("training_module")} placeholder="e.g. Fire fighting" />
          <datalist id="tr-suggestions">{TRAINING_SUGGESTIONS.map((s) => <option key={s} value={s} />)}</datalist>
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="tr-trainer">Trainer</label>
          <input id="tr-trainer" className="form-control" maxLength={150} value={f.trainer_name} onChange={set("trainer_name")} />
        </div>
        <div className="form-group tt-wide">
          <label className="form-label" htmlFor="tr-people">Personnel trained</label>
          <textarea id="tr-people" className="form-control" rows={2} maxLength={2000} value={f.personnel}
            onChange={set("personnel")} placeholder="Names of the people trained, separated by commas" />
        </div>
        {chosen.length === 1 && (
          <div className="form-group">
            <label className="form-label" htmlFor="tr-count">Number trained</label>
            <input id="tr-count" type="number" min="1" step="1" className="form-control" value={counts[chosen[0].id]}
              onChange={(e) => setCounts((c) => ({ ...c, [chosen[0].id]: e.target.value }))} />
          </div>
        )}
        {chosen.length > 1 && (
          <div className="form-group tt-wide">
            <span className="form-label">Number trained at each site</span>
            <div className="tr-counts">
              {chosen.map((s) => (
                <label key={s.id}>
                  <span>{s.name}</span>
                  <input type="number" min="1" step="1" className="form-control" aria-label={`Number trained at ${s.name}`}
                    value={counts[s.id]} onChange={(e) => setCounts((c) => ({ ...c, [s.id]: e.target.value }))} />
                </label>
              ))}
            </div>
          </div>
        )}
        <div className="form-group">
          <label className="form-label" htmlFor="tr-file">Supporting document{editing?.has_document ? " (leave empty to keep " + editing.document_name + ")" : ""}</label>
          <input id="tr-file" type="file" className="form-control" accept={ACCEPT} onChange={(e) => setFile(e.target.files[0] || null)} />
        </div>
        <div className="form-group tt-wide">
          <label className="form-label" htmlFor="tr-video">Recording link (online training)</label>
          <input id="tr-video" type="url" className="form-control" maxLength={1000} value={f.video_link} onChange={set("video_link")}
            placeholder="https://… (the OneDrive folder with the recorded video)" />
          <small className="tt-muted">Sites open this link to watch the recording. A document isn't needed when there is a recording.</small>
        </div>
        <div className="form-group tt-wide">
          <label className="form-label" htmlFor="tr-notes">Notes (optional)</label>
          <textarea id="tr-notes" className="form-control" rows={2} maxLength={2000} value={f.comments} onChange={set("comments")} />
        </div>
      </div>
      {error && <div className="share-error" role="alert" style={{ margin: "0 0 12px" }}>{error}</div>}
      <div className="tt-form-actions">
        <button type="button" className="btn btn-outline" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          <Upload size={16} /> {busy ? "Saving…" : editing ? "Resend to the SHE team" : bySite ? "Submit training" : "Record training"}
        </button>
      </div>
    </form>
  );
}

const TRAINING_STATUS = {
  verified: { label: "Verified", cls: "badge-green", Icon: ShieldCheck },
  submitted: { label: "Awaiting verification", cls: "badge-amber", Icon: Hourglass },
  returned: { label: "Sent back to the site", cls: "badge-red", Icon: Undo2 },
};

// Status, who recorded it, and (for the SHE team) verify or send back; (for the site) fix a sent-back training
function TrainingStatus({ t, canReview, canFix, onChanged, onFix }) {
  const { notify } = useFeedback();
  const [returning, setReturning] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const st = TRAINING_STATUS[t.status] || TRAINING_STATUS.verified;
  const review = async (decision) => {
    setError("");
    if (decision === "return" && note.trim().length < 2) return setError("Say what the site needs to fix.");
    setBusy(true);
    try {
      const res = await trainingsApi.review(t.id, decision === "verify" ? { decision } : { decision, note: note.trim() });
      notify(decision === "verify" ? "Training verified" : "Training sent back to the site", "success");
      setReturning(false);
      onChanged(res.data);
    } catch (err) {
      setError(await errorText(err, "That didn't work. Try again."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="tr-status">
      <span className={`badge ${st.cls}`}><st.Icon size={12} aria-hidden="true" /> {st.label}</span>
      {t.recorded_by_name && <div className="tt-muted">{t.recorded_by_site ? "Recorded by the site" : "Recorded"}: {t.recorded_by_name}</div>}
      {t.status === "verified" && t.recorded_by_site && t.verified_by_name && <div className="tt-muted">Verified by {t.verified_by_name}</div>}
      {t.status === "returned" && t.review_note && <div className="tr-review-note-sm">“{t.review_note}”</div>}
      {canReview && t.status === "submitted" && !returning && (
        <div className="tr-review-actions">
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => review("verify")}
            aria-label={`Verify ${t.training_module}`}><CheckCircle2 size={14} aria-hidden="true" /> Verify</button>
          <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => setReturning(true)}
            aria-label={`Send ${t.training_module} back to the site`}><Undo2 size={14} aria-hidden="true" /> Send back</button>
        </div>
      )}
      {canReview && returning && (
        <div className="tr-review-actions tr-review-form">
          <label className="sr-only" htmlFor={`tr-note-${t.id}`}>What the site needs to fix</label>
          <textarea id={`tr-note-${t.id}`} className="form-control" rows={2} maxLength={1000} value={note}
            placeholder="What the site needs to fix" onChange={(e) => setNote(e.target.value)} />
          <div>
            <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => { setReturning(false); setError(""); }}>Cancel</button>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => review("return")}>Send back</button>
          </div>
        </div>
      )}
      {canFix && t.status === "returned" && (
        <div className="tr-review-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onFix(t)}>Fix and resend</button>
        </div>
      )}
      {error && <div className="share-error" role="alert">{error}</div>}
    </div>
  );
}

function SheTrainings({ canRecord, canReview, mySiteId }) {
  const { notify } = useFeedback();
  const newIds = useNewItems("trainings");
  const [trainings, setTrainings] = useState(null);
  const [sites, setSites] = useState([]);
  const [adding, setAdding] = useState(false);
  const [fixing, setFixing] = useState(null);
  const [awaitingOnly, setAwaitingOnly] = useState(false);
  const [open, setOpen] = useState(null);
  const isSite = Boolean(mySiteId);
  const mySite = isSite ? (sites.find((s) => s.id === mySiteId) || { id: mySiteId, name: "" }) : null;

  const load = useCallback(() => {
    trainingsApi.getAll().then((r) => setTrainings(r.data || [])).catch(() => setTrainings([]));
  }, []);
  useEffect(() => {
    load();
    sitesApi.getAll().then((r) => setSites(r.data || [])).catch(() => setSites([]));
  }, [load]);
  const siteName = (id) => sites.find((s) => s.id === id)?.name || "";
  const download = (t) => trainingsApi.downloadDocument(t.id, t.document_name).catch(async (err) => notify(await errorText(err, "The file couldn't be downloaded."), "error"));

  if (!trainings) return <LoadingScreen message="Loading trainings..." />;
  // a training given to several sites at once is one row, with each site's number trained
  const rows = [];
  const bySession = {};
  const awaiting = trainings.filter((t) => t.status === "submitted").length;
  trainings.filter((t) => !awaitingOnly || t.status === "submitted").forEach((t) => {
    if (t.session_id && bySession[t.session_id]) return bySession[t.session_id].parts.push(t);
    const row = { ...t, parts: [t] };
    if (t.session_id) bySession[t.session_id] = row;
    rows.push(row);
  });
  return (
    <div className="tt-stack">
      {canRecord && !adding && !fixing && (
        <div><button type="button" className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={16} /> Record a training</button></div>
      )}
      {adding && (
        <TrainingForm sites={sites} fixedSite={mySite} onCancel={() => setAdding(false)} onSaved={() => { setAdding(false); load(); }} />
      )}
      {fixing && (
        <TrainingForm key={fixing.id} sites={sites} fixedSite={mySite} editing={fixing} onCancel={() => setFixing(null)}
          onSaved={() => { setFixing(null); load(); }} />
      )}
      <section className="card" aria-label="Trainings">
        <div className="card-header">
          <div className="card-title">Trainings ({rows.length})</div>
          {canReview && (awaiting > 0 || awaitingOnly) && (
            <button type="button" className={`btn btn-sm ${awaitingOnly ? "btn-primary" : "btn-outline"}`} aria-pressed={awaitingOnly}
              onClick={() => setAwaitingOnly((v) => !v)}>
              <Hourglass size={14} aria-hidden="true" /> Awaiting verification ({awaiting})
            </button>
          )}
        </div>
        {rows.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Training</th><th>Trainer</th><th>Personnel trained</th><th>Site</th><th>Document / recording</th><th>Status</th></tr></thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id}>
                    <td>{day(t.date)}</td>
                    <td>
                      <strong>{t.training_module}</strong>
                      {t.parts.some((p) => newIds.has(p.id)) && <span className="badge-new" style={{ marginLeft: 8 }}>NEW</span>}
                      {t.type && <div className="tt-muted">{t.type}</div>}
                    </td>
                    <td>{t.trainer_name || "—"}</td>
                    <td><div><Users size={13} aria-hidden="true" /> {t.parts.reduce((n, p) => n + (p.trained_employees || 0), 0)}</div><div className="tt-muted">{t.personnel}</div></td>
                    <td>
                      {t.parts.length > 1
                        ? <ul className="tr-site-parts">{t.parts.map((p) => <li key={p.id}>{siteName(p.site_id)} <span className="tt-muted">({p.trained_employees})</span></li>)}</ul>
                        : siteName(t.site_id)}
                      {t.parts.length === 1 && (t.session_sites || []).length > 1 && (
                        <div className="tt-muted">Joint training with {t.session_sites.length - 1} other site{t.session_sites.length > 2 ? "s" : ""}</div>
                      )}
                    </td>
                    <td>
                      {t.has_document && (
                        <DocButtons name={t.document_name} viewable={t.document_viewable} title={t.training_module}
                          onOpen={() => setOpen(t)} onDownload={() => download(t)} />
                      )}
                      {t.video_link && (
                        <a className="btn btn-outline btn-sm tt-video" href={t.video_link} target="_blank" rel="noopener noreferrer"
                          aria-label={`Watch the recording of ${t.training_module} (opens in a new tab)`}>
                          <PlayCircle size={14} aria-hidden="true" /> Watch recording
                        </a>
                      )}
                      {!t.has_document && !t.video_link && <span className="tt-muted">—</span>}
                    </td>
                    <td>
                      <TrainingStatus t={t} canReview={canReview} canFix={isSite && t.site_id === mySiteId}
                        onChanged={load} onFix={(x) => { setAdding(false); setFixing(x); window.scrollTo({ top: 0, behavior: "smooth" }); }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <div className="files-empty">{awaitingOnly ? "No trainings are waiting to be verified." : "No trainings recorded yet."}</div>}
      </section>
      {open && (
        <FileViewer
          file={{ id: open.id, title: open.training_module, filename: open.document_name, content_type: open.document_type, can_download: true }}
          onClose={() => setOpen(null)} onDownload={() => download(open)} load={() => trainingsApi.viewDocument(open.id)} />
      )}
    </div>
  );
}

export default function Trainings() {
  const { user } = useAuth();
  const isManager = user?.role === "site_manager";
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "trainings" ? "trainings" : "talks";
  const choose = (value) => {
    const next = new URLSearchParams(params);
    if (value === "talks") next.delete("tab");
    else next.set("tab", value);
    setParams(next, { replace: true });
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">SHE Talks &amp; Training</h1>
          <p className="page-subtitle">
            {isManager
              ? "Give the SHE talk each week and submit it between Sunday and the end of Tuesday. Record the trainings your site runs for the SHE team to verify; trainings the SHE team gives you are listed too."
              : "Weekly SHE talks from every site, trainings given by the SHE team, and trainings sites record for the SHE team to verify."}
          </p>
        </div>
      </div>
      <div className="tt-tabs" role="tablist" aria-label="Talks and training">
        <button type="button" role="tab" aria-selected={tab === "talks"} className={tab === "talks" ? "active" : ""} onClick={() => choose("talks")}>
          <CalendarCheck size={16} aria-hidden="true" /> SHE talks
        </button>
        <button type="button" role="tab" aria-selected={tab === "trainings"} className={tab === "trainings" ? "active" : ""} onClick={() => choose("trainings")}>
          <Users size={16} aria-hidden="true" /> SHE trainings
        </button>
      </div>
      {tab === "talks" ? (isManager ? <ManagerTalks /> : <TalksTracker />) : (
        <SheTrainings
          canRecord={(isManager && Boolean(user?.site_id)) || (!isManager && user?.role !== "regional_manager" && !isReadOnly(user?.role))}
          canReview={TEAM_ROLES.includes(user?.role)}
          mySiteId={isManager ? user?.site_id : null}
        />
      )}
    </div>
  );
}
