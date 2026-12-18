import { wallInput, wallToInstant } from './time';

/** All-day events use civil dates with an exclusive end. Timed events use instants. */
export type CalendarEventDraft = { title: string; start: string; end: string; allDay: boolean; location: string | null };
/** What the user edits: household wall-clock time, and an inclusive last day for all-day events. */
export type CalendarEventForm = { title: string; allDay: boolean; startDate: string; startTime: string; endDate: string; endTime: string; location: string };

const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export function newEventForm(now: number, zone: string): CalendarEventForm {
  const start = wallInput(now + 3600_000, zone), end = wallInput(now + 2 * 3600_000, zone);
  return { title: '', allDay: false, startDate: start.slice(0, 10), startTime: `${start.slice(11, 13)}:00`, endDate: end.slice(0, 10), endTime: `${end.slice(11, 13)}:00`, location: '' };
}

export function eventToForm(event: CalendarEventDraft, zone: string): CalendarEventForm {
  const base = { title: event.title, allDay: event.allDay, location: event.location ?? '' };
  if (event.allDay) return { ...base, startDate: event.start, startTime: '09:00', endDate: shiftDate(event.end, -1), endTime: '10:00' };
  const start = wallInput(event.start, zone), end = wallInput(event.end, zone);
  return { ...base, startDate: start.slice(0, 10), startTime: start.slice(11), endDate: end.slice(0, 10), endTime: end.slice(11) };
}

export function formToEvent(form: CalendarEventForm, zone: string, original?: CalendarEventDraft): CalendarEventDraft {
  const base = { title: form.title.trim(), allDay: form.allDay, location: form.location.trim() || null };
  const draft = form.allDay
    ? { ...base, start: form.startDate, end: shiftDate(form.endDate, 1) }
    : { ...base, start: instant(form, 'start', zone, original), end: instant(form, 'end', zone, original) };
  if (!(Date.parse(draft.end) > Date.parse(draft.start))) throw new Error('calendarEventEndInvalid');
  return draft;
}

/** An untouched time keeps its exact instant, including seconds and repeated clock hours. */
function instant(form: CalendarEventForm, edge: 'start' | 'end', zone: string, original?: CalendarEventDraft): string {
  const wall = `${form[`${edge}Date`]}T${form[`${edge}Time`]}`;
  return original && !original.allDay && wallInput(original[edge], zone) === wall ? original[edge] : wallToInstant(wall, zone);
}

/** Moving the start keeps the number of days, so the end never silently precedes it. */
export function withStartDate(form: CalendarEventForm, startDate: string): CalendarEventForm {
  const days = Math.round((Date.parse(form.endDate) - Date.parse(form.startDate)) / 86_400_000);
  return { ...form, startDate, ...(startDate && Number.isFinite(days) ? { endDate: shiftDate(startDate, Math.max(0, days)) } : {}) };
}
