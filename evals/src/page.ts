/** The page `pnpm evals watch` serves. */
export const PAGE = String.raw`<!doctype html>
<html><head><meta charset="utf-8"><title>Evals</title>
<style>
:root{color-scheme:light dark;--bg:#fbfbfa;--fg:#1d1d1f;--mute:#6e6e73;--line:#e4e4e2;--card:#fff;--good:#1f8a4c;--bad:#c4321f;--warn:#b26b00;--run:#2563eb}
@media (prefers-color-scheme:dark){:root{--bg:#161616;--fg:#ececec;--mute:#9a9a9a;--line:#2c2c2c;--card:#1e1e1e}}
body{margin:0;font:13px/1.45 -apple-system,BlinkMacSystemFont,"Inter",sans-serif;background:var(--bg);color:var(--fg)}
main{max-width:1100px;margin:0 auto;padding:20px}
h1{font-size:16px;margin:0 0 14px}
.run{background:var(--card);border:1px solid var(--line);border-radius:10px;margin-bottom:16px;overflow:hidden}
.head{display:flex;gap:12px;align-items:baseline;padding:10px 14px;border-bottom:1px solid var(--line)}
.head b{font-size:14px}.mute{color:var(--mute)}
.bar{height:4px;background:var(--line)}.bar i{display:block;height:100%;background:var(--run)}
table{width:100%;border-collapse:collapse}
td,th{padding:6px 14px;text-align:left;border-bottom:1px solid var(--line);white-space:nowrap}
th{font-weight:500;color:var(--mute);font-size:12px}
tr:last-child td{border-bottom:0}
td.wide{white-space:normal;color:var(--mute);max-width:420px}
.pill{display:inline-block;padding:1px 8px;border-radius:99px;font-size:12px;font-weight:500;border:1px solid currentColor}
.queued,.waiting{color:var(--mute)}.setup,.grading{color:var(--warn)}.agent{color:var(--run)}
.pass{color:var(--good)}.fail,.error{color:var(--bad)}.skipped,.stopped{color:var(--mute)}
.num{font-variant-numeric:tabular-nums;text-align:right}
nav{display:flex;gap:4px;align-items:center;margin-bottom:16px}
nav a{padding:5px 12px;border-radius:7px;color:var(--mute);text-decoration:none;font-weight:500}
nav a[aria-current=page]{background:var(--card);color:var(--fg);box-shadow:0 0 0 1px var(--line)}
nav a:focus-visible{outline:2px solid var(--run)}
nav span{margin-left:auto}
.scroll{overflow-x:auto}
#results td{vertical-align:top}
#results td.case{white-space:normal;min-width:200px;max-width:260px}
.small{font-size:12px;color:var(--mute)}
td a,#attempt p a{color:var(--run);text-decoration:none}td a:hover{text-decoration:underline}
#ahead{border-radius:10px 10px 0 0;position:sticky;top:0;background:var(--card);z-index:1;flex-wrap:wrap}
#attempt .run{overflow:visible}
.item{padding:7px 14px;border-bottom:1px solid var(--line)}
.says{white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px;max-width:76ch}
summary{display:flex;gap:8px;align-items:baseline;cursor:pointer;list-style:none}
summary::-webkit-details-marker{display:none}
summary .what{overflow-wrap:anywhere}summary .time{margin-left:auto;font-variant-numeric:tabular-nums}
.mark{width:12px;flex:none}.item.running .mark{color:var(--run)}.item.ok .mark{color:var(--good)}.item.failed .mark,.item.end.failed{color:var(--bad)}
.item ul{margin:6px 0 6px 20px;padding-left:14px;overflow-wrap:anywhere}.item ul:empty{display:none}
.item pre{margin:6px 0 4px 20px;padding:10px;max-height:320px;overflow:auto;background:var(--bg);border:1px solid var(--line);border-radius:6px;font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}
#feed:has(+#now:empty) .item:last-child{border-bottom:0}
#now{padding:10px 14px}#now:empty{display:none}
#jump{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);padding:7px 16px;border-radius:99px;border:0;background:var(--run);color:#fff;font:inherit;font-weight:500;cursor:pointer}
[hidden]{display:none!important}
</style></head><body><main><nav><a href="#runs">Runs</a><a href="#results">Results</a><span class="mute" id="t"></span></nav><div id="runs"></div><div id="results" hidden></div><div id="attempt" hidden><p><a href="#runs">← All runs</a></p><section class="run"><div class="head" id="ahead"></div><div id="feed"></div><div class="mute" id="now" role="status"></div></section><button id="jump" hidden>New activity ↓</button></div></main>
<script>
const s=ms=>ms==null?'':ms<60000?Math.round(ms/1000)+'s':Math.floor(ms/60000)+'m '+Math.round(ms%60000/1000)+'s';
const esc=v=>String(v??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const diff=l=>{
  if(!l)return '';
  const d=l.agent-l.real;
  return '<span title="Plus '+l.tests+' lines of tests, not counted">'+(d>0?'+'+d:d<0?'−'+-d:'same')+' <span class="small">('+l.agent+' vs '+l.real+')</span></span>';
};
const names={oracle:'Case check: real fix, no model',nop:'Case check: no change, no model'};
const id=x=>document.getElementById(x);
const link=(r,x)=>'#attempt/'+encodeURIComponent(r.label)+'/'+encodeURIComponent(x.name);
// A clock the page keeps itself: data-from is when it started.
const clock=from=>'<span data-from="'+from+'">'+s(Date.now()-from)+'</span>';
let runs=[];
const stateOf=(r,x)=>x.phase==='done'?x.verdict:r.state==='running'?x.phase:'stopped';
const timeOf=(r,x,phase,ms)=>r.state==='running'&&x.phase===phase&&x.phaseAt?clock(x.phaseAt):s(ms);
function runHtml(r){
  const a=r.attempts,done=a.filter(x=>x.phase==='done'),pass=done.filter(x=>x.verdict==='pass').length;
  const cost=a.reduce((t,x)=>t+(x.costUsd||0),0);
  const live=r.state==='running';
  const rows=a.map(x=>{
    const state=stateOf(r,x);
    const model=r.agent==='loop'?timeOf(r,x,'agent',x.durationMs):'–';
    const what=live&&x.phase==='agent'?(x.lastTool?'last: '+esc(x.lastTool):'thinking…'):x.detail?esc(x.detail):'';
    const started=r.agent==='loop'&&['agent','grading','done'].includes(x.phase);
    return '<tr><td>'+(started?'<a href="'+esc(link(r,x))+'">'+esc(x.caseId)+'</a>':esc(x.caseId))+'</td><td>'+esc(x.model)+(a.some(y=>y.attempt>1)?' #'+x.attempt:'')+'</td>'+
      '<td><span class="pill '+state+'">'+state+'</span></td><td class="num">'+timeOf(r,x,'waiting',x.waitMs)+'</td>'+
      '<td class="num">'+timeOf(r,x,'setup',x.setupMs)+'</td><td class="num">'+model+'</td><td class="num">'+(x.toolCalls??'')+'</td>'+
      '<td class="num">'+(x.costUsd!=null?'$'+x.costUsd.toFixed(2):'')+'</td><td class="num">'+diff(x.lines)+'</td><td class="wide">'+what+'</td></tr>'}).join('');
  return '<div class="head"><b>'+esc(r.label)+'</b><span class="mute">'+esc(names[r.agent]||r.agent)+'</span>'+
    '<span>'+pass+'/'+done.length+' passed of '+a.length+'</span><span class="mute">$'+cost.toFixed(2)+'</span>'+
    '<span class="mute">'+(r.finishedAt?'finished '+s(r.finishedAt-r.startedAt)+' total':live?'running '+clock(r.startedAt):'stopped'+(r.stoppedAt?' after '+s(r.stoppedAt-r.startedAt):''))+'</span></div>'+
    '<div class="bar"><i style="width:'+(100*done.length/a.length)+'%"></i></div>'+
    '<div class="scroll"><table><tr><th>Case</th><th>Model</th><th>State</th><th class="num" title="Behind other attempts\' installs">Waited</th><th class="num">Setup</th><th class="num" title="How long the agent ran">Agent time</th><th class="num">Tools</th><th class="num">Cost</th><th class="num" title="Lines added plus removed by a passing change, compared with the real fix. Tests are left out of both.">Lines vs real fix</th><th></th></tr>'+rows+'</table></div>';
}
// Rows are swapped one at a time, so a click or a selection elsewhere in the run survives an update.
function drawRun(r){
  const old=[...id('runs').children].find(x=>x.dataset.label===r.label);
  if(!old)return;
  const fresh=document.createElement('section');fresh.innerHTML=runHtml(r);
  const from=[...fresh.querySelectorAll('tr')],to=[...old.querySelectorAll('tr')];
  if(from.length!==to.length){old.innerHTML=fresh.innerHTML;return}
  from.forEach((t,i)=>{if(t.innerHTML!==to[i].innerHTML&&!to[i].contains(document.activeElement))to[i].innerHTML=t.innerHTML;
    else if(t.innerHTML!==to[i].innerHTML)[...t.cells].forEach((c,j)=>{if(j)to[i].cells[j].innerHTML=c.innerHTML})});
  for(const q of ['.head','.bar'])old.querySelector(q).innerHTML=fresh.querySelector(q).innerHTML;
}
function drawRuns(){
  id('runs').innerHTML=runs.map(r=>'<section class="run" data-label="'+esc(r.label)+'">'+runHtml(r)+'</section>').join('')||'<p class="mute">No runs yet.</p>';
}

// One attempt's feed.
let feed=new Map(),loaded=false;
const route=()=>{const m=/^#attempt\/([^/]+)\/([^/]+)$/.exec(location.hash);return m&&{run:decodeURIComponent(m[1]),name:decodeURIComponent(m[2])}};
function shown(){const r=route(),run=r&&runs.find(x=>x.label===r.run);return {run,x:run&&run.attempts.find(a=>a.name===r.name)}}
function drawAttempt(){
  const {run,x}=shown();
  const headed=x?'<b>'+esc(x.caseId)+'</b><span>'+esc(x.model)+'</span><span class="pill '+stateOf(run,x)+'">'+stateOf(run,x)+'</span>'+
    '<span class="mute">'+(timeOf(run,x,'agent',x.durationMs)||'')+'</span><span class="mute">'+(x.toolCalls??0)+(x.toolCalls===1?' tool call':' tool calls')+'</span>'+
    (x.costUsd!=null?'<span class="mute">$'+x.costUsd.toFixed(2)+'</span>':'')+'<span class="mute">'+esc(run.label)+'</span>':
    '<span class="mute">This attempt isn\'t in the latest runs.</span>';
  if(id('ahead').innerHTML!==headed)id('ahead').innerHTML=headed;
  const last=[...feed.values()].pop();
  const live=x&&run.state==='running'&&x.phase==='agent';
  const busy=last&&(last.kind==='message'||last.state==='running');
  id('now').textContent=!loaded?'Loading…':live?(busy?'':'Waiting for the model…'):
    x&&run.state==='running'&&x.phase==='grading'?'Running the hidden tests…':
    x&&x.phase==='done'?'Result: '+x.verdict+(x.detail?' ('+x.detail+')':''):feed.size?'':'Nothing recorded.';
}
function itemEl(i){
  const el=document.createElement('div');el.className='item '+i.kind+' '+(i.state||'');el.dataset.id=i.id;
  if(i.kind==='message'){el.innerHTML='<div class="says"></div>'}
  else if(i.kind==='tool'){el.innerHTML='<details><summary><span class="mark"></span><span class="what"></span><span class="small tool"></span><span class="small time"></span></summary><ul class="small"></ul><pre></pre></details>'}
  fill(el,i);return el;
}
function fill(el,i){
  el.className='item '+i.kind+' '+(i.state||'');
  if(i.kind==='message'){el.firstChild.textContent=i.text;return}
  if(i.kind==='end'){el.textContent=i.text+(i.ms!=null?' after '+s(i.ms):'');return}
  const q=c=>el.querySelector(c);
  q('.mark').textContent={running:'●',ok:'✓',failed:'✕'}[i.state]||'';
  q('.mark').title=i.state||'';
  q('.what').textContent=i.text||i.tool;
  q('.tool').textContent=i.text&&i.tool!=='run_script'?i.tool:'';
  q('.time').innerHTML=i.state==='running'?(i.at?clock(i.at):''):i.ms!=null?(i.ms<1000?'<1s':s(i.ms)):'';
  q('ul').innerHTML=(i.steps||[]).map(x=>'<li>'+esc(x)+'</li>').join('');
  const pre=q('pre'),end=pre.scrollHeight-pre.scrollTop-pre.clientHeight<30;
  pre.textContent=i.output||'';pre.hidden=!i.output;if(end)pre.scrollTop=pre.scrollHeight;
}
const atEnd=()=>innerHeight+scrollY>=document.body.scrollHeight-80;
function follow(was){if(was)scrollTo(0,document.body.scrollHeight);id('jump').hidden=was}
function setFeed(items){
  const was=!loaded||atEnd();loaded=true;
  feed=new Map(items.map(i=>[i.id,i]));
  id('feed').replaceChildren(...items.map(itemEl));drawAttempt();
  follow(was&&shown().run?.state==='running');if(shown().run?.state!=='running')id('jump').hidden=true;
}
function setItem(i){
  const was=atEnd(),el=[...id('feed').children].find(x=>x.dataset.id===i.id);
  feed.set(i.id,i);
  if(el)fill(el,i);else id('feed').append(itemEl(i));
  drawAttempt();
  if(was)follow(true);else if(!el)id('jump').hidden=false;
}

let source,finished='';
const status=t=>{id('t').textContent=t};
function onRuns(){
  status('Live');
  if(tab()==='attempt')drawAttempt();
  // Results come from finished attempts, so they only change when one finishes.
  const now=runs.map(r=>r.label+r.attempts.filter(x=>x.phase==='done').length+r.state).join();
  if(now!==finished){finished=now;if(tab()==='results')results()}
}
function connect(){
  source?.close();
  const r=route();
  source=new EventSource('/api/events'+(r?'?run='+encodeURIComponent(r.run)+'&attempt='+encodeURIComponent(r.name):''));
  const on=(n,f)=>source.addEventListener(n,e=>f(JSON.parse(e.data)));
  on('runs',d=>{runs=d;drawRuns();onRuns()});
  on('run',d=>{runs=runs.map(r=>r.label===d.label?d:r);drawRun(d);onRuns()});
  on('feed',setFeed);on('item',setItem);
  source.onerror=offline;
}
setInterval(()=>{for(const e of document.querySelectorAll('[data-from]'))e.textContent=s(Math.max(0,Date.now()-e.dataset.from))},1000);
const offline=()=>{document.getElementById('t').textContent='Not connected, retrying. Start it with pnpm evals watch.'};
const med=xs=>{xs=xs.filter(x=>x!=null).sort((a,b)=>a-b);const m=xs.length>>1;return xs.length?(xs.length%2?xs[m]:(xs[m-1]+xs[m])/2):null};
const n=v=>v==null?'–':String(Math.round(v*10)/10);
const usd=v=>v==null?'–':'$'+v.toFixed(2);
const pill=v=>'<span class="pill '+v+'">'+v+'</span>';
async function results(){
  let d;try{d=await (await fetch('/api/results')).json()}catch{offline();return}
  const judged=c=>c.attempts>c.errors;
  const refs=Object.fromEntries(d.cases.map(c=>[c.id,c.referenceLines]));
  // Medians only compare models over cases every one of them has a verdict on.
  const ran=d.models.filter(m=>d.cells.some(c=>c.model===m.key&&judged(c)));
  const shared=new Set(d.cases.map(c=>c.id).filter(id=>ran.every(m=>d.cells.some(c=>c.model===m.key&&c.caseId===id&&judged(c)))));
  const models=d.models.map(m=>{
    const all=d.cells.filter(c=>c.model===m.key&&judged(c)),cs=all.filter(c=>shared.has(c.caseId));
    const ratio=med(cs.filter(c=>refs[c.caseId]&&c.linesChanged!=null).map(c=>c.linesChanged/refs[c.caseId]));
    const passed=all.reduce((t,c)=>t+c.passes,0),tries=all.reduce((t,c)=>t+c.attempts-c.errors,0);
    return '<tr><td>'+esc(m.name)+'</td><td class="num">'+(tries?passed+'/'+tries:'–')+'</td><td class="num">'+all.length+'/'+d.cases.length+'</td>'+
      '<td class="num">'+(s(med(cs.map(c=>c.ms)))||'–')+'</td><td class="num">'+(s(med(cs.map(c=>c.llmWaitMs)))||'–')+'</td>'+
      '<td class="num">'+n(med(cs.map(c=>c.turns)))+'</td><td class="num">'+n(med(cs.map(c=>c.tools)))+'</td>'+
      '<td class="num">'+usd(med(cs.map(c=>c.costUsd)))+'</td><td class="num">'+(ratio==null?'–':ratio.toFixed(1)+'×')+'</td></tr>'}).join('');
  const cell=c=>{
    if(!c)return '<td class="small">Not run</td>';
    const v=!judged(c)?'error':c.passes===c.attempts-c.errors?'pass':'fail';
    const tip=[c.label,new Date(c.at).toLocaleString(),c.effort&&'effort '+c.effort,c.error].filter(Boolean).join(' · ');
    return '<td title="'+esc(tip)+'">'+pill(v)+(c.attempts>1?' <span class="small">'+c.passes+'/'+c.attempts+'</span>':'')+
      (judged(c)?'<div>'+s(c.ms)+' · '+usd(c.costUsd)+'</div><div class="small">'+n(c.turns)+' turns · '+n(c.tools)+' tools</div><div class="small">'+n(c.linesChanged)+' lines</div>':'')+
      (c.outdated?'<div class="small">Case edited since</div>':'')+'</td>'};
  const rows=d.cases.map(k=>{
    const good=k.oracle==='pass'&&k.nop==='fail';
    const missing=[k.oracle!=='pass'&&'real fix: '+(k.oracle||'not run'),k.nop!=='fail'&&'no change: '+(k.nop||'not run')].filter(Boolean).join(', ');
    return '<tr><td class="case"><b>'+esc(d.titles[k.id])+'</b><div class="small">'+(d.kinds[k.id]==='feature'?'Feature':'Bug fix')+' · '+esc(k.id)+(k.referenceLines!=null?' · real fix '+k.referenceLines+' lines':'')+'</div>'+
      '<div class="small '+(good?'pass':'setup')+'">'+(good?'Case checked':'Not checked ('+missing+')')+'</div></td>'+
      d.models.map(m=>cell(d.cells.find(c=>c.caseId===k.id&&c.model===m.key))).join('')+'</tr>'}).join('');
  document.getElementById('results').innerHTML=
    '<section class="run"><div class="head"><b>By model</b><span class="mute">Medians over the '+shared.size+' case'+(shared.size===1?'':'s')+' every model has a result for</span></div><div class="scroll"><table><tr><th>Model</th><th class="num">Passed</th><th class="num">Cases run</th><th class="num">Time</th><th class="num">LLM wait</th><th class="num">Turns</th><th class="num">Tools</th><th class="num">Cost</th><th class="num">Lines vs real fix</th></tr>'+models+'</table></div></section>'+
    '<section class="run"><div class="head"><b>By case</b><span class="mute">Latest run of each combination. Hover for the run it came from.</span></div><div class="scroll"><table><tr><th>Case</th>'+d.models.map(m=>'<th>'+esc(m.name)+'</th>').join('')+'</tr>'+rows+'</table></div></section>';
}
const tab=()=>route()?'attempt':location.hash==='#results'?'results':'runs';
let at;
function show(){
  const t=tab();
  for(const x of ['runs','results','attempt'])id(x).hidden=x!==t;
  for(const a of document.querySelectorAll('nav a'))a.hash==='#'+(t==='attempt'?'runs':t)?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current');
  // The connection carries the open attempt's feed, so it's made again when that changes.
  const want=t==='attempt'?location.hash:'';
  if(want!==at){at=want;feed=new Map();loaded=false;id('feed').replaceChildren();id('jump').hidden=true;connect();if(want){scrollTo(0,0);drawAttempt()}}
  if(t==='results')results();
}
id('jump').onclick=()=>follow(true);
addEventListener('scroll',()=>{if(atEnd())id('jump').hidden=true});
addEventListener('hashchange',show);show();
</script></body></html>`;
