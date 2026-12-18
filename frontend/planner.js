/*
  margin — planner: workload forecast, risks, availability and recovery
  =====================================================================
  sits on top of the weekly calendar. all numbers come from the server's
  deterministic forecast; this module only explains and displays them.
*/

import {
  api, nav, el, clear, toast, loading, errorBox, emptyState, confirmDialog, openModal,
  statusChip, formatDate, formatDateLong, formatHours, formatMinutes, relativeDays, todayISO, nowMinutes,
  addDays, icon,
} from "./core.js";
import { registerOverviewSection } from "./assessment.js";

let forecast = null;        // last forecast response
let deadlines = [];         // from /calendar
let loadingPromise = null;
let calendarTasks = () => [];  // getter for the calendar's task list (set by app.js)

const RAIL_LIST_LIMIT = 6;     // items shown per rail section before "+ n more"
const UPCOMING_DAYS = 14;

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];


// ---------------------------------------------------------------------------
// data
// ---------------------------------------------------------------------------
export async function loadForecast(termId) {
  const q = new URLSearchParams({ today: todayISO(), nowMinutes: String(nowMinutes()) });
  if (termId) q.set("termId", termId);
  loadingPromise = api(`/planning/forecast?${q}`).then((data) => { forecast = data; return data; });
  try { return await loadingPromise; } finally { loadingPromise = null; }
}

export function setDeadlines(list) { deadlines = list || []; }
export function setCalendarTaskSource(getter) { calendarTasks = getter; }
export function getForecast() { return forecast; }

function termId() {
  return document.getElementById("term-select")?.value || nav.state?.currentTermId || "";
}


// ---------------------------------------------------------------------------
// planner around the week grid:
//   #planner-top      one-line summary + plan actions (above the grid)
//   #planner-rail     needs attention · unscheduled · upcoming (beside the grid)
//   #planner-forecast per-assessment forecast table (below the grid)
// ---------------------------------------------------------------------------
export async function renderPlannerTop() {
  const root = document.getElementById("planner-top");
  if (!root) return;
  if (!forecast) {
    clear(root).appendChild(loading("Working out your workload…"));
    try { await loadForecast(termId()); } catch (err) {
      clear(root).appendChild(errorBox(`Couldn't load the forecast: ${err.message}`, renderPlannerTop));
      renderPlannerRail();
      return;
    }
  }
  clear(root);
  const f = forecast;

  // summary + actions
  const free = f.summary?.freeMinutesNext14 ?? 0;
  const due = f.summary?.demandMinutesDueNext14 ?? 0;
  const share = free ? Math.round((due / free) * 100) : null;
  root.appendChild(el("div.planner-summary",
    el("div.summary-stats",
      el("span.summary-period", "Next 14 days"),
      stat(formatHours(free), "free", "after classes and commitments, within your study limits"),
      stat(formatHours(due), "of work due", "estimated work left on assessments due in the next 14 days"),
      stat(share === null ? "—" : `${share}%`, "of free time needed", "how much of that free time the work needs",
        share !== null && share > 100 ? "over" : share !== null && share > 80 ? "tight" : ""),
    ),
    el("div.planner-actions",
      el("button.btn.btn-primary.btn-sm", { type: "button", id: "rebuild-plan-btn", onclick: openRecovery }, "I'm behind — rebuild my plan"),
      el("button.btn.btn-ghost.btn-sm", { type: "button", onclick: openAvailability }, "Study availability"),
      el("button.btn.btn-ghost.btn-sm", { type: "button", onclick: () => document.getElementById("schedule-btn").click() }, "Weekly commitments"),
    ),
  ));

  renderPlannerRail();
  renderForecastTable();
}

// per-assessment forecast, below the calendar
function renderForecastTable() {
  const root = document.getElementById("planner-forecast");
  if (!root || !forecast) return;
  const f = forecast;
  const rows = [...f.assessments]
    .filter(a => a.status !== "done")
    .sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999"));
  const table = el("div.forecast-list",
    el("div.forecast-head",
      el("h3", "Assessment forecast"),
      el("details.definitions",
        el("summary", "What do these labels mean?"),
        el("dl", ...Object.entries(f.definitions).flatMap(([k, v]) => [el("dt", statusChip(k)), el("dd", v)])),
        el("p.small.muted", "Assumptions: ", f.assumptions.join("; "), "."),
      ),
    ),
  );
  if (!rows.length) table.appendChild(emptyState("No upcoming assessments."));
  rows.forEach(a => table.appendChild(buildForecastRow(a)));
  clear(root).appendChild(table);
}

// the rail beside the week grid. it re-renders whenever the calendar does, so
// it only uses data already in memory (calendar tasks, deadlines, forecast)
export function renderPlannerRail() {
  const root = document.getElementById("planner-rail");
  if (!root) return;
  clear(root).append(buildAttentionSection(), buildUnscheduledSection(), buildUpcomingSection());
}

function railSection(title, count, ...children) {
  return el("section.rail-section", { "aria-label": title },
    el("div.rail-head",
      el("h3", title),
      count ? el("span.rail-count", { "aria-hidden": "true" }, String(count)) : null),
    ...children);
}

function moreNote(total) {
  return total > RAIL_LIST_LIMIT ? el("p.rail-more", `+ ${total - RAIL_LIST_LIMIT} more`) : null;
}

function buildAttentionSection() {
  const today = todayISO();
  const overdue = calendarTasks()
    .filter(t => t.status !== "done" && t.dueDate && t.dueDate.slice(0, 10) < today)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const risks = forecast ? forecast.risks.filter(r => !r.ack) : [];
  const dismissed = forecast ? forecast.risks.filter(r => r.ack) : [];
  const total = overdue.length + risks.length;

  const body = [];
  if (overdue.length) {
    body.push(el("div.rail-group",
      el("p.rail-group-label", icon("alert"), `${overdue.length} overdue task${overdue.length === 1 ? "" : "s"}`),
      el("ul.rail-list", ...overdue.slice(0, RAIL_LIST_LIMIT).map(t => el("li", taskRow(t, `planned ${formatDate(t.dueDate)}`)))),
      moreNote(overdue.length),
      el("button.btn.btn-ghost.btn-sm.rail-action", { type: "button", onclick: openRecovery }, "Find new slots for these"),
    ));
  }
  if (risks.length) {
    body.push(el("div.risk-list", ...risks.slice(0, RAIL_LIST_LIMIT).map(r => buildRisk(r)), moreNote(risks.length)));
  }
  if (dismissed.length) {
    body.push(el("details.dismissed-risks",
      el("summary", `${dismissed.length} dismissed`),
      ...dismissed.map(r => buildRisk(r))));
  }
  if (!total) {
    body.unshift(el("p.rail-empty", !forecast
      ? "Checking your workload…"
      : forecast.assessments.length
        ? "Nothing needs attention right now."
        : "Add assessments with due dates (or upload a syllabus) to see what needs attention."));
  }
  return railSection("Needs attention", total, ...body);
}

function buildUnscheduledSection() {
  const tasks = calendarTasks()
    .filter(t => t.status !== "done" && !t.dueDate)
    .sort((a, b) => (a.courseName || "").localeCompare(b.courseName || ""));
  const body = tasks.length
    ? [
        el("p.rail-hint", "Drag a task onto a day to plan it, or open it to pick a date."),
        el("ul.rail-list", ...tasks.slice(0, RAIL_LIST_LIMIT).map(t => el("li", taskRow(t, t.projectTitle, true)))),
        moreNote(tasks.length),
      ]
    : [el("p.rail-empty", "Every open task has a day.")];
  return railSection("Unscheduled", tasks.length, ...body);
}

function buildUpcomingSection() {
  const today = todayISO();
  const until = addDays(today, UPCOMING_DAYS);
  const statusById = new Map((forecast?.assessments || []).map(a => [a.id, a.status]));
  const items = deadlines
    .filter(d => d.date >= today && d.date <= until && d.status !== "completed")
    .filter(d => d.type === "milestone" || statusById.get(d.projectId) !== "done")
    .sort((a, b) => a.date.localeCompare(b.date) || (a.type === "deadline" ? -1 : 1));
  const body = items.length
    ? [
        el("ul.rail-list", ...items.slice(0, RAIL_LIST_LIMIT).map(d => el("li",
          el("button.rail-row", {
            type: "button", onclick: () => nav.openAssignmentById(d.projectId),
            title: `${d.courseName}: ${d.title}`,
          },
            el("span.rail-mark", { style: { "--task-color": d.courseColor || "#ccc" } },
              icon(d.type === "milestone" ? "diamond" : "flag")),
            el("span.rail-row-text",
              el("span.rail-row-title", d.title),
              el("span.rail-row-sub", `${d.courseName} · ${formatDate(d.date)}, ${relativeDays(d.date)}`)),
            d.type === "deadline" && statusById.has(d.projectId) ? statusChip(statusById.get(d.projectId)) : null,
          )))),
        moreNote(items.length),
      ]
    : [el("p.rail-empty", `No deadlines in the next ${UPCOMING_DAYS} days.`)];
  return railSection("Upcoming deadlines", 0, ...body);
}

// one task in a rail list: opens the task; optionally draggable onto the week grid
function taskRow(t, sub, draggable = false) {
  const row = el("button.rail-row", {
    type: "button",
    draggable,
    title: draggable ? "Drag onto a day, or click to edit" : "Click to edit",
    onclick: () => nav.editTask?.(t),
  },
    el("span.rail-swatch", { style: { background: t.courseColor || "#ccc" }, "aria-hidden": "true" }),
    el("span.rail-row-text",
      el("span.rail-row-title", t.title),
      el("span.rail-row-sub", [t.courseName, sub, t.estimatedMinutes ? `~${formatMinutes(t.estimatedMinutes)}` : null].filter(Boolean).join(" · "))),
  );
  if (draggable) {
    row.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("text/plain", t.id);
      e.dataTransfer.effectAllowed = "move";
      setTimeout(() => row.classList.add("dragging"), 0);
    });
    row.addEventListener("dragend", () => row.classList.remove("dragging"));
  }
  return row;
}

function stat(value, label, hint, tone = "") {
  return el(`div.summary-stat${tone ? `.${tone}` : ""}`, { title: hint },
    el("span.summary-value", value), el("span.summary-label", label));
}

function buildRisk(r) {
  const actions = el("div.risk-actions");
  for (const a of r.actions) {
    const btn = riskActionButton(a, r);
    if (btn) actions.appendChild(btn);
  }
  if (r.ack) {
    actions.appendChild(el("button.link-btn", { type: "button", onclick: () => ackRisk(r, null) }, "restore"));
  } else {
    actions.appendChild(el("button.link-btn", { type: "button", onclick: () => ackRisk(r, "dismissed"),
      title: "Hide until something changes" }, "dismiss"));
  }
  return el(`div.risk.risk-${r.severity}`,
    el("div.risk-text", el("strong", r.title), el("span", r.explanation)),
    actions);
}

// risk types whose `related[0]` is an assessment id
const ASSESSMENT_RISKS = ["at_risk", "tight", "should_start", "insufficient_information", "past_due"];

function riskActionButton(action, risk) {
  const pid = ASSESSMENT_RISKS.includes(risk.type) ? risk.related?.[0] : null;
  const open = pid ? ["Open assessment", () => nav.openAssignmentById(pid)] : null;
  const map = {
    rebuild_plan: ["Rebuild plan", openRecovery],
    edit_availability: ["Availability", openAvailability],
    edit_schedule: ["Add commitments", () => document.getElementById("schedule-btn").click()],
    enable_calibration: ["Adjust for my history", () => setCalibration(true)],
    edit_estimates: open,
    mark_complete: open,
  };
  const entry = map[action];
  if (!entry) return null;
  return el("button.btn.btn-ghost.btn-sm", { type: "button", onclick: entry[1] }, entry[0]);
}

async function ackRisk(r, state) {
  try {
    await api("/planning/acks", { method: "POST", body: JSON.stringify({ riskId: r.id, state, fingerprint: r.fingerprint }) });
    r.ack = state;
    renderPlannerTop();
  } catch (err) {
    toast(`Couldn't update: ${err.message}`, "error");
  }
}

function buildForecastRow(a) {
  const numbers = a.status === "insufficient_information" || a.status === "past_due" ? null : el("span.forecast-numbers",
    `${formatHours(a.remainingMinutes)} left · ${formatHours(a.availableMinutes)} free before it`);
  return el("details.forecast-row",
    el("summary",
      el("span.course-dot", { style: { background: a.courseColor || "#ccc" }, "aria-hidden": "true" }),
      el("span.forecast-title", a.title),
      el("span.forecast-due", a.dueDate ? `${formatDate(a.dueDate)} · ${relativeDays(a.dueDate)}` : "no date"),
      numbers,
      statusChip(a.status),
    ),
    el("div.forecast-detail",
      el("ul.plain-list", ...a.drivers.map(d => el("li", d))),
      a.latestStart && a.status !== "done" ? el("p.small.muted", `Latest start if you did nothing else: ${formatDateLong(a.latestStart)}`) : null,
      el("button.btn.btn-ghost.btn-sm", { type: "button", onclick: () => nav.openAssignmentById(a.id) }, "Open"),
    ),
  );
}


// ---------------------------------------------------------------------------
// week-grid decorations (called by app.js while rendering each day)
// ---------------------------------------------------------------------------
export function buildDayInfo(dayStr) {
  const wrap = el("div.day-info");
  const day = forecast?.days?.find(d => d.date === dayStr);
  if (day) {
    const pct = day.freeMinutes ? Math.min(100, Math.round((day.plannedMinutes / day.freeMinutes) * 100)) : (day.plannedMinutes ? 100 : 0);
    wrap.appendChild(el(`div.capacity${day.overloaded ? ".over" : ""}`, {
      title: `${formatHours(day.freeMinutes)} free, ${formatHours(day.plannedMinutes)} planned`,
    },
      el("div.capacity-track", el("div.capacity-fill", { style: { width: `${pct}%` } })),
      el("div.capacity-label", day.freeMinutes || day.plannedMinutes
        ? `${formatHours(day.plannedMinutes)} / ${formatHours(day.freeMinutes)} free`
        : "no study time"),
    ));
  }
  for (const d of deadlines.filter(x => x.date === dayStr)) {
    wrap.appendChild(el(`button.deadline-pill${d.type === "milestone" ? ".milestone" : ""}`, {
      type: "button", style: { "--task-color": d.courseColor || "#ccc" },
      title: `${d.courseName}: ${d.title} (${d.type === "milestone" ? "milestone" : "due"})`,
      "aria-label": `${d.type === "milestone" ? "Milestone" : "Due"}: ${d.title}, ${d.courseName}`,
      onclick: () => nav.openAssignmentById(d.projectId),
    }, icon(d.type === "milestone" ? "diamond" : "flag"), el("span.deadline-text", d.title)));
  }
  return wrap;
}


// ---------------------------------------------------------------------------
// availability settings
// ---------------------------------------------------------------------------
async function openAvailability() {
  const m = openModal("Study availability", { wide: true });
  m.body.appendChild(loading());
  let av;
  try { av = await api("/planning/availability"); } catch (err) {
    clear(m.body).appendChild(errorBox(`Couldn't load settings: ${err.message}`));
    return;
  }
  clear(m.body);
  const start = el("input", { type: "time", value: av.dayStart, required: true });
  const end = el("input", { type: "time", value: av.dayEnd, required: true });
  const maxDay = el("input", { type: "number", min: "0", max: "16", step: "0.5", value: av.maxStudyMinutesPerDay / 60 });
  const maxSession = el("input", { type: "number", min: "15", max: "480", step: "5", value: av.maxSessionMinutes });
  const daysOff = WEEKDAYS.map((d, i) => el("label.check-chip",
    el("input", { type: "checkbox", value: String(i), checked: av.daysOff.includes(i) }), el("span", d)));
  const blackoutList = el("div.blackout-list");
  const addBlackout = (b = {}) => {
    const row = el("div.blackout-row",
      el("input", { type: "date", value: b.start || "", "aria-label": "from" }),
      el("input", { type: "date", value: b.end || "", "aria-label": "to" }),
      el("input", { type: "text", value: b.label || "", placeholder: "e.g. reading week trip", "aria-label": "label" }),
      el("button.remove-block-btn", { type: "button", "aria-label": "remove", onclick: () => row.remove() }, "✕"));
    blackoutList.appendChild(row);
  };
  av.blackouts.forEach(addBlackout);
  const status = el("p.form-status", { "aria-live": "polite" });

  m.body.append(
    el("p.modal-hint", "margin plans study time inside this window, minus your weekly commitments. Be realistic — a plan you can keep beats an ambitious one."),
    el("div.form-grid",
      el("label", "Earliest study time", start),
      el("label", "Latest study time", end),
      el("label", "Max study hours per day", maxDay),
      el("label", "Longest single session (min)", maxSession),
    ),
    el("fieldset.days-off", el("legend", "Days off (no study planned)"), ...daysOff),
    el("fieldset", el("legend", "Unavailable dates (trips, busy weeks)"), blackoutList,
      el("button.btn.btn-ghost.btn-sm", { type: "button", onclick: () => addBlackout() }, "+ Add dates")),
    status,
  );
  m.footer.append(
    el("button.btn.btn-ghost", { type: "button", onclick: m.close }, "Cancel"),
    el("button.btn.btn-primary", { type: "button", onclick: save }, "Save"),
  );

  async function save() {
    const blackouts = [...blackoutList.querySelectorAll(".blackout-row")].map(r => {
      const [s, e, l] = r.querySelectorAll("input");
      return { start: s.value, end: e.value || s.value, label: l.value.trim() };
    }).filter(b => b.start);
    const body = {
      dayStart: start.value, dayEnd: end.value,
      maxStudyMinutesPerDay: Math.round(Number(maxDay.value) * 60),
      maxSessionMinutes: Number(maxSession.value),
      daysOff: daysOff.map(l => l.querySelector("input")).filter(i => i.checked).map(i => Number(i.value)),
      blackouts,
    };
    try {
      await api("/planning/availability", { method: "PUT", body: JSON.stringify(body) });
      m.close();
      toast("Availability saved — forecast updated", "success");
      await refreshPlanner();
    } catch (err) {
      status.textContent = `Couldn't save: ${err.message}`;
    }
  }
}

async function setCalibration(on) {
  try {
    await api("/planning/availability", { method: "PUT", body: JSON.stringify({ useCalibration: on }) });
    toast(on ? "Estimates now adjusted for your history" : "Estimate adjustment turned off", "success");
    await refreshPlanner();
  } catch (err) {
    toast(`Couldn't update: ${err.message}`, "error");
  }
}
export { setCalibration };


// ---------------------------------------------------------------------------
// recovery ("i'm behind")
// ---------------------------------------------------------------------------
export async function openRecovery() {
  const m = openModal("Rebuild my plan", { wide: true });
  m.overlay.querySelector(".modal-content").classList.add("recovery-modal");
  m.body.appendChild(loading("Finding realistic slots for your remaining work…"));
  let plan;
  try {
    plan = await api("/planning/recovery/preview", {
      method: "POST", body: JSON.stringify({ today: todayISO(), nowMinutes: nowMinutes(), termId: termId() }),
    });
  } catch (err) {
    clear(m.body).appendChild(errorBox(`Couldn't build a plan: ${err.message}`));
    return;
  }
  clear(m.body);

  const changes = [...plan.moves.map(c => ({ ...c, kind: "move" })), ...plan.splits.map(c => ({ ...c, kind: "split" }))]
    .sort((a, b) => (a.to || a.parts?.[0]?.date || "").localeCompare(b.to || b.parts?.[0]?.date || ""));

  m.body.appendChild(el("p.modal-hint",
    "margin kept your completed work, fixed tasks and commitments where they are, and found new slots for missed or overbooked tasks — earliest deadline first. Untick anything you'd rather not change."));

  if (!changes.length && !plan.unplaceable.length) {
    m.body.appendChild(emptyState("Your plan already fits — nothing needs to move."));
    m.footer.appendChild(el("button.btn.btn-primary", { type: "button", onclick: m.close }, "Close"));
    return;
  }

  if (changes.length) {
    const list = el("div.change-list", { role: "group", "aria-label": "proposed changes" });
    for (const c of changes) {
      const box = el("input", { type: "checkbox", checked: c.selected, onchange: (e) => { c.selected = e.target.checked; } });
      const what = c.kind === "move"
        ? `${c.from ? formatDate(c.from) : "unscheduled"} → ${formatDateLong(c.to)}`
        : `split into ${c.parts.length}: ${c.parts.map(p => `${formatDate(p.date)} (${p.minutes}m)`).join(", ")}`;
      list.appendChild(el(`label.change-row${c.warning ? ".warn" : ""}`,
        box,
        el("div.change-main",
          el("div.change-title", c.title, el("span.muted.small", ` · ${c.assessmentTitle}`)),
          el("div.change-what", what),
          el("div.change-reason", c.reason),
          c.warning ? el("div.issue.issue-warning", c.warning) : null,
        )));
    }
    m.body.append(el("h4.sub-heading", `Proposed changes (${changes.length})`), list);
  }

  if (plan.unplaceable.length) {
    m.body.append(
      el("h4.sub-heading", "Doesn't fit before its deadline"),
      el("div.unfit-list", ...plan.unplaceable.map(u => el("div.issue.issue-error",
        el("span", `${u.title} (${u.assessmentTitle}${u.deadline ? `, due ${formatDate(u.deadline)}` : ""}) — about ${formatHours(u.minutesShort)} short: ${u.reason}. It stays where it is.`)))),
      el("ul.plain-list.interventions", ...plan.interventions.slice(1).map(t => el("li", t))),
      el("p.small.muted", plan.interventions[0] || ""),
    );
  }
  if (plan.factor !== 1) m.body.appendChild(el("p.small.muted", `Task estimates were scaled ×${plan.factor} based on your history.`));

  const applyBtn = el("button.btn.btn-primary", { type: "button", disabled: !changes.length }, "Apply selected changes");
  m.footer.append(el("button.btn.btn-ghost", { type: "button", onclick: m.close }, "Cancel"), applyBtn);
  applyBtn.addEventListener("click", async () => {
    const moves = changes.filter(c => c.kind === "move" && c.selected).map(c => ({ taskId: c.taskId, to: c.to }));
    const splits = changes.filter(c => c.kind === "split" && c.selected).map(c => ({ taskId: c.taskId, parts: c.parts }));
    if (!moves.length && !splits.length) { toast("Nothing selected", "error"); return; }
    const ok = await confirmDialog({
      title: "Apply these changes?",
      body: `${moves.length} task${moves.length === 1 ? "" : "s"} will move${splits.length ? ` and ${splits.length} will be split into parts` : ""}. Nothing is deleted, and you can undo this right after.`,
      confirmLabel: "Apply",
    });
    if (!ok) return;
    applyBtn.disabled = true;
    try {
      await api("/planning/recovery/apply", {
        method: "POST", body: JSON.stringify({ today: todayISO(), basis: plan.basis, moves, splits }),
      });
      m.close();
      toast("Plan updated", "success", { label: "Undo", onClick: undoRecovery });
      await refreshPlanner(true);
    } catch (err) {
      applyBtn.disabled = false;
      toast(err.status === 409 ? `${err.message}` : `Couldn't apply: ${err.message}`, "error");
    }
  });
}

async function undoRecovery() {
  try {
    const r = await api("/planning/recovery/undo", { method: "POST", body: "{}" });
    toast(`Undone — ${r.restored} task${r.restored === 1 ? "" : "s"} restored`, "success");
    await refreshPlanner(true);
  } catch (err) {
    toast(`Couldn't undo: ${err.message}`, "error");
  }
}

// reload forecast (+ calendar tasks when asked) and redraw whatever is visible
export async function refreshPlanner(reloadCalendar = false) {
  forecast = null;
  try { await loadForecast(termId()); } catch { /* shown on next render */ }
  if (!document.getElementById("view-calendar")?.classList.contains("hidden")) {
    if (reloadCalendar) await nav.reloadCalendar?.();
    else { renderPlannerTop(); nav.rerenderCalendar?.(); }
  }
  nav.onForecastChanged?.();
}


// ---------------------------------------------------------------------------
// assessment overview section
// ---------------------------------------------------------------------------
registerOverviewSection(async (project, container) => {
  if (project.status === "completed") return;
  container.appendChild(loading("Checking the forecast…"));
  try {
    const f = forecast && forecast.assessments.some(a => a.id === project.id) ? forecast : await loadForecast(termId());
    const row = f.assessments.find(a => a.id === project.id);
    clear(container);
    if (!row) return;
    container.append(
      el("div.overview-forecast",
        el("div", el("h4", "Workload forecast"), statusChip(row.status)),
        el("ul.plain-list", ...row.drivers.map(d => el("li", d))),
        el("p.small.muted", f.definitions[row.status] || ""),
        ["at_risk", "tight"].includes(row.status)
          ? el("button.btn.btn-ghost.btn-sm", { type: "button", onclick: openRecovery }, "Rebuild my plan") : null,
      ),
    );
  } catch (err) {
    clear(container).appendChild(errorBox(`Couldn't load the forecast: ${err.message}`));
  }
});
