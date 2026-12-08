import { isEnglish, uiText, uiTemplate } from './i18n.js';
// Deep-dive library: an independent reading area decoupled from the feed.
// Lists every deep-dive (scanned server-side from deep-dives/*.json), lets the
// user read in a shared pane, delete, regenerate, and manually create a new one.
import { $, escapeHtml, fmtDate, safeExternalUrl } from './util.js';
import { api, renderMermaidInside } from './api.js';
import { renderMarkdown } from './markdown.js';
import { switchView } from './nav.js';
import { isAuthed, openAuthModal } from './auth.js';

// aid → desired action when the dives view next loads ('open' | 'generate').
let pendingAction = null;
let selectedId = null;
let listVersion = 0;
let readingVersion = 0;

export async function loadDives() {
  const listEl = $('#dives-list');
  const version = ++listVersion;
  readingVersion++;
  $('#dive-reading-pane').replaceChildren();
  $('#dive-contents').replaceChildren();
  if (!isAuthed()) {
    selectedId = null;
    $('#cnt-dives').textContent = '0';
    listEl.innerHTML = '<div class="muted-card"></div>';
    const card = listEl.firstElementChild;
    card.append(uiText('登录后查看你保存的深度解读。'), ' ');
    const login = document.createElement('button');
    login.className = 'primary sm';
    login.textContent = uiText('登录');
    login.addEventListener('click', () => openAuthModal());
    card.append(login);
    return;
  }
  listEl.innerHTML = uiText('<div class="muted-card">加载中…</div>');
  let items = [];
  try {
    items = await api('GET', '/api/ai-news/deep-dives');
  } catch (e) {
    if (version !== listVersion) return;
    listEl.innerHTML = uiText('<div class="muted-card">❌ 加载失败：') + escapeHtml(e.message) + '</div>';
    return;
  }
  if (version !== listVersion) return;
  $('#cnt-dives').textContent = items.length;
  if (!items.length) {
    listEl.innerHTML = '<div class="muted-card" style="padding:40px 16px;text-align:center">'
      + uiText('🧠 还没有深度解读。<br><span class="text-faint" style="font-size:12px">')
      + uiText('去文章流点「深度解读」，或在上方手动输入主题生成一篇。</span></div>');
  } else {
    listEl.innerHTML = diveMonthsHtml(items);
    listEl.querySelectorAll('[data-dive-row]').forEach(row => {
      const aid = row.dataset.diveRow;
      row.querySelector('[data-act="read"]')?.addEventListener('click', () => openDive(aid, row));
    });
  }

  const action = pendingAction;
  pendingAction = null;
  const target = action?.aid ?? selectedId;
  const selected = target && listEl.querySelector(`[data-dive-row="${CSS.escape(target)}"]`);
  if (action?.mode === 'generate' && !selected) {
    await generateInto(action.aid);
    return;
  }
  const row = selected || listEl.querySelector('[data-dive-row]');
  if (row) await openDive(row.dataset.diveRow, row, Boolean(action));
  else selectedId = null;
}

function diveMonthsHtml(items) {
  const groups = new Map();
  for (const dive of items) {
    const date = new Date(dive.generated_at || '');
    const month = Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 7);
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month).push(dive);
  }

  const formatter = new Intl.DateTimeFormat(isEnglish() ? 'en' : 'zh-CN', {
    year: 'numeric', month: 'long', timeZone: 'UTC',
  });
  return [...groups.keys()].sort().reverse().map(month => {
    const label = month
      ? formatter.format(new Date(month + '-01T00:00:00Z'))
      : (isEnglish() ? 'Unknown date' : '日期未知');
    return `
      <section class="dive-month" aria-label="${escapeHtml(label)}">
        <h3 class="dive-month-label">${escapeHtml(label)}</h3>
        ${groups.get(month).map(diveItemHtml).join('')}
      </section>`;
  }).join('');
}

function diveTitle(dive) {
  const title = dive.title_zh || dive.title || uiText('(无标题)');
  const link = title.match(/^(https?:\/\/[^\s，、,]+)/)?.[1];
  if (!link) return title;
  try {
    const url = new URL(link);
    const slug = url.pathname.split('/').filter(Boolean).at(-1);
    return slug ? decodeURIComponent(slug).replace(/[-_]+/g, ' ') : url.hostname;
  } catch {
    return title;
  }
}

function titleUrl(title) {
  const match = String(title || '').match(/^https?:\/\/[^\s，、,]+/);
  return match ? safeExternalUrl(match[0]) : '';
}

function diveItemHtml(d) {
  const title = diveTitle(d);
  const origin = safeExternalUrl(d.url) || titleUrl(d.title_zh || d.title);
  return uiTemplate`
    <div class="dive-row" data-dive-row="${escapeHtml(d.article_id)}" data-source="${escapeHtml(d.source || '')}" data-date="${escapeHtml(fmtDate(d.generated_at))}" data-url="${escapeHtml(origin)}">
      <div class="dive-row-head">
        <button type="button" class="dive-row-main" data-act="read" aria-pressed="false">
          <span class="dive-row-title" title="${escapeHtml(title)}">${escapeHtml(title)}</span>
        </button>
      </div>
    </div>`;
}

function renderContents(body) {
  const sections = [...body.querySelectorAll('h2, h3')].filter(heading => heading.textContent.trim());
  if (!sections.length) return;
  const outline = document.createElement('details');
  outline.className = 'dive-outline';
  outline.open = !matchMedia('(max-width: 900px)').matches;
  const label = document.createElement('summary');
  label.textContent = uiText('本文目录');
  const list = document.createElement('ol');
  for (const heading of sections) {
    const item = document.createElement('li');
    if (heading.tagName === 'H3') item.className = 'dive-outline-subsection';
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.textContent = heading.textContent;
    jump.addEventListener('click', () => {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: 'start' });
    });
    item.append(jump);
    list.append(item);
  }
  outline.append(label, list);
  $('#dive-contents').append(outline);
}

// Append real, server-verified sources under 延伸阅读. Older dives have the
// heading but only unlinked suggestions, so the links are added at read time.
function appendReadingLinks(body, links = [], fallbackUrl = '', fallbackTitle = '', fallbackSource = '') {
  const seen = new Set();
  const valid = [];
  for (const link of links) {
    const url = safeExternalUrl(link?.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    valid.push({ ...link, url });
  }
  if (!valid.length && fallbackUrl) {
    valid.push({ url: fallbackUrl, title: fallbackTitle || uiText('原文'), source: fallbackSource });
  }
  if (!valid.length) return;

  const linked = new Set([...body.querySelectorAll('a[href]')]
    .map(anchor => safeExternalUrl(anchor.getAttribute('href')))
    .filter(Boolean));
  const fresh = valid.filter(link => !linked.has(link.url));
  if (!fresh.length) return;

  let heading = [...body.querySelectorAll('h2')]
    .find(node => ['延伸阅读', 'Further reading'].includes(node.textContent.trim()));
  if (!heading) {
    heading = document.createElement('h2');
    heading.textContent = uiText('延伸阅读');
    body.append(heading);
  }

  // Older dives put plain topic names here. Drop the unlinked entries so the
  // section only keeps real, clickable sources.
  const section = [];
  for (let node = heading.nextElementSibling; node && node.tagName !== 'H2'; node = node.nextElementSibling) {
    section.push(node);
  }
  for (const node of section) {
    if (node.tagName !== 'UL' && node.tagName !== 'OL') continue;
    node.querySelectorAll('li').forEach(item => {
      if (!item.querySelector('a[href]')) item.remove();
    });
    if (!node.querySelector('li')) node.remove();
  }

  const list = document.createElement('ul');
  list.className = 'dive-reading-links';
  for (const link of fresh) {
    const item = document.createElement('li');
    const anchor = document.createElement('a');
    anchor.href = link.url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.textContent = link.title || link.url;
    item.append(anchor);
    if (link.source) {
      const source = document.createElement('span');
      source.className = 'text-faint';
      source.textContent = ' · ' + link.source;
      item.append(source);
    }
    list.append(item);
  }
  heading.after(list);
}

async function openDive(aid, row, scroll = true) {
  selectedId = aid;
  const version = ++readingVersion;
  const pane = $('#dive-reading-pane');
  $('#dive-contents').replaceChildren();
  $('#dives-list').querySelectorAll('[data-act="read"]').forEach(button => {
    button.setAttribute('aria-pressed', String(row.contains(button)));
  });
  const titleText = row.querySelector('.dive-row-title').textContent;
  const originalUrl = safeExternalUrl(row.dataset.url);
  const heading = document.createElement('h2');
  heading.className = 'dive-reading-title';
  heading.textContent = titleText;
  const body = document.createElement('div');
  body.className = 'dive-row-body reader';
  body.textContent = uiText('加载中…');
  const toolbar = document.createElement('div');
  toolbar.className = 'dive-reading-toolbar';
  const meta = document.createElement('span');
  meta.textContent = [row.dataset.source, row.dataset.date].filter(Boolean).join(' · ');
  if (originalUrl) {
    if (meta.textContent) meta.append(' · ');
    const origin = document.createElement('a');
    origin.className = 'dive-origin-link';
    origin.href = originalUrl;
    origin.target = '_blank';
    origin.rel = 'noopener noreferrer';
    origin.textContent = uiText('原文 ↗');
    meta.append(origin);
  }
  const regenerate = document.createElement('button');
  regenerate.type = 'button';
  regenerate.className = 'btn-card ghost sm';
  regenerate.textContent = uiText('重新生成');
  regenerate.onclick = () => regenDive(aid, regenerate);
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'btn-card ghost sm';
  remove.textContent = uiText('删除');
  remove.onclick = () => delDive(aid);
  const actions = document.createElement('div');
  actions.className = 'dive-row-actions';
  actions.append(regenerate, remove);
  toolbar.append(meta, actions);
  pane.replaceChildren(heading, toolbar, body);
  if (scroll) {
    if (matchMedia('(max-width: 900px)').matches) row.closest('details').open = false;
    pane.scrollIntoView({ block: 'start' });
  }
  try {
    const result = await api('GET', `/api/ai-news/articles/${encodeURIComponent(aid)}/deep-dive`);
    if (version !== readingVersion) return;
    body.innerHTML = renderMarkdown(result.body || '');
    appendReadingLinks(body, result.reading_links, originalUrl, titleText, row.dataset.source);
    renderContents(body);
    await renderMermaidInside(body);
  } catch (error) {
    if (version === readingVersion) body.textContent = uiText('加载失败：') + error.message;
  }
}

async function regenDive(aid, button) {
  button.disabled = true;
  try {
    await api('POST', `/api/ai-news/articles/${encodeURIComponent(aid)}/deep-dive`);
    await loadDives();
  } catch (error) {
    alert(uiText('❌ 生成失败：') + error.message);
  } finally {
    button.disabled = false;
  }
}

async function delDive(aid) {
  if (!confirm(uiText('删除这篇深度解读？'))) return;
  try {
    await api('DELETE', `/api/ai-news/articles/${aid}/deep-dive`);
    await loadDives();
  } catch (e) { alert(uiText('删除失败：') + e.message); }
}

// Generate a dive for an article id straight into this view (used when the feed
// triggers a not-yet-generated dive).
async function generateInto(aid) {
  const listEl = $('#dives-list');
  const banner = document.createElement('div');
  banner.className = 'muted-card';
  banner.innerHTML = uiText('⏳ 正在生成深度解读（约 20–30s）…');
  listEl.prepend(banner);
  try {
    await api('POST', `/api/ai-news/articles/${aid}/deep-dive`);
  } catch (e) {
    banner.innerHTML = uiText('❌ 生成失败：') + escapeHtml(e.message);
    return;
  }
  pendingAction = { aid, mode: 'open' };
  await loadDives();
}

// Manual new dive from a user-supplied topic (entry now lives in this view).
export async function manualNewDive() {
  const topic = $('#dive-topic').value.trim();
  if (!topic) return alert(uiText('请输入主题'));
  const s = $('#dive-status'); s.textContent = uiText('⏳ 生成中（约 20–30s）…');
  try {
    const r = await api('POST', '/api/ai-news/manual-dive', { topic });
    $('#dive-topic').value = '';
    s.textContent = uiText('✓ 已生成');
    $('#view-dives .dive-create').open = false;
    pendingAction = { aid: r.article_id, mode: 'open' };
    await loadDives();
  } catch (e) { s.textContent = '❌ ' + e.message; }
}

// Called from the feed: jump to this view and open (or generate) a dive.
export function jumpToDive(aid, { generate = false } = {}) {
  pendingAction = { aid, mode: generate ? 'generate' : 'open' };
  switchView('dives');
}
