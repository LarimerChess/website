import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { facebookUI } from '../tools/facebook-sync/facebook-ui.js';
import { syncNow } from '../tools/facebook-sync/manual-sync.js';
import { CALENDAR, FORM_FIELDS, emptyState, validateFeed, validateState, formData, plan, execute, validateRecipes, trustedExtensionSender } from '../tools/facebook-sync/core.js';

const now = new Date('2026-11-12T20:00:00Z');
const group = 'https://www.facebook.com/groups/123456/';
const row = (extra = {}) => ({ id: 'series_20261116', status: 'active', title: 'Club night', description: 'Welcome.',
  location: 'Peak Community Church', start: '2026-11-16T18:30:00-07:00', end: '2026-11-16T21:30:00-07:00',
  marker: `LCCC-${'a'.repeat(24)}`, fingerprint: 'a'.repeat(64), ...extra });
const feed = (rows = [row()]) => ({ schema: 1, calendarId: CALENDAR, generatedAt: now.toISOString(), events: rows });
const receipt = (data = row()) => ({ data: formData(data), status: 'active', url: 'https://www.facebook.com/events/123456/' });
const state = () => ({ ...emptyState(group), events: { [row().id]: receipt() } });

test('one manual sync drains every pending batch and finishes without scheduling another run', async () => {
  let remaining=7;
  const progress=[];
  const commands=[];
  const result=await syncNow(async (command, options) => {
    commands.push(command);
    if(command==='preview') return {actions:Array.from({length:remaining},()=>({kind:'create'}))};
    if(command==='reconcile') return {recovered:0};
    assert.equal(command,'apply');
    assert.deepEqual(options,{batch:true});
    const applied=Math.min(3,remaining);
    remaining-=applied;
    return {applied};
  }, update=>progress.push(update));
  assert.deepEqual(result,{applied:7});
  assert.deepEqual(commands,['preview','apply','preview','apply','preview','apply','preview','reconcile']);
  assert.deepEqual(progress.at(-1),{applied:7,remaining:0,reconciling:true});
});

test('manual sync leaves matched calendars alone and stops immediately after a failed batch', async () => {
  assert.deepEqual(await syncNow(async command=>command==='preview'?{actions:[]}:{recovered:0}),{applied:0});
  let calls=0;
  await assert.rejects(syncNow(async command=>{
    calls++;
    if(command==='preview')return {actions:[{}]};
    throw new Error('Saved Facebook startDate differs from the calendar.');
  }),/Saved Facebook/);
  assert.equal(calls,2);
  await assert.rejects(syncNow(async command=>command==='preview'?{actions:[{}]}:{applied:0}),/no progress/);
});

test('manual sync reconnects after a lost response and keeps going past a deferred event', async () => {
  let remaining = 3;
  let resumed = false;
  let writes = 0;
  const commands = [];
  const result = await syncNow(async command => {
    commands.push(command);
    if (command === 'preview') return { actions: Array.from({ length: remaining }) };
    if (command === 'resume') {
      resumed = true;
      remaining--;
      return { deferred: 1 };
    }
    if (command === 'reconcile') return { recovered: 1 };
    writes++;
    if (writes === 1) throw new Error('The message channel closed before a response was received.');
    remaining--;
    if (writes === 2) return { applied: 0, deferred: 1 };
    return { applied: 1, deferred: 0 };
  });
  assert.equal(resumed, true);
  assert.equal(writes, 3);
  assert.equal(result.applied, 2);
  assert.equal(commands.at(-1), 'reconcile');
});

test('fresh public feeds are accepted; stale, future, or incomplete feeds stop syncing', () => {
  validateFeed(feed(), now);
  for (const generatedAt of ['invalid', '2026-11-10T20:00:00Z', '2026-11-13T20:00:00Z']) {
    assert.throws(() => validateFeed({ ...feed(), generatedAt }, now), /feed/);
  }
  assert.throws(() => validateFeed(feed([row(), row()]), now), /duplicate/);
  assert.throws(() => validateFeed(feed([row({ marker: '' })]), now), /incomplete/);
  assert.throws(() => validateFeed(feed([row({ end: 'nonsense' })]), now), /invalid/);
  assert.throws(() => validateFeed({ ...feed(), calendarId: 'other' }, now), /feed/);
});

test('dates use Mountain Time on both sides of daylight saving', () => {
  assert.equal(formData(row()).startDate, 'Nov 16, 2026');
  assert.equal(formData(row()).startTime, '6:30 PM');
  assert.equal(formData(row()).timeZone, 'MST');
  assert.equal(formData(row({ start: '2027-07-12T18:30:00-06:00' })).timeZone, 'MDT');
  assert.equal(formData(row({ start: '2027-07-12T18:30:00-06:00', end: '2027-07-12T21:30:00-06:00' })).startTime, '6:30 PM');
  assert.ok(formData(row()).body.endsWith(row().marker));
});

test('settings tabs and popups can message the worker, while content scripts cannot', () => {
  const id = 'testextension';
  assert.equal(trustedExtensionSender({ id, url: `chrome-extension://${id}/options.html`, tab: { id: 123 } }, id), true);
  assert.equal(trustedExtensionSender({ id, url: `chrome-extension://${id}/popup.html` }, id), true);
  assert.equal(trustedExtensionSender({ id, url: 'https://www.facebook.com/', tab: { id: 123 } }, id), false);
  assert.equal(trustedExtensionSender({ id: 'other', url: `chrome-extension://${id}/options.html` }, id), false);
  assert.equal(trustedExtensionSender({ id, url: `chrome-extension://${id}.evil/options.html` }, id), false);
  assert.equal(trustedExtensionSender({ id }, id), false);
});

test('first sync creates occurrences and repeats do not duplicate them', () => {
  assert.deepEqual(plan(feed(), emptyState(group), group, now).map(a => a.kind), ['create']);
  assert.deepEqual(plan(feed(), state(), group, now), []);
  const outside = row({ start: '2027-07-12T18:30:00-06:00', end: '2027-07-12T21:30:00-06:00' });
  assert.deepEqual(plan(feed([outside]), emptyState(group), group, now), []);
});

test('renamed and rescheduled occurrences update the same Facebook event outside the creation horizon', () => {
  const moved = row({ title: 'New title', fingerprint: 'b'.repeat(64), start: '2027-07-12T18:30:00-06:00', end: '2027-07-12T21:30:00-06:00' });
  const actions = plan(feed([moved]), state(), group, now);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].kind, 'update');
  assert.equal(actions[0].url, receipt().url);
  assert.equal(actions[0].data.id, row().id);
});

test('only explicit cancellation retracts a future event; absence stops publishing', () => {
  const cancelled = { id: row().id, status: 'cancelled', start: row().start, end: row().end };
  assert.deepEqual(plan(feed([cancelled]), state(), group, now).map(a => a.kind), ['cancel']);
  assert.throws(() => plan(feed([]), state(), group, now), /absence is not cancellation/);
  const saved = state();
  saved.events[row().id].status = 'cancelled';
  assert.deepEqual(plan(feed([cancelled]), saved, group, now), []);
  assert.deepEqual(plan(feed(), saved, group, now).map(a => a.kind), ['create']);
});

test('past occurrences are left alone and receipts cannot switch groups', () => {
  const previous = state();
  previous.events[row().id].data.start = '2026-11-01T18:30:00-07:00';
  assert.deepEqual(plan(feed([]), previous, group, now), []);
  assert.throws(() => validateState(state(), 'https://www.facebook.com/groups/other/'), /different group/);
  const invalid = state();
  invalid.events[row().id].url = 'https://example.com/events/123/';
  assert.throws(() => validateState(invalid, group), /receipt/);
});

test('an interrupted click keeps its journal and blocks the next sync', async () => {
  const previous = emptyState(group);
  const saved = [];
  await assert.rejects(execute(plan(feed(), previous, group, now), previous, async () => {
    assert.ok(saved.at(-1).pending);
    throw new Error('Tab disconnected');
  }, async value => saved.push(structuredClone(value))), /disconnected/);
  assert.equal(saved.at(-1).pending.kind, 'create');
  assert.throws(() => plan(feed(), previous, group, now), /needs review/);
});

test('verified writes save receipts individually and obey the run limit', async () => {
  const previous = emptyState(group);
  const many = feed([row(), row({ id: 'second' })]);
  let calls = 0;
  await execute(plan(many, previous, group, now), previous, async () => {
    calls++;
    return { url: 'https://www.facebook.com/events/123456/' };
  }, async () => {}, 1);
  assert.equal(calls, 1);
  assert.equal(previous.pending, null);
  assert.equal(plan(many, previous, group, now).length, 1);
});

test('unverified results cannot clear the pending journal', async () => {
  const previous = emptyState(group);
  await assert.rejects(execute(plan(feed(), previous, group, now), previous,
    async () => ({ url: 'https://example.com/events/1/' }), async () => {}), /confirm an event URL/);
  assert.ok(previous.pending);
});

test('recovery repairs a mismatched end time on the existing event before clearing the journal', async t => {
  const savedUrl = receipt().url;
  const editUrl = 'https://www.facebook.com/events/edit/123456/';
  const calendarUrl = 'https://www.facebook.com/events/calendar/';
  const nextCalendarUrl = `${calendarUrl}?page=2`;
  const otherEventUrl = 'https://www.facebook.com/events/999999/';
  const createdUrl = 'https://www.facebook.com/events/123457/';
  const createdEditUrl = 'https://www.facebook.com/events/edit/123457/';
  const storage = { config: { groupUrl: group, ui: { ...facebookUI, verified: true } }, state: emptyState(group) };
  storage.state.pending = { kind: 'create', data: formData(row()) };
  const tabs = new Map();
  let lastTab = 0;
  let receive;
  let loaded;
  let mismatch = 'body';
  const writes = [];
  const inspected = [];
  let calendarLinks = [otherEventUrl, savedUrl];
  let listingStatus = 'end';
  let feedRows = [];
  let creates = 0;
  const chrome = {
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    alarms: { onAlarm: { addListener() {} } },
    runtime: { id: 'extension', onMessage: { addListener: listener => { receive = listener; } }, onStartup: { addListener() {} } },
    scripting: { executeScript: async () => {} },
    storage: { local: { get: async () => structuredClone(storage), set: async values => Object.assign(storage, structuredClone(values)) } },
    tabs: {
      create: async options => {
        assert.ok([otherEventUrl, savedUrl, calendarUrl, `${group}events/`].includes(options.url));
        tabs.set(++lastTab, options.url);
        return { id: lastTab };
      },
      get: async id => ({ url: tabs.get(id), status: 'complete', active: true }),
      query: async () => [],
      remove: async () => {},
      onUpdated: { addListener: listener => { loaded = listener; }, removeListener() {} },
      update: async (id, options) => { tabs.set(id, options.url); loaded(id, { status: 'complete' }); },
      sendMessage: async (id, message) => {
        const url = tabs.get(id);
        if (message.command === 'calendar-links') {
          assert.ok([calendarUrl, nextCalendarUrl, `${group}events/`].includes(url));
          assert.ok(['', row().title].includes(message.title));
          if (url === nextCalendarUrl) assert.equal(message.previousKey, calendarUrl);
          const links = url === nextCalendarUrl ? calendarLinks.slice(1) : calendarLinks.slice(0, 1);
          return { ok: true, value: { links, key: url, capture: { path: new URL(url).pathname, text: links.join(', ') } } };
        }
        if (message.command === 'calendar-next') {
          const next = calendarLinks.length > 1 && url === calendarUrl;
          if (next) tabs.set(id, nextCalendarUrl);
          const value = { status: next ? 'moved' : listingStatus };
          return { ok: true, value };
        }
        if (message.command === 'match-calendar-event') {
          inspected.push(url);
          return { ok: true, value: { matches: url === savedUrl } };
        }
        if (message.command === 'prepare') {
          assert.equal(message.action.kind, 'create');
          assert.equal(url, `${group}events/`);
          return { ok: true, value: { prepared: true } };
        }
        if (message.command === 'submit' && message.action.kind === 'create') {
          creates++;
          tabs.set(id, createdUrl);
          return { ok: true, value: { queued: true } };
        }
        if (message.command === 'verification-link' || message.command === 'update-link') {
          assert.ok([savedUrl, createdUrl].includes(url));
          if (message.command === 'update-link') {
            assert.equal(message.action.kind, 'update');
            assert.equal(message.action.adopt, undefined);
            assert.equal(message.action.data.marker, row().marker);
          }
          return { ok: true, value: { url: url === savedUrl ? editUrl : createdEditUrl } };
        }
        assert.ok([editUrl, createdEditUrl].includes(url));
        if (message.command === 'prepare-edit') {
          assert.equal(message.action.kind, 'update');
          assert.equal(message.action.data.endTime, '9:30 PM');
          return { ok: true, value: { prepared: true } };
        }
        if (message.command === 'submit') {
          assert.equal(message.action.kind, 'update');
          assert.equal(message.selector, 'text=Save');
          writes.push(message.action.url);
          mismatch = null;
          tabs.set(id, savedUrl);
          throw new Error('The message channel closed before a response was received.');
        }
        assert.equal(message.command, 'verify-readback');
        assert.deepEqual(message.fields, FORM_FIELDS);
        return mismatch ? { ok: false, error: `Saved Facebook ${mismatch} differs from the calendar.` } : { ok: true, value: { verified: true } };
      },
    },
  };
  const fetch = async () => ({ ok: true, json: async () => ({ ...feed(feedRows), generatedAt: new Date().toISOString() }) });
  for (const [name, value] of Object.entries({ chrome, fetch, navigator: { locks: { request: async (_, __, callback) => callback({}) } } })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => { if (original) Object.defineProperty(globalThis, name, original); else delete globalThis[name]; });
  }
  await import('../tools/facebook-sync/background.js');
  const recover = (command = 'recover') => new Promise(resolve => receive({ command, url: savedUrl },
    { id: 'extension', url: 'chrome-extension://extension/options.html' }, resolve));
  assert.match((await recover()).error, /Saved Facebook body differs/);
  assert.ok(storage.state.pending);
  assert.deepEqual(writes, []);
  mismatch = 'endTime';
  assert.deepEqual((await recover('resume')).value, { deferred: 1 });
  assert.deepEqual(inspected, []);
  assert.equal((await recover('reconcile')).ok, true);
  assert.deepEqual(inspected, [otherEventUrl, savedUrl]);
  assert.deepEqual(storage.calendarCapture.map(view => view.result), ['moved', 'Found matching event']);
  assert.deepEqual(writes, [savedUrl]);
  assert.equal(storage.state.pending, null);
  assert.equal(storage.state.events[row().id].url, savedUrl);
  const unmatched = row({ id: 'unmatched', start: new Date(Date.now() + 86400000).toISOString(), end: new Date(Date.now() + 97200000).toISOString() });
  const next = row({ id: 'next', start: '2026-11-30T18:30:00-07:00', end: '2026-11-30T21:30:00-07:00' });
  storage.state.pending = { kind: 'create', data: formData(unmatched) };
  calendarLinks = [];
  feedRows = [unmatched];
  listingStatus = 'incomplete';
  assert.deepEqual((await recover('resume')).value, { deferred: 1 });
  assert.deepEqual((await recover('reconcile')).value, { recovered: 0, deferred: 1 });
  assert.equal(storage.state.pending, null);
  assert.equal(storage.state.deferred[0].data.id, unmatched.id);
  assert.equal(creates, 0);
  assert.deepEqual(plan(feed([row(), unmatched, next]), storage.state, group, now).map(action => action.data.id), [next.id]);
  listingStatus = 'end';
  assert.deepEqual((await recover('reconcile')).value, { recovered: 1, deferred: 0 });
  assert.equal(creates, 1);
  assert.equal(storage.state.events[unmatched.id].url, createdUrl);

  const beforeDiagnostics = structuredClone(storage.state);
  calendarLinks = [otherEventUrl, createdUrl];
  const diagnostic = (await recover('diagnose-event-lists')).value;
  assert.deepEqual(diagnostic.listings.map(view => view.result), ['moved', 'end', 'end']);
  assert.deepEqual(diagnostic.receipts, [{ title: unmatched.title, start: unmatched.start, url: createdUrl, seenInListings: true }]);
  assert.deepEqual(storage.eventListDiagnostics, diagnostic);
  assert.deepEqual(storage.state, beforeDiagnostics);
  assert.equal(creates, 1);
  assert.deepEqual(writes, [savedUrl]);
});

test('browser recipes require every form field and a separate saved-value verification', () => {
  validateRecipes(facebookUI);
  assert.equal(facebookUI.verified, false);
  const fields = Object.fromEntries(FORM_FIELDS.map(field => [field, `#${field}`]));
  const recipe = () => ({ open: [], commit: [{ action: 'click', selector: '#submit' }],
    fields: { ...fields }, verify: { ...fields }, groupSelector: '#group', identitySelector: '#identity',
    timeZoneSelector: '#time-zone', timeZoneText: 'Mountain Time' });
  const ui = { authenticatedSelector: '#account', create: recipe(), update: recipe(),
    cancel: { ...recipe(), cancelledSelector: '#status', cancelledText: 'Cancelled' } };
  validateRecipes(ui);
  validateRecipes({authenticatedSelector:'#account', create:recipe()}, ['create']);
  assert.throws(() => validateRecipes({authenticatedSelector:'#account', create:recipe()}), /update/);
  delete ui.create.verify.endTime;
  assert.throws(() => validateRecipes(ui), /endTime/);
  assert.throws(() => validateRecipes({}), /setup is incomplete/);
});

test('Facebook labels survive character counters and nested autocomplete options remain unique', async () => {
  const context = {};
  runInNewContext(await readFile(new URL('../tools/facebook-sync/selectors.js', import.meta.url), 'utf8'), context);
  const input = { labels:[{innerText:'Event name\n27/100'}],getAttribute:()=>null };
  const other = { labels:[{innerText:'Start date'}],getAttribute:()=>null };
  const root = {querySelectorAll:()=>[input,other],getElementById:()=>null};
  assert.deepEqual(Array.from(context.LCCCSelectors.query(root,'label=Event name')), [input]);
  const inner = {innerText:'Just use "Peak"',contains:()=>false};
  const outer = {innerText:'Just use "Peak"',contains:el=>el===inner};
  root.querySelectorAll = ()=>[outer,inner];
  assert.deepEqual(Array.from(context.LCCCSelectors.query(root,'option=Just use "Peak"')), [outer]);
  root.querySelectorAll = () => [{innerText:'Event canceled',contains:()=>false},{innerText:'Delete event',contains:()=>false}];
  assert.equal(context.LCCCSelectors.query(root,'cancelled-status').length, 1);
});

test('date widgets receive their input render before blur commits the saved value', async () => {
  class Input {
    constructor() { this.current='Nov 12, 2026'; this.buffer=this.current; this.persisted=this.current; }
    get value() { return this.current; }
    set value(value) { this.current=value; }
    getClientRects() { return [1]; }
    focus() {}
    dispatchEvent(event) { if(event.type==='input') { const value=this.value; setTimeout(()=>{this.buffer=value;},10); } }
    blur() { this.persisted=this.buffer; }
  }
  const date=new Input();
  const account={getClientRects:()=>[1]};
  const zone={value:'MST',getClientRects:()=>[1]};
  let receive;
  const context={setTimeout,Date,Event:class {constructor(type){this.type=type;}},
    Intl:{DateTimeFormat:()=>({resolvedOptions:()=>({timeZone:'America/Denver'})})},
    location:{origin:'https://www.facebook.com',pathname:'/events/create/'},getComputedStyle:()=>({visibility:'visible'}),
    document:{querySelectorAll:selector=>({'#date':[date],'#account':[account],'#zone':[zone]})[selector]||[]},
    chrome:{runtime:{id:'extension',onMessage:{addListener:listener=>{receive=listener;}}}}};
  runInNewContext(await readFile(new URL('../tools/facebook-sync/selectors.js',import.meta.url),'utf8'),context);
  runInNewContext(await readFile(new URL('../tools/facebook-sync/content.js',import.meta.url),'utf8'),context);
  const response=await new Promise(resolve=>receive({scope:'lccc-event-sync',command:'prepare',fields:['startDate'],
    ui:{authenticatedSelector:'#account',create:{open:[],fields:{startDate:'#date'},timeZoneSelector:'#zone',timeZoneText:'MST'}},
    action:{kind:'create',data:{startDate:'Nov 21, 2026'}}},{id:'extension'},resolve));
  assert.equal(response.ok,true);
  assert.equal(date.persisted,'Nov 21, 2026');
  const wrongZone=await new Promise(resolve=>receive({scope:'lccc-event-sync',command:'prepare',fields:['startDate'],
    ui:{authenticatedSelector:'#account',create:{open:[],fields:{startDate:'#date'},timeZoneSelector:'#zone',timeZoneText:'MDT'}},
    action:{kind:'create',data:{startDate:'Nov 21, 2026'}}},{id:'extension'},resolve));
  assert.equal(wrongZone.ok,false);
  assert.match(wrongZone.error,/Mountain Time/);
  date.blur=()=>{date.current='Nov 12, 2026';};
  const rejected=await new Promise(resolve=>receive({scope:'lccc-event-sync',command:'prepare',fields:['startDate'],
    ui:{authenticatedSelector:'#account',create:{open:[],fields:{startDate:'#date'},timeZoneSelector:'#zone',timeZoneText:'MST'}},
    action:{kind:'create',data:{startDate:'Nov 22, 2026'}}},{id:'extension'},resolve));
  assert.equal(rejected.ok,false);
  assert.match(rejected.error,/rejected startDate/);
});

test('event paging prefers the full Going list and recognizes the captured paging controls', async () => {
  const clicked = [];
  const visible = { getClientRects: () => [1] };
  const button = (name, inCard, label = 'See more') => ({ ...visible, innerText: label, getAttribute: () => null,
    closest: () => inCard, scrollIntoView() {}, click: () => clicked.push(name) });
  let controls = [button('event-description', true), button('next-set', false)];
  let headings = [];
  const link = { ...visible, href: 'https://www.facebook.com/events/123456/', compareDocumentPosition: () => 4 };
  const root = { querySelectorAll: selector => selector.startsWith('h1') ? headings : controls };
  let receive;
  const context = {
    URL, Date, Node: { DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 }, setTimeout: callback => callback(),
    Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: 'America/Denver' }) }) },
    location: { origin: 'https://www.facebook.com', pathname: '/events/calendar/' },
    getComputedStyle: () => ({ visibility: 'visible' }),
    document: { querySelector: () => root, querySelectorAll: selector => ({ '#account': [visible], 'a[href]': [link] })[selector] || [] },
    chrome: { runtime: { id: 'extension', onMessage: { addListener: listener => { receive = listener; } } } },
  };
  for (const script of ['selectors.js', 'content.js']) {
    runInNewContext(await readFile(new URL(`../tools/facebook-sync/${script}`, import.meta.url), 'utf8'), context);
  }
  const advance = calendarView => new Promise(resolve => receive({ command: 'calendar-next', scope: 'lccc-event-sync',
    calendarView, targetMonth: '2027-01', ui: { authenticatedSelector: '#account' } }, { id: 'extension' }, resolve));
  assert.equal((await advance(true)).value.status, 'moved');
  controls = [button('calendar-next', false, 'Next Events')];
  assert.equal((await advance(true)).value.status, 'moved');
  controls.push({ ...button('going-see-all', false, 'See all'), href: 'https://www.facebook.com/events/going/' });
  assert.equal((await advance(true)).value.status, 'moved');
  const upcoming = button('group-upcoming', false, 'See more group events');
  const past = button('group-past', false, 'See more group events');
  controls = [past, upcoming];
  headings = [
    { ...visible, innerText: 'Upcoming events', compareDocumentPosition: () => 4 },
    { ...visible, innerText: 'Past events', compareDocumentPosition: control => control === past ? 4 : 2 },
  ];
  assert.equal((await advance(false)).value.status, 'moved');
  assert.deepEqual(clicked, ['next-set', 'calendar-next', 'going-see-all', 'group-upcoming']);
});

test('extension permissions do not include cookies, passwords, remote code, or broad web access', async () => {
  const manifest = JSON.parse(await readFile(new URL('../tools/facebook-sync/manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.host_permissions, ['https://www.facebook.com/*', 'https://larimerchess.org/*']);
  assert.ok(!manifest.permissions.includes('cookies'));
  assert.equal(manifest.externally_connectable, undefined);
  for (const file of ['popup.html', 'options.html']) {
    const html = await readFile(new URL(`../tools/facebook-sync/${file}`, import.meta.url), 'utf8');
    assert.ok(!/<script[^>]*src="https?:/i.test(html));
  }
});
