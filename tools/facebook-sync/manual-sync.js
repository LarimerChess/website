export async function syncNow(request, progress = () => {}) {
  let applied = 0;
  let reconnect = true;
  while (true) {
    const { actions } = await request('preview');
    progress({ applied, remaining: actions.length });
    if (!actions.length) {
      progress({ applied, remaining: 0, reconciling: true });
      const { recovered } = await request('reconcile');
      return { applied: applied + recovered };
    }
    let result;
    try { result = await request('apply', { batch: true }); } catch (error) {
      if (!reconnect || !/message (?:channel|port) closed|receiving end does not exist/i.test(error.message)) throw error;
      reconnect = false;
      await request('resume');
      continue;
    }
    if (!Number.isInteger(result.applied) || result.applied < 0 || result.applied > 3 || (!result.applied && !result.deferred)) {
      throw new Error('Sync made no progress. Check for changes and try again.');
    }
    applied += result.applied;
    reconnect = true;
  }
}
