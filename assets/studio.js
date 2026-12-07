'use strict';

const $ = id => document.getElementById(id);
const models = {
  'qwen2.5-coder:1.5b': {name:'Qwen 2.5 Coder', css:'qwen', initial:'Q'},
  'smollm2:1.7b': {name:'SmolLM2', css:'smol', initial:'S'},
  'granite3.3:2b': {name:'Granite 3.3', css:'granite', initial:'G'},
};
const families = {
  access_control:'Access control', arithmetic:'Arithmetic', reentrancy:'Reentrancy',
  unchecked_low_level_calls:'Unchecked low-level calls', denial_of_service:'Denial of service',
  other:'Other category', none:'No issue reported',
};
const statusLabels = {
  running:'Running', complete:'Completed', interrupted:'Interrupted', pending:'Pending',
  analyzing:'Analyzing', timeout:'Timed out', ok:'Valid response',
  invalid_response:'Invalid response', provider_error:'Connection or response error',
};
const dateFormat = new Intl.DateTimeFormat('en-GB', {dateStyle:'medium', timeStyle:'short', timeZone:'Africa/Casablanca'});
const seconds = ms => ms == null ? '—' : `${(ms / 1000).toLocaleString('en-GB', {maximumFractionDigits:2})} s`;
const pct = v => v == null ? '—' : `${(100*v).toLocaleString('en-GB', {maximumFractionDigits:1})} %`;
const familyName = name => families[name] ?? name;
const modelName = id => models[id]?.name ?? id;
const endpoint = '/api/personal-audits';
const retryableResults = new Set(['timeout', 'provider_error', 'invalid_response', 'interrupted']);
const routePattern = /^#(audit|benchmark|history)(?:\/([a-f0-9-]{36}))?$/;
let auditId, snapshot, lastRender = '', pollTimer, pollErrors = 0, selectedSourceRow, benchmarkTimer;
let auditReadVersion = 0, selectedFixModel, fixPreviewKey;
const pendingFixes = new Set();
let currentView = 'audit';
let submittingAudit = false;

function element(tag, content, css) {
  const el = document.createElement(tag);
  if (content != null) el.textContent = content;
  if (css) el.className = css;
  return el;
}

async function jsonApi(url, body) {
  const options = body ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)} : {cache:'no-store'};
  const response = await fetch(url, options);
  const payload = await response.json();
  if (!response.ok) {
    const {detail} = payload;
    const message = Array.isArray(detail) ? detail[0]?.msg : detail?.message ?? detail;
    const error = new Error(typeof message === 'string' ? message.replace(/^Value error, /, '') : `HTTP error ${response.status}`);
    error.status = response.status;
    error.detail = detail;
    throw error;
  }
  return payload;
}

function note(id, text, error = false) {
  const target = $(id);
  target.classList.toggle('error', error);
  target.textContent = text;
}

function navigate() {
  if (location.hash === '#content') return;
  const [, view = 'audit', requestedAudit] = routePattern.exec(location.hash) ?? [];
  const previousView = currentView;
  currentView = view;
  document.querySelectorAll('[data-view]').forEach(el => { el.hidden = el.dataset.view !== currentView; });
  document.querySelectorAll('[data-nav]').forEach(el => {
    if (el.dataset.nav === currentView) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  clearTimeout(benchmarkTimer);
  if (currentView === 'benchmark') void loadBenchmarks();
  if (currentView === 'history') void loadHistory();
  if (view === 'audit' && requestedAudit) {
    if (requestedAudit !== auditId || pollErrors > 4) showAudit(requestedAudit);
    else if (previousView !== 'audit') void refreshAudit(requestedAudit);
    $('audit-results').scrollIntoView({block:'start'});
  } else window.scrollTo({top:0});
}

function navigateTo(hash) {
  if (location.hash !== hash) window.history.pushState(null, '', hash);
  navigate();
}

function countLines(source) {
  return source && source.endsWith('\n') ? source.split('\n').length - 1 : source.split('\n').length;
}

function showCounts() {
  const value = $('source').value;
  const lines = countLines(value);
  const displayedLines = Math.min(value.split('\n').length, 302);
  $('gutter').textContent = Array.from({length:displayedLines}, (_, i) => i + 1).join('\n');
  $('gutter').scrollTop = $('source').scrollTop;
  $('source-count').textContent = `${value.trim() ? lines : 0} lines / 300 · ${[...value].length} / 8,000 characters`;
  $('source-count').classList.toggle('error', lines > 300 || [...value].length > 8000);
}

function fillEditor(value, filename) {
  $('filename').value = filename;
  $('source').value = value.replace(/\r\n?/g, '\n');
  $('source').scrollTop = 0;
  showCounts();
  $('source').focus();
}

async function importFile(file) {
  if (!file) return;
  try {
    if (!file.name.toLowerCase().endsWith('.sol')) throw new Error('Choose a .sol file.');
    if (file.size > 32003) throw new Error('The file exceeds the 8,000-character limit.');
    let content;
    try { content = new TextDecoder('utf-8', {fatal:true}).decode(await file.arrayBuffer()); }
    catch { throw new Error('The file must use UTF-8 encoding.'); }
    if (!content.trim()) throw new Error('The file is empty.');
    if (file.name.length > 100 || [...content].length > 8000 || countLines(content.replace(/\r\n?/g, '\n')) > 300) {
      throw new Error('Use up to 300 lines and 8,000 characters. Keep the filename within 100 characters.');
    }
    fillEditor(content, file.name);
    note('audit-status', `${file.name} imported. Select your models and run the audit.`);
  } catch (error) { note('audit-status', error.message, true); }
}

const demo = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

contract Registry {
    address public immutable administrator;
    uint256 public value;

    constructor() {
        administrator = msg.sender;
    }

    function setValue(uint256 newValue) external {
        require(msg.sender == administrator, "Administrator required");
        value = newValue;
    }
}
`;

$('import-button').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  void importFile(file);
});
$('load-example').addEventListener('click', () => {
  fillEditor(demo, 'Registry.sol');
  note('audit-status', 'Example loaded. You can edit the code before running the audit.');
});
$('source').addEventListener('input', showCounts);
$('source').addEventListener('scroll', () => { $('gutter').scrollTop = $('source').scrollTop; });
const editor = $('editor-wrapper');
editor.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  editor.classList.add('is-drag-target');
});
editor.addEventListener('dragleave', event => {
  if (!editor.contains(event.relatedTarget)) editor.classList.remove('is-drag-target');
});
editor.addEventListener('drop', event => {
  const files = event.dataTransfer.files;
  if (!files.length) return;
  event.preventDefault();
  editor.classList.remove('is-drag-target');
  if (files.length !== 1) return note('audit-status', 'Import one file at a time.', true);
  void importFile(files[0]);
});

$('audit-form').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('submit-audit').disabled) return;
  const input = $('source').value;
  const filename = $('filename').value.trim() || 'Contract.sol';
  const selected = new FormData(event.currentTarget).getAll('model');
  if (!input.trim()) return note('audit-status', 'Paste source code or import a .sol file.', true);
  if (!/^[^/\\]+\.sol$/i.test(filename)) return note('audit-status', 'The filename must end in .sol.', true);
  if (countLines(input) > 300 || [...input].length > 8000) return note('audit-status', 'Check the line and character limits.', true);
  if (!selected.length) return note('audit-status', 'Select at least one model.', true);
  submittingAudit = true;
  updateAuditButton();
  note('audit-status', 'Starting audit…');
  let id;
  try {
    const job = await jsonApi(endpoint, {filename, source:input, models:selected});
    id = job.id;
  } catch (error) {
    if (error.status === 409 && error.detail?.audit_id) {
      id = error.detail.audit_id;
      note('audit-status', 'Opening the audit that is already running…');
    } else note('audit-status', error.message, true);
  } finally {
    submittingAudit = false;
    updateAuditButton();
  }
  if (!id) return;
  if (currentView === 'audit') navigateTo(`#audit/${id}`);
  else {
    showAudit(id);
    if (currentView === 'history') void loadHistory();
  }
});

function updateAuditButton() {
  const loadingOrRunning = auditId && pollErrors <= 4 && (!snapshot || snapshot.audit.status === 'running');
  $('submit-audit').disabled = submittingAudit || Boolean(loadingOrRunning);
}

function showAudit(id) {
  clearTimeout(pollTimer);
  auditId = id;
  snapshot = null;
  lastRender = '';
  selectedSourceRow = null;
  selectedFixModel = null;
  fixPreviewKey = null;
  pollErrors = 0;
  updateAuditButton();
  $('audit-results').hidden = false;
  $('audit-export').disabled = true;
  $('audit-progress').hidden = true;
  $('model-results').replaceChildren();
  $('fix-preview').hidden = true;
  $('source-inspector').hidden = true;
  $('source-panels').replaceChildren();
  note('consensus', 'Loading audit…');
  note('result-meta', '');
  void refreshAudit(id);
}

async function refreshAudit(id) {
  if (auditId !== id) return;
  clearTimeout(pollTimer);
  const readVersion = ++auditReadVersion;
  try {
    const next = await jsonApi(`${endpoint}/${id}`);
    if (auditId !== id || auditReadVersion !== readVersion) return;
    const recovered = pollErrors > 0;
    pollErrors = 0;
    snapshot = next;
    const key = JSON.stringify({status:next.audit.status, results:next.results});
    if (recovered || key !== lastRender) { renderAudit(); lastRender = key; }
    else renderFixPreview();
    if (next.audit.status === 'running' || next.results.some(result => result.fix?.status === 'running')) {
      pollTimer = setTimeout(() => refreshAudit(id), 2500);
    }
  } catch (error) {
    if (auditId !== id || auditReadVersion !== readVersion) return;
    note('result-meta', `Could not refresh the audit · ${error.message}`, true);
    if (++pollErrors <= 4) pollTimer = setTimeout(() => refreshAudit(id), 4200);
    else {
      updateAuditButton();
      note('audit-status', 'Reopen the audit from History to resume viewing it.', true);
    }
  }
}

function comparison(results) {
  const valid = results.filter(r => r.status === 'ok' && r.finding);
  const positive = valid.filter(r => r.finding.vulnerable);
  const negative = valid.length - positive.length;
  const counts = new Map();
  positive.forEach(r => counts.set(r.finding.category, (counts.get(r.finding.category) ?? 0) + 1));
  const byCategory = [...counts].map(([key,n]) => `${familyName(key)} (${n})`).join(' · ');
  let title = 'Waiting for responses', tone = 'neutral';
  if (valid.length === 1) title = 'Only one valid response';
  if (valid.length >= 2) {
    if (positive.length && negative) { title = 'Models disagree on whether there is an issue'; tone = 'split'; }
    else if (counts.size > 1) { title = 'Models report an issue in different categories'; tone = 'split'; }
    else if (positive.length) title = `Models agree on the category · ${familyName(positive[0].finding.category)}`;
    else title = 'No model reported an issue';
  }
  return {title, tone, text: valid.length
    ? `${positive.length} reported an issue · ${negative} reported none · ${valid.length}/${results.length} valid responses${byCategory ? ` · ${byCategory}` : ''}. Review these findings against the source code.`
    : 'Valid results appear as models respond.'};
}

function renderAudit() {
  const {audit, results} = snapshot;
  const running = audit.status === 'running';
  const finished = results.filter(r => r.status !== 'pending').length;
  note('result-meta', `${audit.filename} · ${dateFormat.format(new Date(audit.created_at))} · ${statusLabels[audit.status]}`);
  note('audit-status', running ? `Audit running for ${audit.filename}. Responses will appear as they arrive.` : `Audit ${statusLabels[audit.status].toLowerCase()}.`);
  $('audit-export').disabled = running;
  updateAuditButton();
  $('audit-progress').hidden = !running;
  $('audit-progress-label').textContent = 'Running selected models';
  $('audit-progress-count').textContent = `${finished}/${results.length} responses processed`;
  $('audit-progress-bar').max = results.length;
  $('audit-progress-bar').value = finished;
  const {title, tone, text} = comparison(results);
  $('consensus').dataset.tone = tone;
  $('consensus').replaceChildren(element('strong', title), element('p', text));
  const current = running ? results.findIndex(result => result.status === 'pending') : -1;
  const visibleResults = results.map((result, index) => index === current ? {...result, status:'analyzing'} : result);
  $('model-results').replaceChildren(...visibleResults.map(renderModel));
  renderFixPreview();
  renderSources(audit.source, visibleResults);
  if (currentView === 'history' && !running) void loadHistory();
}

function flaggedLines(result) {
  return result.status === 'ok' ? new Set(result.finding?.lines ?? []) : new Set();
}

function displayError(result) {
  if (result.status === 'timeout') return result.error || 'The model did not respond within the time limit.';
  if (result.status === 'provider_error' && result.error === 'Connexion au fournisseur impossible.') {
    return 'Could not connect to the model provider.';
  }
  return result.error;
}

function sourceRowId(modelIndex, lineNumber) {
  return `source-line-${modelIndex}-${lineNumber}`;
}

function renderModel(result, index) {
  const model = models[result.model] ?? {name:result.model, css:'', initial:'?'}, data = result.finding;
  const card = element('article', null, `result-card ${model.css}-card`);
  const header = element('div', null, 'result-title');
  const icon = element('span', model.initial, `model-icon ${model.css}`);
  icon.setAttribute('aria-hidden', 'true');
  const heading = element('div');
  heading.append(element('h3', model.name), element('small', result.latency_ms == null ? result.model : `${result.model} · ${seconds(result.latency_ms)}`));
  header.append(icon, heading);
  card.append(header);
  if (!data || result.status !== 'ok') {
    card.append(element('span', statusLabels[result.status] ?? result.status, `badge ${result.error ? 'failed' : 'wait'}`));
    if (result.error) card.append(element('p', displayError(result)));
    if (retryableResults.has(result.status)) {
      const button = element('button', 'Retry model', 'button fix-trigger');
      const feedback = element('p', '', 'form-note error');
      feedback.setAttribute('role', 'status');
      button.type = 'button';
      button.disabled = snapshot.audit.status === 'running';
      button.addEventListener('click', async () => {
        const id = auditId;
        button.disabled = true;
        feedback.textContent = '';
        try {
          await jsonApi(`${endpoint}/${id}/retry/${encodeURIComponent(result.model)}`, {});
          if (auditId === id) void refreshAudit(id);
        } catch (error) {
          feedback.textContent = error.message;
          button.disabled = false;
        }
      });
      card.append(button, feedback);
    }
    return card;
  }
  card.append(element('span', familyName(data.category), `badge ${data.vulnerable ? 'alert' : 'ok'}`), element('p', data.explanation));
  if (data.recommendation) {
    const recommendation = element('div', null, 'recommendation');
    recommendation.append(element('strong', 'Suggested fix'), element('span', data.recommendation));
    card.append(recommendation);
  }
  const lines = flaggedLines(result);
  if (lines.size) {
    const actions = element('div', null, 'line-actions');
    for (const line of [...lines].sort((a,b) => a-b)) {
      const button = element('button', `Line ${line}`, 'line-button');
      button.type = 'button';
      button.setAttribute('aria-label', `View line ${line} flagged by ${model.name}`);
      button.addEventListener('click', () => {
        const id = sourceRowId(index, line);
        const hit = $(id);
        if (!hit) return;
        if (selectedSourceRow) $(selectedSourceRow)?.classList.remove('line-selected');
        selectedSourceRow = id;
        hit.classList.add('line-selected');
        hit.focus({preventScroll:true});
        hit.scrollIntoView({block:'nearest', inline:'nearest'});
      });
      actions.append(button);
    }
    card.append(actions);
  }
  if (data.vulnerable) {
    const canOpen = ['running', 'complete', 'no_change'].includes(result.fix?.status);
    const label = {running:'View progress', complete:'View proposed fix', no_change:'View fix decision',
      failed:'Retry fix', interrupted:'Retry fix'}[result.fix?.status] ?? 'Generate fix';
    const button = element('button', label, 'button fix-trigger');
    button.type = 'button';
    button.disabled = !canOpen && pendingFixes.has(fixRequestKey(auditId, result.model));
    button.addEventListener('click', () => {
      if (canOpen) openFix(result.model);
      else void requestFix(result.model, button);
    });
    card.append(button);
  }
  return card;
}

function fixRequestKey(id, model) {
  return `${id}/${model}`;
}

function openFix(model) {
  selectedFixModel = model;
  renderFixPreview();
  $('fix-preview').scrollIntoView({block:'start'});
}

async function requestFix(model, button) {
  const id = auditId;
  const key = fixRequestKey(id, model);
  if (pendingFixes.has(key)) return;
  pendingFixes.add(key);
  button.disabled = true;
  openFix(model);
  let accepted = false;
  try {
    await jsonApi(`${endpoint}/${id}/fixes/${encodeURIComponent(model)}`, {});
    accepted = true;
  } catch (error) {
    if (auditId === id && selectedFixModel === model) note('fix-feedback', error.message, true);
  } finally {
    pendingFixes.delete(key);
    button.disabled = false;
  }
  if (accepted && auditId === id) void refreshAudit(id);
}

function changedLines(before, after) {
  const matches = Array.from({length:before.length + 1}, () => new Uint16Array(after.length + 1));
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      matches[i][j] = before[i] === after[j] ? 1 + matches[i+1][j+1] : Math.max(matches[i+1][j], matches[i][j+1]);
    }
  }
  const removed = new Set(), added = new Set();
  let i = 0, j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      i++;
      j++;
    } else if (i < before.length && (j === after.length || matches[i+1][j] >= matches[i][j+1])) {
      removed.add(i++);
    } else added.add(j++);
  }
  return {removed, added};
}

function comparisonPane(title, lines, changes, tone) {
  const pane = element('section', null, 'fix-pane');
  const heading = element('h3', `${title} · ${changes.size} ${tone}`);
  const view = element('div', null, 'source-view');
  view.tabIndex = 0;
  view.setAttribute('aria-label', title);
  const rows = element('div', null, 'source-lines');
  for (const [i, line] of lines.entries()) {
    const changed = changes.has(i);
    const row = element('div', null, `source-row${changed ? ` fix-${tone}` : ''}`);
    const marker = changed ? (tone === 'added' ? '+ ' : '− ') : '';
    const number = element('span', `${marker}${i + 1}`, 'line-no');
    number.setAttribute('aria-hidden', 'true');
    row.append(number, element('code', line || ' '));
    rows.append(row);
  }
  view.append(rows);
  pane.append(heading, view);
  return pane;
}

function renderFixPreview() {
  const result = snapshot?.results.find(item => item.model === selectedFixModel);
  if (!result) return;
  const {fix} = result;
  const pending = pendingFixes.has(fixRequestKey(auditId, result.model));
  const key = JSON.stringify([result.model, fix, pending]);
  if (key === fixPreviewKey) return;
  fixPreviewKey = key;
  $('fix-preview').hidden = false;
  $('fix-title').textContent = `Proposed fix · ${modelName(result.model)}`;
  note('fix-summary', fix?.summary ?? '');
  note('fix-feedback', '');
  $('fix-actions').replaceChildren();
  $('fix-comparison').replaceChildren();
  if (pending || fix?.status === 'running') {
    note('fix-feedback', 'The local model is preparing a proposed fix…');
  } else if (fix?.status === 'failed' || fix?.status === 'interrupted') {
    note('fix-feedback', fix.error ?? 'Fix generation was interrupted. Use Retry fix to start again.', true);
  } else if (fix?.status === 'complete') {
    note('fix-feedback', 'Generated proposal. Review and compile it before use.');
    const original = snapshot.audit.source.replace(/\n$/, '').split('\n');
    const proposal = fix.source.replace(/\n$/, '').split('\n');
    const {removed, added} = changedLines(original, proposal);
    $('fix-comparison').append(comparisonPane('Original source', original, removed, 'removed'),
                               comparisonPane('Proposed source', proposal, added, 'added'));
    const copy = element('button', 'Copy code', 'button');
    const download = element('button', 'Download .sol', 'button primary');
    copy.type = download.type = 'button';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(fix.source);
        if (fixPreviewKey === key) note('fix-feedback', 'Code copied. Review and compile it before use.');
      } catch {
        if (fixPreviewKey === key) note('fix-feedback', 'Select and copy the code in the Proposed source panel.', true);
      }
    });
    const base = snapshot.audit.filename.slice(0, -4);
    const slug = result.model.replace(/[^a-z0-9-]+/gi, '-');
    download.addEventListener('click', () => downloadText(fix.source, `${base}-${slug}-fixed.sol`, 'text/plain'));
    $('fix-actions').append(copy, download);
  }
}

function renderSources(source, results) {
  const codeLines = source.split('\n');
  if (codeLines.at(-1) === '') codeLines.pop();
  const panels = $('source-panels');
  results.forEach((result, index) => {
    const lines = flaggedLines(result);
    const renderKey = JSON.stringify([result.model, result.status, [...lines]]);
    const previous = panels.children[index];
    if (previous?.dataset.renderKey === renderKey) return;

    const model = models[result.model];
    const name = modelName(result.model);
    const panel = element('article', null, `result-card source-panel ${model?.css ?? ''}-card`);
    panel.dataset.renderKey = renderKey;
    panel.dataset.model = result.model;
    const heading = element('h3', name);
    heading.id = `source-model-${index}`;
    const summary = result.status !== 'ok' ? statusLabels[result.status] ?? result.status
      : lines.size ? `${lines.size} flagged ${lines.size === 1 ? 'line' : 'lines'}` : 'No lines flagged';
    const codeView = element('div', null, 'source-view');
    codeView.tabIndex = 0;
    codeView.setAttribute('aria-label', `Solidity source with lines flagged by ${name}`);
    const rows = element('div', null, 'source-lines');
    for (const [offset, line] of codeLines.entries()) {
      const number = offset + 1;
      const row = element('div', null, 'source-row');
      row.id = sourceRowId(index, number);
      row.classList.toggle('line-hit', lines.has(number));
      row.classList.toggle('line-selected', row.id === selectedSourceRow);
      if (lines.has(number)) row.tabIndex = -1;
      row.append(element('span', number, 'line-no'), element('code', line || ' '));
      if (lines.has(number)) row.append(element('span', `Flagged by ${name}`, 'sr-only'));
      rows.append(row);
    }
    codeView.append(rows);
    panel.setAttribute('aria-labelledby', heading.id);
    panel.append(heading, element('p', summary, 'source-summary'), codeView);
    const oldView = previous?.querySelector('.source-view');
    const scroll = oldView ? [oldView.scrollLeft, oldView.scrollTop] : null;
    if (previous) previous.replaceWith(panel);
    else panels.append(panel);
    if (scroll) codeView.scrollTo(...scroll);
  });
  $('source-inspector').hidden = results.length === 0;
}
function downloadText(text, filename, type) {
  const blob = new Blob([text], {type});
  const url = URL.createObjectURL(blob);
  const link = element('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('audit-export').addEventListener('click', () => {
  if (!snapshot || snapshot.audit.status === 'running') return;
  const name = `${snapshot.audit.filename.slice(0,-4)}-audit-${snapshot.audit.id.slice(0,8)}.json`;
  downloadText(JSON.stringify(snapshot, null, 2) + '\n', name, 'application/json');
});

async function loadHistory() {
  note('history-caption', 'Loading…');
  try {
    const items = await jsonApi(endpoint);
    const entries = items.map(item => {
      const row = element('article', null, 'history-item'), meta = element('div', null, 'history-details');
      const icon = element('span', '◇', 'history-icon');
      icon.setAttribute('aria-hidden','true');
      meta.append(element('strong', item.filename), element('p', `${dateFormat.format(new Date(item.created_at))} · ${item.models.map(modelName).join(', ')}`));
      const status = element('span', statusLabels[item.status] ?? item.status, `badge ${item.status === 'complete' ? 'ok' : 'wait'}`);
      const open = element('a', 'Open', 'button');
      open.href = `#audit/${item.id}`;
      row.append(icon, meta, status, open);
      return row;
    });
    $('history-list').replaceChildren(...entries);
    note('history-caption', items.length ? `${items.length} audit${items.length === 1 ? '' : 's'}` : 'No saved audits yet.');
  } catch (error) { note('history-caption', error.message, true); }
}
$('refresh-history').addEventListener('click', loadHistory);

function renderTable(id, columns, rows) {
  const head = element('thead'), header = element('tr'), body = element('tbody');
  for (const column of columns) { const cell = element('th', column); cell.scope = 'col'; header.append(cell); }
  head.append(header);
  for (const row of rows) {
    const tr = element('tr');
    row.forEach(value => tr.append(element('td', value ?? '—')));
    body.append(tr);
  }
  $(id).replaceChildren(head, body);
}

function showBenchmark({campaign, metrics, attempts}) {
  note('caption', `${campaign.config.provider} · ${statusLabels[campaign.status] ?? campaign.status} · ${attempts.length}/${campaign.config.expected_attempts} trials`);
  const exportButton = $('export');
  exportButton.href = `/api/campaigns/${campaign.id}`;
  exportButton.download = `benchmark-${campaign.id}.json`;
  exportButton.hidden = false;
  const sorted = [...metrics].sort((a,b) => (b.category_recall ?? -1)-(a.category_recall ?? -1));
  renderTable('score', ['Model','Valid','TP / FP / FN / TN','Precision','F1','Overall recall','Category recall','Line recall','Mean','Median','Errors'], sorted.map(m => [
    m.model, `${m.valid}/${m.attempts}`, `${m.tp} / ${m.fp} / ${m.fn} / ${m.tn}`, pct(m.precision), pct(m.f1_valid), pct(m.recall_all), pct(m.category_recall), pct(m.line_recall),
    seconds(m.mean_latency_ms), seconds(m.median_latency_ms), Object.entries(m.errors).map(([key,n]) => `${statusLabels[key] ?? key} (${n})`).join(', ') || '—',
  ]));
  $('bars').replaceChildren(...metrics.map(m => {
    const card = element('article', null, 'result-card');
    card.append(element('strong', modelName(m.model)));
    m.categories.forEach(c => {
      card.append(element('p', `${familyName(c.category)} · ${c.correct}/${c.total}`));
      const bar = element('div', null, 'bar'), fill = element('span');
      fill.style.width = `${100*c.correct/c.total}%`;
      bar.setAttribute('aria-hidden','true');
      bar.append(fill);
      card.append(bar);
    });
    return card;
  }));
  renderTable('attempts',['Model','Case','Trial','Expected','Predicted','Status / error','Suggested fix'],attempts.map(r => [
    r.model, r.case_id, r.repetition, familyName(r.expected_category), familyName(r.finding?.category), r.error ?? statusLabels[r.status] ?? r.status, r.finding?.recommendation,
  ]));
  ['metrics','families','detail'].forEach(id => { $(id).hidden = false; });
  clearTimeout(benchmarkTimer);
  if (campaign.status === 'running' && currentView === 'benchmark') benchmarkTimer = setTimeout(() => loadBenchmark(campaign.id), 4000);
}

async function loadBenchmark(id) {
  try {
    const result = await jsonApi(`/api/campaigns/${id}`);
    if ($('campaign').value === id) showBenchmark(result);
  } catch (error) { note('caption', error.message, true); }
}

async function loadBenchmarks(requested) {
  clearTimeout(benchmarkTimer);
  const select = $('campaign'), previous = requested ?? select.value;
  note('caption', 'Loading…');
  try {
    const campaigns = await jsonApi('/api/campaigns');
    select.replaceChildren(...campaigns.map(c => {
      const option = element('option', `${dateFormat.format(new Date(c.created_at))} · ${c.config.models.map(modelName).join(', ')}`);
      option.value = c.id;
      return option;
    }));
    if (campaigns.some(c => c.id === previous)) select.value = previous;
    if (select.value) await loadBenchmark(select.value);
    else note('caption','No saved benchmark runs.');
  } catch (error) { note('caption', error.message, true); }
}
$('campaign').addEventListener('change', event => { clearTimeout(benchmarkTimer); void loadBenchmark(event.target.value); });
$('refresh').addEventListener('click', () => loadBenchmarks());
$('start-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget), selected = form.getAll('model');
  if (!selected.length) return note('launch-status', 'Select at least one model.', true);
  $('launch').disabled = true;
  note('launch-status', 'Starting…');
  try {
    const value = await jsonApi('/api/campaigns', {models:selected, limit:form.has('pilot') ? 2 : 0});
    note('launch-status', 'Benchmark started. Results will appear above.');
    await loadBenchmarks(value.id);
  } catch (error) { note('launch-status', error.message, true); }
  finally { $('launch').disabled = false; }
});

showCounts();
document.addEventListener('click', event => {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const hash = event.target.closest('a[href^="#"]')?.getAttribute('href');
  if (!hash || !routePattern.test(hash)) return;
  event.preventDefault();
  navigateTo(hash);
});
window.addEventListener('hashchange', navigate);
navigate();
