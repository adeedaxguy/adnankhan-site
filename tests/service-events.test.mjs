import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { serviceEvents, serviceEventsAuthorized } from '../api/integrations/service-events.js';
import { publicBookingResponse } from '../api/booking.js';

test('Lofts messages preserve stable identities and exclude sent mailbox copies', () => {
  const rows = [{messageId:'a',fromAddress:'Client <client@example.com>',subject:'Can we meet?',summary:'Tuesday please',receivedTime:2000},
    {messageId:'sent',fromAddress:'hi@lofts.studio',subject:'Sent',receivedTime:2000},
    {messageId:'old',fromAddress:'client@example.com',receivedTime:1}];
  const events=serviceEvents(rows,[],[],1000000);
  assert.equal(events.length,1);assert.equal(events[0].referenceId,'lofts-mail:a');assert.equal(events[0].sender,'client@example.com');
  assert.deepEqual(serviceEvents(rows,[],[],1000000),events);
});
test('Bookings, calendar changes and cancellations have distinct replay-safe identities',()=>{
  const booking={id:'abc-def',projectId:'lofts-studio',googleEventId:'abcdef',leadName:'INTERNAL QA Booking',leadEmail:'test@example.com',status:'confirmed',createdAt:2000000,startAt:4000000,endAt:5000000};
  const changes=[{id:'abcdef',status:'confirmed',created:'2026-12-16T00:00:00Z',updated:'2026-12-16T01:00:00Z',start:{dateTime:'2026-12-20T12:00:00Z'}},{id:'abcdef',status:'cancelled',updated:'2026-12-16T02:00:00Z'},{id:'unrelated',status:'cancelled',updated:'2026-12-16T02:00:00Z'}];
  const events=serviceEvents([], [booking],changes,1000000);
  assert.equal(events.length,3);assert.equal(new Set(events.map(e=>e.referenceId)).size,3);assert.match(events[2].subject,/cancelled/);assert.ok(events.every(e=>e.subject.startsWith('INTERNAL QA')));
});
test('Public booking response preserves Meet and excludes organizer calendar links without changing storage',()=>{
  const original={booking:{id:'b',meetUrl:'https://meet.google.com/test',googleCalendarUrl:'https://calendar.google.com/?owner=private@gmail.com',googleEventId:'event'}};
  const clean=publicBookingResponse(original);assert.equal(clean.booking.meetUrl,original.booking.meetUrl);assert.ok(!JSON.stringify(clean).includes('private@gmail.com'));assert.equal(original.booking.googleEventId,'event');
});
test('Service bridge denies unauthenticated access before mailbox reads',async()=>{
  process.env.LOFTS_ALERT_SYNC_TOKEN='a'.repeat(40);
  assert.equal(await serviceEventsAuthorized(new Request('https://lofts.studio/api/integrations/service-events')),false);
  assert.equal((await handler(new Request('https://lofts.studio/api/integrations/service-events'))).status,401);
  assert.equal(await serviceEventsAuthorized(new Request('https://lofts.studio/api/integrations/service-events',{headers:{Authorization:'Bearer '+'a'.repeat(40)}})),true);
});

test('booking page and script promise the branded confirmation without changing other assets',async()=>{
 const {bookingAssetResponse}=await import('../cloudflare-recovery-worker.js');
 const r=await bookingAssetResponse(new Response('Email + calendar invite',{headers:{etag:'old'}}),'/book/');
 assert.equal(await r.text(),'Branded email confirmation');assert.equal(r.headers.get('etag'),null);
 const untouched=new Response('CSS');assert.equal(await bookingAssetResponse(untouched,'/assets/styles.css'),untouched);
});
