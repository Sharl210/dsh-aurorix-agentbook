// Web 面板：在 dsh 的网页版里加一条「记忆库」入口，点开是独立页面。
//
// 两条挂载方式（都来自 @deepseek-ai/dsh-host-webserver）：
//   webServer.register({ kind:'prefix', path, handler })  自己拥有 HTTP 响应
//   ctx.on('webserver/index-inject', table => table.push({ kind:'script', ... }))
//     往 index.html 里塞一段脚本——侧边栏按钮就是这么加进去的
//
// 页面本身是一份自带样式的 HTML，数据和 dsh-go 原生面板同源（同一个 backend）。
import { existsSync } from 'node:fs'

const PAGE_TITLE = '记忆库'

/** 页面 HTML。信息架构与 dsh-go 原生面板一致：分层计数 → 召回 → 保险箱 → 写一条 → 详情。 */
export function pageHtml(locale = 'zh-CN') {
  const zh = !String(locale).toLowerCase().startsWith('en')
  const t = zh
    ? { title:'记忆库', total:(n)=>`共 ${n} 条`, recall:'搜一条', recallPh:'关键词，回车或点右侧', vault:'保险箱', vaultPh:'按标识或用途筛选', write:'写一条', plane:'平面', wTitle:'标题', wBody:'正文', wRead:'读时机（什么时候该读这条）', save:'保存', detail:'详情', edit:'编辑', cancel:'取消', back:'返回', del:'删除', empty:'还没有记录', emptyHit:'没有匹配的记录', emptyVault:'保险箱是空的', loading:'读取中…', ok:'已保存', fail:'操作失败：', purpose:'用途', updated:'更新时间', id:'ID', bytes:'大小', verified:'校验' }
    : { title:'Memory', total:(n)=>`${n} records`, recall:'Search', recallPh:'keyword, Enter to search', vault:'Vault', vaultPh:'filter by ident or purpose', write:'Write', plane:'Plane', wTitle:'Title', wBody:'Body', wRead:'Read when', save:'Save', detail:'Detail', edit:'Edit', cancel:'Cancel', back:'Back', del:'Delete', empty:'Nothing yet', emptyHit:'No match', emptyVault:'Vault is empty', loading:'Loading…', ok:'Saved', fail:'Failed: ', purpose:'Purpose', updated:'Updated', id:'ID', bytes:'Size', verified:'Verified' }

  return `<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${t.title}</title>
<style>
:root{
  --bg:#0f1312;--card:#161c1b;--card2:#1c2423;--ink:#e9efee;--muted:#8d9c99;--line:#26302e;
  --accent:#5fd3c6;--accent-ink:#06201d;--accent-weak:#14302c;--danger:#f97066;
}
@media (prefers-color-scheme:light){:root{
  --bg:#f6f8f7;--card:#fff;--card2:#f2f5f4;--ink:#141a19;--muted:#66716f;--line:#e2e8e6;
  --accent:#0f766e;--accent-ink:#fff;--accent-weak:#e4f3f0;--danger:#c0261d;
}}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--ink)}
body{font:15px/1.6 -apple-system,system-ui,"PingFang SC","Noto Sans CJK SC",sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:820px;margin:0 auto;padding:20px 16px 80px}
header{display:flex;align-items:baseline;gap:10px;margin-bottom:16px}
h1{font-size:20px;font-weight:600;margin:0;letter-spacing:.01em}
.total{color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}
h2{font-size:14px;font-weight:600;margin:0 0 12px;color:var(--muted);letter-spacing:.02em}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:14px}
.planes{display:flex;flex-wrap:wrap;gap:7px;margin-bottom:14px}
.pill{background:var(--card);border:1px solid var(--line);border-radius:999px;padding:5px 11px;font-size:12.5px;color:var(--muted);font-variant-numeric:tabular-nums}
.pill b{color:var(--ink);font-weight:600;margin-left:5px}
.row{display:flex;gap:9px}
input,textarea,select{width:100%;background:var(--card2);border:1px solid var(--line);border-radius:10px;padding:10px 12px;color:var(--ink);font:inherit;outline:none}
input:focus,textarea:focus,select:focus{border-color:var(--accent)}
textarea{min-height:140px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13.5px;line-height:1.65}
button{background:var(--accent);color:var(--accent-ink);border:0;border-radius:10px;padding:10px 16px;font:inherit;font-weight:500;cursor:pointer;white-space:nowrap}
button.ghost{background:transparent;color:var(--accent);border:1px solid var(--line)}
button:disabled{opacity:.5;cursor:default}
.field{margin-bottom:12px}
.label{font-size:12.5px;color:var(--muted);margin-bottom:6px}
.list{margin-top:12px}
.item{padding:11px 12px;border-radius:10px;cursor:pointer;border:1px solid transparent}
.item:hover{background:var(--card2);border-color:var(--line)}
.item .t{font-weight:500;font-size:14.5px}
.item .m{color:var(--muted);font-size:12.5px;margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hint{color:var(--muted);font-size:13px;padding:8px 0}
.err{color:var(--danger);font-size:13px;margin-top:10px}
#detail{position:fixed;inset:0;background:var(--bg);overflow:auto;display:none;z-index:9}
#detail.on{display:block}
#detail .inner{max-width:820px;margin:0 auto;padding:20px 16px 80px}
.dtitle{font-size:19px;font-weight:600;line-height:1.4;margin-bottom:14px}
.meta{display:grid;grid-template-columns:auto 1fr;gap:7px 16px;font-size:13px;color:var(--muted);margin-bottom:16px;padding:12px 14px;background:var(--card);border:1px solid var(--line);border-radius:12px}
.meta b{font-weight:500}
.body{white-space:pre-wrap;word-break:break-word;font-size:14.5px;line-height:1.75;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px}
.acts{display:flex;gap:9px;flex-wrap:wrap;margin-top:18px}
</style></head><body>

<div class="wrap">
  <header><h1>${t.title}</h1><span class="total" id="total"></span></header>
  <div class="planes" id="planes"></div>

  <section class="card">
    <div class="row"><input id="q" placeholder="${t.recallPh}" autocomplete="off"><button id="go">${t.recall}</button></div>
    <div class="list" id="results"></div>
  </section>

  <section class="card">
    <h2>${t.vault}</h2>
    <div class="row"><input id="vq" placeholder="${t.vaultPh}" autocomplete="off"><button class="ghost" id="vgo">${t.recall}</button></div>
    <div class="list" id="vlist"></div>
  </section>

  <section class="card">
    <h2>${t.write}</h2>
    <div class="field"><div class="label">${t.plane}</div>
      <select id="wp"><option value="explicit">explicit</option><option value="long_term">long_term</option><option value="episodic">episodic</option><option value="rules">rules</option><option value="profile">profile</option><option value="soul">soul</option></select></div>
    <div class="field"><div class="label">${t.wTitle}</div><input id="wt"></div>
    <div class="field"><div class="label">${t.wBody}</div><textarea id="wb"></textarea></div>
    <div class="field"><div class="label">${t.wRead}</div><input id="wr"></div>
    <button id="wsave">${t.save}</button>
    <div class="err" id="werr"></div>
  </section>
</div>

<div id="detail"><div class="inner">
  <div class="dtitle" id="dt"></div>
  <div class="meta" id="dm"></div>
  <div class="body" id="db"></div>
  <div id="de" style="display:none"></div>
  <div class="acts">
    <button class="ghost" id="dback">${t.back}</button>
    <button class="ghost" id="dedit">${t.edit}</button>
    <button id="dsave" style="display:none">${t.save}</button>
    <button class="ghost" id="dcancel" style="display:none">${t.cancel}</button>
  </div>
  <div class="err" id="derr"></div>
</div></div>

<script>
const T = ${JSON.stringify(t)};
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
let D = null;          // 当前详情
let EDITING = false;

async function api(name, body) {
  const opt = body === undefined ? {} : { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body) };
  const r = await fetch('api/' + name, opt);
  const text = await r.text();
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + text.slice(0, 100));
  return JSON.parse(text);
}

function renderPlanes(planes, total) {
  const order = ['soul','rules','profile','explicit','long_term','episodic'];
  $('planes').innerHTML = order.map((k) => '<span class="pill">' + k + '<b>' + (planes[k] || 0) + '</b></span>').join('');
  $('total').textContent = T.total(total || 0);
}

function renderItems(el, rows, kind, emptyText) {
  if (!rows || rows.length === 0) { el.innerHTML = '<div class="hint">' + esc(emptyText) + '</div>'; return; }
  el.innerHTML = rows.map((r, i) => '<div class="item" data-i="' + i + '"><div class="t">' + esc(r.title || r.ident || '(无标题)') +
    '</div><div class="m">' + esc((r.plane ? r.plane + ' · ' : '') + String(r.preview || r.purpose || '').slice(0, 90)) + '</div></div>').join('');
  [...el.querySelectorAll('.item')].forEach((node) => {
    node.onclick = () => openDetail(rows[Number(node.dataset.i)], kind);
  });
}

async function boot() {
  try {
    const s = await api('state');
    renderPlanes(s.planes, s.total);
    renderItems($('results'), s.hits, 'memory', T.empty);
    const v = await api('vault-list', {});
    renderItems($('vlist'), v.items, 'vault', T.emptyVault);
  } catch (e) { $('results').innerHTML = '<div class="err">' + esc(T.fail + e.message) + '</div>'; }
}

async function openDetail(row, kind) {
  try {
    const d = await api('detail', { id: row.id || row.ident, kind });
    if (!d.ok) throw new Error(d.reason || 'read failed');
    D = d.detail; EDITING = false;
    show();
    $('detail').classList.add('on');
  } catch (e) { alert(T.fail + e.message); }
}

function show() {
  const isVault = D.kind === 'vault';
  $('dt').textContent = D.title || '—';
  const rows = isVault
    ? [[T.id, D.id], [T.purpose, D.purpose || '—'], [T.bytes, (D.bytes || 0) + ' B']]
    : [[T.plane, D.plane || '—'], [T.updated, D.updated || '—'], [T.id, D.id]];
  $('dm').innerHTML = rows.map(([k, v]) => '<b>' + esc(k) + '</b><span>' + esc(v) + '</span>').join('');
  $('db').textContent = D.body || '';
  $('db').style.display = EDITING ? 'none' : '';
  $('de').style.display = EDITING ? '' : 'none';
  if (EDITING) {
    $('de').innerHTML = isVault
      ? '<div class="field"><div class="label">' + T.purpose + '</div><input id="ep" value="' + esc(D.purpose || '') + '"></div>' +
        '<div class="field"><div class="label">' + T.wBody + '</div><textarea id="eb">' + esc(D.body || '') + '</textarea></div>'
      : '<div class="field"><div class="label">' + T.wTitle + '</div><input id="et" value="' + esc(D.title || '') + '"></div>' +
        '<div class="field"><div class="label">' + T.wRead + '</div><input id="er" value="' + esc(D.readWhen || '') + '"></div>' +
        '<div class="field"><div class="label">' + T.wBody + '</div><textarea id="eb">' + esc(D.body || '') + '</textarea></div>';
  }
  $('dedit').style.display = EDITING ? 'none' : '';
  $('dsave').style.display = EDITING ? '' : 'none';
  $('dcancel').style.display = EDITING ? '' : 'none';
  $('derr').textContent = '';
}

$('dback').onclick = () => { $('detail').classList.remove('on'); D = null; };
$('dedit').onclick = () => { EDITING = true; show(); };
$('dcancel').onclick = () => { EDITING = false; show(); };
$('dsave').onclick = async () => {
  const isVault = D.kind === 'vault';
  try {
    const r = isVault
      ? await api('vault-save', { ident: D.id, purpose: $('ep').value, body: $('eb').value })
      : await api('save', { id: D.id, title: $('et').value, readWhen: $('er').value, body: $('eb').value, revision: D.revision });
    if (!r.ok) { $('derr').textContent = T.fail + (r.reason || ''); return; }
    D = r.detail; EDITING = false; show(); boot();
  } catch (e) { $('derr').textContent = T.fail + e.message; }
};

$('go').onclick = async () => {
  const q = $('q').value.trim();
  try {
    const s = await api('search', { query: q });
    renderPlanes(s.planes, s.total);
    renderItems($('results'), s.hits, 'memory', q === '' ? T.empty : T.emptyHit);
  } catch (e) { $('results').innerHTML = '<div class="err">' + esc(T.fail + e.message) + '</div>'; }
};
$('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('go').click(); });

$('vgo').onclick = async () => {
  try {
    const v = await api('vault-list', { query: $('vq').value.trim() });
    renderItems($('vlist'), v.items, 'vault', T.emptyVault);
  } catch (e) { $('vlist').innerHTML = '<div class="err">' + esc(T.fail + e.message) + '</div>'; }
};

$('wsave').onclick = async () => {
  const title = $('wt').value.trim(), body = $('wb').value;
  if (title === '' || body.trim() === '') { $('werr').textContent = T.fail + '标题与正文都要填'; return; }
  try {
    const r = await api('write', { plane: $('wp').value, title, body, readWhen: $('wr').value.trim() });
    if (!r.ok) { $('werr').textContent = T.fail + (r.reason || ''); return; }
    $('werr').textContent = ''; $('wt').value = ''; $('wb').value = ''; $('wr').value = '';
    boot();
  } catch (e) { $('werr').textContent = T.fail + e.message; }
};

boot();
</script></body></html>`
}

/** 往页面里塞一个侧边栏入口。等 SPA 把导航渲染出来再插，避免插到还没生成的容器里。 */
export function sidebarScript(prefix, title) {
  return `(function(){
  if (window.__AURORIX_ENTRY__) return; window.__AURORIX_ENTRY__ = true;
  var HREF = ${JSON.stringify(prefix + '/')}, NAME = ${JSON.stringify(title)};

  // 记忆库图标（书本 + 书签），24×24，跟宿主图标同规格
  var ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H10a2 2 0 0 1 2 2v14a1.5 1.5 0 0 0-1.5-1.5H5.5A1.5 1.5 0 0 1 4 17V5.5Z"/><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2v14a1.5 1.5 0 0 1 1.5-1.5h5A1.5 1.5 0 0 0 20 17V5.5Z"/></svg>';

  function setText(el, text){
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    var node, hit = false;
    while ((node = walker.nextNode())) {
      if (node.textContent.trim() === '') continue;
      node.textContent = text; hit = true; break;
    }
    if (!hit) el.appendChild(document.createTextNode(text));
  }

  function insert(){
    if (document.querySelector('[data-aurorix-entry]')) return true;
    var nav = document.querySelector('nav[aria-label], aside nav, nav, [role="navigation"]');
    if (!nav) return false;

    // 拿一个真实的导航项当样板，克隆它的 class 和层级，样式就不会割裂。
    var sample = Array.prototype.find.call(nav.querySelectorAll('a,button'), function(el){
      var t = (el.textContent || '').trim();
      return t.length > 0 && t.length <= 8 && !el.querySelector('input');
    });

    if (!sample) return false;
    var el = sample.cloneNode(true);
    el.setAttribute('data-aurorix-entry','');
    if (el.tagName === 'A') { el.href = HREF; el.target = '_blank'; el.rel = 'noopener'; }
    else { el.onclick = function(){ window.open(HREF, '_blank', 'noopener'); }; }
    el.removeAttribute('aria-current');
    el.removeAttribute('data-active');
    if (el.className && typeof el.className === 'string') el.className = el.className.replace(/\bactive\b/g, '').trim();

    // 换图标：保留宿主图标的容器与尺寸，只换内容。
    var svg = el.querySelector('svg');
    if (svg) { var box = document.createElementNS('http://www.w3.org/2000/svg','svg'); box.innerHTML = ICON; svg.replaceWith(box.firstChild); }
    setText(el, NAME);

    sample.parentNode.insertBefore(el, sample.nextSibling);
    return true;
  }

  var tries = 0;
  var timer = setInterval(function(){
    var ok = false;
    try { ok = insert(); } catch (e) { ok = true; }
    if (ok || ++tries > 60) clearInterval(timer);
  }, 400);
})();`
}

/**
 * 把 Web 面板挂进 web 载体。拿不到 webServer 就安静跳过——dsh-go 手机上本来就没有它。
 */
export function attachWeb(ctx, { backend, root }) {
  // prefix 不能带尾斜杠：匹配逻辑是 pathname.startsWith(prefix + '/')，
  // 写成 '/aurorix/' 会变成 '/aurorix//'，子路径全部 404。
  const prefix = '/aurorix'
  ctx.inject(['webServer'], (webCtx) => {
    const json = (res, code, value) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(value))
    }
    const readBody = (req) =>
      new Promise((resolve) => {
        let raw = ''
        req.on('data', (c) => {
          raw += c
          if (raw.length > 2 * 1024 * 1024) req.destroy()
        })
        req.on('end', () => {
          try { resolve(JSON.parse(raw === '' ? '{}' : raw)) } catch { resolve({}) }
        })
      })

    const handler = async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const path = url.pathname

      if (path === prefix || path === prefix + '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(pageHtml(url.searchParams.get('lang') ?? 'zh-CN'))
        return
      }
      if (!path.startsWith(prefix + '/api/')) { json(res, 404, { ok: false, reason: 'not found' }); return }

      const action = path.slice((prefix + '/api/').length)
      const ok = (value) => json(res, 200, value)
      try {
        if (action === 'state' && req.method === 'GET') {
          const c = await backend.context()
          const list = await backend.list('long_term', { limit: 20 })
          ok({ planes: c.planes ?? {}, total: c.total ?? 0, hits: (list.items ?? []).map((x) => ({ id: x.id, title: x.title, plane: x.plane, preview: x.preview ?? '' })) })
          return
        }
        if (req.method !== 'POST') { json(res, 405, { ok: false, reason: 'method' }); return }
        const body = await readBody(req)

        if (action === 'search') {
          const q = String(body.query ?? '').trim()
          const c = await backend.context()
          const list = q === ''
            ? await backend.list('long_term', { limit: 20 })
            : await backend.search(q, 20)
          ok({ planes: c.planes ?? {}, total: c.total ?? 0, hits: (list.items ?? []).map((x) => ({ id: x.id, title: x.title, plane: x.plane, preview: x.preview ?? '' })) })
          return
        }
        if (action === 'vault-list') {
          const q = String(body.query ?? '').trim().toLowerCase()
          const r = await backend.vaultList()
          if (!r.ok) { ok({ ok: false, items: [], reason: r.reason }); return }
          const items = (r.items ?? []).filter((x) => q === '' || (x.ident + ' ' + x.purpose).toLowerCase().includes(q))
          ok({ ok: true, items })
          return
        }
        if (action === 'write') {
          const plane = String(body.plane ?? 'explicit')
          const title = String(body.title ?? '').trim()
          const text = String(body.body ?? '')
          if (title === '' || text.trim() === '') { ok({ ok: false, reason: '标题与正文都要填' }); return }
          const r = await backend.write({ plane, title, body: text, readWhen: String(body.readWhen ?? '') })
          if (!r.ok) { ok({ ok: false, reason: r.reason }); return }
          ok({ ok: true, record: r.record })
          return
        }
        if (action === 'detail') {
          const isVault = String(body.kind ?? '') === 'vault'
          if (isVault) {
            const r = await backend.vaultGet(String(body.id ?? ''))
            if (!r.ok) { ok({ ok: false, reason: r.reason }); return }
            ok({ ok: true, detail: { kind: 'vault', id: r.record.ident, title: r.record.ident, purpose: r.record.purpose, body: r.record.body, blocks: [] }, draft: { purpose: r.record.purpose, body: r.record.body } })
            return
          }
          const r = await backend.read(String(body.id ?? ''))
          if (!r.ok) { ok({ ok: false, reason: r.reason }); return }
          const rec = r.record ?? {}
          ok({ ok: true, detail: { kind: 'memory', id: rec.id, title: rec.title, plane: rec.plane, readWhen: rec.read_when ?? '', updated: '', body: rec.content ?? '', revision: rec.revision, blocks: [] }, draft: { title: rec.title, readWhen: rec.read_when ?? '', body: rec.content ?? '' } })
          return
        }
        if (action === 'save') {
          const r = await backend.update({ id: String(body.id ?? ''), title: String(body.title ?? ''), body: String(body.body ?? ''), readWhen: String(body.readWhen ?? ''), revision: body.revision })
          if (!r.ok) { ok({ ok: false, reason: r.reason }); return }
          const rec = r.record ?? {}
          ok({ ok: true, detail: { kind: 'memory', id: rec.id, title: rec.title, plane: rec.plane, readWhen: rec.read_when ?? '', updated: '', body: rec.content ?? '', blocks: [] }, draft: { title: rec.title, readWhen: rec.read_when ?? '', body: rec.content ?? '' } })
          return
        }
        if (action === 'vault-save') {
          const r = await backend.vaultPut({ ident: String(body.ident ?? ''), purpose: String(body.purpose ?? ''), body: String(body.body ?? '') })
          if (!r.ok) { ok({ ok: false, reason: r.reason }); return }
          const g = await backend.vaultGet(String(body.ident ?? ''))
          const rec = g.ok ? g.record : { ident: body.ident, purpose: body.purpose, body: body.body }
          ok({ ok: true, detail: { kind: 'vault', id: rec.ident, title: rec.ident, purpose: rec.purpose, body: rec.body, blocks: [] }, draft: { purpose: rec.purpose, body: rec.body } })
          return
        }
        json(res, 404, { ok: false, reason: 'unknown action' })
      } catch (err) {
        json(res, 500, { ok: false, reason: String(err?.message ?? err) })
      }
    }

    const dispose = webCtx.webServer.register({ kind: 'prefix', path: prefix, handler })

    // 侧边栏入口：只注入一段脚本，等前端导航出现再插链接。
    const off = ctx.on('webserver/index-inject', (table) => {
      table.push({ kind: 'script', placement: 'body-end', text: sidebarScript(prefix, PAGE_TITLE) })
    })

    return () => {
      try { dispose() } catch {}
      try { off() } catch {}
    }
  })
}
