import assert from 'node:assert/strict';
import test from 'node:test';
import { eventToForm, formToEvent, newEventForm, withStartDate } from '../src/calendar-writer-form';

const zone = 'Europe/Oslo';
const timed = { title: 'Synthetic', start: '2026-12-20T10:00:30.000Z', end: '2026-12-20T11:00:00.000Z', allDay: false, location: null };

test('a timed event is shown in household time and unchanged times stay exact', () => {
  const form = eventToForm(timed, zone);
  assert.equal(form.startTime, '11:00'); assert.equal(form.endTime, '12:00');
  assert.deepEqual(formToEvent(form, zone, timed), timed);
  assert.equal(formToEvent({ ...form, startTime: '10:30' }, zone, timed).start, '2026-12-20T09:30:00.000Z');
});

test('all-day events show an inclusive last day and save an exclusive end', () => {
  const event = { title: 'Holiday', start: '2026-12-24', end: '2026-12-27', allDay: true, location: 'Home' };
  const form = eventToForm(event, zone);
  assert.equal(form.endDate, '2026-12-26');
  assert.deepEqual(formToEvent(form, zone, event), event);
  assert.equal(formToEvent({ ...form, endDate: '2026-12-24' }, zone, event).end, '2026-12-25');
});

test('an ambiguous clock hour is refused unless it was left unchanged', () => {
  const repeated = { ...timed, start: '2026-10-25T00:30:00.000Z', end: '2026-10-25T01:30:00.000Z' };
  assert.deepEqual(formToEvent(eventToForm(repeated, zone), zone, repeated), repeated);
  assert.throws(() => formToEvent({ ...newEventForm(Date.parse('2026-10-20T10:00:00Z'), zone), title: 'x', startDate: '2026-10-25', startTime: '02:30', endDate: '2026-10-25', endTime: '05:00' }, zone), /TIME_AMBIGUOUS/);
});

test('the end must follow the start, and moving the start keeps the length', () => {
  const form = newEventForm(Date.parse('2026-12-20T22:30:00Z'), zone);
  assert.equal(form.startDate, '2026-12-21'); assert.equal(form.endDate, '2026-12-21');
  assert.throws(() => formToEvent({ ...form, title: 'x', endTime: form.startTime }, zone), /calendarEventEndInvalid/);
  assert.equal(withStartDate({ ...form, startDate: '2026-12-21', endDate: '2026-12-23' }, '2026-12-30').endDate, '2027-01-01');
});
