import { SOURCE, FORM_FIELDS, emptyState, validateState, validateFeed, plan, execute, validateRecipes, isGroupUrl, isEventUrl, formData, trustedExtensionSender } from './core.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const settings = async () => {
  const { config = {}, state } = await chrome.storage.local.get(['config', 'state']);
  if (!isGroupUrl(config.groupUrl)) throw new Error('Open setup and enter the Facebook group URL.');
  return { config, state: state || emptyState(config.groupUrl) };
};
const save = state => chrome.storage.local.set({ state });

async function navigate(tabId, url) {
  let listener;
  let timeout;
  const loaded = new Promise((resolve, reject) => {
    listener = (id, change) => { if (id === tabId && change.status === 'complete') resolve(); };
    chrome.tabs.onUpdated.addListener(listener);
    timeout = setTimeout(() => reject(new Error('Facebook did not finish loading the saved event.')), 30000);
  });
  try {
    await chrome.tabs.update(tabId, { url });
    await loaded;
  } finally {
    clearTimeout(timeout);
    chrome.tabs.onUpdated.removeListener(listener);
  }
}

async function source() {
  const response = await fetch(`${SOURCE}?t=${Date.now()}`, { cache: 'no-store', credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw new Error(`The club event feed returned HTTP ${response.status}. Run Update calendar after deploying the feed publisher.`);
  return validateFeed(await response.json());
}

async function ready(tabId) {
  for (let count = 0; count < 60; count++) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete') return tab;
    await delay(500);
  }
  throw new Error('Facebook did not finish loading. Open the sync tab.');
}

async function send(tabId, message) {
  await ready(tabId);
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url?.startsWith('https://www.facebook.com/')) throw new Error('Facebook navigated outside its expected address.');
  await chrome.scripting.executeScript({ target: { tabId }, files: ['selectors.js', 'content.js'] });
  const response = await chrome.tabs.sendMessage(tabId, { ...message, scope: 'lccc-event-sync' });
  if (!response?.ok) throw new Error(response?.error || 'Facebook stopped responding. Inspect the pending submission.');
  return response.value;
}

const lostMessage = error => /message (?:channel|port) closed|receiving end does not exist/i.test(error.message);

function eventPageUrl(value, includeEditPage = false) {
  const url = URL.parse(value);
  if (url?.origin !== 'https://www.facebook.com') return null;
  const canonical = `${url.origin}${url.pathname.replace(/\/$/, '')}/`;
  if (isEventUrl(canonical)) return canonical;
  if (!includeEditPage) return null;
  const id = /^\/events\/edit\/(\d+)\/?$/.exec(url.pathname)?.[1]
    || (url.pathname === '/events/edit/' && url.searchParams.get('event_id'));
  return /^\d+$/.test(id) ? `${url.origin}/events/${id}/` : null;
}

async function pendingEventUrl(pending) {
  if (pending?.savedUrl) return pending.savedUrl;
  if (!pending?.tabId || pending.phase === 'preparing') return null;
  let tab;
  try { tab = await chrome.tabs.get(pending.tabId); } catch { return null; }
  return eventPageUrl(tab.url, true);
}

async function saveCalendarCapture(capture, result) {
  if (!capture) return;
  const { calendarCapture = [] } = await chrome.storage.local.get('calendarCapture');
  const last = calendarCapture.at(-1);
  if (last?.path === capture.path && last.text === capture.text && last.result === result) return;
  await chrome.storage.local.set({ calendarCapture: [
    ...calendarCapture.slice(-11), { ...capture, result, capturedAt: new Date().toISOString() },
  ] });
}

async function scanEventLists(config, { title, targetMonth, match, record }) {
  const calendar = 'https://www.facebook.com/events/calendar/';
  const groupEvents = `${config.groupUrl}events/`;
  const tab = await chrome.tabs.create({ url: calendar, active: false });
  let complete = false;
  try {
    for (const page of [calendar, groupEvents]) {
      if (page !== calendar) await navigate(tab.id, page);
      const visited = new Set();
      let previousKey;
      for (let set = 1; set <= 32; set++) {
        const { links, key, capture } = await send(tab.id, { command: 'calendar-links', ui: config.ui, title, previousKey });
        const urls = [...new Set(links.map(link => eventPageUrl(link)).filter(Boolean))];
        const repeated = visited.has(key);
        const url = repeated ? null : await match?.(urls);
        const result = repeated ? 'Click did not open a new set' : url ? 'Found matching event' : set === 32 ? 'Reached set limit'
          : (await send(tab.id, { command: 'calendar-next', ui: config.ui, targetMonth, calendarView: page === calendar })).status;
        await saveCalendarCapture(capture, result);
        await record?.({ listing: page, set, result, urls, capture });
        if (url) return { url, complete: true };
        if (result !== 'moved') {
          complete ||= result === 'end';
          break;
        }
        visited.add(key);
        previousKey = key;
        await delay(200);
      }
    }
    return { url: null, complete };
  } finally {
    await chrome.tabs.remove(tab.id);
  }
}

async function findExistingEvent(action, config, state) {
  if (!config.ui?.update?.identitySelector) return { url: null, complete: false };
  const checked = new Set(Object.values(state.events).map(receipt => receipt.url));
  let matchTab;
  try {
    return await scanEventLists(config, {
      title: action.data.title,
      targetMonth: action.data.start.slice(0, 7),
      match: async urls => {
        for (const url of urls) {
          if (checked.has(url)) continue;
          checked.add(url);
          if (matchTab) await navigate(matchTab.id, url);
          else matchTab = await chrome.tabs.create({ url, active: false });
          try {
            const result = await send(matchTab.id, { command: 'match-calendar-event', ui: config.ui, groupUrl: config.groupUrl, action });
            if (result.matches) return url;
          } catch (error) {
            if (error.message !== 'This Facebook event belongs to a different group.') throw error;
          }
        }
        return null;
      },
    });
  } finally {
    if (matchTab) await chrome.tabs.remove(matchTab.id);
  }
}

async function diagnoseEventLists(config, state) {
  const now = new Date();
  const report = { startedAt: now.toISOString(), listings: [], receipts: [], interrupted: [] };
  const upcoming = Object.values(state.events).filter(receipt => receipt.status === 'active' && new Date(receipt.data.start) > now);
  const targetMonth = [...upcoming.map(receipt => receipt.data.start.slice(0, 7)),
    now.toISOString().slice(0, 7)].sort().at(-1);
  const found = new Set();
  const saveReport = () => chrome.storage.local.set({ eventListDiagnostics: report });
  report.interrupted = [state.pending, ...(state.deferred || [])].filter(Boolean)
    .map(action => ({ kind: action.kind, title: action.data.title, start: action.data.start, savedUrl: action.savedUrl, phase: action.phase }));
  try {
    await scanEventLists(config, {
      title: '', targetMonth,
      record: async view => {
        for (const url of view.urls) found.add(url);
        report.listings.push(view);
        await saveReport();
      },
    });
  } catch (error) {
    report.error = error.message;
  }
  report.receipts = upcoming.map(receipt => ({ title: receipt.data.title, start: receipt.data.start,
    url: receipt.url, seenInListings: found.has(receipt.url) }));
  report.completedAt = new Date().toISOString();
  await saveReport();
  return report;
}

function opensEditLink(steps = []) {
  const [step] = steps;
  return steps.length === 1 && step.action === 'click' && step.selector === 'a[href^="/events/edit/"]';
}

async function openEditForm(tabId, details, command) {
  const { url } = await send(tabId, { ...details, command });
  const editUrl = URL.parse(url);
  if (editUrl?.origin !== 'https://www.facebook.com' || !editUrl.pathname.startsWith('/events/edit/')) {
    throw new Error('Facebook did not provide a valid event edit link for verification.');
  }
  // A full navigation can destroy the content script before it replies.
  await navigate(tabId, editUrl.href);
}

async function verifySaved(tabId, details) {
  if (!opensEditLink(details.ui[details.action.kind].read)) {
    return send(tabId, { ...details, command: 'verify' });
  }
  await openEditForm(tabId, details, 'verification-link');
  return send(tabId, { ...details, command: 'verify-readback' });
}

async function verifyOrRepairEndTime(tabId, url, details, config, state, canRepair) {
  try {
    try { await verifySaved(tabId, details); } catch (error) {
      if (!lostMessage(error)) throw error;
      await navigate(tabId, url);
      await verifySaved(tabId, details);
    }
  } catch (error) {
    if (!canRepair || state.pending.endTimeRepairAttempted || details.action.kind === 'cancel' || config.ui.verified !== true
        || error.message !== 'Saved Facebook endTime differs from the calendar.') throw error;
    validateRecipes(config.ui, ['update']);
    state.pending.savedUrl = url;
    state.pending.endTimeRepairAttempted = true;
    await save(state);
    // The update recipe checks the group and calendar reference before opening the edit form.
    const repair = { kind: 'update', data: details.action.data, url };
    await browserAction(repair, { ...config, closeOnSuccess: true }, state, false, false);
  }
}

async function browserAction(action, config, state, prepareOnly = false, canRepair = true) {
  const target = action.kind === 'create' ? `${config.groupUrl}events/` : action.url;
  if (action.kind !== 'create' && !isEventUrl(target)) throw new Error('The saved Facebook event URL is invalid.');
  if (!prepareOnly) {
    state.pending.phase = 'preparing';
    await save(state);
  }
  // Facebook's date widgets do not reliably commit in an inactive tab.
  const [previousTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = await chrome.tabs.create({ url: target, active: true });
  await chrome.storage.local.set({ lastTabId: tab.id });
  if (!prepareOnly) {
    state.pending.tabId = tab.id;
    await save(state);
  }
  const common = { action, ui: config.ui, groupUrl: config.groupUrl, fields: FORM_FIELDS };
  if (action.adopt) {
    // An explicit URL plus title and both timestamps identify an existing event before linking it.
    await verifySaved(tab.id, { ...common, fields: ['title', 'startDate', 'startTime', 'endDate', 'endTime'] });
    await navigate(tab.id, target);
  }
  const prepare = async () => {
    if (action.kind === 'update' && opensEditLink(config.ui.update.open)) {
      await openEditForm(tab.id, common, 'update-link');
      await send(tab.id, { ...common, command: 'prepare-edit' });
    } else {
      await send(tab.id, { ...common, command: 'prepare' });
    }
  };
  try { await prepare(); } catch (error) {
    if (!lostMessage(error)) throw error;
    await navigate(tab.id, target);
    await prepare();
  }
  if (prepareOnly) return { tabId: tab.id };
  state.pending.phase = 'submitting';
  await save(state);
  const commit = config.ui[action.kind].commit;
  for (const [index, step] of commit.entries()) {
    try { await send(tab.id, { ...common, command: 'submit', selector: step.selector }); } catch (error) {
      if (!lostMessage(error) || index !== commit.length - 1) throw error;
      // The click may have reached Facebook. Wait for the saved event instead of clicking twice.
    }
    await delay(700);
  }
  let saved;
  for (let count = 0; count < 30; count++) {
    const current = await chrome.tabs.get(tab.id);
    saved = eventPageUrl(current.url);
    if (saved) break;
    await delay(1000);
  }
  if (!saved) throw new Error('Facebook did not open the saved event. Review the pending submission.');
  if (action.kind !== 'create' && saved !== action.url) throw new Error('Facebook opened a different event after submission.');
  state.pending.savedUrl = saved;
  state.pending.phase = 'verifying';
  await save(state);
  await delay(2000);
  await navigate(tab.id, saved);
  await verifyOrRepairEndTime(tab.id, saved, common, config, state, canRepair);
  if (config.auto || config.closeOnSuccess) {
    const wasActive = (await chrome.tabs.get(tab.id)).active;
    await chrome.tabs.remove(tab.id);
    if (wasActive && previousTab) {
      try { await chrome.tabs.update(previousTab.id, { active: true }); } catch { /* The previous tab may have closed. */ }
    }
  }
  return { url: saved };
}

async function recoverPending(state, config, url) {
  const action = state.pending;
  if (!action || !isEventUrl(url)) throw new Error('Enter the saved event URL for the pending submission.');
  validateRecipes(config.ui, [action.kind]);
  const knownUrl = action.savedUrl || (action.kind !== 'create' && action.url);
  if (knownUrl && url !== knownUrl) throw new Error('The recovery URL must match the pending event.');
  if (Object.entries(state.events).some(([id, receipt]) => id !== action.data.id && receipt.url === url)) {
    throw new Error('This Facebook event is already linked to a different occurrence.');
  }
  const tab = await chrome.tabs.create({ url, active: false });
  await chrome.storage.local.set({ lastTabId: tab.id });
  state.pending = null;
  await execute([action], state, async () => {
    await verifyOrRepairEndTime(tab.id, url, { action, ui: config.ui, groupUrl: config.groupUrl, fields: FORM_FIELDS }, config, state, true);
    return { url };
  }, save, 1);
  config.pilotVerified = true;
  await chrome.storage.local.set({ config, lastRun: new Date().toISOString(), lastError: '' });
  return { recovered: true };
}

async function syncAction(action, config, state) {
  if (action.kind === 'create') {
    state.pending.phase = 'preparing';
    await save(state);
    const { url } = await findExistingEvent(action, config, state);
    if (url) {
      state.pending.savedUrl = url;
      state.pending.phase = 'verifying';
      await save(state);
      const tab = await chrome.tabs.create({ url, active: false });
      await chrome.storage.local.set({ lastTabId: tab.id });
      await verifyOrRepairEndTime(tab.id, url, { action, ui: config.ui, groupUrl: config.groupUrl, fields: FORM_FIELDS }, config, state, true);
      await chrome.tabs.remove(tab.id);
      return { url };
    }
  }
  return browserAction(action, config, state);
}

function removeDeferred(state, action) {
  state.deferred = (state.deferred || []).filter(item => item.data.id !== action.data.id);
}

async function deferPending(state) {
  const action = state.pending;
  removeDeferred(state, action);
  state.deferred.push(action);
  state.pending = null;
  await chrome.storage.local.set({ state, lastError: '' });
}

const neverSubmitted = action => action.phase === 'preparing' && !action.savedUrl;

async function stageInterrupted(state, retryUnsubmitted) {
  if (retryUnsubmitted && state.deferred?.some(neverSubmitted)) {
    state.deferred = state.deferred.filter(action => !neverSubmitted(action));
    await save(state);
  }
  if (!state.pending) return;
  if (neverSubmitted(state.pending) && retryUnsubmitted) {
    state.pending = null;
    await chrome.storage.local.set({ state, lastError: '' });
  } else {
    await deferPending(state);
  }
}

async function retryMissingCreate(action, feed, config, state) {
  if (action.kind !== 'create' || action.savedUrl || action.reconcileCreateAttempted || config.ui.verified !== true) return false;
  const row = feed.events.find(event => event.id === action.data.id && event.status === 'active');
  const now = Date.now();
  if (!row || Date.parse(row.start) <= now || Date.parse(row.start) >= now + (config.daysAhead || 30) * 86400000) return false;

  validateRecipes(config.ui, ['create']);
  const retry = { kind: 'create', data: formData(row), reconcileCreateAttempted: true };
  if (retry.data.title !== action.data.title) {
    const lookup = await findExistingEvent(retry, config, state);
    if (lookup.url) {
      removeDeferred(state, action);
      state.pending = action;
      await recoverPending(state, config, lookup.url);
      return true;
    }
    if (!lookup.complete) return false;
  }
  removeDeferred(state, action);
  state.pending = null;
  // The original submit is uncertain. Allow at most one replacement attempt after the completed lookup.
  await execute([retry], state, item => browserAction(item, { ...config, closeOnSuccess: true }, state), save);
  await chrome.storage.local.set({ lastRun: new Date().toISOString(), lastError: '' });
  return true;
}

async function resumeInterrupted(state, config) {
  const previous = state.deferred || [];
  let recovered = 0;
  let feed;
  for (const action of [state.pending, ...previous].filter(Boolean)) {
    try {
      let url = await pendingEventUrl(action);
      let complete = false;
      if (!url && action.kind === 'create') ({ url, complete } = await findExistingEvent(action, config, state));
      if (url) {
        removeDeferred(state, action);
        state.pending = action;
        await recoverPending(state, config, url);
        recovered++;
        continue;
      }
      if (complete && action.kind === 'create' && !action.savedUrl && !action.reconcileCreateAttempted && config.ui.verified === true) {
        feed ??= await source();
        if (await retryMissingCreate(action, feed, config, state)) {
          recovered++;
          continue;
        }
      }
    } catch (error) {
      console.warn('Facebook event recovery did not complete', action.data.id, error.message);
    }
    if (state.pending?.data.id === action.data.id) await deferPending(state);
  }
  return { recovered, deferred: state.deferred?.length || 0 };
}

async function command(message) {
  if (message.command === 'status') {
    const data = await chrome.storage.local.get(['config', 'state', 'lastRun', 'lastTabId', 'lastError']);
    return { ...data, source: SOURCE };
  }
  if (message.command === 'setup') {
    const config = message.config;
    if (!isGroupUrl(config.groupUrl)) throw new Error('Use https://www.facebook.com/groups/GROUP/ including the final slash.');
    if (!Number.isInteger(config.daysAhead) || config.daysAhead < 1 || config.daysAhead > 90) throw new Error('Choose 1 to 90 days.');
    const old = await chrome.storage.local.get('state');
    if (old.state) validateState(old.state, config.groupUrl);
    if (config.auto) {
      validateRecipes(config.ui);
      if (config.ui.verified !== true || !config.pilotVerified) throw new Error('Complete a successful single-event sync before enabling automatic sync.');
    }
    const { config: previous = {} } = await chrome.storage.local.get('config');
    // A recipe edit invalidates the pilot. The service worker alone grants that receipt.
    config.pilotVerified = previous.pilotVerified === true && JSON.stringify(previous.ui) === JSON.stringify(config.ui);
    if (config.auto && !config.pilotVerified) throw new Error('Run a new single-event pilot after changing the Facebook form setup.');
    await chrome.storage.local.set({ config });
    if (config.auto) await chrome.alarms.create('sync-events', { delayInMinutes: 1, periodInMinutes: 60 });
    else await chrome.alarms.clear('sync-events');
    return { saved: true };
  }
  if (message.command === 'inspect') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url?.startsWith('https://www.facebook.com/')) throw new Error('Select the Facebook event form tab, then use Inspect from the extension toolbar.');
    if (/^\/(?:events(?:\/(?:calendar|going))?|groups\/[^/]+\/events)\/?$/.test(new URL(tab.url).pathname)) {
      const { config } = await settings();
      const { capture } = await send(tab.id, { command: 'calendar-links', ui: config.ui, title: '' });
      await saveCalendarCapture(capture, 'Captured from the toolbar');
      return { calendar: true };
    }
    const controls = await send(tab.id, { command: 'inspect' });
    await chrome.storage.local.set({ controls });
    return controls;
  }
  const { config, state } = await settings();
  validateState(state, config.groupUrl);
  if (message.command === 'diagnose-event-lists') return diagnoseEventLists(config, state);
  if (message.command === 'clear-pending') {
    if (!message.confirmedNotSubmitted) throw new Error('First check Facebook and confirm the pending event was never submitted.');
    if (state.pending) state.pending = null;
    else if (state.deferred?.length) removeDeferred(state, state.deferred[0]);
    await chrome.storage.local.set({ state, lastError: '' });
    return { cleared: true };
  }
  if (message.command === 'recover') {
    if (!state.pending && state.deferred?.length) {
      state.pending = state.deferred[0];
      removeDeferred(state, state.pending);
    }
    return recoverPending(state, config, message.url);
  }
  if (message.command === 'resume' || (message.command === 'apply' && message.automatic)) {
    await stageInterrupted(state, message.automatic || message.retryUnsubmitted);
    if (message.command === 'resume') return { deferred: state.deferred?.length || 0 };
  }
  if (message.command === 'reconcile') return resumeInterrupted(state, config);
  const feed = await source();
  const actions = plan(feed, state, config.groupUrl, new Date(), config.daysAhead || 30);
  if (message.command === 'preview') return { actions, generatedAt: feed.generatedAt };
  if (message.command === 'prepare') {
    const action = actions.find(value => !message.eventId || value.data.id === message.eventId);
    if (!action) return { message: 'No matching change is needed.' };
    validateRecipes(config.ui, [action.kind]);
    return browserAction(action, config, state, true);
  }
  if (message.command === 'apply' || message.command === 'adopt') {
    if (config.ui.verified !== true) throw new Error('Prepare an event and verify the Facebook form setup before publishing.');
    let selected = actions.filter(action => !message.eventId || action.data.id === message.eventId);
    if (message.command === 'adopt') {
      if (!isEventUrl(message.url) || !message.eventId) throw new Error('Linking an existing event needs its Google occurrence ID and Facebook event URL.');
      const row = feed.events.find(row => row.id === message.eventId && row.status === 'active');
      if (!row || new Date(row.start) <= new Date()) throw new Error('The selected club occurrence is no longer upcoming.');
      if (state.events[row.id]) throw new Error('This Google occurrence already has a Facebook receipt.');
      if (state.deferred?.some(action => action.data.id === row.id)) throw new Error('This event has an interrupted sync. Use recovery in Setup.');
      if (Object.values(state.events).some(receipt => receipt.url === message.url)) throw new Error('This Facebook event is already linked to a different occurrence.');
      selected = [{ kind: 'update', data: formData(row), url: message.url, adopt: true }];
    }
    const limit = message.automatic ? 3 : 1;
    validateRecipes(config.ui, selected.slice(0, limit).map(action => action.kind));
    let applied = 0;
    let deferred = 0;
    for (const action of selected.slice(0, limit)) {
      try {
        await execute([action], state, item => syncAction(item, { ...config, closeOnSuccess: !!message.batch }, state), save);
        applied++;
      } catch (error) {
        if (!(message.batch || message.automatic) || !state.pending) throw error;
        console.warn('Facebook sync deferred an event', action.data.id, error.message);
        await deferPending(state);
        deferred++;
      }
    }
    if (applied) {
      config.pilotVerified = true;
      await chrome.storage.local.set({ config });
    }
    await chrome.storage.local.set({ lastRun: new Date().toISOString(), lastError: '' });
    if (message.automatic) {
      const reconciled = await resumeInterrupted(state, config);
      return { applied: applied + reconciled.recovered, deferred: reconciled.deferred };
    }
    return { applied, deferred };
  }
  throw new Error('Unknown extension command.');
}

async function run(message) {
  return navigator.locks.request('lccc-facebook-sync', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('A sync is already running.');
    return command(message);
  });
}

async function recordError(error) {
  // Browser exception text can contain page URLs. Store only messages raised by our code.
  const safe = /^(The club|The saved|The selected|This |A |An |Facebook |Open |Select |Saved |Set |Use |Choose |Complete |Run |Review |Enter |First |Linking |Updates |Cancellation |Submission|create needs|update needs)/.test(error.message);
  const message = safe ? error.message : 'Sync stopped. Open the Facebook tab and review the pending submission.';
  await chrome.storage.local.set({ lastError: message });
  await chrome.action.setBadgeText({ text: '!' });
  await chrome.action.setBadgeBackgroundColor({ color: '#9c3e2c' });
  return message;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!trustedExtensionSender(sender, chrome.runtime.id)) return;
  run(message).then(async value => {
    if (['apply', 'adopt', 'recover', 'clear-pending', 'resume', 'reconcile'].includes(message.command)) await chrome.action.setBadgeText({ text: '' });
    respond({ ok: true, value });
  }, async error => respond({ ok: false, error: await recordError(error) }));
  return true;
});

chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name !== 'sync-events') return;
  const { config } = await chrome.storage.local.get('config');
  if (!config?.auto || !config.pilotVerified || !config.ui?.verified) return;
  try { await run({ command: 'apply', automatic: true }); }
  catch (error) { await recordError(error); }
});

chrome.runtime.onStartup.addListener(async () => {
  const { config } = await chrome.storage.local.get('config');
  if (config?.auto && config.pilotVerified && config.ui?.verified) await chrome.alarms.create('sync-events', { delayInMinutes: 1, periodInMinutes: 60 });
});
