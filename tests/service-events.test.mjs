import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { serviceEvents, serviceEventsAuthorized, reconcileBookingCalendar } from '../api/integrations/service-events.js';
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

test('calendar cancellation updates only its matching booking, clears Meet and releases its own slot atomically',async()=>{
 const booking={id:'qa',projectId:'lofts-studio',googleEventId:'event',status:'confirmed',startAt:Date.parse('2026-12-20T03:00Z'),endAt:Date.parse('2026-12-20T03:30Z'),meetUrl:'https://meet.google.com/qa'};
 const calls=[]; const command=async(...args)=>{calls.push(args);return args[0]==='HGET'?JSON.stringify(booking):1;};
 await reconcileBookingCalendar([booking],[{id:'other',status:'cancelled',updated:'2026-12-16T03:00Z'},{id:'event',status:'cancelled',updated:'2026-12-16T03:00Z'}],command);
 assert.equal(calls.length,2);const cas=calls[1];assert.equal(cas[0],'EVAL');assert.match(cas[1],/owner ~= ARGV\[1\]/);assert.match(cas[1],/== ARGV\[1\] then redis.call\('DEL'/);
 const saved=JSON.parse(cas[8]);assert.equal(saved.status,'cancelled');assert.equal(saved.meetUrl,'');assert.equal(cas[4],'agency:booking-lock:2026-12-20T03:00:00.000Z');
});

test('calendar reschedule uses the new slot and a collision leaves sync incomplete',async()=>{
 const booking={id:'qa',projectId:'lofts-studio',googleEventId:'event',status:'confirmed',startAt:Date.parse('2026-12-20T03:00Z'),endAt:Date.parse('2026-12-20T03:30Z')};
 const change={id:'event',status:'confirmed',updated:'2026-12-16T03:00Z',start:{dateTime:'2026-12-20T04:00Z'},end:{dateTime:'2026-12-20T04:30Z'}};
 const calls=[];await assert.rejects(reconcileBookingCalendar([booking],[change],async(...args)=>{calls.push(args);return args[0]==='HGET'?JSON.stringify(booking):-1;}),/conflicts/);
 assert.equal(calls[1][5],'agency:booking-lock:2026-12-20T04:00:00.000Z');assert.equal(JSON.parse(calls[1][8]).startAt,Date.parse(change.start.dateTime));
 let reads=0;await reconcileBookingCalendar([{...booking,calendarRevisionAt:Date.parse(change.updated)}],[change],async()=>{reads++;});assert.equal(reads,0);
});

test('cancelled booking assets hide joining and adding the old time to a calendar',async()=>{
 const {bookingAssetResponse}=await import('../cloudflare-recovery-worker.js');
 const r=await bookingAssetResponse(new Response('if (!meetLink.hidden) meetLink.href = booking.meetUrl;'),'/assets/booking.js');
 const js=await r.text();assert.match(js,/This call was cancelled/);assert.match(js,/booking-calendar'\).hidden = true/);assert.match(js,/meetLink.hidden = true/);
});
