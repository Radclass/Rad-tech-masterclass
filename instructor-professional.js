export function installProfessionalDashboard({ client, isAuthorized, button, report }) {
  const controls = document.createElement('div');
  const next = document.createElement('button');
  const previous = document.createElement('button');
  const output = document.createElement('div');
  button.textContent = 'Load student and membership dashboard';
  previous.textContent = 'Previous students';
  next.textContent = 'More students';
  controls.append(previous, next, output);
  controls.hidden = true;
  report.after(controls);
  let generation = 0;

  async function load(offset) {
    if (!isAuthorized()) return;
    const request = ++generation;
    controls.hidden = false;
    output.textContent = 'Loading student activity…';
    previous.disabled = next.disabled = true;
    const {data, error} = await client().rpc('v5_instructor_students', {p_offset: offset});
    if (request !== generation || !isAuthorized()) return;
    if (error) {
      output.textContent = error.message;
      return;
    }
    previous.disabled = offset === 0;
    next.disabled = data.length < 50;
    previous.onclick = () => load(Math.max(0, offset - 50));
    next.onclick = () => load(offset + 50);
    output.replaceChildren();
    function add(parent, tag, content) {
      const element = document.createElement(tag);
      element.textContent = content;
      parent.append(element);
      return element;
    }
    const active = data.filter(row => row.active_until && Date.parse(row.active_until) > Date.now());
    add(output, 'p', 'Students on this page: ' + data.length + ' · Memberships with future expiration: ' + active.length);
    if (!data.length) add(output, 'p', 'No students on this page.');
    for (const row of data) {
      const student = add(output, 'article', '');
      add(student, 'h3', row.display_name);
      if (row.bio) add(student, 'p', row.bio);
      add(student, 'p', 'Last sign-in: ' + (row.last_sign_in_at ? new Date(row.last_sign_in_at).toLocaleString() : 'No sign-in recorded'));
      const score = row.attempts ? Math.min(100, Math.round(100 * row.correct / row.attempts)) + '%' : 'No synced practice yet';
      add(student, 'p', 'Practice: ' + score + ' · ' + row.attempts + ' answers · Latest snapshot: ' +
        (row.latest_snapshot == null ? '—' : row.latest_snapshot + '%'));
      add(student, 'p', 'Membership: ' + row.membership + ' · Competencies submitted: ' + row.competencies_submitted);
    }
  }

  button.onclick = () => load(0);
  return () => {
    ++generation;
    output.replaceChildren();
    controls.hidden = true;
  };
}
