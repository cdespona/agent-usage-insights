#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
}

function render(data) {
if (!Array.isArray(data.sessions.sessions) || !Array.isArray(data.daily.daily) ||
    !Array.isArray(data.selected) || !data.sessions.totals) {
  throw new Error('Unexpected ccusage report format.');
}
const agents = Array.isArray(data.agents) && data.agents.length ? data.agents : [{ id: 'copilot', label: 'Copilot' }];
const product = agents.map(agent => agent.label).join(' + ');
const encoded = JSON.stringify({ ...data, agents }).replace(/</g, '\\u003c');
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(product)} usage overview</title>
<style>
:root{color-scheme:dark;font-family:system-ui,sans-serif;background:#0d1117;color:#e6edf3}
*{box-sizing:border-box}body{margin:0;padding:32px;max-width:1400px;margin-inline:auto}
h1{margin:8px 0;font-size:30px;letter-spacing:-1px}h2{font-size:18px;margin:0 0 20px}
p{line-height:1.6}.muted,small{color:#9da7b3}.eyebrow{color:#79c0ff;font-size:12px;letter-spacing:2px;text-transform:uppercase}
.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;margin:24px 0}
.card,.panel{background:#161b22;border:1px solid #30363d;border-radius:12px;padding:22px}
.value{display:block;font-size:32px;font-weight:650;margin:10px 0}.label{font-size:13px;color:#9da7b3}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-bottom:20px}
.bar-row{display:grid;grid-template-columns:145px 1fr 75px;align-items:center;gap:12px;margin:14px 0;font-size:13px}
.track{height:14px;background:#21262d;border-radius:4px;overflow:hidden}
.bar{height:100%;background:#58a6ff;border-radius:4px}.models .bar{background:#a5a0ff}.agents .bar{background:#3fb950}
.amount{text-align:right;font-variant-numeric:tabular-nums}
.notice{border-left:3px solid #d29922;padding:0 16px;color:#c9d1d9;font-size:13px;margin:22px 0}
.controls{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:16px}
input,select{background:#0d1117;border:1px solid #484f58;color:#e6edf3;padding:10px;border-radius:6px}
input{flex:1;min-width:180px}input:focus,select:focus{outline:2px solid #58a6ff}
.table-wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:13px}
th{text-align:left;color:#9da7b3;font-weight:500}td,th{padding:14px 10px;border-bottom:1px solid #30363d;vertical-align:top}
td:first-child{min-width:250px;max-width:460px}td small{display:block;margin-top:6px;overflow-wrap:anywhere}
.number{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
details{margin-top:20px;font-size:13px}summary{cursor:pointer;color:#79c0ff}
footer{font-size:12px;color:#9da7b3;margin-top:24px}
.findings{margin-bottom:20px}.finding{padding:18px 0;border-top:1px solid #30363d}
.finding h3{font-size:16px;margin:0 0 8px}.finding p{font-size:14px;margin:8px 0}
.finding a{color:#79c0ff;font-size:12px;margin-right:12px}
@media(max-width:800px){body{padding:16px}.cards{grid-template-columns:1fr 1fr}.grid{grid-template-columns:1fr}.bar-row{grid-template-columns:125px 1fr 65px}}
@media print{:root{color-scheme:light;background:white;color:black}.card,.panel{background:white}.controls{display:none}.muted,small,.label,th{color:#444}body{padding:10px}.table-wrap{overflow:visible}}
</style>
</head>
<body>
<header><div class="eyebrow">Local ${escapeHtml(product)} analytics</div><h1 id="title"></h1><p class="muted" id="scope"></p></header>
<div class="cards" id="cards"></div>
<p class="notice" id="coverage"></p>
<div class="grid">
<section class="panel"><h2>Daily cost</h2><div id="daily"></div><p class="muted"><small>Only dates with reported usage are shown. Missing dates are not proof of zero usage.</small></p></section>
<section class="panel agents" id="agents-panel" hidden><h2>Cost by agent</h2><div id="agent-costs"></div><p class="muted"><small>Session costs grouped by the agent whose logs they came from.</small></p></section>
<section class="panel models"><h2>Cost by model</h2><div id="models"></div><p class="muted"><small>"unknown" represents unattributed cost reported by ccusage.</small></p></section>
</div>
<section class="panel findings" id="findings" hidden><h2>Where effort may be leaking</h2><p id="analysis-summary"></p><p class="muted" id="analysis-limits"></p><div id="finding-list"></div><p class="notice" id="next-step"></p></section>
<section class="panel findings" id="telemetry" hidden><h2>Tool usage and model switches</h2>
<p id="telemetry-summary"></p>
<div class="grid"><div><h3>Most-used tools</h3><div class="table-wrap"><table><thead><tr><th>Tool</th><th class="number">Invocations</th><th class="number">Failed</th></tr></thead><tbody id="tool-rows"></tbody></table></div></div>
<div><h3>Recorded model-call cost components</h3><div id="components"></div><p class="muted"><small>Components require token-level credit receipts; missing receipts and unattributed credits are not allocated here.</small></p></div></div>
<p class="muted" id="tool-notes"></p><p id="footprint"></p>
<h3>First recorded call after a model change</h3>
<div class="table-wrap"><table><thead><tr><th>From</th><th>To</th><th class="number">Cache writes (tokens)</th><th class="number">Cache reads (tokens)</th><th class="number">Call cost (USD)</th></tr></thead><tbody id="switch-rows"></tbody></table></div>
<p class="muted" id="switch-notes"></p><p class="notice" id="telemetry-recommendation"></p>
</section>
<section class="panel findings" id="skills" hidden><h2>Skill context: advertised versus loaded</h2>
<p id="skills-summary"></p>
<div class="table-wrap"><table><thead><tr><th>Loaded skill</th><th class="number">Invocations</th><th class="number">Sessions</th><th class="number">Body characters</th></tr></thead><tbody id="skill-rows"></tbody></table></div>
<details><summary id="unused-summary"></summary><ul id="unused-skills"></ul></details>
<p class="muted" id="skill-limits"></p><p class="notice" id="skill-recommendation"></p>
<p><a id="skill-source" style="color:#79c0ff" href="https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills">GitHub documentation: how skills enter context</a></p>
</section>
<section class="panel"><h2>Sessions, most expensive first</h2>
<div class="controls">
<input id="search" type="search" aria-label="Search session names or IDs" placeholder="Search session names or IDs">
<select id="model" aria-label="Filter sessions by model"><option value="">All models</option></select>
<select id="sort" aria-label="Sort sessions"><option value="cost">Highest cost</option><option value="recent">Most recent</option><option value="tokens">Most tokens</option></select>
</div>
<p class="muted" id="visible"></p>
<div class="table-wrap"><table><thead><tr><th>Session</th><th>Models</th><th class="number">Tokens</th><th class="number">Calls</th><th class="number">Cost (USD)</th></tr></thead><tbody id="rows"></tbody></table></div>
<details id="missing"><summary>Selected sessions without report rows</summary><ul id="missing-list"></ul></details>
</section>
<footer>Self-contained local report. No external scripts or network requests. Credits and token-price estimates describe usage value, not necessarily an additional invoice charge. Original JSON files remain the source of truth. Session names and evidence excerpts may contain sensitive information; review before sharing.</footer>
<script id="data" type="application/json">${encoded}</script>
<script>
'use strict';
const data=JSON.parse(document.getElementById('data').textContent);
const sessions=data.sessions.sessions;
const names=new Map(data.selected.map(s=>[s.id,s.name]));
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const count=new Intl.NumberFormat('en-US');
const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2});
const models=new Map();
let stored=0,estimated=0;
for(const s of sessions)for(const m of s.modelBreakdowns||[]){
  const model=models.get(m.modelName)||{name:m.modelName,cost:0};
  model.cost+=m.cost;models.set(m.modelName,model);
  stored+=m.storedCost||0;estimated+=m.cost-(m.storedCost||0);
}
const total=data.sessions.totals;
document.getElementById('title').textContent=data.filters.repo.split('/').filter(Boolean).pop()+' / '+data.agents.map(agent=>agent.label).join(' + ')+' usage';
const agentLabels=new Map(data.agents.map(agent=>[agent.id,agent.label]));const multiAgent=data.agents.length>1;
function date(value){return value.slice(0,4)+'-'+value.slice(4,6)+'-'+value.slice(6,8)}
document.getElementById('scope').textContent=date(data.filters.since)+' to '+date(data.filters.until)+' (inclusive) | '+data.filters.timezone+' | Repository and matching Git worktrees';
function element(tag,text,className){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node}
for(const [label,value,detail] of [
  ['Reported usage value',usd.format(total.totalCost),'Recorded: '+usd.format(stored)+' / Estimated: '+usd.format(Math.max(0,estimated))],
  ['Sessions with usage',count.format(sessions.length),'From '+count.format(data.selected.length)+' selected sessions'],
  ['Tokens processed',compact.format(total.totalTokens),'Includes cache reads and cache writes'],
  ['Cache-read share',(total.totalTokens?100*total.cacheReadTokens/total.totalTokens:0).toFixed(1)+'%',compact.format(total.cacheReadTokens)+' cached tokens read']
]){
 const card=element('div',undefined,'card');card.append(element('span',label,'label'),element('strong',value,'value'),element('small',detail));document.getElementById('cards').append(card);
}
const missing=data.selected.filter(s=>!sessions.some(row=>row.sessionId===s.id));
if(data.analysis){
 document.getElementById('findings').hidden=false;
 document.getElementById('analysis-summary').textContent=data.analysis.summary;
 document.getElementById('analysis-limits').textContent=data.analysis.limits;
 for(const finding of data.analysis.findings){
  const box=element('article',undefined,'finding');
  box.append(element('h3',finding.title),element('p','Evidence: '+finding.evidence),element('p','Improve: '+finding.improvement));
  const refs=element('div');
  for(const id of finding.sessions){
   const link=element('a','Session '+id.slice(0,8));
   link.href='#session-'+id;
   link.addEventListener('click',()=>{document.getElementById('search').value='';modelSelect.value='';render()});
   refs.append(link);
  }
  box.append(refs);document.getElementById('finding-list').append(box);
 }
 document.getElementById('next-step').textContent=data.analysis.nextStep;
}
document.getElementById('coverage').textContent=
  'Coverage: '+sessions.length+' of '+data.selected.length+' selected sessions have report rows. '+
  (missing.length?missing.length+' have no report row; do not treat them as free sessions. ':'')+
  'Historical records may be incomplete. Unselected subagents and OTel exports were excluded. Totals cover the date window, not entire session lifetimes.';
function bars(id,rows){
 const max=Math.max(0,...rows.map(row=>row.cost));
 for(const row of rows){
  const wrapper=element('div',undefined,'bar-row');const label=element('span',row.name);
  const track=element('div',undefined,'track');const bar=element('div',undefined,'bar');
  bar.style.width=(max?100*row.cost/max:0)+'%';track.append(bar);
  wrapper.append(label,track,element('span',usd.format(row.cost),'amount'));wrapper.title=row.name+': '+usd.format(row.cost);document.getElementById(id).append(wrapper);
 }
}
bars('daily',data.daily.daily.map(row=>({name:row.date,cost:row.totalCost})));
bars('models',[...models.values()].sort((a,b)=>b.cost-a.cost));
if(multiAgent){
 document.getElementById('agents-panel').hidden=false;
 bars('agent-costs',data.agents.map(agent=>({name:agent.label,cost:sessions.filter(s=>(s.agent||'copilot')===agent.id).reduce((sum,s)=>sum+s.totalCost,0)})).sort((a,b)=>b.cost-a.cost));
}
if(data.analysis?.telemetry){
 const telemetry=data.analysis.telemetry;
 document.getElementById('telemetry').hidden=false;
 for(const [id,key] of [['telemetry-summary','summary'],['tool-notes','toolNotes'],['footprint','toolFootprint'],['switch-notes','switchNotes'],['telemetry-recommendation','recommendation']]){
  document.getElementById(id).textContent=telemetry[key];
 }
 for(const tool of telemetry.tools){
  const row=element('tr');row.append(element('td',tool.name),element('td',count.format(tool.calls),'number'),element('td',count.format(tool.failed),'number'));document.getElementById('tool-rows').append(row);
 }
 bars('components',telemetry.costComponents);
 for(const change of telemetry.switches){
  const row=element('tr');row.append(element('td',change.from),element('td',change.to),element('td',change.cacheWrite===null?'Unknown':count.format(change.cacheWrite),'number'),element('td',change.cacheRead===null?'Unknown':count.format(change.cacheRead),'number'),element('td',change.cost===null?'Not recorded':usd.format(change.cost),'number'));document.getElementById('switch-rows').append(row);
 }
 if(telemetry.skills){
  const skills=telemetry.skills;
  document.getElementById('skills').hidden=false;
  document.getElementById('skills-summary').textContent=skills.summary;
  document.getElementById('skill-limits').textContent=skills.limits;
  document.getElementById('skill-recommendation').textContent=skills.recommendation;
  document.getElementById('unused-summary').textContent=skills.unused.length+' advertised skills with no recorded invocation';
  for(const skill of skills.loaded){
   const row=element('tr');row.append(element('td',skill.name),element('td',count.format(skill.invocations),'number'),element('td',count.format(skill.sessions),'number'),element('td',skill.bodyCharacters===null?'Unknown':count.format(skill.bodyCharacters),'number'));document.getElementById('skill-rows').append(row);
  }
  for(const name of skills.unused)document.getElementById('unused-skills').append(element('li',name));
 }
}
const modelSelect=document.getElementById('model');
for(const model of [...models.keys()].sort()){const option=element('option',model);option.value=model;modelSelect.append(option)}
function render(){
 const query=document.getElementById('search').value.toLowerCase();
 const model=modelSelect.value;const sort=document.getElementById('sort').value;
 const selected=sessions.filter(s=>(names.get(s.sessionId)||'').toLowerCase().includes(query)||s.sessionId.toLowerCase().includes(query))
   .filter(s=>!model||(s.modelsUsed||[]).includes(model))
   .sort((a,b)=>sort==='recent'?Date.parse(b.lastActivity)-Date.parse(a.lastActivity):sort==='tokens'?b.totalTokens-a.totalTokens:b.totalCost-a.totalCost);
 document.getElementById('visible').textContent=selected.length+' sessions shown | '+usd.format(selected.reduce((sum,s)=>sum+s.totalCost,0))+' in this selection'+(model?' (whole-session costs, including other models)':'');
 const body=document.getElementById('rows');body.replaceChildren();
 for(const s of selected){
  const row=element('tr');row.id='session-'+s.sessionId;const title=element('td');title.append(element('div',names.get(s.sessionId)||s.sessionId),element('small',(multiAgent?(agentLabels.get(s.agent)||s.agent)+' · ':'')+s.sessionId));
  const activity=new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:data.filters.timezone}).format(new Date(s.lastActivity));
  title.append(element('small','Last reported activity: '+activity));
  row.append(title,element('td',(s.modelsUsed||[]).join(', ')),element('td',compact.format(s.totalTokens),'number'),element('td',s.messageCount===undefined?'Not recorded':count.format(s.messageCount),'number'),element('td',usd.format(s.totalCost),'number'));body.append(row);
 }
 if(!selected.length){const row=element('tr');const cell=element('td','No sessions match these filters.');cell.colSpan=5;row.append(cell);body.append(row)}
}
document.getElementById('search').addEventListener('input',render);
modelSelect.addEventListener('change',render);
document.getElementById('sort').addEventListener('change',render);
document.getElementById('missing').hidden=!missing.length;
for(const s of missing)document.getElementById('missing-list').append(element('li',(s.name||s.id)+' ['+s.id+']'));
render();
</script>
</body>
</html>`;
return html;
}

module.exports = { render };
if (require.main === module) {
  try {
    const [source, destination, analysisFile] = process.argv.slice(2);
    if (!source || !destination) throw new Error('Usage: node render-copilot-usage.cjs REPORT_FOLDER OUTPUT.html [ANALYSIS.json]');
    const read = name => JSON.parse(fs.readFileSync(path.join(source, name), 'utf8'));
    const data = {
      sessions: read('sessions.json'), daily: read('daily.json'),
      selected: read('selected-sessions.json'), filters: read('filters.json'),
      analysis: analysisFile ? JSON.parse(fs.readFileSync(analysisFile, 'utf8')) : null,
    };
    fs.writeFileSync(destination, render(data));
    console.log(`Saved ${destination}`);
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  }
}
