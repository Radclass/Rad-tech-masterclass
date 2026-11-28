// Persist pending changes locally and write cloud snapshots with optimistic concurrency.
window.launchProgress = function createProgress(client, userId, onStatus) {
  const key = 'radtech-user-' + userId;
  const pendingKey = key + '-pending';
  let pending = null;
  let revision = null;
  let loaded = false;
  let active = true;
  let timer;
  let inFlight;
  let blocked = false;

  try { pending = JSON.parse(localStorage.getItem(pendingKey) || 'null'); } catch {}

  async function read() {
    const { data, error } = await client.from('launch_progress')
      .select('progress,revision').eq('user_id', userId).maybeSingle();
    if (error) throw error;
    revision = data?.revision ?? null;
    loaded = true;
    if (pending && pending.revision !== revision) {
      blocked = true;
      onStatus('Progress changed on another device. This device retains its copy.');
    }
    return pending?.progress ?? data?.progress;
  }

  function save(progress) {
    pending = { progress: structuredClone(progress), revision };
    try {
      localStorage.setItem(key, JSON.stringify(progress));
      localStorage.setItem(pendingKey, JSON.stringify(pending));
    } catch {
      onStatus('Browser storage is unavailable. Keep this page open until progress syncs.');
    }
    clearTimeout(timer);
    timer = setTimeout(flush, 450);
  }

  async function write() {
    if (!active || !loaded || !pending || blocked) return;
    const snapshot = pending;
    onStatus('Syncing progress…');
    try {
      const table = client.from('launch_progress');
      const query = revision === null
        ? table.insert({ user_id: userId, progress: snapshot.progress })
        : table.update({ progress: snapshot.progress, revision: revision + 1 })
            .eq('user_id', userId).eq('revision', revision);
      const { data, error } = await query.select('revision').maybeSingle();
      if (error && error.code !== '23505') throw error;
      if (!data) {
        blocked = true;
        onStatus('Progress changed on another device. This device retains its copy.');
        return;
      }
      revision = data.revision;
      if (pending === snapshot) {
        pending = null;
        try { localStorage.removeItem(pendingKey); } catch {}
        onStatus('Progress synced.');
      } else {
        pending.revision = revision;
        try { localStorage.setItem(pendingKey, JSON.stringify(pending)); } catch {}
        clearTimeout(timer);
        timer = setTimeout(flush, 0);
      }
    } catch {
      onStatus('Cloud sync failed. Use Retry sync when you reconnect.');
    }
  }

  async function flush() {
    if (inFlight) return inFlight;
    inFlight = write();
    try { await inFlight; } finally { inFlight = null; }
  }

  function close() {
    active = false;
    clearTimeout(timer);
  }

  return { read, save, flush, close, isLoaded: () => loaded, hasPending: () => Boolean(pending) };
};
