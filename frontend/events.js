/*
  margin — calendar events: weekly commitments + one-off events on the week grid
  ==============================================================================
  events are things happening at a set time (meetings, appointments, plans);
  tasks are work to get done. on the calendar, events are solid tinted blocks
  with a time, tasks are outlined cards with a checkbox.

  weekly commitments come from /schedule (edited in the "Schedule" modal);
  one-off events come from /events (edited here). timed events reduce free
  study time in the forecast — the server takes care of that.
*/

import {
  api, nav, el, clear, toast, openModal, confirmDialog, icon, formatDateLong,
} from "./core.js";

export const EVENT_CATEGORIES = [
  { id: "class", label: "Class" },
  { id: "work", label: "Work" },
  { id: "personal", label: "Personal" },
  { id: "social", label: "Social" },
  { id: "appointment", label: "Appointment" },
  { id: "other", label: "Other" },
];

let weeklyBlocks = [];   // [{day: 0=Mon…6=Sun, startTime, endTime, label}]
let events = [];         // one-off events from /events
let courses = [];        // courses of the current term (colours + course picker)


// ---------------------------------------------------------------------------
// data
// ---------------------------------------------------------------------------
// loads commitments, events and courses; each part fails independently so a
// problem with one doesn't blank the whole calendar
export async function loadEventData(termId) {
  const [sched, evs, crs] = await Promise.allSettled([
    api("/schedule"),
    api("/events"),
    api(`/courses${termId ? `?termId=${termId}` : ""}`),
  ]);
  weeklyBlocks = sched.status === "fulfilled" ? (sched.value.blocks || []) : [];
  events = evs.status === "fulfilled" ? (evs.value.events || []) : [];
  courses = crs.status === "fulfilled" ? (crs.value.courses || []) : [];
  const failed = [sched, evs].filter(r => r.status === "rejected");
  if (failed.length) {
    toast(`Couldn't load some calendar events: ${failed[0].reason?.message || "unknown error"}`, "error");
  }
}


// ---------------------------------------------------------------------------
// colours
// ---------------------------------------------------------------------------
function courseById(id) { return courses.find(c => c.id === id) || null; }

// a commitment labelled like a course ("COMP 307", "COMP 307 lecture") takes that course's colour
function courseForLabel(label) {
  const l = (label || "").trim().toLowerCase();
  if (!l) return null;
  return courses.find(c => c.name && l.startsWith(c.name.trim().toLowerCase())) || null;
}

function eventColor(ev) {
  return courseById(ev.courseId)?.color || `var(--cat-${ev.category || "personal"})`;
}

function commitmentColor(block) {
  return courseForLabel(block.label)?.color || "var(--cat-commitment)";
}


// ---------------------------------------------------------------------------
// week-grid rendering (called by app.js for each day)
// ---------------------------------------------------------------------------
function timeRange(start, end) {
  return `${formatTime(start)}–${formatTime(end)}`;
}

// "14:30" → "2:30 pm"; keeps the grid compact and readable
function formatTime(hhmm) {
  const [h, m] = (hhmm || "").split(":").map(Number);
  if (Number.isNaN(h)) return hhmm || "";
  const suffix = h >= 12 ? "pm" : "am";
  const h12 = h % 12 || 12;
  return m ? `${h12}:${String(m).padStart(2, "0")} ${suffix}` : `${h12} ${suffix}`;
}

// returns the schedule block for one day, or null when there is nothing on it
export function buildDaySchedule(dayStr, jsWeekday) {
  const weekday = (jsWeekday + 6) % 7; // JS 0=Sun → schedule 0=Mon
  const items = [
    ...weeklyBlocks
      .filter(b => Number(b.day) === weekday && b.startTime && b.endTime)
      .map(b => ({ kind: "commitment", start: b.startTime, end: b.endTime, data: b })),
    ...events
      .filter(e => e.date === dayStr)
      .map(e => ({ kind: e.startTime ? "event" : "allday", start: e.startTime || "", end: e.endTime || "", data: e })),
  ].sort((a, b) => (a.kind === "allday" ? -1 : 0) - (b.kind === "allday" ? -1 : 0) || a.start.localeCompare(b.start));

  if (!items.length) return null;
  return el("div.cal-schedule", ...items.map(buildScheduleItem));
}

function buildScheduleItem(item) {
  if (item.kind === "commitment") {
    const b = item.data;
    const label = b.label || "Commitment";
    return el("button.cal-event.commitment", {
      type: "button",
      style: { "--event-color": commitmentColor(b) },
      title: `${label} — weekly commitment. Click to edit your weekly schedule.`,
      "aria-label": `${label}, ${timeRange(b.startTime, b.endTime)}, weekly commitment`,
      onclick: () => nav.openSchedule?.(),
    },
      el("span.cal-event-time", timeRange(b.startTime, b.endTime), icon("repeat", "cal-event-repeat")),
      el("span.cal-event-title", label));
  }
  const e = item.data;
  if (item.kind === "allday") {
    return el("button.cal-event.allday", {
      type: "button", style: { "--event-color": eventColor(e) },
      title: `${e.title} (all day)`, "aria-label": `${e.title}, all day`,
      onclick: () => openEventModal(e),
    }, el("span.cal-event-title", e.title));
  }
  return el("button.cal-event", {
    type: "button", style: { "--event-color": eventColor(e) },
    title: e.notes ? `${e.title}\n${e.notes}` : e.title,
    "aria-label": `${e.title}, ${timeRange(e.startTime, e.endTime)}`,
    onclick: () => openEventModal(e),
  },
    el("span.cal-event-time", timeRange(e.startTime, e.endTime)),
    el("span.cal-event-title", e.title));
}


// ---------------------------------------------------------------------------
// quick add: "+" on a day offers a task or an event
// ---------------------------------------------------------------------------
let openMenu = null;

function closeAddMenu() {
  if (!openMenu) return;
  const { menu, anchor, onDocClick } = openMenu;
  menu.remove();
  document.removeEventListener("mousedown", onDocClick, true);
  anchor.setAttribute("aria-expanded", "false");
  openMenu = null;
}

export function openAddMenu(anchor, dayStr) {
  const wasOpenHere = openMenu?.anchor === anchor;
  closeAddMenu();
  if (wasOpenHere) return;

  const choose = (fn) => () => { closeAddMenu(); anchor.focus(); fn(); };
  const items = [
    el("button.add-menu-item", { type: "button", role: "menuitem", onclick: choose(() => nav.addTaskOn?.(dayStr)) },
      el("span.add-menu-swatch.task", { "aria-hidden": "true" }),
      el("span", el("strong", "Task"), el("span.add-menu-sub", "Work to get done"))),
    el("button.add-menu-item", { type: "button", role: "menuitem", onclick: choose(() => openEventModal(null, { date: dayStr })) },
      el("span.add-menu-swatch.event", { "aria-hidden": "true" }),
      el("span", el("strong", "Event"), el("span.add-menu-sub", "Something at a set time"))),
  ];
  const menu = el("div.add-menu", { role: "menu", "aria-label": `Add to ${formatDateLong(dayStr)}` }, ...items);
  menu.addEventListener("keydown", (e) => {
    const i = items.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); closeAddMenu(); anchor.focus(); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
    } else if (e.key === "Tab") closeAddMenu();
  });

  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  const left = Math.min(window.scrollX + r.right - width, window.scrollX + document.documentElement.clientWidth - width - 8);
  menu.style.left = `${Math.max(window.scrollX + 8, left)}px`;
  menu.style.top = `${window.scrollY + r.bottom + 4}px`;

  const onDocClick = (e) => { if (!menu.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) closeAddMenu(); };
  document.addEventListener("mousedown", onDocClick, true);
  anchor.setAttribute("aria-expanded", "true");
  openMenu = { menu, anchor, onDocClick };
  items[0].focus();
}


// ---------------------------------------------------------------------------
// create / edit an event
// ---------------------------------------------------------------------------
export function openEventModal(existing = null, { date } = {}) {
  const m = openModal(existing ? "Edit event" : "Add an event");
  const e = existing || { title: "", date: date || new Date().toLocaleDateString("en-CA"), startTime: "10:00", endTime: "11:00", category: "personal", courseId: null, notes: "" };
  const isAllDay = existing ? !existing.startTime : false;

  const title = el("input", { type: "text", value: e.title, placeholder: "e.g. Advisor meeting", maxlength: "120", required: true });
  const day = el("input", { type: "date", value: e.date, required: true });
  const allDay = el("input", { type: "checkbox", checked: isAllDay });
  const start = el("input", { type: "time", value: e.startTime || "10:00", "aria-label": "Start time" });
  const end = el("input", { type: "time", value: e.endTime || "11:00", "aria-label": "End time" });
  const timeRow = el("div.event-time-row", el("label", "Starts", start), el("label", "Ends", end));
  const category = el("select", ...EVENT_CATEGORIES.map(c => el("option", { value: c.id, selected: c.id === (e.category || "personal") }, c.label)));
  const course = el("select",
    el("option", { value: "" }, "No course"),
    ...courses.map(c => el("option", { value: c.id, selected: c.id === e.courseId }, c.name)));
  const notes = el("textarea", { rows: "2", maxlength: "500", placeholder: "Optional" });
  notes.value = e.notes || "";
  const status = el("p.form-status", { role: "alert" });

  const syncTimes = () => {
    timeRow.classList.toggle("hidden", allDay.checked);
    hint.textContent = allDay.checked
      ? "All-day events don't change your free study time. To block a whole day, add it under Study availability."
      : "Timed events count as busy time, so margin plans study around them.";
  };
  const hint = el("p.modal-hint.event-hint");
  allDay.addEventListener("change", syncTimes);
  syncTimes();

  m.body.append(
    el("label", "Title", title),
    el("label", "Date", day),
    el("label.toggle-row", allDay, el("span.toggle-label", "All day")),
    timeRow,
    hint,
    el("div.form-grid", el("label", "Category", category), el("label", "Course", course)),
    el("label", "Notes", notes),
    status,
  );

  const saveBtn = el("button.btn.btn-primary", { type: "button", onclick: save }, "Save");
  if (existing) {
    m.footer.append(el("button.btn.btn-ghost-danger.event-delete", { type: "button", onclick: remove }, "Delete"));
  }
  m.footer.append(el("button.btn.btn-ghost", { type: "button", onclick: m.close }, "Cancel"), saveBtn);
  title.addEventListener("keydown", (ev) => { if (ev.key === "Enter") save(); });
  setTimeout(() => title.focus(), 0);

  async function save() {
    const body = {
      title: title.value.trim(),
      date: day.value,
      startTime: allDay.checked ? null : start.value,
      endTime: allDay.checked ? null : end.value,
      category: category.value,
      courseId: course.value || null,
      notes: notes.value.trim(),
    };
    // client-side checks mirror the server's, so most mistakes are caught before a round trip
    const problem = !body.title ? "Give the event a title."
      : !body.date ? "Pick a date."
      : !allDay.checked && (!body.startTime || !body.endTime) ? "Add a start and end time, or make it all day."
      : !allDay.checked && body.endTime <= body.startTime ? "The event must end after it starts."
      : null;
    if (problem) { status.textContent = problem; return; }

    saveBtn.disabled = true;
    status.textContent = "";
    try {
      const saved = existing
        ? await api(`/events/${existing.id}`, { method: "PATCH", body: JSON.stringify(body) })
        : await api("/events", { method: "POST", body: JSON.stringify(body) });
      events = existing ? events.map(x => (x.id === saved.id ? saved : x)) : [...events, saved];
      m.close();
      toast(existing ? "Event updated" : "Event added", "success");
      nav.onEventsChanged?.();
    } catch (err) {
      saveBtn.disabled = false;
      status.textContent = `Couldn't save: ${err.message}`;
    }
  }

  async function remove() {
    const ok = await confirmDialog({
      title: "Delete this event?",
      body: `"${existing.title}" on ${formatDateLong(existing.date)} will be removed. This can't be undone.`,
      confirmLabel: "Delete", danger: true,
    });
    if (!ok) return;
    try {
      await api(`/events/${existing.id}`, { method: "DELETE" });
      events = events.filter(x => x.id !== existing.id);
      m.close();
      toast("Event deleted", "success");
      nav.onEventsChanged?.();
    } catch (err) {
      status.textContent = `Couldn't delete: ${err.message}`;
    }
  }
}
