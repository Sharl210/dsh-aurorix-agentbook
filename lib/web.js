// Web 面板：在 dsh 的网页版里加一条「记忆库」入口，点开是独立页面。
//
// 两条挂载方式（都来自 @deepseek-ai/dsh-host-webserver）：
//   webServer.register({ kind:'prefix', path, handler })  自己拥有 HTTP 响应
//   webCtx.on('webserver/index-inject', table => table.push({ kind:'script', ... }))
//     往 index.html 里塞一段脚本——侧边栏按钮就是这么加进去的
//
// 页面本身是一份自带样式的 HTML，数据和 dsh-go 原生面板同源（同一个 backend）。
import { randomBytes } from 'node:crypto'
import { PLANES } from './abook.js'

const PAGE_TITLE = '记忆库'

/** 页面 HTML。结构与 dsh-go 原生面板逐块对齐：插件内容 → 召回 → 存进记忆 → 保险箱 → 存进保险箱。 */
export function pageHtml(locale = 'zh-CN', scriptNonce = randomBytes(18).toString('base64')) {
  const zh = !String(locale).toLowerCase().startsWith('en')
  // 注意：这里只放字符串。函数塞进 JSON.stringify 会整个丢掉，之前 T.total 就是这么炸的。
  const t = zh
    ? {
        title:'记忆库', sect:'插件内容', memories:'普通记忆', planes:'平面', tblHead1:'写入平面', tblHead2:'条数 / 状态',
        recall:'召回', keyword:'关键词', keywordPh:'输入关键词…', go:'查', none:'暂无数据', noHit:'没有匹配的记忆', searchError:'检索失败：', loading:'检索中…', hits:(n,tot)=>`命中 ${n} 条（共 ${tot} 条）`,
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
        recall:'Recall', keyword:'Keyword', keywordPh:'type a keyword…', go:'Search', none:'No data', noHit:'No matching memories', searchError:'Search failed: ', loading:'Searching…', hits:(n,tot)=>`${n} hits (of ${tot})`,
        saveMem:'Save to memory', saveVault:'Save to vault',
        vault:'Vault', vaultSub:'Secrets live apart from ordinary memory', filter:'Filter', filterPh:'ident or purpose…', filterBtn:'Filter',
        vaultCount:(shown,total)=>`${total} total, ${shown} shown`, vaultEmpty:'Vault is empty',
        plane:'Plane', titleField:'Title', bodyField:'Body', readWhen:'Read when', purpose:'Purpose',
        save:'Save', detail:'Detail', edit:'Edit', cancel:'Cancel', back:'Back',
        total:(n)=>`${n} records`, fail:'Failed: ', needBoth:'Title and body are required', required:'required',
        planes_:{soul:'Principles',rules:'Rules',profile:'Profile',explicit:'Explicit',long_term:'Long-term',episodic:'Episodes'},
        vaultRow:'Vault',
      }
  if (!zh) {
    t.sect = 'Plugin content'
    t.tblHead1 = 'Plane'
    t.tblHead2 = 'Count / state'
    t.vaultSub = 'Credentials are stored separately from ordinary memory'
    t.filterPh = 'Ident or purpose…'
    t.needBoth = 'Required fields are missing or too long'
  }
  const plain = { ...t }
  delete plain.total
  delete plain.hits
  delete plain.vaultCount

  return `<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${t.title}</title>
<style nonce="${scriptNonce}">
:root{--bg:#0d1110;--panel:#141a19;--field:#1a2221;--ink:#e9efee;--muted:#899694;--line:#232c2b;--accent:#5fd3c6;--accent-ink:#04211e;--danger:#f97066}
@media (prefers-color-scheme:light){:root{--bg:#f4f7f6;--panel:#fff;--field:#f1f5f4;--ink:#121817;--muted:#65716f;--line:#e0e7e5;--accent:#0f766e;--accent-ink:#fff;--danger:#c0261d}}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--ink)}
body{font:15px/1.6 -apple-system,system-ui,"PingFang SC","Noto Sans CJK SC",sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:760px;margin:0 auto;padding:18px 16px 72px}
h1{font-size:19px;font-weight:600;margin:0 0 4px}
.sub{color:var(--muted);font-size:13px;margin:0 0 14px}
section{margin-bottom:20px}
.hidden{display:none!important}
.field-spaced{margin-top:12px}
.button-spaced{margin-top:14px}
.sect{font-size:14.5px;font-weight:600;padding-bottom:8px;border-bottom:1px solid var(--line);margin-bottom:12px}
.lab{display:block;font-size:13px;color:var(--muted);margin-bottom:7px}
.stat{display:flex;align-items:baseline;gap:9px;padding:2px 0 12px}
.stat .cap{color:var(--muted);font-size:12.5px}
table.planes{font-size:13px}
table.planes td{padding:7px 0;border-bottom:1px solid var(--line)}
table.planes tr:last-child td{border-bottom:0}
table.planes td.pn{color:var(--muted);width:22%}
table.planes td.pv{color:var(--ink);text-align:left;width:28%;font-variant-numeric:tabular-nums}
table.planes td.pn+td.pv{padding-right:14px}
.big{font-size:34px;font-weight:600;line-height:1.1;font-variant-numeric:tabular-nums;color:var(--accent);letter-spacing:-.02em}
.big.sm{font-size:26px}
table{width:100%;border-collapse:collapse;margin-top:12px;font-size:13.5px}
th{text-align:left;color:var(--muted);font-weight:400;font-size:12.5px;padding:6px 0;border-bottom:1px solid var(--line)}
th:last-child,td:last-child{text-align:right}
td{padding:9px 0;border-bottom:1px solid var(--line);color:var(--ink)}
td:last-child{color:var(--muted);font-variant-numeric:tabular-nums}
tr:last-child td{border-bottom:0}
.fieldrow{display:flex;gap:9px;align-items:flex-start;margin-bottom:10px}
.fieldrow .fieldwrap{flex:1 1 auto;margin-bottom:0}
.fieldrow button{flex:0 0 auto;padding:9px 20px}
.fieldwrap{position:relative;margin-bottom:10px}
input,textarea,select{width:100%;background:var(--field);border:1px solid var(--line);border-radius:11px;padding:9px 12px;color:var(--ink);font:inherit;outline:none}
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
details{border:1px solid var(--line);border-radius:12px;padding:0 14px;margin-bottom:16px;background:var(--panel)}
summary{cursor:pointer;padding:11px 0;font-size:14.5px;list-style:none;display:flex;justify-content:space-between;align-items:center}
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
    <div class="stat"><b class="big" id="total">0</b><span class="cap" id="planeCount"></span></div>
    <table class="planes"><tbody id="ptable"></tbody></table>
  </section>

  <section>
    <div class="sect">${t.recall}</div>
    <div class="fieldrow">
      <div class="fieldwrap"><input id="q" maxlength="120" placeholder="${t.keywordPh}" autocomplete="off"><span class="cnt" id="qcnt">0/120</span></div>
      <button id="go">${t.go}</button>
    </div>
    <div id="results"><div class="hint">${t.none}</div></div>
  </section>

  <details><summary>${t.saveMem}</summary><div class="inner">
    <label class="lab">${t.plane}</label>
    <select id="wp"><option>soul</option><option>rules</option><option>profile</option><option selected>explicit</option><option>long_term</option><option>episodic</option></select>
    <label class="lab field-spaced">${t.titleField}</label><input id="wt">
    <label class="lab field-spaced">${t.bodyField}</label><textarea id="wb"></textarea>
    <label class="lab field-spaced">${t.readWhen}</label><input id="wr">
    <button class="button-spaced" id="wsave">${t.save}</button>
    <div class="err" id="werr"></div>
  </div></details>

  <section>
    <div class="sect">${t.vault}</div>
    <p class="sub">${t.vaultSub}</p>
    <div class="fieldrow">
      <div class="fieldwrap"><input id="vq" maxlength="120" placeholder="${t.filterPh}" autocomplete="off"><span class="cnt" id="vcnt">0/120</span></div>
      <button class="ghost" id="vgo">${t.filterBtn}</button>
    </div>
    <div class="hint" id="vcount"></div>
    <div id="vlist"></div>
  </section>

  <details><summary>${t.saveVault}</summary><div class="inner">
    <label class="lab">标识</label><input id="vi">
    <label class="lab field-spaced">${t.purpose}</label><input id="vp">
    <label class="lab field-spaced">${t.bodyField}</label><textarea id="vb"></textarea>
    <button class="button-spaced" id="vsave">${t.save}</button>
    <div class="err" id="verr"></div>
  </div></details>
</div>

<div id="detail"><div class="inner">
  <div class="dtitle" id="dt"></div>
  <div class="meta" id="dm"></div>
  <div class="body" id="db"></div>
  <div id="de" class="hidden"></div>
  <div class="acts">
    <button class="ghost" id="dback">${t.back}</button>
    <button class="ghost" id="dedit">${t.edit}</button>
    <button id="dsave" class="hidden">${t.save}</button>
    <button class="ghost hidden" id="dcancel">${t.cancel}</button>
  </div>
  <div class="err" id="derr"></div>
</div></div>

<script nonce="${scriptNonce}">
const T = ${JSON.stringify(plain)};
const PLANE_NAMES = ${JSON.stringify(t.planes_)};
const ORDER = ['soul','rules','profile','explicit','long_term','episodic'];
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fmtTotal = (n) => ${JSON.stringify(zh ? '共 ' : '')} + n + ${JSON.stringify(zh ? ' 条' : ' records')};
const fmtHits = (n, tot, loose) => ${JSON.stringify(zh ? '命中 ' : '')} + n + ${JSON.stringify(zh ? ' 条（共 ' : ' hits (of ')} + tot + ${JSON.stringify(zh ? ' 条）' : ')')}
  + (loose ? ${JSON.stringify(zh ? '；整句太严，已放宽成任一词匹配' : '; all-word match was too strict, so any word counts')} : '');
const fmtVault = (shown, total) => ${JSON.stringify(zh ? '共 ' : '')} + total + ${JSON.stringify(zh ? ' 条，显示 ' : ' total, ')} + shown + ${JSON.stringify(zh ? ' 条' : ' shown')};

let D = null, EDITING = false, VAULT_ALL = [], searchEpoch = 0, detailEpoch = 0, vaultReady = false;

async function api(name, body) {
  const opt = body === undefined ? {} : { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body) };
  const r = await fetch('/aurorix/api/' + encodeURIComponent(name), { ...opt, credentials:'same-origin' });
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  if (!r.ok) throw new Error(data?.reason || ('HTTP ' + r.status + (text ? ' ' + text.slice(0, 100) : '')));
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('服务器返回了无效 JSON');
  return data;
}

function renderState(planes, total, statsError, hasVault) {
  planes = planes && typeof planes === 'object' && !Array.isArray(planes) ? planes : {};
  const count = Number.isFinite(Number(total)) ? Number(total) : 0;
  $('total').textContent = statsError ? '—' : count;
  $('planeCount').textContent = statsError ? '' : (ORDER.length + (hasVault ? 1 : 0)) + ${JSON.stringify(zh ? ' 个平面' : ' planes')};
  // 两列并排：一对平面占一行，纵向直接砍半；单数时右半格留空，不补假数据
  const cells = ORDER.map((k) => [esc(PLANE_NAMES[k] || k), statsError ? '—' : String(Number(planes[k]) || 0)]);
  if (hasVault) cells.push([${JSON.stringify(zh ? '凭据库' : 'Vault')}, ${JSON.stringify(zh ? '独立保险箱' : 'separate vault')}]);
  const rows = [];
  for (let i = 0; i < cells.length; i += 2) {
    const a = cells[i], b = cells[i + 1] || ['', ''];
    rows.push('<tr><td class="pn">' + a[0] + '</td><td class="pv">' + a[1] + '</td>'
      + '<td class="pn">' + b[0] + '</td><td class="pv">' + b[1] + '</td></tr>');
  }
  $('ptable').innerHTML = rows.join('');
  $('sub').textContent = statsError ? T.fail + statsError : fmtTotal(count);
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

async function refreshOverview(initial = false) {
  const epoch = searchEpoch;
  try {
    const s = await api('state');
    renderState(s.planes, s.total, s.statsError, s.hasCredentialPlane);
    if (initial && epoch === searchEpoch) {
      renderMemoryList($('results'), s.hits, s.listError ? T.fail + s.listError : T.none, (row) => openDetail(row, 'memory'));
    }
  } catch (e) { $('sub').textContent = T.fail + e.message; }
}

async function refreshVault() {
  vaultReady = false;
  try {
    const v = await api('vault-list', {});
    VAULT_ALL = Array.isArray(v.items) ? v.items : [];
    vaultReady = true;
    $('vgo').onclick();
  } catch (e) {
    VAULT_ALL = [];
    $('vcount').textContent = T.fail + e.message;
    $('vlist').textContent = '';
  }
}

async function openDetail(row, kind) {
  const epoch = ++detailEpoch;
  try {
    const d = await api('detail', { id: row.id || row.ident, kind });
    if (!d.ok) throw new Error(d.reason || 'read failed');
    if (epoch !== detailEpoch) return;
    D = d.detail; EDITING = false; show(); $('detail').classList.add('on');
  } catch (e) { if (epoch === detailEpoch) alert(T.fail + e.message); }
}

function show() {
  const isVault = D.kind === 'vault';
  $('dt').textContent = D.title || '—';
  const rows = isVault
    ? [[${JSON.stringify(zh ? '标识' : 'Ident')}, D.id], [T.purpose, D.purpose || '—'], [${JSON.stringify(zh ? '大小' : 'Size')}, (D.bytes || 0) + ' B']]
    : [[T.plane, D.plane || '—'], [${JSON.stringify(zh ? 'ID' : 'ID')}, D.id]];
  $('dm').innerHTML = rows.map(([k, v]) => '<b>' + esc(k) + '</b><span>' + esc(v) + '</span>').join('');
  $('db').textContent = D.body || '';
  $('db').classList.toggle('hidden', EDITING);
  $('de').classList.toggle('hidden', !EDITING);
  if (EDITING) {
    $('de').innerHTML = isVault
      ? '<label class="lab">' + T.purpose + '</label><input id="ep" value="' + esc(D.purpose || '') + '">' +
        '<label class="lab field-spaced">' + T.bodyField + '</label><textarea id="eb">' + esc(D.body || '') + '</textarea>'
      : '<label class="lab">' + T.titleField + '</label><input id="et" value="' + esc(D.title || '') + '">' +
        '<label class="lab field-spaced">' + T.readWhen + '</label><input id="er" value="' + esc(D.readWhen || '') + '">' +
        '<label class="lab field-spaced">' + T.bodyField + '</label><textarea id="eb">' + esc(D.body || '') + '</textarea>';
  } else { $('de').replaceChildren(); }
  $('dedit').classList.toggle('hidden', EDITING);
  $('dsave').classList.toggle('hidden', !EDITING);
  $('dcancel').classList.toggle('hidden', !EDITING);
  $('derr').textContent = '';
}

$('dback').onclick = () => { ++detailEpoch; $('detail').classList.remove('on'); D = null; EDITING = false; $('de').replaceChildren(); for (const id of ['dt','dm','db','derr']) $(id).textContent = ''; };
$('dedit').onclick = () => { EDITING = true; show(); };
$('dcancel').onclick = () => { EDITING = false; show(); };
$('dsave').onclick = async () => {
  if (!D || !EDITING || $('dsave').disabled) return;
  const epoch = detailEpoch;
  const isVault = D.kind === 'vault';
  $('dsave').disabled = true;
  $('dcancel').disabled = true;
  try {
    const r = isVault
      ? await api('vault-save', { ident: D.id, purpose: $('ep').value, body: $('eb').value })
      : await api('save', { id: D.id, title: $('et').value, readWhen: $('er').value, body: $('eb').value, revision: D.revision });
    if (epoch !== detailEpoch) return;
    if (!r.ok) { $('derr').textContent = T.fail + (r.reason || ''); return; }
    D = r.detail; EDITING = false; show();
    if (isVault) refreshVault(); else if ($('q').value.trim()) $('go').onclick(); else refreshOverview(true);
  } catch (e) { if (epoch === detailEpoch) $('derr').textContent = T.fail + e.message; }
  finally { $('dsave').disabled = false; $('dcancel').disabled = false; }
};

$('q').addEventListener('input', () => { $('qcnt').textContent = $('q').value.length + '/120'; });
$('vq').addEventListener('input', () => { $('vcnt').textContent = $('vq').value.length + '/120'; });

$('go').onclick = async () => {
  const q = $('q').value.trim();
  const epoch = ++searchEpoch;
  $('results').textContent = T.loading;
  try {
    const s = await api('search', { query: q });
    if (epoch !== searchEpoch) return;
    renderState(s.planes, s.total, s.statsError, s.hasCredentialPlane);
    const hits = Array.isArray(s.hits) ? s.hits : [];
    if (q === '') { renderMemoryList($('results'), hits, s.listError ? T.fail + s.listError : T.none, (row) => openDetail(row, 'memory')); return; }
    $('results').innerHTML = hits.length === 0 ? '<div class="hint">' + esc(T.noHit) + '</div>'
      : '<div class="hint">' + fmtHits(hits.length, s.searchTotal ?? s.total ?? 0, s.searchLoose === true) + '</div>' + hits.map((r, i) =>
        '<div class="item" data-i="' + i + '">' + DOC + '<div class="txt"><div class="t">' + esc(r.title || '') +
        '</div><div class="m">' + esc((r.plane || '') + ' · ' + String(r.preview || '').slice(0, 90)) + '</div></div><div class="chev">›</div></div>').join('');
    [...$('results').querySelectorAll('.item')].forEach((n) => { n.onclick = () => openDetail(hits[Number(n.dataset.i)], 'memory'); });
  } catch (e) { if (epoch === searchEpoch) $('results').innerHTML = '<div class="err">' + esc(T.searchError + e.message) + '</div>'; }
};
$('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('go').click(); });

$('vgo').onclick = () => {
  if (!vaultReady) return;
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
    $('werr').textContent = ''; $('wt').value = ''; $('wb').value = ''; $('wr').value = ''; refreshOverview();
  } catch (e) { $('werr').textContent = T.fail + e.message; }
};

$('vsave').onclick = async () => {
  const ident = $('vi').value.trim(), body = $('vb').value;
  if (ident === '' || body === '') { $('verr').textContent = T.fail + T.needBoth; return; }
  try {
    const r = await api('vault-save', { ident, purpose: $('vp').value.trim(), body });
    if (!r.ok) { $('verr').textContent = T.fail + (r.reason || ''); return; }
    $('verr').textContent = ''; $('vi').value = ''; $('vp').value = ''; $('vb').value = ''; refreshVault();
  } catch (e) { $('verr').textContent = T.fail + e.message; }
};

refreshOverview(true);
refreshVault();
</script></body></html>`
}

/** 往页面里塞一个侧边栏入口。等 SPA 把导航渲染出来再插，避免插到还没生成的容器里。 */
/**
 * 网页端的入口：插到页面右上角那组操作按钮里，点开是 iframe 弹层。
 *
 * 两步定位，都不依赖宿主每次构建都会变的类名：
 *   1. **按几何位置找那组按钮**——在页面顶部高度范围内、水平靠右的 button，取最右的那个当锚点。
 *      宿主改类名、改层级、改组件结构都不影响，只要"顶部右侧有操作按钮"这个事实还在。
 *   2. **克隆锚点**——沿用宿主自己的 padding、圆角、hover 与图标尺寸，看起来就是原生的一个。
 *      图标只换内容不动容器，所以尺寸和描边粗细自动对齐。
 *
 * 宿主重新渲染会把我们插进去的节点冲掉，所以用 MutationObserver 盯住，掉了就补回去；
 * 同时留一个低频兜底轮询，防止观察器本身也被替换。找不到锚点时退回固定定位，
 * 至少保证入口还在，不会因为宿主改版把功能整个弄丢。
 */
export function floatButtonScript(prefix, title) {
  return `(function(){
  if (window.__AURORIX_ENTRY__) return; window.__AURORIX_ENTRY__ = true;
  var HREF = ${JSON.stringify(prefix + '/')}, NAME = ${JSON.stringify(title)};
  // 到达标记：脚本是否注入、是否跑到挂载、挂在哪个锚点，都能从页面直接读出来。
  // 之前入口不出现时无法区分「没注入」和「注入了但挂不上」，只能猜。
  var SELF = 'aurorix-entry';
  function note(stage){
    if (!document.documentElement) return;
    document.documentElement.setAttribute('data-aurorix-stage', stage);
  }
  note('script');

  var ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H10a2 2 0 0 1 2 2v14a1.5 1.5 0 0 0-1.5-1.5H5.5A1.5 1.5 0 0 1 4 17V5.5Z"/><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2v14a1.5 1.5 0 0 1 1.5-1.5h5A1.5 1.5 0 0 0 20 17V5.5Z"/></svg>';
  var CLOSE = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  // 令牌名必须是宿主真实存在的那一套（--dsw-alias-*），写错的后果不是"样式没生效"
  // 而是落到硬编码的浅色值上：浅色主题下就成了白底白字，按钮存在但看不见。
  // 文字与图标一律走 label-primary；拿不到就继承宿主自身的 color，不写死颜色。
  var CSS = ''
    + '.ax-mask{position:fixed;inset:0;z-index:2147483001;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.42));display:none}'
    + '.ax-mask.ax-on{display:block}'
    + '.ax-panel{position:fixed;z-index:2147483002;display:none;overflow:hidden;'
    + 'border-radius:var(--dsw-radius-panel,14px);background:var(--dsw-alias-bg-layer-2,#17181b);'
    + 'color:var(--dsw-alias-label-primary,inherit);'
    + 'border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));box-shadow:var(--dsw-elevation-prominent,0 24px 64px rgba(0,0,0,.45))}'
    + '.ax-panel.ax-on{display:flex;flex-direction:column}'
    + '.ax-head{display:flex;align-items:center;justify-content:space-between;gap:10px;'
    + 'padding:9px 12px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.22));flex:0 0 auto}'
    + '.ax-title{font:600 13.5px/1.2 -apple-system,system-ui,"PingFang SC",sans-serif;color:inherit}'
    + '.ax-x{display:flex;align-items:center;justify-content:center;width:26px;height:26px;'
    + 'border-radius:var(--dsw-radius-sm,8px);border:0;background:transparent;color:inherit;cursor:pointer;opacity:.7}'
    + '.ax-x:hover{opacity:1;background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}'
    + '.ax-frame{flex:1 1 auto;width:100%;border:0;background:transparent}'
    // 找不到宿主锚点时的退路：固定贴在右上角，样式尽量贴近宿主按钮。
    // color 用 inherit 而不是写死浅色：主题深浅由宿主决定，写死就会在浅色下白底白字。
    + '.ax-fab-fallback{position:fixed;top:12px;right:64px;z-index:2147483000;display:flex;align-items:center;'
    + 'justify-content:center;width:32px;height:32px;padding:0;border-radius:var(--dsw-radius-md,8px);border:0;cursor:pointer;'
    + 'background:transparent;color:var(--dsw-alias-label-primary,inherit);opacity:.72}'
    + '.ax-fab-fallback:hover{opacity:1;background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}'
    + '.ax-fab-fallback svg{width:18px;height:18px}';

  function boot(){
    if (document.querySelector('[data-aurorix-entry]')) return;

    var style = document.createElement('style');
    style.setAttribute('data-aurorix-style','');
    style.textContent = CSS;
    document.head.appendChild(style);

    var mask = document.createElement('div'); mask.className = 'ax-mask';
    var panel = document.createElement('div'); panel.className = 'ax-panel';
    panel.setAttribute('role','dialog'); panel.setAttribute('aria-label', NAME);

    var head = document.createElement('div'); head.className = 'ax-head';
    var ttl = document.createElement('div'); ttl.className = 'ax-title'; ttl.textContent = NAME;
    var x = document.createElement('button'); x.className = 'ax-x'; x.type = 'button';
    x.setAttribute('aria-label','关闭'); x.innerHTML = CLOSE;
    head.appendChild(ttl); head.appendChild(x);
    var frame = document.createElement('iframe'); frame.className = 'ax-frame'; frame.title = NAME;
    panel.appendChild(head); panel.appendChild(frame);
    document.body.appendChild(mask);
    document.body.appendChild(panel);

    var loaded = false;
    function place(){
      // 面板贴着触发按钮的右上角展开，宽度不超过视口
      var vw = window.innerWidth || document.documentElement.clientWidth || 0;
      var r = entry ? entry.getBoundingClientRect() : { right: vw - 64, bottom: 44, top: 0 };
      var vh = window.innerHeight || document.documentElement.clientHeight || 0;
      var w = Math.min(560, vw - 36);
      var h = Math.min(760, vh - 140);
      var left = Math.max(12, Math.min(r.right - w, vw - w - 12));
      panel.style.width = w + 'px';
      panel.style.height = h + 'px';
      panel.style.left = left + 'px';
      panel.style.top = Math.max(12, r.bottom + 8) + 'px';
    }
    function open(){
      if (!loaded) { frame.src = HREF; loaded = true; }
      place();
      mask.classList.add('ax-on'); panel.classList.add('ax-on');
      x.focus();
    }
    function close(){
      mask.classList.remove('ax-on'); panel.classList.remove('ax-on');
      if (entry) entry.focus();
    }
    x.onclick = close;
    mask.onclick = close;
    document.addEventListener('keydown', function(e){
      if (e.key === 'Escape' && panel.classList.contains('ax-on')) close();
    });
    addEventListener('resize', function(){ if (panel.classList.contains('ax-on')) place(); });

    var entry = null;

    // 在页面顶部、水平靠右的按钮里找最右那个当锚点。用几何位置而不是类名：
    // 宿主每次构建都会把类名换成新的哈希，位置关系却一直成立。
    function findAnchor(){
      var best = null, bestRight = -1;
      var all = document.querySelectorAll('button, [role="button"], a[role="button"]');
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (el.hasAttribute('data-aurorix-entry')) continue;
        if (el.closest && el.closest('.ax-panel, .ax-mask')) continue;
        var r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        if (r.top > 90) continue;                        // 只要顶部那一条
        if (r.left < (window.innerWidth || 0) * 0.5) continue;   // 只要右半边
        if (r.right > bestRight) { bestRight = r.right; best = el; }
      }
      return best;
    }

    function makeEntry(anchor){
      // 先试着沿用宿主那个按钮的壳（尺寸、圆角、hover 全部对齐）。
      // 克隆可能失败——宿主控件也可能不是普通 DOM——失败就退回自绘按钮，
      // 入口不能因为"长得不像宿主"就整个不见。
      var el = null;
      if (anchor) {
        try { el = anchor.cloneNode(true); } catch (err) { el = null; }
      }
      if (el) {
        el.removeAttribute('aria-current');
        el.removeAttribute('data-active');
        el.removeAttribute('data-state');
        if (el.className && typeof el.className === 'string') {
          el.className = el.className.replace(/\b(active|selected|open)\b/g, '').trim();
        }
      } else {
        el = document.createElement('button');
        el.className = 'ax-fab-fallback';
      }

      try {
        el.setAttribute('data-aurorix-entry','');
        el.setAttribute('type','button');
        el.setAttribute('aria-label', NAME);
        el.setAttribute('title', NAME);

        // 图标只换内容不动容器，尺寸与描边自动跟宿主对齐
        var svg = el.querySelector('svg');
        if (svg) {
          var box = document.createElementNS('http://www.w3.org/2000/svg','svg');
          box.innerHTML = ICON;
          var next = box.firstChild;
          for (var i = 0; i < svg.attributes.length; i++) {
            var a = svg.attributes[i];
            if (a.name !== 'viewBox') next.setAttribute(a.name, a.value);
          }
          svg.replaceWith(next);
        } else {
          el.innerHTML = ICON;
        }

        // 文字标签留给屏幕阅读器（aria-label），视觉上只显示图标，和宿主那组按钮一致
        var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        var node;
        while ((node = walker.nextNode())) {
          if (node.textContent.trim() === '') continue;
          node.textContent = '';
        }
      } catch (err) {
        // 改壳失败：整块换成一个干净的自绘按钮
        el = document.createElement('button');
        el.className = 'ax-fab-fallback';
        el.setAttribute('data-aurorix-entry','');
        el.setAttribute('aria-label', NAME);
        el.setAttribute('title', NAME);
        el.innerHTML = ICON;
      }

      el.onclick = function(e){ e.preventDefault(); e.stopPropagation(); open(); };
      return el;
    }

    function mount(){
      if (entry && document.contains(entry)) return true;
      var anchor = findAnchor();
      entry = makeEntry(anchor);
      note(anchor ? 'mounted-anchored' : 'mounted-fallback');
      // 放在最右那个按钮之后，成为这一组的最后一个，和宿主自己的排列一致
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(entry, anchor.nextSibling || null);
      else document.body.appendChild(entry);
      return true;
    }

    mount();
    // 宿主重渲染会冲掉我们的节点：盯着 DOM，掉了立刻补回去。
    try {
      new MutationObserver(function(){ mount(); }).observe(document.body, { childList: true, subtree: true });
    } catch (e) {}
    var tries = 0;
    var timer = setInterval(function(){
      mount();
      if (++tries > 150) clearInterval(timer);   // 兜底轮询，防观察器被替换
    }, 400);
  }

  if (document.body) boot();
  else document.addEventListener('DOMContentLoaded', boot);
})();`
}

/** 最大 JSON 请求体：阻止误操作和跨站请求导致的大体量内存占用。 */
const MAX_REQUEST_BYTES = 1024 * 1024
// 单次请求的正文上限：只挡误操作和跨站灌包，不挡正常长记录（库里最长记录约 7300 字）。
const MAX_MEMORY_BODY_CHARS = 200_000
const MAX_VAULT_BODY_BYTES = 512 * 1024
const PREFIX = '/aurorix'

function sendJson(res, status, value) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  })
  res.end(JSON.stringify(value))
}

function readJsonBody(req) {
  const contentType = String(req.headers?.['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase()
  if (contentType !== 'application/json') {
    return Promise.resolve({ ok: false, status: 415, reason: '请求必须使用 application/json' })
  }
  const length = Number(req.headers?.['content-length'])
  if (Number.isFinite(length) && length > MAX_REQUEST_BYTES) {
    req.resume?.()
    return Promise.resolve({ ok: false, status: 413, reason: '请求体超过 1 MiB' })
  }
  return new Promise((resolve) => {
    const chunks = []
    let bytes = 0
    let tooLarge = false
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    req.on('data', (chunk) => {
      if (tooLarge) return
      bytes += chunk.length
      if (bytes > MAX_REQUEST_BYTES) {
        tooLarge = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    })
    req.on('aborted', () => finish({ ok: false, status: 400, reason: '请求未完整到达' }))
    req.on('error', () => finish({ ok: false, status: 400, reason: '读取请求体失败' }))
    req.on('end', () => {
      if (tooLarge) return finish({ ok: false, status: 413, reason: '请求体超过 1 MiB' })
      const raw = Buffer.concat(chunks).toString('utf8')
      let value
      try { value = JSON.parse(raw === '' ? '{}' : raw) } catch {
        return finish({ ok: false, status: 400, reason: 'JSON 格式无效' })
      }
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return finish({ ok: false, status: 400, reason: 'JSON 顶层必须是对象' })
      }
      finish({ ok: true, value })
    })
  })
}

/**
 * 独立构造路由 handler，供真实请求形态的测试复用。
 * 所有页面与 API 请求先通过 dsh 的 connection Host/Origin/会话校验。
 */
export function createWebHandler({ backend, connection }) {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://dsh.invalid')
    const path = url.pathname
    if (typeof connection?.requestRejection !== 'function') {
      sendJson(res, 503, { ok: false, reason: 'dsh connection 服务不可用' })
      return
    }
    const rejection = connection.requestRejection(req)
    if (rejection !== undefined) {
      res.writeHead(rejection, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      })
      res.end(rejection === 403 ? 'forbidden' : 'unauthorized')
      return
    }

    const lang = url.searchParams.get('lang') === 'en' ? 'en' : 'zh-CN'
    const cspNonce = randomBytes(18).toString('base64')
    const csp = `default-src 'none'; script-src 'nonce-${cspNonce}'; style-src 'nonce-${cspNonce}'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'`
    if (path === PREFIX) {
      res.writeHead(308, { location: `${PREFIX}/`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
      res.end()
      return
    }
    if (path === `${PREFIX}/`) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'x-frame-options': 'SAMEORIGIN',
        'content-security-policy': csp,
      })
      res.end(pageHtml(lang, cspNonce))
      return
    }
    if (!path.startsWith(`${PREFIX}/api/`)) {
      sendJson(res, 404, { ok: false, reason: 'not found' })
      return
    }

    const action = path.slice(`${PREFIX}/api/`.length)
    const ok = (value) => sendJson(res, 200, value)
    try {
      if (action === 'state' && req.method === 'GET') {
        const [context, list] = await Promise.all([
          backend.context(),
          backend.list('long_term', { limit: 20 }),
        ])
        ok({
          planes: context.ok ? context.planes : undefined,
          total: context.ok ? context.total : undefined,
          hasCredentialPlane: context.ok && context.hasCredentialPlane === true,
          statsError: context.ok ? undefined : context.reason,
          hits: list.ok ? (list.items ?? []).map((x) => ({ id: x.id, title: x.title, plane: x.plane, preview: x.preview ?? '' })) : [],
          listError: list.ok ? undefined : list.reason,
        })
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'GET, POST', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
        res.end('method not allowed')
        return
      }
      const parsed = await readJsonBody(req)
      if (!parsed.ok) {
        sendJson(res, parsed.status, { ok: false, reason: parsed.reason })
        return
      }
      const body = parsed.value

      if (action === 'search') {
        if (body.query !== undefined && typeof body.query !== 'string') {
          sendJson(res, 400, { ok: false, reason: 'query 必须是字符串' })
          return
        }
        const query = String(body.query ?? '').trim()
        if (query.length > 120) {
          sendJson(res, 400, { ok: false, reason: 'query 最长 120 字符' })
          return
        }
        const [context, result] = await Promise.all([
          backend.context(),
          query === '' ? backend.list('long_term', { limit: 20 }) : backend.search(query, 20),
        ])
        if (!result.ok) {
          sendJson(res, 502, { ok: false, reason: result.reason || '记忆检索失败' })
          return
        }
        ok({
          ok: true,
          planes: context.ok ? context.planes : undefined,
          total: context.ok ? context.total : undefined,
          hasCredentialPlane: context.ok && context.hasCredentialPlane === true,
          statsError: context.ok ? undefined : context.reason,
          searchTotal: result.total ?? result.items.length,
          // 这一轮补过 OR 兜底时告诉页面，让用户知道命中数为什么变多。
          searchLoose: result.loose === true,
          hits: (result.items ?? []).map((x) => ({ id: x.id, title: x.title, plane: x.plane, preview: x.preview ?? '' })),
        })
        return
      }
      if (action === 'vault-list') {
        if (body.query !== undefined && typeof body.query !== 'string') {
          sendJson(res, 400, { ok: false, reason: 'query 必须是字符串' })
          return
        }
        const q = String(body.query ?? '').trim().toLowerCase()
        if (q.length > 120) {
          sendJson(res, 400, { ok: false, reason: 'query 最长 120 字符' })
          return
        }
        const r = await backend.vaultList()
        if (!r.ok) { sendJson(res, 502, { ok: false, items: [], reason: r.reason }); return }
        const items = (r.items ?? [])
          .filter((x) => q === '' || `${x.ident} ${x.purpose}`.toLowerCase().includes(q))
          // The vault API returns metadata only. Project an explicit allow-list so an abook shape change
          // can never accidentally make a secret field visible in this list response.
          .map((x) => ({ ident: String(x.ident ?? ''), purpose: String(x.purpose ?? ''), bytes: Number(x.bytes) || 0, when: String(x.when ?? ''), verified: x.verified === true }))
        ok({ ok: true, total: r.items.length, items })
        return
      }
      if (action === 'write') {
        const plane = body.plane === undefined ? 'explicit' : body.plane
        const title = typeof body.title === 'string' ? body.title.trim() : ''
        const text = typeof body.body === 'string' ? body.body : ''
        const readWhen = typeof body.readWhen === 'string' ? body.readWhen.trim() : ''
        if (typeof plane !== 'string' || !PLANES.includes(plane)) { sendJson(res, 400, { ok: false, reason: '平面名无效' }); return }
        if (title === '' || title.length > 160 || text.trim() === '' || text.length > MAX_MEMORY_BODY_CHARS || readWhen.length > 200) {
          sendJson(res, 400, { ok: false, reason: '标题、正文或读时机为空或超过长度限制' }); return
        }
        const r = await backend.write({ plane, title, body: text, readWhen })
        if (!r.ok) { sendJson(res, 502, { ok: false, reason: r.reason }); return }
        ok({ ok: true, record: r.record })
        return
      }
      if (action === 'detail') {
        if (typeof body.id !== 'string' || body.id.trim() === '' || body.id.length > 256
          || body.id.startsWith('-') || body.id.includes('..') || body.id.includes('/') || body.id.includes('\\')
          || /[\x00-\x1f\x7f]/.test(body.id)) {
          sendJson(res, 400, { ok: false, reason: '记录标识无效' }); return
        }
        if (body.kind === 'vault') {
          // 标识会作为 argv 参数传给 abook：挡掉选项式取值、控制字符与路径穿越。
          if (body.id.startsWith('-') || /[\x00-\x1f\x7f]/.test(body.id) || body.id.includes('..') || body.id.includes('/') || body.id.includes('\\')) {
            sendJson(res, 400, { ok: false, reason: '凭据标识无效' }); return
          }
          const r = await backend.vaultGet(body.id)
          if (!r.ok) { sendJson(res, 404, { ok: false, reason: r.reason }); return }
          ok({ ok: true, detail: { kind: 'vault', id: r.record.ident, title: r.record.ident, purpose: r.record.purpose, body: r.record.body, blocks: [] }, draft: { purpose: r.record.purpose, body: r.record.body } })
          return
        }
        if (body.kind !== undefined && body.kind !== 'memory') { sendJson(res, 400, { ok: false, reason: '详情类型无效' }); return }
        const r = await backend.read(body.id)
        if (!r.ok) { sendJson(res, 404, { ok: false, reason: r.reason }); return }
        const rec = r.record ?? {}
        ok({ ok: true, detail: { kind: 'memory', id: rec.id, title: rec.title, plane: rec.plane, readWhen: rec.read_when ?? '', updated: '', body: rec.content ?? '', revision: rec.revision, blocks: [] }, draft: { title: rec.title, readWhen: rec.read_when ?? '', body: rec.content ?? '' } })
        return
      }
      if (action === 'save') {
        const id = typeof body.id === 'string' ? body.id : ''
        const title = typeof body.title === 'string' ? body.title.trim() : ''
        const text = typeof body.body === 'string' ? body.body : ''
        const readWhen = typeof body.readWhen === 'string' ? body.readWhen.trim() : ''
        const revision = body.revision
        if (typeof body.body !== 'string' || typeof body.readWhen !== 'string' || id.trim() === '' || id.length > 256 || title === '' || title.length > 160 || readWhen.length > 200 || !Number.isSafeInteger(revision) || revision < 1) {
          sendJson(res, 400, { ok: false, reason: '字段无效或超过长度限制' }); return
        }
        const r = await backend.update({ id, title, body: text, readWhen, revision })
        if (!r.ok) { sendJson(res, 409, { ok: false, reason: r.reason }); return }
        const rec = r.record ?? {}
        ok({ ok: true, detail: { kind: 'memory', id: rec.id, title: rec.title, plane: rec.plane, readWhen: rec.read_when ?? '', updated: '', body: rec.content ?? '', revision: rec.revision, blocks: [] }, draft: { title: rec.title, readWhen: rec.read_when ?? '', body: rec.content ?? '' } })
        return
      }
      if (action === 'vault-save') {
        const ident = typeof body.ident === 'string' ? body.ident.trim() : ''
        const purpose = typeof body.purpose === 'string' ? body.purpose.trim() : ''
        const secret = typeof body.body === 'string' ? body.body : ''
        if (ident === '' || ident.startsWith('-') || /[\x00-\x1f\x7f]/.test(ident) || ident.includes('..') || ident.includes('/') || ident.includes('\\') || ident.length > 160 || purpose === '' || purpose.length > 200 || secret.trim() === '' || Buffer.byteLength(secret, 'utf8') > MAX_VAULT_BODY_BYTES) {
          sendJson(res, 400, { ok: false, reason: '保险箱标识、用途或正文为空或超过长度限制' }); return
        }
        const r = await backend.vaultPut({ ident, purpose, body: secret })
        if (!r.ok) { sendJson(res, 502, { ok: false, reason: r.reason }); return }
        const g = await backend.vaultGet(ident)
        if (!g.ok) { sendJson(res, 502, { ok: false, reason: g.reason }); return }
        const rec = g.record
        ok({ ok: true, detail: { kind: 'vault', id: rec.ident, title: rec.ident, purpose: rec.purpose, body: rec.body, blocks: [] }, draft: { purpose: rec.purpose, body: rec.body } })
        return
      }
      sendJson(res, 404, { ok: false, reason: 'unknown action' })
    } catch (err) {
      sendJson(res, 500, { ok: false, reason: String(err?.message ?? err) })
    }
  }
}

/**
 * 把 Web 面板挂进 dsh Web。webServer 路由不自带认证，因此 connection 服务缺失时 fail closed。
 */
export function attachWeb(ctx, { backend }) {
  ctx.inject(['webServer', 'connection'], (webCtx) => {
    const dispose = webCtx.effect(() => webCtx.webServer.register({
      kind: 'prefix',
      path: PREFIX,
      handler: createWebHandler({ backend, connection: webCtx.connection }),
    }), 'dsh-aurorix-agentbook: web route')
    // 挂在 webCtx 上只为与 client-connection / api-remote-access / client-modules 三个
    // 自带插件保持一致。A/B 实测（1.8.4 挂根 ctx、1.8.5 挂 webCtx）注入条数都是 1，
    // Cordis 的事件会广播到整棵树——所以这里不是入口不出现的根因，别再往这儿找。
    const off = webCtx.effect(() => webCtx.on('webserver/index-inject', (table) => {
      table.push({ kind: 'script', placement: 'body-end', text: floatButtonScript(PREFIX, PAGE_TITLE) })
    }), 'dsh-aurorix-agentbook: entry injection')
    return () => {
      try { dispose() } catch {}
      try { off() } catch {}
    }
  })
}
