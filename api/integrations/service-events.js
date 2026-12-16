import { getZohoStatus, listZohoInboxMessages } from '../_lib/zoho.js';
import { kvCmd } from '../_lib/automation.js';
import { listBookingCalendarChanges } from '../_lib/google-calendar.js';

export const config = { runtime: 'edge' };
const PROJECT = 'lofts-studio';
const VIEW = 'https://lofts.studio/admin/agency.html';
const text = (value, max) => String(value || '').replace(/<[^>]*>/g, ' ').trim().slice(0, max);
const at = value => { const n = Number(value || 0); return n > 0 && n < 1e12 ? n * 1000 : n; };
const address = value => String(value || '').slice(0, 350).match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]?.toLowerCase() || 'Unknown sender';

// Update only an unchanged saved Lofts booking and only release locks owned by it.
export const BOOKING_CALENDAR_CAS = `
if redis.call('HGET', KEYS[1], ARGV[1]) ~= ARGV[2] then return 0 end
if ARGV[4] ~= 'cancelled' then
  local owner = redis.call('GET', KEYS[3])
  if owner and owner ~= ARGV[1] then return -1 end
  redis.call('SET', KEYS[3], ARGV[1], 'EX', 10368000)
end
if (ARGV[4] == 'cancelled' or KEYS[2] ~= KEYS[3]) and redis.call('GET', KEYS[2]) == ARGV[1] then redis.call('DEL', KEYS[2]) end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
return 1`;

export async function reconcileBookingCalendar(bookings, changes, command = kvCmd) {
  const byEvent = new Map(bookings.filter(b => b.projectId === PROJECT && b.id).map(b => [String(b.googleEventId || b.id.replaceAll('-', '')), b]));
  for (const event of changes) {
    const known = byEvent.get(String(event.id));
    if (!known || !['confirmed', 'cancelled'].includes(event.status)) continue;
    const revision = Date.parse(event.updated || '');
    if (!Number.isFinite(revision) || revision <= Number(known.calendarRevisionAt || 0)) continue;
    const raw = await command('HGET', 'agency:bookings', known.id);
    if (!raw) continue;
    const current = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (current.projectId !== PROJECT || String(current.googleEventId || current.id.replaceAll('-', '')) !== String(event.id)
      || revision <= Number(current.calendarRevisionAt || 0)) continue;
    const cancelled = event.status === 'cancelled';
    const startAt = cancelled ? Number(current.startAt) : Date.parse(event.start?.dateTime || '');
    const endAt = cancelled ? Number(current.endAt) : Date.parse(event.end?.dateTime || '');
    if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt) continue;
    const changed = current.status !== event.status || current.startAt !== startAt || current.endAt !== endAt;
    const next = { ...current, status: event.status, startAt, endAt, calendarRevisionAt: revision,
      ...(changed ? { calendarSyncedAt: revision } : {}),
      ...(cancelled ? { warning: '', meetUrl: '' } : { meetUrl: /^https:\/\/meet\.google\.com\//i.test(event.hangoutLink || '') ? event.hangoutLink : current.meetUrl }) };
    const result = await command('EVAL', BOOKING_CALENDAR_CAS, '3', 'agency:bookings',
      `agency:booking-lock:${new Date(current.startAt).toISOString()}`, `agency:booking-lock:${new Date(startAt).toISOString()}`,
      current.id, typeof raw === 'string' ? raw : JSON.stringify(raw), JSON.stringify(next), event.status);
    if (Number(result) === -1) throw new Error('Calendar time conflicts with another booking.');
  }
}

export function serviceEvents(messages, bookings, calendarChanges, after) {
  const events = [];
  for (const m of messages) {
    const received = at(m.receivedTime || m.sentDateInGMT || m.receivedTimeInGMT);
    const id = String(m.messageId || m.messageID || '');
    if (!id || !Number.isFinite(received) || received <= after) continue;
    const sender = address(m.fromAddress || m.sender);
    if (sender === 'hi@lofts.studio') continue;
    events.push({ source: 'email', referenceId: `lofts-mail:${id}`, sender,
      subject: text(m.subject, 200) || 'Lofts inbound email', message: text(m.summary || m.subject, 4000), viewUrl: VIEW, occurredAt: received });
  }
  const byEvent = new Map();
  for (const b of bookings) {
    if (b.projectId !== PROJECT || !b.id) continue;
    byEvent.set(String(b.googleEventId || b.id.replaceAll('-', '')), b);
    if (b.calendarSyncedAt) continue; // Calendar revisions below report the change once.
    const updated = Math.max(Number(b.createdAt || 0), Number(b.confirmedAt || 0), Number(b.updatedAt || 0));
    if (updated <= after) continue;
    events.push({ source: 'booking', referenceId: `lofts-booking:${b.id}:${b.status}:${b.startAt}:${b.endAt}`,
      sender: text(b.leadName, 120), subject: `${/^INTERNAL.*(?:QA|TEST)/i.test(b.leadName || '') ? 'INTERNAL QA ' : ''}Lofts booking ${text(b.status, 30)}`,
      message: `Status: ${text(b.status, 30)}. Time: ${new Date(b.startAt).toISOString()} to ${new Date(b.endAt).toISOString()}. Contact: ${text(b.leadEmail, 254)}. Phone: ${text(b.phone, 60)}. ${text(b.focus || b.note, 1000)}${b.meetUrl ? ` Join: ${text(b.meetUrl, 300)}` : ''}`,
      viewUrl: VIEW, occurredAt: updated });
  }
  for (const e of calendarChanges) {
    const b = byEvent.get(String(e.id));
    const updated = Date.parse(e.updated || '');
    if (!b || !Number.isFinite(updated) || updated <= after) continue;
    // The saved booking already reports initial creation; calendar revisions have their own stable event identity.
    if (e.status !== 'cancelled' && updated - Date.parse(e.created || '') < 1000) continue;
    events.push({ source: 'booking', referenceId: `lofts-calendar:${e.id}:${e.updated}`,
      sender: text(b.leadName, 120), subject: `${/^INTERNAL.*(?:QA|TEST)/i.test(b.leadName || '') ? 'INTERNAL QA ' : ''}Lofts booking ${e.status === 'cancelled' ? 'cancelled' : 'calendar updated'}`,
      message: `Calendar status: ${text(e.status, 30)}. Booking: ${b.id}. Start: ${text(e.start?.dateTime || e.start?.date, 100)}. End: ${text(e.end?.dateTime || e.end?.date, 100)}. Contact: ${text(b.leadEmail, 254)}.`, viewUrl: VIEW, occurredAt: updated });
  }
  return events.sort((a, b) => a.occurredAt - b.occurredAt);
}

export async function serviceEventsAuthorized(req) {
  const expected = String(process.env.LOFTS_ALERT_SYNC_TOKEN || '').trim();
  const supplied = String(req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (expected.length < 32 || !supplied) return false;
  const hash = value => crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  const [left, right] = await Promise.all([hash(expected), hash(supplied)]);
  const a = new Uint8Array(left), b = new Uint8Array(right);
  let diff = 0; for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export default async function handler(req) {
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store, private' } });
  if (!await serviceEventsAuthorized(req)) return json(401, { error: 'Unauthorized.' });
  if (req.method !== 'GET') return json(405, { error: 'GET only.' });
  const requestedAfter = Number(new URL(req.url).searchParams.get('after'));
  if (!Number.isFinite(requestedAfter) || requestedAfter < 0) return json(400, { error: 'Invalid cursor.' });
  const after = Math.max(requestedAfter, Date.now() - 7 * 86400000);
  try {
    const status = await getZohoStatus(PROJECT);
    if (!status.connected || status.needsReauthorization) return json(503, { error: 'Zoho reply connection requires attention.' });
    const messages = [];
    let mailComplete = false;
    for (let start = 1; start <= 801; start += 200) {
      const rows = await listZohoInboxMessages(PROJECT, 200, start);
      messages.push(...rows);
      const oldest = Math.min(...rows.map(m => at(m.receivedTime || m.sentDateInGMT || m.receivedTimeInGMT)).filter(n => n > 0));
      if (rows.length < 200 || oldest <= after) { mailComplete = true; break; }
    }
    const raw = await kvCmd('HGETALL', 'agency:bookings');
    const values = Array.isArray(raw) ? raw.filter((_, i) => i % 2 === 1) : Object.values(raw || {});
    const bookings = values.map(value => { try { return JSON.parse(value); } catch { return null; } }).filter(Boolean);
    const changes = await listBookingCalendarChanges(PROJECT, after);
    await reconcileBookingCalendar(bookings, changes.items);
    const events = serviceEvents(messages, bookings, changes.items, after);
    return json(200, { version: 'lofts-service-alerts-v1', events: events.slice(0, 200),
      complete: mailComplete && changes.complete && events.length <= 200,
      checkedAt: Date.now(), coverageLimited: requestedAfter < after });
  } catch { return json(503, { error: 'Lofts email or calendar sync is unavailable.' }); }
}
