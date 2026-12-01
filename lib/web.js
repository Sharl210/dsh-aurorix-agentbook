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

/** 页面 HTML。样式跟 dsh-go 原生面板对齐：青绿主色、卡片、等宽数字。 */
export function pageHtml(locale = 'zh-CN') {
  const zh = !String(locale).toLowerCase().startsWith('en')
  const t = zh
    ? { title: '记忆库', all: '全部', search: '搜一条', detail: '详情', edit: '编辑', save: '保存', cancel: '取消', back: '返回', vault: '保险箱', empty: '这里还没有记录', loading: '读取中…', ok: '已保存', fail: '操作失败：', titleField: '标题', bodyField: '正文', readWhen: '读时机', purpose: '用途', newRec: '写一条' }
    : { title: 'Memory', all: 'All', search: 'Search', detail: 'Detail', edit: 'Edit', save: 'Save', cancel: 'Cancel', back: 'Back', vault: 'Vault', empty: 'Nothing here yet', loading: 'Loading…', ok: 'Saved', fail: 'Failed: ', titleField: 'Title', bodyField: 'Body', readWhen: 'Read when', purpose: 'Purpose', newRec: 'Write' }

  return `<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t.title}</title>
<style>
:root{--bg:#f7f8f8;--card:#fff;--ink:#1b1f1e;--muted:#6b7674;--line:#e3e7e6;--accent:#0f766e;--accent-weak:#e6f4f1}
@media (prefers-color-scheme:dark){:root{--bg:#141817;--card:#1b201f;--ink:#e8eceb;--muted:#98a3a1;--line:#2a3130;--accent:#4fd1c5;--accent-weak:#17302d}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 -apple-system,system-ui,"PingFang SC","Noto Sans CJK SC",sans-serif}
.wrap{max-width:860px;margin:0 auto;padding:24px 18px 64px}
h1{font-size:19px;margin:0 0 4px;font-weight:600}
.sub{color:var(--muted);font-size:13px;margin-bottom:18px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin-bottom:12px}
.planes{display:flex;flex-wrap:wrap;gap:8px}
.pill{background:var(--accent-weak);color:var(--accent);border-radius:999px;padding:4px 10px;font-size:13px;font-variant-numeric:tabular-nums}
.row{display:flex;gap:10px;align-items:center}
input,textarea,select{width:100%;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:9px 11px;color:var(--ink);font:inherit}
textarea{min-height:160px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px}
button{background:var(--accent);color:#fff;border:0;border-radius:10px;padding:9px 16px;font:inherit;cursor:pointer}
button.plain{background:transparent;color:var(--accent);border:1px solid var(--line)}
button:disabled{opacity:.5;cursor:default}
.item{padding:11px 0;border-bottom:1px solid var(--line);cursor:pointer}
.item:last-child{border-bottom:0}
.item:hover{background:var(--accent-weak)}
.item .t{font-weight:500}
.item .m{color:var(--muted);font-size:13px}
.meta{display:grid;grid-template-columns:auto 1fr;gap:4px 14px;font-size:13px;color:var(--muted);margin:10px 0 14px}
.meta b{font-weight:500;color:var(--muted)}
.body{white-space:pre-wrap;word-break:break-word;font-size:14px;line-height:1.7;margin-bottom:16px}
.acts{display:flex;gap:8px;flex-wrap:wrap}
.err{color:#b42318}
.hide{display:none}
</style></head><body><div class="wrap">
<h1>${t.title}</h1>
<div class="sub" id="sub"></div>

<div class="card"><div class="planes" id="planes"></div></div>

<div class="card">
  <div class="row"><input id="q" placeholder="${t.search}" autocomplete="off"><button id="go">${t.search}</button></div>
</div>

<div class="card" id="listCard"><div id="list"></div></div>

<div class="card hide" id="detailCard">
  <div id="detailView"></div>
  <div id="detailEdit" class="hide"></div>
  <div class="acts" style="margin-top:14px">
    <button class="plain" id="back">${t.back}</button>
    <button class="plain" id="edit">${t.edit}</button>
    <button class="hide" id="save">${t.save}</button>
    <button class="hide" id="cancel">${t.cancel}</button>
  </div>
  <div class="err" id="err"></div>
</div>
</div>
<script>
const T = ${JSON.stringify(t)};
let S = { planes:{}, total:0, hits:[], detail:null, editing:false, draft:{} };

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

async function api(path, body) {
  const r = await fetch('aurorix/api/' + path, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 120));
  return await r.json();
}

function renderPlanes() {
  const rows = Object.entries(S.planes || {}).map(([k, v]) => '<span class="pill">' + esc(k) + ' ' + esc(v) + '</span>');
  $('planes').innerHTML = rows.join('') || '<span class="pill">0</span>';
  $('sub').textContent = '共 ' + (S.total || 0) + ' 条';
}

function renderList() {
  const items = S.hits || [];
  if (items.length === 0) { $('list').innerHTML = '<div class="m" style="color:var(--muted)">' + T.empty + '</div>'; return; }
  $('list').innerHTML = items.map((h, i) =>
    '<div class="item" data-i="' + i + '"><div class="t">' + esc(h.title || '(无标题)') + '</div>' +
    '<div class="m">' + esc(h.plane || '') + ' · ' + esc((h.preview || '').slice(0, 80)) + '</div></div>').join('');
  [...document.querySelectorAll('.item')].forEach((el) => {
    el.onclick = () => openDetail((S.hits || [])[Number(el.dataset.i)]);
  });
}

function renderDetail() {
  const d = S.detail; if (!d) return;
  $('listCard').classList.add('hide');
  $('detailCard').classList.remove('hide');
  $('err').textContent = '';
  const isVault = d.kind === 'vault';
  const meta = isVault
    ? [['标识', d.id], [T.purpose, d.purpose || '—']]
    : [['平面', d.plane || '—'], ['更新时间', d.updated || '—'], ['ID', d.id]];
  const body = (d.blocks && d.blocks.length ? d.blocks.join('\\n\\n') : d.body) || '';
  $('detailView').innerHTML =
    '<div class="t" style="font-weight:600;font-size:17px">' + esc(d.title || '—') + '</div>' +
    '<div class="meta">' + meta.map(([k, v]) => '<b>' + esc(k) + '</b><span>' + esc(v) + '</span>').join('') + '</div>' +
    '<div class="body">' + esc(body) + '</div>';

  const fields = isVault
    ? '<div style="margin-bottom:10px"><div class="m">' + T.purpose + '</div><input id="f-purpose" value="' + esc(S.draft.purpose || '') + '"></div>' +
      '<div><div class="m">' + T.bodyField + '</div><textarea id="f-body">' + esc(S.draft.body || '') + '</textarea></div>'
    : '<div style="margin-bottom:10px"><div class="m">' + T.titleField + '</div><input id="f-title" value="' + esc(S.draft.title || '') + '"></div>' +
      '<div style="margin-bottom:10px"><div class="m">' + T.readWhen + '</div><input id="f-read" value="' + esc(S.draft.readWhen || '') + '"></div>' +
      '<div><div class="m">' + T.bodyField + '</div><textarea id="f-body">' + esc(S.draft.body || '') + '</textarea></div>';
  $('detailEdit').innerHTML = fields;
  $('detailEdit').classList.toggle('hide', !S.editing);
  $('detailView').classList.toggle('hide', S.editing);
  $('edit').classList.toggle('hide', S.editing);
  $('save').classList.toggle('hide', !S.editing);
  $('cancel').classList.toggle('hide', !S.editing);
}

async function openDetail(hit) {
  try {
    const d = await api('detail', { id: hit.id, kind: hit.kind || 'memory' });
    S.detail = d.detail; S.draft = d.draft; S.editing = false; renderDetail();
  } catch (e) { $('err').textContent = T.fail + e.message; }
}

function back() {
  S.detail = null; S.editing = false;
  $('detailCard').classList.add('hide'); $('listCard').classList.remove('hide');
}

$('back').onclick = back;
$('edit').onclick = () => { S.editing = true; renderDetail(); };
$('cancel').onclick = () => { S.editing = false; renderDetail(); };
$('save').onclick = async () => {
  const isVault = S.detail.kind === 'vault';
  const payload = isVault
    ? { ident: S.detail.id, purpose: $('f-purpose').value, body: $('f-body').value }
    : { id: S.detail.id, title: $('f-title').value, readWhen: $('f-read').value, body: $('f-body').value };
  try {
    const r = await api(isVault ? 'vault-save' : 'save', payload);
    if (!r.ok) { $('err').textContent = T.fail + (r.reason || ''); return; }
    S.detail = r.detail; S.draft = r.draft; S.editing = false; renderDetail(); reload();
  } catch (e) { $('err').textContent = T.fail + e.message; }
};

async function reload() {
  const s = await api('state');
  S.planes = s.planes; S.total = s.total; S.hits = s.hits;
  renderPlanes(); renderList();
}
$('go').onclick = async () => {
  const q = $('q').value.trim();
  try {
    const s = await api('search', { query: q });
    S.planes = s.planes; S.total = s.total; S.hits = s.hits;
    renderPlanes(); renderList();
    $('listCard').classList.remove('hide'); $('detailCard').classList.add('hide');
  } catch (e) { $('err').textContent = T.fail + e.message; }
};
$('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('go').click(); });

reload().catch((e) => { $('sub').textContent = T.fail + e.message; });
</script></body></html>`
}

/** 往页面里塞一个侧边栏入口。等 SPA 把导航渲染出来再插，避免插到还没生成的容器里。 */
export function sidebarScript(prefix, title) {
  return `(function(){
  if (window.__AURORIX_ENTRY__) return; window.__AURORIX_ENTRY__ = true;
  var HREF = ${JSON.stringify(prefix)}, NAME = ${JSON.stringify(title)};
  function insert(){
    var nav = document.querySelector('nav[aria-label],aside nav,nav');
    if (!nav || nav.querySelector('[data-aurorix-entry]')) return false;
    var a = document.createElement('a');
    a.setAttribute('data-aurorix-entry','');
    a.href = HREF; a.target = '_blank'; a.rel = 'noopener';
    a.textContent = NAME;
    a.style.cssText = 'display:block;padding:8px 12px;margin:4px 8px;border-radius:8px;text-decoration:none;color:inherit;font-size:14px;opacity:.85';
    nav.appendChild(a);
    return true;
  }
  var tries = 0;
  var t = setInterval(function(){
    if (insert() || ++tries > 40) clearInterval(t);
  }, 500);
})();`
}

/**
 * 把 Web 面板挂进 web 载体。拿不到 webServer 就安静跳过——dsh-go 手机上本来就没有它。
 */
export function attachWeb(ctx, { backend, root }) {
  const prefix = '/aurorix/'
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

      if (path === prefix || path === prefix.slice(0, -1)) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(pageHtml(url.searchParams.get('lang') ?? 'zh-CN'))
        return
      }
      if (!path.startsWith(prefix + 'api/')) { json(res, 404, { ok: false, reason: 'not found' }); return }

      const action = path.slice((prefix + 'api/').length)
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
