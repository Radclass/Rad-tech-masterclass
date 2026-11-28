const v5Totals = ['attempts', 'correct', 'games', 'xp'];
const v5Union = ['lessons', 'days'];
const v5Pending = new Map();
let v5Sync = Promise.resolve();
let v5Previous;
let v5Status = '';
let v5LegacyBaseline = blank();
let v5Timer;

function v5SetStatus(message) {
  v5Status = message;
  const status = document.getElementById('v5-sync');
  if (status) status.textContent = message;
  syncStatus(message);
}

function v5Merge(remote, changes) {
  const next = { ...blank(), ...structuredClone(remote) };
  for (const key of v5Totals) next[key] += changes.totals[key] || 0;
  for (const key of v5Union) next[key] = [...new Set([...next[key], ...changes[key]])];
  const missed = new Set(next.missed || []);
  for (const item of changes.missedRemove || []) missed.delete(item);
  for (const item of changes.missedAdd || []) missed.add(item);
  next.missed = [...missed];
  next.exams = [...next.exams, ...changes.exams].slice(-300);
  for (const [name, increment] of Object.entries(changes.topic)) {
    const current = next.topic[name] ||= { n: 0, c: 0 };
    current.n += increment.n;
    current.c += increment.c;
  }
  if (changes.examdate !== undefined) next.examdate = changes.examdate;
  return next;
}

function v5Delta(previous, current) {
  const changes = { totals: {}, topic: {}, exams: current.exams.slice(previous.exams.length) };
  for (const key of v5Totals) changes.totals[key] = (current[key] || 0) - (previous[key] || 0);
  for (const key of v5Union) changes[key] = (current[key] || []).filter(value => !(previous[key] || []).includes(value));
  for (const [name, count] of Object.entries(current.topic || {})) {
    const old = previous.topic?.[name] || { n: 0, c: 0 };
    changes.topic[name] = { n: count.n - old.n, c: count.c - old.c };
  }
  changes.missedAdd = (current.missed || []).filter(item => !(previous.missed || []).includes(item));
  changes.missedRemove = (previous.missed || []).filter(item => !(current.missed || []).includes(item));
  if (current.examdate !== previous.examdate) changes.examdate = current.examdate;
  return changes;
}

function v5Check(result) {
  if (result.error) throw result.error;
  return result.data;
}

function v5Queue(id) {
  if (!v5Pending.has(id)) {
    let pending = [];
    try { pending = JSON.parse(localStorage.getItem('radtech-v5-pending-' + id) || '[]'); } catch {}
    v5Pending.set(id, pending);
  }
  return v5Pending.get(id);
}

function v5Persist(id, pending) {
  try { localStorage.setItem('radtech-v5-pending-' + id, JSON.stringify(pending)); } catch {}
}

function v5Flush(id) {
  v5Sync = v5Sync.then(async () => {
    if (user?.id !== id) return;
    const pending = v5Queue(id);
    for (let retry = 0; retry < 8; retry++) {
      const row = v5Check(await db.from('launch_progress').select('progress,revision').eq('user_id', id).maybeSingle());
      if (user?.id !== id) return;
      const legacy = v5LegacyBaseline;
      const batch = pending.slice();
      const receipts = row?.progress?._v5Receipts || [];
      let merged = row?.progress || legacy;
      for (const item of batch) {
        if (!receipts.includes(item.id)) merged = v5Merge(merged, item.delta);
      }
      if (batch.length || !row) {
        merged = { ...merged, _v5Receipts: [...new Set([...receipts, ...batch.map(item => item.id)])].slice(-500) };
        const write = row
          ? await db.from('launch_progress').update({progress: merged, revision: row.revision + 1})
              .eq('user_id', id).eq('revision', row.revision).select('revision')
          : await db.from('launch_progress').insert({user_id: id, progress: merged, revision: 0}).select('revision');
        if (write.error?.code === '23505') continue;
        if (!v5Check(write).length) continue;
      }
      pending.splice(0, batch.length);
      v5Persist(id, pending);
      if (user?.id !== id) return;
      state = pending.reduce((progress, item) => v5Merge(progress, item.delta), {...blank(), ...merged});
      v5Previous = structuredClone(state);
      v5SetStatus(pending.length ? 'Saving study progress…' : 'Study progress synced.');
      if (pending.length) {
        clearTimeout(v5Timer);
        v5Timer = setTimeout(() => v5Flush(id), 300);
      }
      return;
    }
    throw new Error('Sync conflict. Retry shortly.');
  }).catch(() => {
    if (user?.id === id) v5SetStatus('Cloud sync is pending. Reconnect or select Retry sync.');
  });
  return v5Sync;
}

const v5LegacySave = save;
save = function () {
  if (!user) return v5LegacySave();
  const id = user.id;
  const pending = v5Queue(id);
  pending.push({ id: crypto.randomUUID(), delta: v5Delta(v5Previous || blank(), state) });
  v5Persist(id, pending);
  v5Previous = structuredClone(state);
  v5SetStatus('Saving study progress…');
  clearTimeout(v5Timer);
  v5Timer = setTimeout(() => v5Flush(id), 350);
};

async function enter(account) {
  user = account;
  state = blank();
  let legacy = {};
  try { legacy = JSON.parse(localStorage.getItem('radtech-user-' + account.id) || '{}'); } catch {}
  v5LegacyBaseline = { ...blank(), ...legacy };
  state = v5Queue(account.id).reduce((progress, item) => v5Merge(progress, item.delta), v5LegacyBaseline);
  await db.from('profiles').upsert({id: account.id, full_name: account.user_metadata?.full_name || null}, {ignoreDuplicates: true});
  v5Previous = structuredClone(state);
  await v5Flush(account.id);
}

window.addEventListener('online', () => { if (user) v5Flush(user.id); });
window.addEventListener('focus', () => { if (user) v5Flush(user.id); });

function v5Button(label, action) {
  const button = el('button', label);
  button.type = 'button';
  button.onclick = action;
  return button;
}

function v5Section(title) {
  stop();
  session = null;
  const section = el('section');
  section.append(el('h2', title));
  app.replaceChildren(section);
  return section;
}

function v5Field(form, title, name, type, value = '') {
  const label = el('label', title);
  const input = el(type === 'textarea' ? 'textarea' : 'input');
  if (type !== 'textarea') input.type = type;
  input.name = name;
  if (type === 'checkbox') input.checked = value;
  else input.value = value;
  label.append(input);
  form.append(label);
  return input;
}

const v5LegacyAccount = cloudPage;
cloudPage = function () {
  v5LegacyAccount();
  if (!user || recovery) return;
  const status = el('p', v5Status);
  status.id = 'v5-sync';
  status.setAttribute('role', 'status');
  app.firstElementChild.append(
    status, v5Button('Retry sync', () => v5Flush(user.id)), v5Button('Edit profile', v5Profile),
    v5Button('Achievements', v5Achievements)
  );
};

async function v5Profile() {
  if (!user) return cloudPage();
  const { id } = user;
  const section = v5Section('Student profile');
  const status = el('p', 'Loading profile…');
  status.setAttribute('role', 'status');
  section.append(status);
  const bucket = db.storage.from('v5-student-avatars');
  const avatarPath = id + '/avatar';
  try {
    const [settings, demographics, legacyProfile] = await Promise.all([
      db.from('v5_student_settings').select('*').eq('user_id', id).maybeSingle().then(v5Check),
      db.from('v5_demographics').select('*').eq('user_id', id).maybeSingle().then(v5Check),
      db.from('profiles').select('full_name').eq('id', id).maybeSingle().then(v5Check)
    ]);
    if (user?.id !== id || !section.isConnected) return;
    status.textContent = '';
    const avatar = el('img');
    avatar.alt = 'Your private profile picture';
    avatar.width = 120;
    avatar.hidden = true;
    section.append(avatar);
    async function loadAvatar() {
      const {data} = await bucket.createSignedUrl(avatarPath, 60);
      avatar.hidden = !data;
      if (data) avatar.src = data.signedUrl;
      else avatar.removeAttribute('src');
    }
    void loadAvatar();
    const form = el('form');
    section.append(form);
    const name = v5Field(form, 'Display name', 'display_name', 'text', settings?.display_name ?? legacyProfile?.full_name ?? '');
    name.maxLength = 100;
    const bio = v5Field(form, 'Bio (visible to your instructor)', 'bio', 'textarea', settings?.bio || '');
    bio.maxLength = 1000;
    const exam = v5Field(form, 'Registry exam date (optional)', 'exam_date', 'date', settings?.exam_date || state.examdate || '');
    const optIn = v5Field(form, 'Email me study reminders when available', 'engagement_opt_in', 'checkbox', settings?.engagement_opt_in || false);
    form.append(el('h3', 'Optional demographics'), el('p', 'Your demographic responses are private. Leave them blank or clear them at any time.'));
    const region = v5Field(form, 'State or region', 'region', 'text', demographics?.region || '');
    region.maxLength = 80;
    const stageLabel = el('label', 'Training stage');
    const stage = el('select');
    for (const value of ['', 'Prospective student', 'Student', 'Graduate', 'Working technologist']) {
      stage.add(new Option(value || 'Prefer not to answer', value));
    }
    stage.value = demographics?.training_stage || '';
    stageLabel.append(stage);
    form.append(stageLabel);
    const submit = el('button', 'Save profile');
    form.append(submit);
    form.onsubmit = async event => {
      event.preventDefault();
      if (user?.id !== id) return;
      submit.disabled = true;
      try {
        v5Check(await db.from('v5_student_settings').upsert({
          user_id: id, display_name: name.value.trim(), bio: bio.value.trim(),
          exam_date: exam.value || null, engagement_opt_in: optIn.checked
        }));
        const fields = {user_id: id, region: region.value.trim(), training_stage: stage.value};
        v5Check(await (fields.region || fields.training_stage
          ? db.from('v5_demographics').upsert(fields)
          : db.from('v5_demographics').delete().eq('user_id', id)));
        if (user?.id === id && state.examdate !== exam.value) {
          state.examdate = exam.value;
          save();
        }
        status.textContent = 'Profile saved.';
      } catch (error) { status.textContent = 'Profile update incomplete. ' + error.message; }
      finally { submit.disabled = false; }
    };
    section.append(el('h3', 'Private profile picture'));
    const photoForm = el('form');
    const picker = v5Field(photoForm, 'JPEG, PNG or WebP up to 2 MB', 'avatar', 'file');
    picker.accept = 'image/png,image/jpeg,image/webp';
    picker.required = true;
    const upload = el('button', 'Save picture');
    const remove = v5Button('Remove picture', async () => {
      if (user?.id !== id) return;
      try {
        v5Check(await bucket.remove([avatarPath]));
        await loadAvatar();
        status.textContent = 'Picture removed.';
      } catch (error) { status.textContent = error.message; }
    });
    photoForm.append(upload, remove);
    section.append(photoForm);
    photoForm.onsubmit = async event => {
      event.preventDefault();
      if (user?.id !== id) return;
      const file = picker.files[0];
      if (!file || file.size > 2097152 || !picker.accept.split(',').includes(file.type)) {
        status.textContent = 'Select a JPEG, PNG or WebP image up to 2 MB.';
        return;
      }
      upload.disabled = remove.disabled = true;
      try {
        v5Check(await bucket.upload(avatarPath, file, { upsert: true, cacheControl: '0' }));
        await loadAvatar();
        photoForm.reset();
        status.textContent = 'Private picture saved.';
      } catch (error) { status.textContent = error.message; }
      finally { upload.disabled = remove.disabled = false; }
    };
  } catch (error) { status.textContent = error.message; }
}

async function v5Clinical() {
  if (!user) return cloudPage();
  const id = user.id;
  const section = v5Section('Clinical competency tracker');
  section.append(el('p', 'Record your training stage. Enter no patient details. Submissions are self-reported.'));
  const status = el('p', 'Loading competencies…');
  status.setAttribute('role', 'status');
  section.append(status);
  try {
    const rows = v5Check(await db.from('v5_competencies').select('skill,stage').eq('user_id', id));
    if (user?.id !== id || !section.isConnected) return;
    status.textContent = '';
    for (const skill of ['Chest','Abdomen','Upper extremity','Lower extremity','Spine','Patient transfer']) {
      const label = el('label', skill);
      const select = el('select');
      let previous = rows.find(row => row.skill === skill)?.stage || '';
      for (const value of ['', 'Observed', 'Practiced', 'Submitted for review']) {
        select.add(new Option(value || 'Unlogged', value));
      }
      select.value = previous;
      select.onchange = async () => {
        if (user?.id !== id) return;
        select.disabled = true;
        try {
          v5Check(await (select.value
            ? db.from('v5_competencies').upsert({user_id:id,skill,stage:select.value})
            : db.from('v5_competencies').delete().eq('user_id',id).eq('skill',skill)));
          previous = select.value;
          status.textContent = skill + ' saved.';
        } catch (error) {
          status.textContent = error.message;
          select.value = previous;
        } finally { select.disabled = false; }
      };
      label.append(select);
      section.append(label);
    }
  } catch (error) { status.textContent = error.message; }
}

function v5Memberships() {
  const section = v5Section('Memberships');
  const grid = el('div');
  grid.className = 'grid';
  const status = el('p', 'Stripe test mode. No real charges.');
  status.setAttribute('role', 'status');
  async function billing(action, selection) {
    if (!user) return cloudPage();
    const accountId = user.id;
    for (const button of app.querySelectorAll('button')) button.disabled = true;
    try {
      const result = action === 'course'
        ? await db.functions.invoke('launch-billing', {body:{tier:selection}})
        : await db.functions.invoke('v5-billing', {body:{action,selection}});
      if (user?.id !== accountId || !section.isConnected) return;
      if (result.error) {
        const details = await result.error.context?.json?.().catch(() => null);
        throw new Error(details?.error || 'Test billing unavailable.');
      }
      if (result.data.url) {
        const url = new URL(result.data.url);
        if (url.protocol !== 'https:' || !['checkout.stripe.com','billing.stripe.com'].includes(url.hostname)) {
          throw new Error('Invalid Stripe redirect.');
        }
        location.assign(url.href);
        return;
      }
      status.textContent = result.data.plan
        ? 'Test membership: ' + ({starter:'Starter',registry:'Registry Ready',vip:'VIP'}[result.data.plan])
        : 'No active test membership.';
    } catch (error) { status.textContent = error.message; }
    finally {
      for (const button of app.querySelectorAll('button')) button.disabled = false;
    }
  }
  for (const [id, name, monthly, annual, trial] of [
    ['starter', 'Starter', '2.99', '29.99', false],
    ['registry', 'Registry Ready', '9.99', '99.99', true],
    ['vip', 'VIP', '14.99', '149.99', true]
  ]) {
    const card = el('article');
    card.className = 'tile';
    if (name === 'Registry Ready') {
      card.classList.add('v5-recommended');
      card.append(el('strong', 'Recommended'));
    }
    card.append(el('h3', name), el('p', '$' + monthly + '/month or $' + annual + '/year'),
      el('p', trial ? '7-day free trial for new subscribers' : 'No trial'),
      v5Button('Monthly test checkout', () => billing('checkout', id + '_month')),
      v5Button('Annual test checkout', () => billing('checkout', id + '_year')));
    grid.append(card);
  }
  section.append(grid, status, v5Button('Refresh test membership', () => billing('refresh')),
    v5Button('Manage or cancel test membership', () => billing('portal')));
  const services = el('section');
  services.append(el('h2', 'Courses and mentorship'),
    v5Button('$65 crash course · test checkout', () => billing('course', 'crash-course')),
    v5Button('$175 mentorship package · test checkout', () => billing('course', 'mentorship')));
  section.after(services);
  const url = new URL(location.href);
  if (url.searchParams.get('billing') === 'test-complete' && user) {
    url.searchParams.delete('billing');
    history.replaceState(null, '', url.href);
    void billing('refresh');
  }
}

for (const [label, action] of [['Membership plans', v5Memberships], ['Competencies', v5Clinical]]) {
  document.querySelector('#nav').append(v5Button(label, action));
}

function v5Achievements() {
  const section = v5Section('Achievements');
  const allLessons = lessons.length && lessons.every((_, index) => state.lessons.includes(index));
  section.append(el('p', state.xp >= 50 ? 'Study Starter earned' : 'Study Starter · Earn 50 XP'),
    el('p', state.xp >= 200 ? 'Registry Explorer earned' : 'Registry Explorer · Earn 200 XP'),
    el('p', allLessons ? 'Positioning lessons completed' : 'Finish every positioning lesson to unlock your completion certificate.'));
  if (allLessons) section.append(v5Button('Print completion certificate', async () => {
    const accountId = user?.id;
    if (!accountId) return cloudPage();
    const result = await db.from('v5_student_settings').select('display_name').eq('user_id', accountId).maybeSingle();
    if (user?.id !== accountId || !section.isConnected) return;
    if (result.error) return section.append(el('p', result.error.message));
    const certificate = el('article');
    certificate.className = 'v5-certificate';
    certificate.append(el('h2', 'Rad Tech Masterclass'), el('h3', 'Positioning lessons completion certificate'),
      el('p', result.data?.display_name || user.user_metadata?.full_name || 'Student'),
      el('p', 'Completed the online positioning lessons.'),
      el('p', 'Based on self-reported study activity. No clinical credential or continuing education credit is awarded.'));
    section.append(certificate);
    window.print();
    certificate.remove();
  }));
}
