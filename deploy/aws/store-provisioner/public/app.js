const $ = (s) => document.querySelector(s);

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function refresh() {
  const res = await fetch('/api/stores');
  if (!res.ok) return;
  const rows = await res.json();
  const tb = $('#stores tbody'); tb.innerHTML = '';
  for (const r of rows) {
    const tr = document.createElement('tr');
    const url = escapeHtml(r.url);
    tr.innerHTML = `<td>${escapeHtml(r.name)}</td><td>${escapeHtml(r.slug)}</td><td>${escapeHtml(r.status)}</td>
      <td>${r.url ? `<a href="${url}" target="_blank" rel="noopener">open</a>` : '—'}</td>
      <td><button data-slug="${escapeHtml(r.slug)}" class="del">Delete</button></td>`;
    tb.appendChild(tr);
  }
}

function streamTask(taskId, { onDone } = {}) {
  const es = new EventSource(`/api/tasks/${taskId}/events`);
  let finished = false;
  const finish = (ok) => { if (finished) return; finished = true; es.close(); onDone?.(ok); };
  es.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.error) { addStep(`❌ ${e.error}`); finish(false); return; }
    if (e.pct != null) { $('#bar-fill').style.width = `${e.pct}%`; }
    if (e.step) addStep(`${e.pct != null ? e.pct + '% · ' : ''}${e.step}: ${e.message || ''}`);
    if (e.pct === 100) { finish(true); }
  };
  es.onerror = () => { if (!finished) { addStep('❌ connection lost'); finish(false); } };
}
function addStep(text) { const li = document.createElement('li'); li.textContent = text; $('#steps').appendChild(li); }

$('#create-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('#progress').hidden = false; $('#steps').innerHTML = ''; $('#bar-fill').style.width = '0%'; $('#store-link').hidden = true;
  const name = $('#store-name').value;
  const res = await fetch('/api/stores', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
  if (!res.ok) { addStep(`❌ create failed (${res.status})`); return; }
  const { taskId, slug } = await res.json();
  streamTask(taskId, { onDone: async (ok) => {
    if (ok) {
      const link = $('#store-link');
      link.href = `https://${slug}.emdash.myscalablesite.com`;
      link.textContent = link.href; link.hidden = false;
    }
    await refresh();
  }});
});

$('#stores').addEventListener('click', async (ev) => {
  if (!ev.target.classList.contains('del')) return;
  const slug = ev.target.dataset.slug;
  if (!confirm(`Delete store ${slug}? This drops its DB and namespace.`)) return;
  $('#progress').hidden = false; $('#steps').innerHTML = ''; $('#bar-fill').style.width = '0%'; $('#store-link').hidden = true;
  const res = await fetch(`/api/stores/${slug}`, { method: 'DELETE' });
  if (!res.ok) { addStep(`❌ delete failed (${res.status})`); return; }
  const { taskId } = await res.json();
  streamTask(taskId, { onDone: () => refresh() });
});

refresh();