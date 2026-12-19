import { facebookUI } from './facebook-ui.js';
import { isEventUrl } from './core.js';
const $ = id => document.getElementById(id);
let current = {};
async function request(command, extra = {}) {
  const result = await chrome.runtime.sendMessage({ command, ...extra });
  if (!result?.ok) throw new Error(result?.error || 'The extension stopped responding.');
  return result.value;
}
async function task(fn, status = $('status')) {
  try { await fn(); } catch (error) { status.textContent = error.message; }
}
async function refresh() {
  const { config = {}, state, lastError } = await request('status');
  current = config;
  $('group').value = config.groupUrl || '';
  $('horizon').value = config.daysAhead || 30;
  $('auto').checked = !!config.auto;
  $('auto').disabled = !config.pilotVerified;
  $('recipes').value = JSON.stringify(config.ui || facebookUI, null, 2);
  const pending = state?.pending || state?.deferred?.[0];
  $('pending').textContent = pending ? `${pending.kind}: ${pending.data.title} (${pending.data.start})` : 'No pending submission.';
  $('status').textContent = lastError || '';
  const { controls = [] } = await chrome.storage.local.get('controls');
  $('controls').value = JSON.stringify(controls, null, 2);
}
$('settings').onsubmit = event => {
  event.preventDefault();
  task(async () => {
    await request('setup', { config: { ...current, groupUrl: $('group').value.trim(), daysAhead: Number($('horizon').value),
      auto: $('auto').checked, ui: JSON.parse($('recipes').value) } });
    await refresh();
    $('status').textContent = 'Settings saved. Use the toolbar to preview and prepare one event.';
  });
};
$('adopt').onclick = () => task(async () => {
  $('status').textContent = 'Checking and linking the existing Facebook event…';
  await request('adopt', { eventId: $('event-id').value.trim(), url: $('event-url').value.trim() });
  await refresh();
  $('status').textContent = 'Linked the existing event and verified the updated details.';
});
$('recover').onclick = () => task(async () => {
  const input = $('recovery-url').value.trim();
  const eventUrl = URL.parse(input);
  const url = eventUrl && `${eventUrl.origin}${eventUrl.pathname.replace(/\/$/, '')}/`;
  if (!isEventUrl(url)) throw new Error('Paste the URL from the saved Facebook event page.');
  $('recovery-status').textContent = 'Checking the saved event and correcting its end time if needed…';
  $('recover').disabled = true;
  $('clear').disabled = true;
  try {
    await request('recover', { url });
    await refresh();
    $('recovery-status').textContent = 'Verified Facebook’s saved event and recovered its receipt.';
  } finally {
    $('recover').disabled = false;
    $('clear').disabled = false;
  }
}, $('recovery-status'));
$('clear').onclick = () => task(async () => {
  await request('clear-pending', { confirmedNotSubmitted: $('not-submitted').checked });
  await refresh();
  $('not-submitted').checked = false;
  $('recovery-status').textContent = 'Discarded the unsubmitted attempt. It can now be prepared again.';
}, $('recovery-status'));
function downloadJson(data, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `larimer-chess-facebook-${name}-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('diagnose-event-lists').onclick = () => task(async () => {
  $('diagnose-event-lists').disabled = true;
  $('diagnostic-status').textContent = 'Reading the Facebook event lists…';
  try {
    const report = await request('diagnose-event-lists');
    downloadJson(report, 'diagnostics');
    const seen = report.receipts.filter(receipt => receipt.seenInListings).length;
    const summary = `Saved ${report.listings.length} event-list views. Saw ${seen} of ${report.receipts.length} upcoming receipts.`;
    $('diagnostic-status').textContent = report.error ? `${summary} The scan stopped: ${report.error}` : summary;
  } finally {
    $('diagnose-event-lists').disabled = false;
  }
}, $('diagnostic-status'));
$('backup').onclick = () => task(async () => {
  const { state } = await chrome.storage.local.get('state');
  if (!state) throw new Error('No sync receipts have been saved yet.');
  downloadJson(state, 'receipts');
});
await task(refresh);
