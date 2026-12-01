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

/** 页面 HTML。结构与 dsh-go 原生面板逐块对齐：插件内容 → 召回 → 存进记忆 → 保险箱 → 存进保险箱。 */
export function pageHtml(locale = 'zh-CN') {
  const zh = !String(locale).toLowerCase().startsWith('en')
  // 注意：这里只放字符串。函数塞进 JSON.stringify 会整个丢掉，之前 T.total 就是这么炸的。
  const t = zh
    ? {
        title:'记忆库', sect:'插件内容', memories:'普通记忆', planes:'平面', tblHead1:'写入平面', tblHead2:'条数 / 状态',
        recall:'召回', keyword:'关键词', keywordPh:'输入关键词…', go:'查', none:'暂无数据', hits:(n,tot)=>`命中 ${n} 条（共 ${tot} 条）`,
        saveMem:'存进记忆', saveVault:'存进保险箱',
        vault:'保险箱', vaultSub:'凭据单独存放，不进普通记忆', filter:'筛选', filterPh:'标识或用途…', filterBtn:'筛',
        vaultCount:(shown,total)=>`共 ${total} 条，显示 ${shown} 条`, vaultEmpty:'保险箱是空的',
        plane:'平面', titleField:'标题', bodyField:'正文', readWhen:'读时机（什么时候该读这条）', purpose:'用途',
        save:'保存', detail:'详情', edit:'编辑', cancel:'取消', back:'返回',
        total:(n)=>`共 ${n} 条`, fail:'操作失败：', needBoth:'标题与正文都要填', required:'必填',
        planes_:{soul:'自身原则',rules:'硬规则',profile:'用户画像',explicit:'明确要点',long_term:'长期事实',episodic:'事件记录'},
        vaultRow:'独立保险箱',
      }
    : {
        title:'Memory', sect:'Plugin content', memories:'Memories', planes:'Planes', tblHead1:'Plane', tblHead2:'Count / state',
        recall:'Recall', keyword:'Keyword', keywordPh:'type a keyword…', go:'Search', none:'No data', hits:(n,tot)=>`${n} hits (of ${tot})`,
        saveMem:'Save to memory', saveVault:'Save to vault',
        vault:'Vault', vaultSub:'Secrets live apart from ordinary memory', filter:'Filter', filterPh:'ident or purpose…', filterBtn:'Filter',
        vaultCount:(shown,total)=>`${total} total, ${shown} shown`, vaultEmpty:'Vault is empty',
        plane:'Plane', titleField:'Title', bodyField:'Body', readWhen:'Read when', purpose:'Purpose',
        save:'Save', detail:'Detail', edit:'Edit', cancel:'Cancel', back:'Back',
        total:(n)=>`${n} records`, fail:'Failed: ', needBoth:'Title and body are required', required:'required',
        planes_:{soul:'Principles',rules:'Rules',profile:'Profile',explicit:'Explicit',long_term:'Long-term',episodic:'Episodes'},
        vaultRow:'Vault',
      }
  const plain = { ...t }
  delete plain.total
  delete plain.hits
  delete plain.vaultCount

  return `<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${t.title}</title>
<style>
:root{--bg:#0d1110;--panel:#141a19;--field:#1a2221;--ink:#e9efee;--muted:#899694;--line:#232c2b;--accent:#5fd3c6;--accent-ink:#04211e;--danger:#f97066}
@media (prefers-color-scheme:light){:root{--bg:#f4f7f6;--panel:#fff;--field:#f1f5f4;--ink:#121817;--muted:#65716f;--line:#e0e7e5;--accent:#0f766e;--accent-ink:#fff;--danger:#c0261d}}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--ink)}
body{font:15px/1.6 -apple-system,system-ui,"PingFang SC","Noto Sans CJK SC",sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:760px;margin:0 auto;padding:18px 16px 72px}
h1{font-size:19px;font-weight:600;margin:0 0 4px}
.sub{color:var(--muted);font-size:13px;margin:0 0 18px}
section{margin-bottom:26px}
.sect{font-size:15px;font-weight:600;padding-bottom:10px;border-bottom:1px solid var(--line);margin-bottom:14px}
.lab{display:block;font-size:13px;color:var(--muted);margin-bottom:7px}
.rowline{display:flex;justify-content:space-between;align-items:baseline;padding:9px 0}
.rowline span{color:var(--muted);font-size:13.5px}
.big{font-size:34px;font-weight:600;line-height:1.1;font-variant-numeric:tabular-nums;color:var(--accent);letter-spacing:-.02em}
.big.sm{font-size:26px}
table{width:100%;border-collapse:collapse;margin-top:12px;font-size:13.5px}
th{text-align:left;color:var(--muted);font-weight:400;font-size:12.5px;padding:6px 0;border-bottom:1px solid var(--line)}
th:last-child,td:last-child{text-align:right}
td{padding:9px 0;border-bottom:1px solid var(--line);color:var(--ink)}
td:last-child{color:var(--muted);font-variant-numeric:tabular-nums}
tr:last-child td{border-bottom:0}
.fieldwrap{position:relative;margin-bottom:12px}
input,textarea,select{width:100%;background:var(--field);border:1px solid var(--line);border-radius:11px;padding:11px 13px;color:var(--ink);font:inherit;outline:none}
input:focus,textarea:focus,select:focus{border-color:var(--accent)}
textarea{min-height:130px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13.5px;line-height:1.65}
.cnt{position:absolute;right:11px;bottom:8px;font-size:11.5px;color:var(--muted);font-variant-numeric:tabular-nums;pointer-events:none}
button{background:var(--accent);color:var(--accent-ink);border:0;border-radius:11px;padding:11px 16px;font:inherit;font-weight:500;cursor:pointer}
button.wide{display:block;width:100%}
button.ghost{background:transparent;color:var(--accent);border:1px solid var(--line)}
button:disabled{opacity:.5;cursor:default}
.hint{color:var(--muted);font-size:13.5px;padding:14px 0}
.err{color:var(--danger);font-size:13px;margin-top:10px}
.item{display:flex;align-items:center;gap:11px;padding:12px 10px;border-bottom:1px solid var(--line);cursor:pointer;border-radius:8px}
.item:hover{background:var(--panel)}
.item:last-child{border-bottom:0}
.ico{width:22px;height:22px;flex:none;color:var(--muted)}
.txt{flex:1;min-width:0}
.t{font-size:14.5px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.m{color:var(--muted);font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px}
.bytes{color:var(--muted);font-size:12.5px;font-variant-numeric:tabular-nums;flex:none}
.chev{color:var(--muted);font-size:17px;flex:none;opacity:.6}
details{border:1px solid var(--line);border-radius:12px;padding:0 14px;margin-bottom:22px;background:var(--panel)}
summary{cursor:pointer;padding:13px 0;font-size:14.5px;list-style:none;display:flex;justify-content:space-between;align-items:center}
summary::-webkit-details-marker{display:none}
summary::after{content:"▾";color:var(--muted);font-size:12px}
details[open] summary::after{transform:rotate(180deg)}
details .inner{padding:4px 0 16px;border-top:1px solid var(--line)}
#detail{position:fixed;inset:0;background:var(--bg);overflow:auto;display:none;z-index:9}
#detail.on{display:block}
#detail .inner{max-width:760px;margin:0 auto;padding:18px 16px 72px}
.dtitle{font-size:18px;font-weight:600;line-height:1.45;margin-bottom:14px}
.meta{display:grid;grid-template-columns:auto 1fr;gap:7px 16px;font-size:13px;color:var(--muted);margin-bottom:16px;padding:12px 14px;background:var(--panel);border:1px solid var(--line);border-radius:12px}
.meta b{font-weight:500}
.body{white-space:pre-wrap;word-break:break-word;font-size:14.5px;line-height:1.75;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:15px}
.acts{display:flex;gap:9px;flex-wrap:wrap;margin-top:18px}
</style></head><body>

<div class="wrap">
  <h1>${t.title}</h1>
  <p class="sub" id="sub"></p>

  <section>
    <div class="sect">${t.memories === 'Memories' ? 'Plugin content' : '插件内容'}</div>
    <div class="rowline"><span>${t.memories}</span><b class="big" id="total">0</b></div>
    <div class="rowline"><span>${t.planes}</span><b class="big sm" id="planeCount">0</b></div>
    <table><thead><tr><th>${t.tblHead1}</th><th>${t.tblHead2}</th></tr></thead><tbody id="ptable"></tbody></table>
  </section>

  <section>
    <div class="sect">${t.recall}</div>
    <label class="lab">${t.keyword}</label>
    <div class="fieldwrap"><input id="q" maxlength="120" placeholder="${t.keywordPh}" autocomplete="off"><span class="cnt" id="qcnt">0/120</span></div>
    <button class="wide" id="go">${t.go}</button>
    <div id="results"><div class="hint">${t.none}</div></div>
  </section>

  <details><summary>${t.saveMem}</summary><div class="inner">
    <label class="lab">${t.plane}</label>
    <select id="wp"><option>soul</option><option>rules</option><option>profile</option><option selected>explicit</option><option>long_term</option><option>episodic</option></select>
    <label class="lab" style="margin-top:12px">${t.titleField}</label><input id="wt">
    <label class="lab" style="margin-top:12px">${t.bodyField}</label><textarea id="wb"></textarea>
    <label class="lab" style="margin-top:12px">${t.readWhen}</label><input id="wr">
    <button style="margin-top:14px" id="wsave">${t.save}</button>
    <div class="err" id="werr"></div>
  </div></details>

  <section>
    <div class="sect">${t.vault}</div>
    <p class="sub">${t.vaultSub}</p>
    <label class="lab">${t.filter}</label>
    <div class="fieldwrap"><input id="vq" maxlength="120" placeholder="${t.filterPh}" autocomplete="off"><span class="cnt" id="vcnt">0/120</span></div>
    <button class="wide ghost" id="vgo">${t.filterBtn}</button>
    <div class="hint" id="vcount"></div>
    <div id="vlist"></div>
  </section>

  <details><summary>${t.saveVault}</summary><div class="inner">
    <label class="lab">标识</label><input id="vi">
    <label class="lab" style="margin-top:12px">${t.purpose}</label><input id="vp">
    <label class="lab" style="margin-top:12px">${t.bodyField}</label><textarea id="vb"></textarea>
    <button style="margin-top:14px" id="vsave">${t.save}</button>
    <div class="err" id="verr"></div>
  </div></details>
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
const T = ${JSON.stringify(plain)};
const PLANE_NAMES = ${JSON.stringify(t.planes_)};
const ORDER = ['soul','rules','profile','explicit','long_term','episodic'];
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fmtTotal = (n) => ${JSON.stringify(zh ? '共 ' : '')} + n + ${JSON.stringify(zh ? ' 条' : ' records')};
const fmtHits = (n, tot) => ${JSON.stringify(zh ? '命中 ' : '')} + n + ${JSON.stringify(zh ? ' 条（共 ' : ' hits (of ')} + tot + ${JSON.stringify(zh ? ' 条）' : ')')};
const fmtVault = (shown, total) => ${JSON.stringify(zh ? '共 ' : '')} + total + ${JSON.stringify(zh ? ' 条，显示 ' : ' total, ')} + shown + ${JSON.stringify(zh ? ' 条' : ' shown')};

let D = null, EDITING = false, VAULT_ALL = [];

async function api(name, body) {
  const opt = body === undefined ? {} : { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body) };
  const r = await fetch('api/' + name, opt);
  const text = await r.text();
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + text.slice(0, 100));
  return JSON.parse(text);
}

function renderState(planes, total) {
  $('total').textContent = total || 0;
  const vals = ORDER.map((k) => planes[k] || 0);
  $('planeCount').textContent = vals.filter((v) => v > 0).length;
  const rows = ORDER.map((k) => '<tr><td>' + esc(PLANE_NAMES[k] || k) + '</td><td>' + (planes[k] || 0) + '</td></tr>');
  rows.push('<tr><td>' + ${JSON.stringify(zh ? '凭据库' : 'Vault')} + '</td><td>' + ${JSON.stringify(zh ? '独立保险箱' : 'separate vault')} + '</td></tr>');
  $('ptable').innerHTML = rows.join('');
  $('sub').textContent = fmtTotal(total || 0);
}

const DOC = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h8l4 4V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"/><path d="M14 3.5V8h4"/></svg>';

function renderMemoryList(el, rows, emptyText, onClick) {
  if (!rows || rows.length === 0) { el.innerHTML = '<div class="hint">' + esc(emptyText) + '</div>'; return; }
  el.innerHTML = rows.map((r, i) =>
    '<div class="item" data-i="' + i + '">' + DOC +
    '<div class="txt"><div class="t">' + esc(r.title || '(无标题)') + '</div><div class="m">' + esc((r.plane || '') + ' · ' + String(r.preview || '').slice(0, 90)) + '</div></div>' +
    '<div class="chev">›</div></div>').join('');
  [...el.querySelectorAll('.item')].forEach((n) => { n.onclick = () => onClick(rows[Number(n.dataset.i)]); });
}

function renderVaultList(rows) {
  const el = $('vlist');
  if (!rows || rows.length === 0) { el.innerHTML = '<div class="hint">' + esc(T.vaultEmpty) + '</div>'; return; }
  el.innerHTML = rows.map((r, i) =>
    '<div class="item" data-v="' + i + '">' + DOC +
    '<div class="txt"><div class="t">' + esc(r.ident) + '</div><div class="m">' + esc(r.purpose || '') + '</div></div>' +
    '<div class="bytes">' + (r.bytes || 0) + 'B</div><div class="chev">›</div></div>').join('');
  [...el.querySelectorAll('.item')].forEach((n) => { n.onclick = () => openDetail(rows[Number(n.dataset.v)], 'vault'); });
}

async function boot() {
  try {
    const s = await api('state');
    renderState(s.planes, s.total);
    renderMemoryList($('results'), s.hits, T.none, (row) => openDetail(row, 'memory'));
    const v = await api('vault-list', {});
    VAULT_ALL = v.items || [];
    $('vcount').textContent = fmtVault(VAULT_ALL.length, VAULT_ALL.length);
    renderVaultList(VAULT_ALL);
  } catch (e) {
    $('results').innerHTML = '<div class="err">' + esc(T.fail + e.message) + '</div>';
  }
}

async function openDetail(row, kind) {
  try {
    const d = await api('detail', { id: row.id || row.ident, kind });
    if (!d.ok) throw new Error(d.reason || 'read failed');
    D = d.detail; EDITING = false; show(); $('detail').classList.add('on');
  } catch (e) { alert(T.fail + e.message); }
}

function show() {
  const isVault = D.kind === 'vault';
  $('dt').textContent = D.title || '—';
  const rows = isVault
    ? [[${JSON.stringify(zh ? '标识' : 'Ident')}, D.id], [T.purpose, D.purpose || '—'], [${JSON.stringify(zh ? '大小' : 'Size')}, (D.bytes || 0) + ' B']]
    : [[T.plane, D.plane || '—'], [${JSON.stringify(zh ? 'ID' : 'ID')}, D.id]];
  $('dm').innerHTML = rows.map(([k, v]) => '<b>' + esc(k) + '</b><span>' + esc(v) + '</span>').join('');
  $('db').textContent = D.body || '';
  $('db').style.display = EDITING ? 'none' : '';
  $('de').style.display = EDITING ? '' : 'none';
  if (EDITING) {
    $('de').innerHTML = isVault
      ? '<label class="lab">' + T.purpose + '</label><input id="ep" value="' + esc(D.purpose || '') + '">' +
        '<label class="lab" style="margin-top:12px">' + T.bodyField + '</label><textarea id="eb">' + esc(D.body || '') + '</textarea>'
      : '<label class="lab">' + T.titleField + '</label><input id="et" value="' + esc(D.title || '') + '">' +
        '<label class="lab" style="margin-top:12px">' + T.readWhen + '</label><input id="er" value="' + esc(D.readWhen || '') + '">' +
        '<label class="lab" style="margin-top:12px">' + T.bodyField + '</label><textarea id="eb">' + esc(D.body || '') + '</textarea>';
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

$('q').addEventListener('input', () => { $('qcnt').textContent = $('q').value.length + '/120'; });
$('vq').addEventListener('input', () => { $('vcnt').textContent = $('vq').value.length + '/120'; });

$('go').onclick = async () => {
  const q = $('q').value.trim();
  try {
    const s = await api('search', { query: q });
    renderState(s.planes, s.total);
    if (q === '') { renderMemoryList($('results'), s.hits, T.none, (row) => openDetail(row, 'memory')); return; }
    $('results').innerHTML = s.hits.length === 0 ? '<div class="hint">' + esc(T.none) + '</div>'
      : '<div class="hint">' + fmtHits(s.hits.length, s.total) + '</div>' + s.hits.map((r, i) =>
        '<div class="item" data-i="' + i + '">' + DOC + '<div class="txt"><div class="t">' + esc(r.title || '') +
        '</div><div class="m">' + esc((r.plane || '') + ' · ' + String(r.preview || '').slice(0, 90)) + '</div></div><div class="chev">›</div></div>').join('');
    [...$('results').querySelectorAll('.item')].forEach((n) => { n.onclick = () => openDetail(s.hits[Number(n.dataset.i)], 'memory'); });
  } catch (e) { $('results').innerHTML = '<div class="err">' + esc(T.fail + e.message) + '</div>'; }
};
$('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('go').click(); });

$('vgo').onclick = async () => {
  const q = $('vq').value.trim().toLowerCase();
  const rows = q === '' ? VAULT_ALL : VAULT_ALL.filter((x) => ((x.ident || '') + ' ' + (x.purpose || '')).toLowerCase().includes(q));
  $('vcount').textContent = fmtVault(rows.length, VAULT_ALL.length);
  renderVaultList(rows);
};

$('wsave').onclick = async () => {
  const title = $('wt').value.trim(), body = $('wb').value;
  if (title === '' || body.trim() === '') { $('werr').textContent = T.fail + T.needBoth; return; }
  try {
    const r = await api('write', { plane: $('wp').value, title, body, readWhen: $('wr').value.trim() });
    if (!r.ok) { $('werr').textContent = T.fail + (r.reason || ''); return; }
    $('werr').textContent = ''; $('wt').value = ''; $('wb').value = ''; $('wr').value = ''; boot();
  } catch (e) { $('werr').textContent = T.fail + e.message; }
};

$('vsave').onclick = async () => {
  const ident = $('vi').value.trim(), body = $('vb').value;
  if (ident === '' || body === '') { $('verr').textContent = T.fail + T.needBoth; return; }
  try {
    const r = await api('vault-save', { ident, purpose: $('vp').value.trim(), body });
    if (!r.ok) { $('verr').textContent = T.fail + (r.reason || ''); return; }
    $('verr').textContent = ''; $('vi').value = ''; $('vp').value = ''; $('vb').value = ''; boot();
  } catch (e) { $('verr').textContent = T.fail + e.message; }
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
