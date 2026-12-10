import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_SECRET = 'test-admin-secret';
process.env.KV_REST_API_URL = 'https://kv.test';
process.env.KV_REST_API_TOKEN = 'test-token';
process.env.CONTACT_EMAIL = 'team@lofts.studio';
process.env.CONTACT_EMAIL_BCC = 'owner@lofts.studio';
process.env.ZOHO_CLIENT_ID = 'zoho-test-client';
process.env.ZOHO_CLIENT_SECRET = 'zoho-test-secret';
process.env.ZOHO_FROM_EMAIL = 'hi@lofts.studio';
process.env.GOOGLE_CALENDAR_CLIENT_ID = 'google-test-client';
process.env.GOOGLE_CALENDAR_CLIENT_SECRET = 'google-test-secret';
process.env.GOOGLE_CALENDAR_EMAIL = 'owner@lofts.studio';

const strings = new Map();
const hashes = new Map();
const sets = new Map();
const lists = new Map();
const zohoEmails = [];
const resendEmails = [];
const calendarEvents = [];
const googleCalendarEvents = [];
const googleCalendarInvites = [];
const deletedGoogleEvents = [];
let calendarBusyStart = '';
let googleBusyStart = '';
let googleTokenScope = '';
let googleCalendarResponseKey = 'primary';
let failZohoEvent = false;
let failGoogleDelete = false;
let failGoogleInvite = false;
let failGoogleCreateRateLimit = false;
let failGoogleInviteRateLimit = false;
let delayGoogleMeet = false;
let failZohoFreebusy = false;
let failZohoBookingAlert = false;
let failZohoConfirmation = false;
let failZohoLastSentSave = false;

function hash(key) {
  if (!hashes.has(key)) hashes.set(key, new Map());
  return hashes.get(key);
}

function command(args) {
  const [name, key, ...rest] = args;
  if (name === 'HGET') return hash(key).get(rest[0]) ?? null;
  if (name === 'HSET') {
    if (failZohoLastSentSave && key === 'agency:zoho-mail') throw new Error('KV write failed');
    hash(key).set(rest[0], rest[1]);
    return 1;
  }
  if (name === 'HGETALL') return [...hash(key)].flat();
  if (name === 'HKEYS') return [...hash(key).keys()];
  if (name === 'HDEL') return hash(key).delete(rest[0]) ? 1 : 0;
  if (name === 'SADD') {
    if (!sets.has(key)) sets.set(key, new Set());
    const before = sets.get(key).size;
    sets.get(key).add(rest[0]);
    return sets.get(key).size > before ? 1 : 0;
  }
  if (name === 'SET') {
    const nx = rest.includes('NX');
    if (nx && strings.has(key)) return null;
    strings.set(key, rest[0]);
    return 'OK';
  }
  if (name === 'DEL') return strings.delete(key) ? 1 : 0;
  if (name === 'MGET') return [key, ...rest].map(item => strings.get(item) ?? null);
  if (name === 'INCR') {
    const value = Number(strings.get(key) || 0) + 1;
    strings.set(key, String(value));
    return value;
  }
  if (name === 'EXPIRE') return 1;
  if (name === 'LPUSH') {
    if (!lists.has(key)) lists.set(key, []);
    lists.get(key).unshift(rest[0]);
    return lists.get(key).length;
  }
  throw new Error(`Unhandled test command: ${name}`);
}

globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (url === 'https://kv.test') {
    const args = JSON.parse(init.body);
    return Response.json({ result: command(args) });
  }
  if (url.startsWith('https://example-business.test')) {
    return new Response('<html><head><title>Example Services</title></head><body><h1>Welcome to our website</h1><p>We help companies grow.</p></body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
  }
  if (url === 'https://mail.zoho.com/api/accounts/zoho-account-test/messages') {
    const email = JSON.parse(init.body);
    if ((failZohoBookingAlert && /^Call booked:/.test(email.subject))
      || (failZohoConfirmation && email.subject === 'Your Lofts Studio call is confirmed')) {
      return Response.json({ status: { description: 'Mail temporarily unavailable' } }, { status: 503 });
    }
    zohoEmails.push(email);
    return Response.json({ data: { messageId: `message-${zohoEmails.length}` } });
  }
  if (url === 'https://api.resend.com/emails') {
    resendEmails.push(JSON.parse(init.body));
    return Response.json({ id: `backup-${resendEmails.length}` });
  }
  if (url === 'https://accounts.zoho.com/oauth/v2/token') {
    return Response.json({ access_token: 'zoho-access-test', refresh_token: 'zoho-refresh-test', expires_in: 3600 });
  }
  if (url === 'https://mail.zoho.com/api/accounts') {
    return Response.json({ data: [{ accountId: 'zoho-account-test', primaryEmailAddress: 'hi@lofts.studio' }] });
  }
  if (url === 'https://mail.zoho.com/api/accounts/zoho-account-test/folders') {
    return Response.json({ data: [{ folderId: 'inbox-test', folderType: 'Inbox' }] });
  }
  if (url.startsWith('https://mail.zoho.com/api/accounts/zoho-account-test/messages/view')) {
    return Response.json({ data: [] });
  }
  if (url.startsWith('https://calendar.zoho.com/api/v1/calendars/freebusy')) {
    if (failZohoFreebusy) return Response.json({});
    const stamp = value => new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    return Response.json({ freebusy: calendarBusyStart ? [{ startTime: stamp(calendarBusyStart), endTime: stamp(new Date(new Date(calendarBusyStart).getTime() + 1800000)), fbtype: 'busy' }] : [] });
  }
  if (url === 'https://calendar.zoho.com/api/v1/calendars/primary') {
    return Response.json({ calendars: [{ uid: 'primary-test-calendar' }] });
  }
  if (url.startsWith('https://calendar.zoho.com/api/v1/calendars/primary-test-calendar/events')) {
    if (failZohoEvent) return Response.json({ status: { description: 'Zoho Calendar is unavailable.' } }, { status: 503 });
    calendarEvents.push(JSON.parse(new URL(url).searchParams.get('eventdata')));
    return Response.json({ events: [{ uid: `event-${calendarEvents.length}` }] });
  }
  if (url === 'https://oauth2.googleapis.com/token') {
    return Response.json({ access_token: 'google-access-test', refresh_token: 'google-refresh-test', expires_in: 3600, ...(googleTokenScope ? { scope: googleTokenScope } : {}) });
  }
  if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
    return Response.json({ email: 'owner@lofts.studio', email_verified: true });
  }
  if (url === 'https://www.googleapis.com/calendar/v3/freeBusy') {
    return Response.json({ calendars: { [googleCalendarResponseKey]: { busy: googleBusyStart ? [{ start: googleBusyStart, end: new Date(new Date(googleBusyStart).getTime() + 1800000).toISOString() }] : [] } } });
  }
  if (url === 'https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1' && init.method === 'POST') {
    if (failGoogleCreateRateLimit) return Response.json({ error: { errors: [{ reason: 'rateLimitExceeded' }], message: 'Rate Limit Exceeded' } }, { status: 403 });
    const event = JSON.parse(init.body);
    googleCalendarEvents.push(event);
    return Response.json({ id: event.id, htmlLink: `https://calendar.google.com/event/${event.id}`,
      ...(delayGoogleMeet ? { conferenceData: { createRequest: { status: { statusCode: 'pending' } } } } : { hangoutLink: 'https://meet.google.com/abc-defg-hij' }) });
  }
  if (url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events/') && init.method === undefined) {
    if (!googleCalendarEvents.some(event => event.id === url.split('/').at(-1))) {
      return Response.json({ error: { message: 'Not Found' } }, { status: 404 });
    }
    return Response.json({ id: url.split('/').at(-1), hangoutLink: 'https://meet.google.com/abc-defg-hij' });
  }
  if (url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events/') && url.endsWith('?sendUpdates=all') && init.method === 'PATCH') {
    if (failGoogleInviteRateLimit) return Response.json({ error: { errors: [{ reason: 'rateLimitExceeded' }], message: 'Rate Limit Exceeded' } }, { status: 429 });
    if (failGoogleInvite) return Response.json({ error: { message: 'Google could not send invitations.' } }, { status: 503 });
    googleCalendarInvites.push({ eventId: url.split('/').at(-1).split('?')[0], ...JSON.parse(init.body) });
    return Response.json({ id: url.split('/').at(-1).split('?')[0], htmlLink: `https://calendar.google.com/event/${url.split('/').at(-1).split('?')[0]}` });
  }
  if (url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events/') && init.method === 'DELETE') {
    if (failGoogleDelete) return Response.json({ error: { message: 'Google Calendar could not remove the event.' } }, { status: 503 });
    assert.equal(new URL(url).searchParams.get('sendUpdates'), 'all');
    deletedGoogleEvents.push(url.split('/').at(-1).split('?')[0]);
    return new Response(null, { status: 204 });
  }
  throw new Error(`Unexpected network request: ${url}`);
};

const automation = await import('../api/_lib/automation.js');

test('signed automation tokens reject tampering and wrong actions', async () => {
  const token = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: 'lead-1', exp: Date.now() + 60000 });
  assert.equal((await automation.verifyAutomationToken(token, 'book')).l, 'lead-1');
  assert.equal(await automation.verifyAutomationToken(`${token}x`, 'book'), null);
  assert.equal(await automation.verifyAutomationToken(token, 'unsubscribe'), null);
});

test('lead enrolment stores evidence-based analysis and remains in review mode', async () => {
  const sequence = await automation.enrollLeadAutomation({
    _id: 'lead-1',
    _projectId: 'lofts-studio',
    _ts: Date.now(),
    name: 'Jane Founder',
    email: 'jane@example-business.test',
    phone: '+1 202 555 0147',
    timezone: 'America/New_York',
    website: 'https://example-business.test',
    bottleneck: 'Paid ad landing page (Meta/Google)',
    source: 'landing-page-sprint-callback',
    nurtureConsent: 'no',
  });
  assert.equal(sequence.status, 'review');
  assert.equal(sequence.lead.timezone, 'America/New_York');
  assert.equal(sequence.steps.length, 8);
  assert.equal(sequence.analysis.status, 'reviewed');
  assert.match(sequence.analysis.observations.join(' '), /heading|lead form|proof/i);
});

test('a promotional link in the name cannot trigger an automatic customer reply', async () => {
  const sequence = await automation.enrollLeadAutomation({
    _id: 'link-name-lead',
    _projectId: 'lofts-studio',
    name: 'Guaranteed coin https://spam.example',
    email: 'coin@prospect.co',
    phone: '+1 202 555 0202',
    source: 'contact-form',
  });
  assert.equal(sequence.status, 'review');
  assert.deepEqual(await automation.sendInboundReply(sequence), { status: 'review' });
  assert.equal(sequence.steps[0].status, 'pending');
});

test('a first reply waits for a working booking calendar', async () => {
  const zoho = await import('../api/_lib/zoho.js');
  const authUrl = await zoho.createZohoAuthorization('lofts-studio', 'https://lofts.studio');
  await zoho.completeZohoAuthorization('test-code', new URL(authUrl).searchParams.get('state'));
  const sequence = await automation.enrollLeadAutomation({
    _id: 'lead-waiting-for-calendar', _projectId: 'lofts-studio',
    name: 'Jordan Founder', email: 'jordan@prospect.co', phone: '+44 20 7946 0958',
    message: 'We need a Shopify storefront and would like to book a call.',
  });
  const before = zohoEmails.length;
  assert.deepEqual(await automation.sendInboundReply(sequence), { status: 'delayed' });
  assert.equal(sequence.steps[0].status, 'pending');
  assert.equal(zohoEmails.length, before);
});

test('booking slots are timezone-backed and one slot cannot be reserved twice', async () => {
  const zoho = await import('../api/_lib/zoho.js');
  const authUrl = await zoho.createZohoAuthorization('lofts-studio', 'https://lofts.studio');
  await zoho.completeZohoAuthorization('test-code', new URL(authUrl).searchParams.get('state'));
  const config = await automation.getAutomationConfig('lofts-studio');
  assert.deepEqual(config.booking.days, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(config.booking.start, '00:00');
  assert.equal(config.booking.end, '24:00');
  assert.equal(config.booking.minimumNoticeHours, 0);
  const token = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: 'lead-1', exp: Date.now() + 30 * 86400000 });
  await assert.rejects(automation.getAvailableSlots(token), /temporarily unavailable/i);
  const google = await import('../api/_lib/google-calendar.js');
  const googleAuthUrl = await google.createGoogleCalendarAuthorization('lofts-studio', 'https://lofts.studio');
  await google.completeGoogleCalendarAuthorization('test-code', new URL(googleAuthUrl).searchParams.get('state'));
  const availability = await automation.getAvailableSlots(token);
  assert.ok(availability.slots.length > 160);
  assert.equal(availability.timezone, 'Asia/Karachi');
  assert.equal(availability.lead.timezone, 'America/New_York');
  const localTimes = new Set(availability.slots.map(slot => new Intl.DateTimeFormat('en-GB', {
    timeZone: availability.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(slot))));
  assert.ok(localTimes.has('00:00'));
  assert.ok(localTimes.has('23:30'));
  assert.equal(new Set(availability.slots.map(slot => new Intl.DateTimeFormat('en-US', {
    timeZone: availability.timezone, weekday: 'short',
  }).format(new Date(slot)))).size, 7);
  await assert.rejects(automation.createBooking(token, { start: availability.slots[0], phone: 'abc' }), /valid phone/i);
  const first = await automation.createBooking(token, { start: availability.slots[0], timezone: 'Europe/London' });
  assert.equal(first.booking.status, 'confirmed');
  assert.equal(first.booking.bookingTimezone, 'Europe/London');
  assert.equal(first.booking.calendarStatus, 'invited');
  assert.equal(first.booking.meetUrl, 'https://meet.google.com/abc-defg-hij');
  assert.equal((await automation.getAvailableSlots(token)).booking.id, first.booking.id);
  assert.equal(zohoEmails.length, 3);
  assert.ok(zohoEmails.some(email => email.toAddress === 'team@lofts.studio'));
  assert.ok(zohoEmails.some(email => email.toAddress === 'owner@lofts.studio'));
  assert.ok(zohoEmails.some(email => email.toAddress === 'jane@example-business.test'));
  assert.match(zohoEmails.find(email => email.toAddress === 'jane@example-business.test').content, /Europe\/London/);
  assert.doesNotMatch(zohoEmails.find(email => email.toAddress === 'jane@example-business.test').content, /Asia\/Karachi/);
  assert.match(zohoEmails.find(email => email.toAddress === 'jane@example-business.test').content, /https:\/\/meet\.google\.com\//);
  assert.equal(zohoEmails.find(email => email.toAddress === 'jane@example-business.test').mailFormat, 'html');
  assert.match(zohoEmails.find(email => email.toAddress === 'team@lofts.studio').content, /Client time[\s\S]*Europe\/London/);
  const repeat = await automation.createBooking(token, { start: availability.slots[1], timezone: 'Europe/London' });
  assert.equal(repeat.booking.id, first.booking.id);
  await automation.enrollLeadAutomation({ _id: 'lead-2', _projectId: 'lofts-studio', name: 'Second Lead', email: 'second@example.com', phone: '+1 202 555 0148' });
  const secondToken = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: 'lead-2', exp: Date.now() + 30 * 86400000 });
  await assert.rejects(
    automation.createBooking(secondToken, { start: availability.slots[0], timezone: 'Europe/London' }),
    /no longer available|just booked/i,
  );
  delete process.env.CONTACT_EMAIL_BCC;
  assert.ok((await automation.getAvailableSlots(secondToken)).slots.length > 0);
  delete process.env.CONTACT_EMAIL;
  await assert.rejects(automation.getAvailableSlots(secondToken), /booking is unavailable/i);
  process.env.CONTACT_EMAIL = 'team@lofts.studio';
  process.env.CONTACT_EMAIL_BCC = 'owner@lofts.studio';
  const sequence = await automation.getSequence('lofts-studio', 'lead-1');
  assert.equal(sequence.status, 'booked');
  await google.disconnectGoogleCalendar('lofts-studio');
});

test('fallback first reply acknowledges a free-text enquiry without a model', async () => {
  const { classifyLeadEnquiry, fallbackLeadReply, leadExpertise } = await import('../api/_lib/lead-reply.js');
  const reply = fallbackLeadReply({ name: 'Mina Patel', message: 'Our Shopify checkout is losing mobile customers.' });
  assert.match(reply.body, /mobile checkout of your Shopify store/i);
  assert.match(reply.body, /cart, checkout, or payment/i);
  assert.equal(classifyLeadEnquiry({ focus: 'Build or redesign a business website', message: 'The WordPress site needs a redesign.' }), 'wordpress');
  assert.equal(classifyLeadEnquiry({ bottleneck: 'Checkout flow', pageTitle: 'Shopify Development' }), 'shopify');
  assert.equal(classifyLeadEnquiry({ bottleneck: 'WordPress', sourcePath: '/services/technical-seo-audit.html' }), 'seo');
  assert.equal(classifyLeadEnquiry({ bottleneck: 'Migrating from Shopify', sourcePath: '/services/woocommerce-development.html' }), 'woocommerce');
  assert.equal(classifyLeadEnquiry({ focus: 'Build WordPress, Webflow, or a custom CMS', message: 'Our Webflow CMS needs a redesign.' }), 'webflow');
  assert.match(leadExpertise({ message: 'Our Shopify checkout is losing mobile customers.' }).join(' '), /Shopify storefronts/);
  assert.match(fallbackLeadReply({ name: 'Ari', focus: 'Improve SEO, AEO, structure, or rankings' }).body, /search visibility/i);
  assert.match(fallbackLeadReply({ name: 'Ari', focus: 'Add AI calling agents, chatbots, or automation' }).body, /automation/i);
});

test('every homepage enquiry choice routes to a relevant reply template', async () => {
  const { classifyLeadEnquiry, fallbackLeadReply } = await import('../api/_lib/lead-reply.js');
  const choices = [
    ['Audit my current website and tell me what to fix', 'audit'],
    ['Build or redesign a business website', 'website'],
    ['Build a SaaS, app, or custom web platform', 'app'],
    ['Improve SEO, AEO, structure, or rankings', 'seo'],
    ['Improve conversions, leads, or landing pages', 'conversion'],
    ['Build or improve a Shopify / WooCommerce store', 'ecommerce'],
    ['Build WordPress, Webflow, or a custom CMS', 'cms'],
    ['Add AI calling agents, chatbots, or automation', 'automation'],
    ['Something else - I will explain', 'general'],
  ];
  for (const [focus, expected] of choices) {
    assert.equal(classifyLeadEnquiry({ focus }), expected);
    assert.match(fallbackLeadReply({ name: 'Sam', focus }).body, /choose a time below/i);
  }
});

test('existing Lofts booking settings migrate to all-day availability', async () => {
  hash('agency:automation-config').set('lofts-studio', JSON.stringify({ booking: {
    enabled: false, days: [1, 2, 3, 4, 5, 6], start: '17:00', end: '22:00', minimumNoticeHours: 12,
    horizonDays: 7,
  } }));
  const config = await automation.getAutomationConfig('lofts-studio');
  assert.equal(config.booking.enabled, true);
  assert.deepEqual(config.booking.days, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(config.booking.end, '24:00');
  assert.equal(config.booking.minimumNoticeHours, 0);
  assert.equal(config.booking.horizonDays, 21);
  hash('agency:automation-config').delete('lofts-studio');
});

test('connected Zoho and Google calendars filter busy times without duplicating invited events', async () => {
  const zoho = await import('../api/_lib/zoho.js');
  const authUrl = await zoho.createZohoAuthorization('lofts-studio', 'https://lofts.studio');
  await zoho.completeZohoAuthorization('test-code', new URL(authUrl).searchParams.get('state'));
  const lead = await automation.enrollLeadAutomation({
    _id: 'lead-calendar', _projectId: 'lofts-studio', name: 'Calendar Lead',
    email: 'calendar@prospect.co', phone: '+1 202 555 0150',
  });
  assert.equal(lead.leadId, 'lead-calendar');
  const token = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: 'lead-calendar', exp: Date.now() + 30 * 86400000 });
  await assert.rejects(automation.getAvailableSlots(token), /temporarily unavailable/i);
  const google = await import('../api/_lib/google-calendar.js');
  const googleAuthUrl = await google.createGoogleCalendarAuthorization('lofts-studio', 'https://lofts.studio');
  await google.completeGoogleCalendarAuthorization('test-code', new URL(googleAuthUrl).searchParams.get('state'));
  const firstAvailability = await automation.getAvailableSlots(token);
  calendarBusyStart = firstAvailability.slots[0];
  googleBusyStart = firstAvailability.slots[1];
  const availability = await automation.getAvailableSlots(token);
  assert.equal(availability.calendarConnected, true);
  assert.ok(!availability.slots.includes(calendarBusyStart));
  assert.ok(!availability.slots.includes(googleBusyStart));
  const result = await automation.createBooking(token, { start: availability.slots[0], timezone: 'America/New_York' });
  assert.equal(result.booking.status, 'confirmed');
  assert.equal(result.booking.meetUrl, 'https://meet.google.com/abc-defg-hij');
  assert.equal(result.booking.calendarStatus, 'invited');
  assert.equal(calendarEvents.length, 0);
  assert.equal(result.booking.googleEventId, googleCalendarEvents.at(-1).id);
  assert.deepEqual(googleCalendarInvites.at(-1).attendees.map(item => item.email), ['calendar@prospect.co', 'hi@lofts.studio']);
  assert.equal(JSON.stringify(result.booking).includes('owner@lofts.studio'), false);
  assert.equal(googleCalendarEvents.at(-1).conferenceData.createRequest.conferenceSolutionKey.type, 'hangoutsMeet');
  assert.ok(zohoEmails.some(email => email.toAddress === 'calendar@prospect.co' && /confirmed/i.test(email.subject)));
  assert.ok(zohoEmails.some(email => email.toAddress === 'calendar@prospect.co' && email.fromAddress === 'hi@lofts.studio'));
  assert.ok(zohoEmails.some(email => email.toAddress === 'team@lofts.studio' && /Call booked/.test(email.subject)));
  assert.ok(zohoEmails.some(email => email.toAddress === 'owner@lofts.studio' && /Call booked/.test(email.subject)));
});

test('booking alerts fall back to Resend for owners while customer mail stays with Zoho', async () => {
  const sequence = await automation.enrollLeadAutomation({
    _id: 'lead-alert-fallback', _projectId: 'lofts-studio', name: 'Alert Lead',
    email: 'alert@prospect.co', phone: '+1 202 555 0192',
  });
  const token = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: sequence.leadId, exp: Date.now() + 30 * 86400000 });
  const slots = (await automation.getAvailableSlots(token)).slots;
  const before = resendEmails.length;
  process.env.RESEND_API_KEY = 'resend-test-key';
  failZohoBookingAlert = true;
  try {
    const result = await automation.createBooking(token, { start: slots[0] });
    assert.equal(result.booking.status, 'confirmed');
    assert.equal(result.booking.teamNotificationStatus, 'sent');
    assert.equal(result.booking.clientConfirmationStatus, 'sent');
    assert.equal(result.warning, '');
    assert.deepEqual(resendEmails.slice(before).map(email => email.to[0]), ['team@lofts.studio', 'owner@lofts.studio']);
    assert.ok(zohoEmails.some(email => email.toAddress === 'alert@prospect.co' && /confirmed/i.test(email.subject)));
  } finally {
    failZohoBookingAlert = false;
    delete process.env.RESEND_API_KEY;
  }
});

test('Google booking remains available when Zoho Mail disconnects', async () => {
  const sequence = await automation.enrollLeadAutomation({
    _id: 'lead-google-only', _projectId: 'lofts-studio', name: 'Google Only Lead',
    email: 'google-only@prospect.co', phone: '+1 202 555 0194',
  });
  const token = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: sequence.leadId, exp: Date.now() + 30 * 86400000 });
  const savedConnection = hash('agency:zoho-mail').get('lofts-studio');
  hash('agency:zoho-mail').delete('lofts-studio');
  process.env.RESEND_API_KEY = 'resend-test-key';
  try {
    const availability = await automation.getAvailableSlots(token);
    assert.ok(availability.slots.length);
    assert.equal(availability.zohoCalendarConnected, false);
    const result = await automation.createBooking(token, { start: availability.slots[0] });
    assert.equal(result.booking.status, 'confirmed');
    assert.equal(result.booking.teamNotificationStatus, 'sent');
    assert.equal(result.booking.clientConfirmationStatus, 'needs-review');
    assert.match(result.warning, /separate confirmation email could not be sent/i);
    assert.deepEqual(googleCalendarInvites.at(-1).attendees.map(item => item.email), ['google-only@prospect.co', 'hi@lofts.studio']);
  } finally {
    hash('agency:zoho-mail').set('lofts-studio', savedConnection);
    delete process.env.RESEND_API_KEY;
  }
});

test('a failed customer confirmation remains visible on repeat booking checks', async () => {
  const sequence = await automation.enrollLeadAutomation({
    _id: 'lead-confirmation-failure', _projectId: 'lofts-studio', name: 'Confirmation Lead',
    email: 'confirmation@prospect.co', phone: '+1 202 555 0193',
  });
  const token = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: sequence.leadId, exp: Date.now() + 30 * 86400000 });
  const slots = (await automation.getAvailableSlots(token)).slots;
  failZohoConfirmation = true;
  try {
    const first = await automation.createBooking(token, { start: slots[0] });
    assert.equal(first.booking.status, 'confirmed');
    assert.equal(first.booking.clientConfirmationStatus, 'needs-review');
    assert.match(first.warning, /separate confirmation email could not be sent/i);
    const repeated = await automation.createBooking(token, { start: slots[1] });
    assert.equal(repeated.booking.id, first.booking.id);
    assert.equal(repeated.warning, first.warning);
    const reopened = await automation.getAvailableSlots(token);
    assert.equal(reopened.booking.warning, first.warning);
  } finally {
    failZohoConfirmation = false;
  }
});

test('accepted Zoho mail is not retried when last-sent bookkeeping fails', async () => {
  const zoho = await import('../api/_lib/zoho.js');
  const before = zohoEmails.length;
  failZohoLastSentSave = true;
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const result = await zoho.sendZohoEmail('lofts-studio', {
      toAddress: 'bookkeeping@prospect.co', subject: 'Bookkeeping check', content: 'Accepted message.',
    });
    assert.ok(result.messageId);
    assert.equal(zohoEmails.length, before + 1);
  } finally {
    failZohoLastSentSave = false;
    console.warn = originalWarn;
  }
});

test('booking confirms through Google when Zoho availability fails', async () => {
  const sequence = await automation.enrollLeadAutomation({
    _id: 'lead-zoho-fallback', _projectId: 'lofts-studio', name: 'Fallback Lead',
    email: 'fallback@prospect.co', phone: '+1 202 555 0199',
  });
  const token = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: sequence.leadId, exp: Date.now() + 30 * 86400000 });
  const previousGoogleCount = googleCalendarEvents.length;
  const previousZohoCount = calendarEvents.length;
  const originalWarn = console.warn;
  failZohoFreebusy = true;
  console.warn = () => {};
  try {
    const availability = await automation.getAvailableSlots(token);
    assert.ok(availability.slots.length > 0);
    assert.equal(availability.calendarConnected, true);
    assert.equal(availability.googleCalendarConnected, true);
    assert.equal(availability.zohoCalendarConnected, false);
    const result = await automation.createBooking(token, { start: availability.slots[0] });
    assert.equal(result.booking.status, 'confirmed');
    assert.equal(result.booking.calendarStatus, 'invited');
    assert.equal(googleCalendarEvents.length, previousGoogleCount + 1);
    assert.equal(calendarEvents.length, previousZohoCount);
  } finally {
    failZohoFreebusy = false;
    console.warn = originalWarn;
  }
});

test('the first reply waits for its configured delay and keeps later follow-ups in review', async () => {
  const sequence = await automation.enrollLeadAutomation({
    _id: 'lead-preview', _projectId: 'lofts-studio', _ts: Date.now(),
    name: 'Preview Lead', email: 'preview@prospect.co', phone: '+1 202 555 0163',
    focus: 'Build or improve a Shopify / WooCommerce store',
    message: 'Our WooCommerce checkout is difficult to use on phones.',
  }, 'https://lofts.studio', { forceReview: true });
  const before = zohoEmails.length;
  assert.deepEqual(await automation.sendInboundReply(sequence), { status: 'queued' });
  assert.equal(zohoEmails.length, before);
  sequence.steps[0].dueAt = Date.now() - 1000;
  assert.deepEqual(await automation.sendInboundReply(sequence), { status: 'sent' });
  const preview = await automation.getSequence('lofts-studio', 'lead-preview');
  assert.equal(preview.status, 'review');
  assert.equal(preview.lastError, null);
  assert.equal(preview.steps[0].scheduledFor, null);
  assert.equal(zohoEmails.at(-1).isSchedule, undefined);
  assert.equal(preview.steps[0].status, 'sent');
  assert.ok(preview.steps.slice(1).every(step => step.status === 'pending'));
});

test('Google authorization allows time to review consent but still expires', async () => {
  const google = await import('../api/_lib/google-calendar.js');
  const issuedAt = Date.now();
  const authUrl = await google.createGoogleCalendarAuthorization('lofts-studio', 'https://lofts.studio');
  const state = new URL(authUrl).searchParams.get('state');
  const originalNow = Date.now;
  try {
    Date.now = () => issuedAt + 20 * 60 * 1000;
    await google.completeGoogleCalendarAuthorization('test-code', state);
    Date.now = () => issuedAt + 31 * 60 * 1000;
    await assert.rejects(google.completeGoogleCalendarAuthorization('test-code', state), /expired/i);
  } finally {
    Date.now = originalNow;
  }
});

test('Google authorization accepts equivalent email scope and resolved calendar ID', async () => {
  const google = await import('../api/_lib/google-calendar.js');
  const previousBusyStart = googleBusyStart;
  googleBusyStart = '';
  googleTokenScope = [
    'openid', 'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/calendar.freebusy',
    'https://www.googleapis.com/auth/calendar.events',
  ].join(' ');
  googleCalendarResponseKey = 'owner@lofts.studio';
  try {
    const authUrl = await google.createGoogleCalendarAuthorization('lofts-studio', 'https://lofts.studio');
    await google.completeGoogleCalendarAuthorization('test-code', new URL(authUrl).searchParams.get('state'));
    assert.equal((await google.getGoogleCalendarStatus('lofts-studio')).connected, true);
    assert.deepEqual(await google.googleBusyIntervals('lofts-studio', Date.now(), Date.now() + 3600000), []);

    googleTokenScope = 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.freebusy';
    const incompleteAuthUrl = await google.createGoogleCalendarAuthorization('lofts-studio', 'https://lofts.studio');
    await assert.rejects(
      google.completeGoogleCalendarAuthorization('test-code', new URL(incompleteAuthUrl).searchParams.get('state')),
      /Grant both Google Calendar permissions/i,
    );
  } finally {
    googleTokenScope = '';
    googleCalendarResponseKey = 'primary';
    googleBusyStart = previousBusyStart;
  }
});

test('Google booking needs no Zoho event creation and still alerts the team', async () => {
  await automation.enrollLeadAutomation({
    _id: 'lead-rollback', _projectId: 'lofts-studio', name: 'Rollback Lead',
    email: 'rollback@prospect.co', phone: '+1 202 555 0151',
  });
  const token = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: 'lead-rollback', exp: Date.now() + 30 * 86400000 });
  const availability = await automation.getAvailableSlots(token);
  const beforeDeletes = deletedGoogleEvents.length;
  const beforeZohoEvents = calendarEvents.length;
  failZohoEvent = true;
  const result = await automation.createBooking(token, { start: availability.slots[0] });
  failZohoEvent = false;
  assert.equal(result.booking.status, 'confirmed');
  assert.equal(result.booking.calendarStatus, 'invited');
  assert.equal(deletedGoogleEvents.length, beforeDeletes);
  assert.equal(calendarEvents.length, beforeZohoEvents);
  assert.ok(zohoEmails.some(email => email.toAddress === 'owner@lofts.studio' && email.subject === 'Call booked: Rollback Lead'));
  assert.ok(zohoEmails.some(email => email.toAddress === 'owner@lofts.studio' && /Google invitations sent/.test(email.content)));
  assert.equal((await automation.getAvailableSlots(token)).booking.id, result.booking.id);
});

test('a delayed Google Meet link is retrieved before guests are invited', async () => {
  await automation.enrollLeadAutomation({
    _id: 'lead-delayed-meet', _projectId: 'lofts-studio', name: 'Delayed Lead',
    email: 'delayed@prospect.co', phone: '+1 202 555 0153',
  });
  const token = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: 'lead-delayed-meet', exp: Date.now() + 30 * 86400000 });
  const availability = await automation.getAvailableSlots(token);
  delayGoogleMeet = true;
  try {
    const result = await automation.createBooking(token, { start: availability.slots[0] });
    assert.equal(result.booking.status, 'confirmed');
    assert.equal(result.booking.meetUrl, 'https://meet.google.com/abc-defg-hij');
    assert.equal(googleCalendarInvites.at(-1).eventId, result.booking.googleEventId);
  } finally {
    delayGoogleMeet = false;
  }
});

test('a rejected Google invitation cancels the event and frees its slot', async () => {
  await automation.enrollLeadAutomation({
    _id: 'lead-invite-rejected', _projectId: 'lofts-studio', name: 'Rejected Lead',
    email: 'rejected@prospect.co', phone: '+1 202 555 0154',
  });
  const token = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: 'lead-invite-rejected', exp: Date.now() + 30 * 86400000 });
  const availability = await automation.getAvailableSlots(token);
  const beforeDeletes = deletedGoogleEvents.length;
  failGoogleInvite = true;
  try {
    await assert.rejects(automation.createBooking(token, { start: availability.slots[0] }), /could not send invitations/i);
  } finally {
    failGoogleInvite = false;
  }
  assert.equal(deletedGoogleEvents.length, beforeDeletes + 1);
  assert.ok((await automation.getAvailableSlots(token)).slots.includes(availability.slots[0]));
});

test('a failed Google invitation never confirms a call and keeps an uncertain slot blocked', async () => {
  await automation.enrollLeadAutomation({
    _id: 'lead-partial', _projectId: 'lofts-studio', name: 'Partial Lead',
    email: 'partial@prospect.co', phone: '+1 202 555 0152',
  });
  const token = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: 'lead-partial', exp: Date.now() + 30 * 86400000 });
  const availability = await automation.getAvailableSlots(token);
  failGoogleInvite = true;
  failGoogleDelete = true;
  const originalError = console.error;
  console.error = () => {};
  try {
    await assert.rejects(automation.createBooking(token, { start: availability.slots[0] }), /could not send invitations/i);
  } finally {
    failGoogleInvite = false;
    failGoogleDelete = false;
    console.error = originalError;
  }
  assert.ok(!(await automation.getAvailableSlots(token)).slots.includes(availability.slots[0]));
  assert.equal((await automation.getSequence('lofts-studio', 'lead-partial')).bookingId, undefined);
});

test('a Google rate limit reserves the slot and the scheduled retry sends the invitation', async () => {
  await automation.enrollLeadAutomation({
    _id: 'lead-calendar-limited', _projectId: 'lofts-studio', name: 'Limited Lead',
    email: 'limited@prospect.co', phone: '+1 202 555 0180',
  });
  const token = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: 'lead-calendar-limited', exp: Date.now() + 30 * 86400000 });
  const availability = await automation.getAvailableSlots(token);
  const start = availability.slots[0];
  failGoogleCreateRateLimit = true;
  let requested;
  try { requested = await automation.createBooking(token, { start }); }
  finally { failGoogleCreateRateLimit = false; }
  assert.equal(requested.booking.status, 'requested');
  assert.match(requested.warning, /reserved/i);
  assert.equal((await automation.getAvailableSlots(token)).booking.id, requested.booking.id);
  const record = JSON.parse(hash('agency:bookings').get(requested.booking.id));
  record.nextRetryAt = Date.now() - 1;
  hash('agency:bookings').set(record.id, JSON.stringify(record));
  const beforeInvites = googleCalendarInvites.length;
  await automation.processDueAutomations('lofts-studio');
  const confirmed = (await automation.getAvailableSlots(token)).booking;
  assert.equal(confirmed.status, 'confirmed');
  assert.match(confirmed.meetUrl, /^https:\/\/meet\.google\.com\//);
  assert.equal(googleCalendarInvites.length, beforeInvites + 1);
  assert.equal((await automation.getSequence('lofts-studio', 'lead-calendar-limited')).status, 'booked');
});

test('a rate limit after event creation reuses that event on retry', async () => {
  await automation.enrollLeadAutomation({
    _id: 'lead-invite-limited', _projectId: 'lofts-studio', name: 'Invite Limited',
    email: 'invite-limited@prospect.co', phone: '+1 202 555 0181',
  });
  const token = await automation.signAutomationToken({ a: 'book', p: 'lofts-studio', l: 'lead-invite-limited', exp: Date.now() + 30 * 86400000 });
  const availability = await automation.getAvailableSlots(token);
  const beforeEvents = googleCalendarEvents.length;
  failGoogleInviteRateLimit = true;
  let requested;
  try { requested = await automation.createBooking(token, { start: availability.slots[0] }); }
  finally { failGoogleInviteRateLimit = false; }
  assert.equal(requested.booking.status, 'requested');
  assert.equal(googleCalendarEvents.length, beforeEvents + 1);
  const record = JSON.parse(hash('agency:bookings').get(requested.booking.id));
  record.nextRetryAt = Date.now() - 1;
  hash('agency:bookings').set(record.id, JSON.stringify(record));
  await automation.processDueAutomations('lofts-studio');
  assert.equal(googleCalendarEvents.length, beforeEvents + 1);
  assert.equal((await automation.getAvailableSlots(token)).booking.status, 'confirmed');
});

test('changing the Google account invalidates the old calendar connection', async () => {
  const google = await import('../api/_lib/google-calendar.js');
  await google.saveGoogleCalendarClient('lofts-studio', {
    clientId: 'google-test-client', clientSecret: 'google-test-secret', expectedEmail: 'new-owner@lofts.studio',
  });
  assert.equal((await google.getGoogleCalendarStatus('lofts-studio')).connected, false);
  const authUrl = await google.createGoogleCalendarAuthorization('lofts-studio', 'https://lofts.studio');
  await assert.rejects(
    google.completeGoogleCalendarAuthorization('test-code', new URL(authUrl).searchParams.get('state')),
    /Sign in with new-owner@lofts.studio/,
  );
});

test('paused automation does not send an immediate lead reply', async () => {
  hash('agency:automation-config').set('lofts-studio', JSON.stringify({ mode: 'paused' }));
  const sequence = await automation.enrollLeadAutomation({
    _id: 'lead-paused', _projectId: 'lofts-studio', name: 'Paused Lead',
    email: 'paused@prospect.co', phone: '+1 202 555 0149',
  });
  const sentBefore = zohoEmails.length;
  assert.deepEqual(await automation.sendInboundReply(sequence), { status: 'skipped' });
  assert.equal(zohoEmails.length, sentBefore);
  hash('agency:automation-config').delete('lofts-studio');
});

test('unsubscribe creates a durable suppression and stops the sequence', async () => {
  const token = await automation.signAutomationToken({ a: 'unsubscribe', p: 'lofts-studio', l: 'lead-1', s: 'first-response', exp: Date.now() + 60000 });
  await automation.unsubscribeLead(token);
  const sequence = await automation.getSequence('lofts-studio', 'lead-1');
  assert.equal(sequence.status, 'unsubscribed');
  assert.ok(hash('agency:email-suppression').has('jane@example-business.test'));
});

test('manual CRM email creates a review-only sequence when global automation is active', async () => {
  hash('agency:automation-config').set('lofts-studio', JSON.stringify({
    mode: 'active',
    complianceAddress: '1 Test Street, Multan, Pakistan',
  }));
  const rendered = await automation.buildCrmEmail('lofts-studio', {
    id: 'lead-manual',
    _ts: Date.now(),
    name: 'Manual Prospect',
    email: 'manual@prospect.co',
    source: 'contact-form',
  }, 'A direct reply', 'Thanks for your enquiry.', 'https://lofts.studio');
  const sequence = await automation.getSequence('lofts-studio', 'lead-manual');
  assert.equal(sequence.status, 'review');
  assert.match(rendered.html, /Choose a time to talk/);
  assert.match(rendered.html, /mailto:hi@lofts.studio/);
  assert.match(rendered.text, /Stop follow-ups/);
  hash('agency:automation-config').delete('lofts-studio');
});

test('first lead reply uses a restrained service-specific email and Zoho sender', async () => {
  const google = await import('../api/_lib/google-calendar.js');
  await google.saveGoogleCalendarClient('lofts-studio', {
    clientId: 'google-test-client', clientSecret: 'google-test-secret', expectedEmail: 'owner@lofts.studio',
  });
  const authUrl = await google.createGoogleCalendarAuthorization('lofts-studio', 'https://lofts.studio');
  await google.completeGoogleCalendarAuthorization('test-code', new URL(authUrl).searchParams.get('state'));
  const sequence = await automation.enrollLeadAutomation({
    _id: 'lead-email-design', _projectId: 'lofts-studio', _ts: Date.now(),
    name: 'Sam Founder', email: 'sam@prospect.co', phone: '+1 202 555 0163',
    focus: 'Build or improve a Shopify / WooCommerce store',
    message: 'Our WooCommerce checkout is difficult to use on phones.',
  }, 'https://lofts.studio', { forceReview: true });
  assert.deepEqual(await automation.sendInboundReply(sequence), { status: 'queued' });
  sequence.steps[0].dueAt = Date.now() - 1000;
  assert.deepEqual(await automation.sendInboundReply(sequence), { status: 'sent' });
  const email = zohoEmails.at(-1);
  assert.equal(email.toAddress, 'sam@prospect.co');
  assert.equal(email.fromAddress, 'hi@lofts.studio');
  assert.equal(email.mailFormat, 'html');
  assert.match(email.content, /checkout of your WooCommerce store/);
  assert.match(email.content, /WooCommerce architecture and custom product logic/);
  assert.match(email.content, /Where we can help/);
  assert.match(email.content, /Choose a time to talk/);
  assert.match(email.content, /#a9432d/);
  assert.doesNotMatch(email.content, /adnan\.webexpert@|adnan\.toprated@|<img\b/i);
  assert.doesNotMatch(email.content, /Test Street/);
  assert.equal(email.isSchedule, undefined);
  assert.equal((await automation.getSequence('lofts-studio', 'lead-email-design')).steps[0].status, 'sent');
});

test('a booked lead reconciles a reply left in sending after mail delivery', async () => {
  const sequence = await automation.enrollLeadAutomation({
    _id: 'lead-booked-reconcile', _projectId: 'lofts-studio', name: 'Booked Lead',
    email: 'booked@prospect.co', phone: '+1 202 555 0163',
  });
  sequence.status = 'booked';
  sequence.bookingId = 'booking-reconcile';
  sequence.bookedAt = Date.now();
  sequence.steps[0].status = 'sending';
  hash('agency:lead-sequences').set('lofts-studio:lead-booked-reconcile', JSON.stringify(sequence));
  await automation.processDueAutomations('lofts-studio');
  const reconciled = await automation.getSequence('lofts-studio', 'lead-booked-reconcile');
  assert.equal(reconciled.status, 'booked');
  assert.equal(reconciled.steps[0].status, 'sent');
});
