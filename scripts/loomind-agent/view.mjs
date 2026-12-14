import { mountDesk } from "./desk.mjs";

export function renderPage(mode, view = null) {
  const payload = JSON.stringify({ mode, view }).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Loomind · 决策审阅</title>
<style>
* {box-sizing:border-box}
:root {color-scheme:light; --ink:#191f26; --dim:#626d7b; --line:#e2e6e9; --teal:#096957; --pale:#e2f5ee; --blue:#2455bf; --amber:#965313; color:var(--ink); font:14px/1.5 Inter,"Segoe UI",system-ui,sans-serif; background:white}
body,h1,h2,h3,p {margin:0}
body {display:flex; flex-direction:column; height:100dvh; min-height:450px}
button,select,input {font:inherit; color:inherit; accent-color:var(--teal)}
button,select {border:1px solid var(--line); border-radius:8px; background:white; padding:7px 12px; font-weight:550; font-size:13px; white-space:nowrap; cursor:pointer}
button:hover:not(:disabled),select:hover {background:#f4f6f7; border-color:#ced4da}
button:disabled {opacity:.5;cursor:not-allowed}
:focus-visible {outline:3px solid #508af7;outline-offset:1px}
[hidden] {display:none!important}
.row {display:flex; align-items:center; gap:8px; min-width:0}
.spread {justify-content:space-between}
.stack {display:flex;flex-direction:column;gap:12px;min-width:0}
.primary, .primary:hover:not(:disabled) {background:var(--teal); border-color:var(--teal); color:white}
.primary:hover:not(:disabled) {background:#054c40}
.plain {border-color:transparent; color:var(--dim); background:transparent}
.muted,small,summary {color:var(--dim); font-size:12px}
small {display:block}
strong {font-weight:640}
hr {border:none;border-top:1px solid var(--line);margin:6px 0}
h1 {font-size:17px; letter-spacing:-.3px; font-weight:650; white-space:nowrap; overflow:hidden; text-overflow:ellipsis}
h2 {font-size:17px;line-height:1.4;overflow-wrap:anywhere}
h3 {font-size:14px}
header {display:flex;align-items:center;gap:16px;padding:14px 22px;border-bottom:1px solid var(--line)}
.brand {font:600 21px Georgia,serif;letter-spacing:-.8px;gap:9px}
.brand i {display:grid;place-items:center;background:#101216;color:white;width:34px;height:34px;border-radius:9px; font:italic 18px Georgia,serif; letter-spacing:-1px;box-shadow:inset 0 0 0 2px #101216,inset 0 0 0 3px #42454b}
#identity {border-left:1px solid var(--line); padding-left:16px; font-weight:600; color:#4a5562;white-space:nowrap}
#document {max-width:min(40vw,460px);min-width:0;overflow:hidden;text-overflow:ellipsis}
#actions {margin-left:auto}
#notice {background:#eaf7f1; color:#175949; font-size:13px; padding:10px 22px; overflow-wrap:anywhere;display:flex;align-items:center;justify-content:space-between;gap:12px}
#notice.alert,.stale,.missing {background:#fff1dc; color:#91510f}
#empty {margin:auto; max-width:430px;padding:36px; text-align:center; line-height:1.8}
#empty h2 {font-size:22px; margin-bottom:10px}
main {flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) clamp(352px,30vw,420px)}
article {display:flex;flex-direction:column;min-height:0;min-width:0;background:#f6f8f9}
.toolbar {padding:14px 20px; border-bottom:1px solid var(--line); background:white;gap:12px;flex-wrap:wrap}
.toolbar>div {max-width:100%}
.toolbar select {max-width:150px;text-overflow:ellipsis}
.tag {display:inline-flex;align-items:center;flex:none;font-size:11.5px;line-height:20px;font-weight:600;border-radius:5px;padding:1px 7px;white-space:nowrap}
.neutral,.none {color:#5c6775;background:#edf0f3}
.unbound,.bound {background:#eaf0ff;color:#284fa1}
.good,.reviewed {color:var(--teal);background:var(--pale)}
.switch {border-radius:9px;padding:3px;background:#f0f2f4;display:flex;gap:2px}
.switch button {padding:4px 10px;border:1px solid transparent;font-size:12px;background:transparent;color:var(--dim);border-radius:6px}
.switch button[aria-pressed=true] {background:white;color:var(--ink);border-color:#dfe3e8;box-shadow:0 1px 3px #121d3020}
#work {flex:1;position:relative;min-height:0;overflow:hidden;background-image:radial-gradient(circle, #c6ced784 .85px,transparent .95px);background-size:20px 20px}
#canvas {position:absolute;inset:0;overflow:hidden;cursor:grab;touch-action:none}
#canvas.drag {cursor:grabbing}
#graph {position:absolute;top:0;left:0;transform-origin:0 0}
#graph img {width:100%;height:100%;display:block;pointer-events:none;user-select:none}
#graph button {position:absolute;border:2px solid transparent;background:transparent;padding:0;border-radius:10px}
#graph button:hover,#graph .focused {border-color:#4678ce;box-shadow:0 0 0 4px #3971e221;background:#2864f207}
#graph .affected:not(.focused) {border:2px dashed var(--teal);box-shadow:0 0 0 3px #0d88791a}
#graph .warning:after {content:"!";position:absolute;right:-7px;top:-8px;background:#ad570d;color:#fff;font-size:12px;border-radius:50%;width:18px;height:18px}
#zoom {position:absolute;bottom:18px;left:20px;gap:0;border-radius:10px;box-shadow:0 3px 10px #182c4510;border:1px solid var(--line);background:white;padding:3px}
#zoom button {border:none;padding:5px 9px;min-width:32px;font-size:16px}
#zoom #fit {font-size:12px; min-width:54px;font-variant-numeric:tabular-nums}
#zoom #fitAll {font-size:12px;border-left:1px solid var(--line);border-radius:0}
#canvasHint {position:absolute;bottom:28px;right:20px;pointer-events:none}
#outline {position:absolute;inset:0;overflow:auto;background:white;padding:18px}
#outline input {display:block;position:sticky;top:0;background:white;border:1px solid var(--line);border-radius:8px;padding:9px 14px;width:100%;margin-bottom:14px;z-index:1}
#outline button,.entry {display:flex;gap:10px;align-items:center;text-align:left;white-space:normal;overflow-wrap:anywhere;border-color:transparent}
#outline button[aria-expanded] {justify-content:center;padding:5px;width:26px;flex:none}
#outline .focused {background:#e7effe;color:var(--blue)}
#outline .entry {flex:1;min-width:0}
footer {display:flex;align-items:center;justify-content:space-between;padding:10px 20px;gap:8px;flex-wrap:wrap;border-top:1px solid var(--line);background:white;color:var(--dim);font-size:12px}
aside {display:flex;flex-direction:column;min-height:0;min-width:0;border-left:1px solid var(--line)}
nav {border-bottom:1px solid var(--line);gap:20px;padding:0 20px;display:flex}
nav button {padding:18px 4px 15px;border:0; border-bottom:3px solid transparent; color:var(--dim);border-radius:0;font-size:14px}
nav button[aria-pressed=true] {border-bottom-color:var(--teal);color:var(--teal)}
#panel {flex:1;overflow:auto;padding:20px;overflow-wrap:anywhere}
#panel>*+* {margin-top:14px}
.change {border:1px solid var(--line);border-radius:12px;padding:14px;gap:10px}
.change.picked {border-color:#afcfc7;background:#f8fcfb}
.change label {align-items:flex-start;cursor:pointer}
.change input {flex:none;margin:2px 1px 0 0;width:17px;height:17px}
.change .target {white-space:normal;line-height:1.4;text-align:left;overflow-wrap:anywhere;padding:0;border:0;background:transparent;color:var(--blue);font-size:12px}
del,ins,blockquote,.note,pre {display:block;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px; padding:9px 12px;margin:0;border-radius:7px}
del {background:#fff0ef;color:#943c36}
ins {background:var(--pale);color:var(--teal);text-decoration:none}
blockquote,.note,pre {background:#f2f5f7}
blockquote {border-left:3px solid #84a0ca;border-radius:0 6px 6px 0}
summary {cursor:pointer}
pre {font-size:12px;max-height:240px;overflow:auto;margin-top:8px}
.row a, a {color:var(--blue)}
.entry .tag {margin-left:auto}
#decision {padding:16px 20px;border-top:1px solid var(--line);background:white}
#decision .primary {flex:1;padding-block:10px}
#decision p {font-size:12px; color:var(--dim);margin-bottom:10px}
.count {font-size:22px;letter-spacing:-.6px;font-weight:650;font-variant-numeric:tabular-nums}
.counter {flex:1}
.callout {color:#75400c;background:#fff5df;border-radius:8px;font-size:13px;padding:10px 14px}
dialog {border:0;border-radius:16px;width:min(410px,90%);box-shadow:0 18px 80px #191f2636;padding:24px;color:inherit}
dialog::backdrop {background:#13233555}
dialog p {color:var(--dim);margin:14px 0 22px;white-space:pre-wrap;overflow-wrap:anywhere}
dialog .row {justify-content:flex-end}
@media(max-width:1040px){#canvasHint,.brand span {display:none}.toolbar {padding:12px}header {padding:12px;gap:10px}#identity {padding-left:10px}#actions {gap:4px}#actions button {padding:7px 9px}}
@media(max-width:760px){body {min-height:550px}header {flex-wrap:wrap;gap:9px} #document {order:3;max-width:100%;width:100%}#identity {border:0;padding:0;font-size:13px}.brand i {width:28px;height:28px;font-size:15px}#actions button {font-size:12px;padding:6px}main {display:flex;flex-direction:column;overflow:auto}article {flex:none;height:max(315px,48dvh)}aside {border:none;border-top:1px solid var(--line);flex:1;min-height:350px}h1 {max-width:46vw;font-size:15px}.toolbar {padding:9px 12px;gap:8px}.toolbar select {max-width:35vw}#panel {padding:14px}nav button {padding:11px 4px}#decision {padding:10px 14px}#zoom {left:12px;bottom:10px}footer {padding:7px 12px}#hash {display:none}}
@media(max-width:450px){#identity {display:none}#actions {gap:2px}#actions button {padding:6px 9px}.toolbar>div:last-child {width:100%;justify-content:space-between}#panel .row {flex-wrap:wrap}#panel label {flex-wrap:nowrap}.switch button {padding:4px 8px}.toolbar {gap:6px}}
</style></head><body>
<header>
  <div class="row brand"><i>Lm</i><span>Loomind</span></div>
  <div id="identity">决策审阅</div>
  <select hidden id="document" aria-label="选择本机导图或提案"></select>
  <div id="actions" class="row"><span class="tag neutral">只读预览</span></div>
</header>
<div id="notice" role="status" hidden><span></span><button class="plain" aria-label="关闭提示">×</button></div>
<section id="empty"><h2>正在载入决策图…</h2><p class="muted"></p></section>
<main hidden>
  <article>
    <div class="row spread toolbar">
      <div class="row"><h1></h1><span id="revision" class="neutral tag"></span><select id="sheet" aria-label="工作表" hidden></select></div>
      <div class="row"><div id="compare" class="switch" hidden><button id="before">当前版本</button><button id="after">拟议版本</button></div>
        <div class="switch"><button id="tree">导图</button><button id="list">大纲</button></div></div>
    </div>
    <div id="work">
      <div id="canvas"><div id="graph"></div><div id="zoom" class="row"><button id="out" aria-label="缩小">−</button><button id="fit" title="重置缩放">100%</button><button id="in" aria-label="放大">+</button><button id="fitAll">适应画布</button></div><small id="canvasHint">拖动平移 · 点节点查依据</small></div>
      <div id="outline" hidden></div>
    </div>
    <footer><span id="summary"></span><span id="hash"></span></footer>
  </article>
  <aside><nav><button id="changes">变更</button><button id="evidence">依据</button></nav><div id="panel"></div><div id="decision" hidden></div></aside>
</main>
<dialog><h2></h2><p></p><form method="dialog" class="row"><button value="cancel" autofocus>取消</button><button class="primary" value="ok"></button></form></dialog>
<script type="application/json" id="payload">${payload}</script><script>(${mountDesk.toString()})();</script></body></html>`;
}
