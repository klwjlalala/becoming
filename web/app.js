import {
  prefersReducedMotion,
  scrollBehavior,
  openDialog,
  closeDialog,
  setPresence,
  smoothToggle,
  enhanceDetails,
  flipList,
  syncSlidingIndicator,
  rollNumber,
  shakeX,
  spinOnce,
  animateDialogExpand,
  toast,
  confirmDialog,
  createOrbController
} from '/motion.js?v=20261223-2';

const $ = id => document.getElementById(id);
const welcomeNode = $('welcome');
let explorationId=new URLSearchParams(location.search).get('exploration');
let workspaceScene=null,workspaceContext=null,chatSwitching=false,historyGeneration=0,hasAnyExploration=false;
const drafts=new Map();
const pendingFilesByScope=new Map();
const MAX_CHAT_UPLOAD_BYTES=10*1024*1024;
const MAX_CHAT_ATTACHMENTS=5;
const explorationPath=path=>{const scoped=/^\/api\/(?:history|search|requests\/|chat\/|chat-archives(?:\/|$)|files(?:\/|$))/.test(path);const key=explorationId?'exploration':workspaceScene&&scoped?'scene':null;return key?path+(path.includes('?')?'&':'?')+key+'='+encodeURIComponent(explorationId||workspaceScene):path;};
const scopeKey=()=>explorationId||workspaceScene||'default';
const MEANING_START='开始人生意义探索';
const state = {turns:[],before:null,hasMore:false,pendingGrowth:null,busy:false,controller:null,demo:false};
const DEFAULT_WELCOME_HEADING='聊聊';
const DEFAULT_WELCOME_SKIP='以后再说';

function syncArchiveDockVisibility(){
  const dock=$('chat-archive-dock');
  const stage=$('chat-stage');
  const isSubScene=Boolean(explorationId||workspaceScene);
  if(dock)dock.hidden=isSubScene;
  if(stage)stage.classList.toggle('is-subscene',isSubScene);
  renderComposerAttachments();
}
function syncLearningMergeButton(){
  const btn=$('learning-merge-notes-btn');
  if(!btn)return;
  const inLearning=!explorationId&&typeof workspaceScene==='string'&&workspaceScene.startsWith('learning:');
  btn.hidden=!inLearning;
}
function syncMeaningIntroVisibility(){
  const intro=$('meaning-intro');
  if(!intro)return;
  if(explorationId){intro.hidden=false;return;}
  const skipped=localStorage.getItem('becoming-meaning-intro-skipped')==='1';
  intro.hidden=skipped||hasAnyExploration||state.turns.length>0;
}
function syncExplorationChrome(){
  const h2=welcomeNode?.querySelector('h2');
  const desc=welcomeNode?.querySelector('.welcome-description');
  const starters=welcomeNode?.querySelector('.starter-prompts');
  const demoOpen=$('demo-open');
  const skipBtn=$('meaning-skip');
  const backArea=document.querySelector('.chat-back-area');
  const chatReturn=$('chat-return');
  const expBack=$('exploration-back');
  const ctxLabel=$('chat-context-label');
  if(explorationId){
    if(ctxLabel){ctxLabel.textContent='人生意义探索';ctxLabel.hidden=false;}
    if(backArea)backArea.hidden=false;
    if(chatReturn)chatReturn.hidden=true;
    if(expBack)expBack.hidden=false;
    if(h2)h2.textContent='开始这一次探索';
    if(desc){desc.textContent='从日常生活出发，慢慢认识自己。你可以随时暂停，返回聊聊。';desc.hidden=false;}
    if(starters)starters.hidden=true;
    if(demoOpen)demoOpen.hidden=true;
    if(skipBtn)skipBtn.textContent='返回聊聊';
    document.documentElement.dataset.space='chat';
    if($('product-stage'))$('product-stage').hidden=true;
    if($('chat-stage'))$('chat-stage').hidden=false;
    if($('search-open'))$('search-open').hidden=false;
    if($('exploration-open'))$('exploration-open').hidden=false;
    if($('schedule-open'))$('schedule-open').hidden=false;
  }else{
    if(expBack)expBack.hidden=true;
    if(!workspaceScene&&ctxLabel){ctxLabel.textContent='';ctxLabel.hidden=true;}
    if(!workspaceScene&&backArea)backArea.hidden=true;
    if(h2)h2.textContent=DEFAULT_WELCOME_HEADING;
    if(desc){desc.textContent='';desc.hidden=true;}
    if(starters)starters.hidden=false;
    if(demoOpen)demoOpen.hidden=false;
    if(skipBtn)skipBtn.textContent=DEFAULT_WELCOME_SKIP;
  }
  syncMeaningIntroVisibility();
  syncArchiveDockVisibility();
  syncLearningMergeButton();
}
async function enterExplorationSpa(id,{start=false,push=true}={}){
  if(!id)return;
  if(state.busy){state.controller?.abort();state.busy=false;state.controller=null;}
  if(!explorationId){
    sessionStorage.setItem('becoming-exploration-return',document.documentElement.dataset.space==='chat'?'chat':(localStorage.getItem('becoming-section')||'future'));
  }
  drafts.set(scopeKey(),$('message').value);
  const expDialog=$('exploration-dialog');
  if(expDialog?.open)void closeDialog(expDialog,{checkDirty:()=>false});
  explorationId=id;
  workspaceScene=null;
  workspaceContext=null;
  state.demo=false;
  if($('demo-notice'))$('demo-notice').hidden=true;
  if(push){
    history.pushState({exploration:id},'','/?exploration='+encodeURIComponent(id));
  }
  syncExplorationChrome();
  resetArchivePaneView();
  resetSearchModalState();
  window.dispatchEvent(new CustomEvent('becoming:exploration-changed',{detail:{explorationId:id}}));
  $('message').value=drafts.get(scopeKey())||'';
  resizeComposer();
  [welcomeNode?.querySelector('#meaning-first'),$('exploration-new')].filter(Boolean).forEach(b=>{b.disabled=false;});
  try{
    await loadHistory({scroll:true});
    if(start&&!state.turns.length&&!state.busy){
      void sendMessage(MEANING_START);
    }
  }catch(error){
    toast(error.message||'读取探索记录失败');
  }
}
const goExploration=(id,start=false)=>{void enterExplorationSpa(id,{start,push:true});};
async function exitExplorationSpa({targetSection=null,push=true,dispatchNav=true}={}){
  if(!explorationId)return;
  if(state.busy){state.controller?.abort();state.busy=false;state.controller=null;}
  drafts.set(scopeKey(),$('message').value);
  explorationId=null;
  workspaceScene=null;
  workspaceContext=null;
  state.demo=false;
  if($('demo-notice'))$('demo-notice').hidden=true;
  const section=targetSection||sessionStorage.getItem('becoming-exploration-return');
  const goSection=Boolean(section&&section!=='chat');
  if(push){
    history.pushState(goSection?{section}:{chat:true},'',goSection?'/?section='+encodeURIComponent(section):'/?chat=1');
  }
  syncExplorationChrome();
  resetArchivePaneView();
  resetSearchModalState();
  window.dispatchEvent(new CustomEvent('becoming:exploration-changed',{detail:{explorationId:null,targetSection:goSection?section:'chat'}}));
  $('message').value=drafts.get(scopeKey())||'';
  resizeComposer();
  if(goSection){
    if(dispatchNav){
      window.dispatchEvent(new CustomEvent('becoming:navigate',{detail:{section}}));
    }
    void Promise.all([loadHistory({scroll:true}),loadChatArchives()]);
  }else{
    document.documentElement.dataset.space='chat';
    if($('product-stage'))$('product-stage').hidden=true;
    if($('chat-stage'))$('chat-stage').hidden=false;
    if($('search-open'))$('search-open').hidden=false;
    if($('exploration-open'))$('exploration-open').hidden=false;
    if($('schedule-open'))$('schedule-open').hidden=false;
    await Promise.all([loadHistory({scroll:true}),loadChatArchives()]);
    window.dispatchEvent(new Event('becoming:chat-visible'));
  }
}
const returnFromExploration=(targetSection=null)=>{void exitExplorationSpa({targetSection,push:true,dispatchNav:true});};
function exitExplorationSilent(){
  if(!explorationId&&!new URLSearchParams(location.search).has('exploration'))return;
  if(state.busy){state.controller?.abort();state.busy=false;state.controller=null;}
  drafts.set(scopeKey(),$('message').value);
  explorationId=null;
  workspaceScene=null;
  workspaceContext=null;
  state.demo=false;
  if($('demo-notice'))$('demo-notice').hidden=true;
  history.replaceState(null,'','/');
  syncExplorationChrome();
  resetArchivePaneView();
  resetSearchModalState();
  window.dispatchEvent(new CustomEvent('becoming:exploration-changed',{detail:{explorationId:null,silent:true}}));
  $('message').value=drafts.get(scopeKey())||'';
  resizeComposer();
  void Promise.all([loadHistory({scroll:true}),loadChatArchives()]);
}
window.addEventListener('becoming:open-exploration',event=>{
  const id=event.detail?.id;
  if(!id)return;
  if(typeof event.detail?.returnTo==='string'&&event.detail.returnTo){
    sessionStorage.setItem('becoming-exploration-return',event.detail.returnTo);
  }
  void enterExplorationSpa(id,{start:Boolean(event.detail?.start),push:true});
});
window.addEventListener('becoming:exit-exploration',event=>{
  if(event.detail?.silent){
    exitExplorationSilent();
    return;
  }
  void exitExplorationSpa({targetSection:event.detail?.targetSection||null,push:true,dispatchNav:true});
});
window.addEventListener('popstate',()=>{
  const nextExp=new URLSearchParams(location.search).get('exploration');
  if(nextExp&&nextExp!==explorationId){
    void enterExplorationSpa(nextExp,{start:false,push:false});
  }else if(!nextExp&&explorationId){
    const sec=new URLSearchParams(location.search).get('section');
    void exitExplorationSpa({targetSection:sec||'chat',push:false,dispatchNav:Boolean(sec)});
  }
});
async function rawApi(path,options={}){
  const response=await fetch(path,options),data=await response.json().catch(()=>({}));
  if(response.status===401&&data?.code==='auth_required'){location.replace('/login');throw new Error('请先登录');}
  if(!response.ok)throw new Error(data.error||'请求失败，请稍后重试');
  return data;
}
async function api(path,options={}){
  return rawApi(explorationPath(path),options);
}
function formatTime(value){
  if(!value)return '';
  return new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit'}).format(new Date(value));
}
function dateLabel(value){
  const date=new Date(value),now=new Date(),key=d=>[d.getFullYear(),d.getMonth(),d.getDate()].join('-');
  const yesterday=new Date(now.getFullYear(),now.getMonth(),now.getDate()-1);
  if(key(date)===key(now))return '今天';
  if(key(date)===key(yesterday))return '昨天';
  return new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric'}).format(date);
}
function makeButton(label,className,handler){
  const button=document.createElement('button');button.type='button';button.className=className;button.textContent=label;
  button.addEventListener('click',handler);return button;
}
function appendInline(parent,text){
  const pattern=/(!\[[^\]]*\]\([^)]+\)|\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  let last=0,match;
  while((match=pattern.exec(text))){
    if(match.index>last)parent.append(document.createTextNode(text.slice(last,match.index)));
    const value=match[0];
    if(value.startsWith('![')){parent.append(document.createTextNode(value));}
    else if(value.startsWith('**')){const el=document.createElement('strong');el.textContent=value.slice(2,-2);parent.append(el);}
    else if(value.startsWith('~~')){const el=document.createElement('del');el.textContent=value.slice(2,-2);parent.append(el);}
    else if(value.startsWith('`')){const el=document.createElement('code');el.textContent=value.slice(1,-1);parent.append(el);}
    else if(value.startsWith('*')){const el=document.createElement('em');el.textContent=value.slice(1,-1);parent.append(el);}
    else{
      const link=value.match(/^\[([^\]]+)\]\(([^)]+)\)$/),anchor=document.createElement('a');
      let href=null;try{const parsed=new URL(link[2],location.origin);if(parsed.protocol==='http:'||parsed.protocol==='https:')href=parsed.href;}catch{}
      if(href){anchor.href=href;anchor.target='_blank';anchor.rel='noopener noreferrer';anchor.textContent=link[1];parent.append(anchor);}
      else parent.append(document.createTextNode(value));
    }
    last=pattern.lastIndex;
  }
  if(last<text.length)parent.append(document.createTextNode(text.slice(last)));
}
function markdownTableCells(line){return line.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(cell=>cell.trim());}
function isMarkdownTableDivider(line){return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);}
function renderMarkdown(text){
  const root=document.createElement('div');root.className='markdown-content';
  const lines=String(text||'').replace(/\r\n/g,'\n').split('\n');
  let i=0;
  while(i<lines.length){
    const line=lines[i];
    if(!line.trim()){i++;continue;}
    if(/^\s*```/.test(line)){
      const language=line.trim().slice(3).trim(),parts=[];i++;
      while(i<lines.length&&!/^\s*```/.test(lines[i]))parts.push(lines[i++]);
      if(i<lines.length)i++;
      const codeText=parts.join('\n');
      const wrap=document.createElement('div');wrap.className='code-block-wrap';
      const bar=document.createElement('div');bar.className='code-block-bar';
      const langLabel=document.createElement('span');langLabel.className='code-block-lang';langLabel.textContent=language||'code';
      const copyBtn=document.createElement('button');copyBtn.type='button';copyBtn.className='code-block-copy';copyBtn.textContent='复制';
      copyBtn.addEventListener('click',async()=>{
        try{
          await navigator.clipboard.writeText(codeText);
          copyBtn.textContent='已复制';copyBtn.classList.add('is-copied');
          clearTimeout(copyBtn._timer);copyBtn._timer=setTimeout(()=>{copyBtn.textContent='复制';copyBtn.classList.remove('is-copied');},1400);
        }catch{toast('复制失败',{tone:'error'});}
      });
      bar.append(langLabel,copyBtn);
      const pre=document.createElement('pre'),code=document.createElement('code');
      if(language)code.dataset.language=language;
      code.textContent=codeText;
      pre.append(code);wrap.append(bar,pre);root.append(wrap);continue;
    }
    const heading=line.match(/^\s*(#{1,6})\s+(.+)$/);
    if(heading){const el=document.createElement('h'+heading[1].length);appendInline(el,heading[2]);root.append(el);i++;continue;}
    if(/^\s*(?:---+|\*\*\*|___)\s*$/.test(line)){root.append(document.createElement('hr'));i++;continue;}
    if(i+1<lines.length&&line.includes('|')&&isMarkdownTableDivider(lines[i+1])){
      const table=document.createElement('table'),thead=document.createElement('thead'),tbody=document.createElement('tbody'),header=markdownTableCells(line),headRow=document.createElement('tr');
      for(const value of header){const cell=document.createElement('th');appendInline(cell,value);headRow.append(cell);}
      thead.append(headRow);i+=2;
      while(i<lines.length&&lines[i].trim().startsWith('|')){
        const values=markdownTableCells(lines[i]),row=document.createElement('tr');
        for(let col=0;col<header.length;col++){const cell=document.createElement('td');appendInline(cell,values[col]||'');row.append(cell);}
        tbody.append(row);i++;
      }
      table.append(thead,tbody);root.append(table);continue;
    }
    if(/^\s*(?:[-*+]\s+|\d+\.\s+)/.test(line)){
      const ordered=/^\s*\d+\.\s+/.test(line),list=document.createElement(ordered?'ol':'ul');
      while(i<lines.length&&/^\s*(?:[-*+]\s+|\d+\.\s+)/.test(lines[i])){
        const item=lines[i++].replace(/^\s*(?:[-*+]\s+|\d+\.\s+)/,'');
        const li=document.createElement('li');appendInline(li,item);list.append(li);
      }
      root.append(list);continue;
    }
    if(/^\s*>/.test(line)){
      const quote=document.createElement('blockquote'),parts=[];
      while(i<lines.length&&/^\s*>/.test(lines[i]))parts.push(lines[i++].replace(/^\s*>\s?/,''));
      const paragraph=document.createElement('p');appendInline(paragraph,parts.join(' '));quote.append(paragraph);root.append(quote);continue;
    }
    const parts=[line.trim()];i++;
    while(i<lines.length&&lines[i].trim()&&!/^\s*(?:#{1,6}\s|```|>|[-*+]\s+|\d+\.\s+)/.test(lines[i])&&!/^\s*(?:---+|\*\*\*|___)\s*$/.test(lines[i])){
      if(i+1<lines.length&&lines[i].includes('|')&&isMarkdownTableDivider(lines[i+1]))break;
      parts.push(lines[i].trim());i++;
    }
    const paragraph=document.createElement('p');appendInline(paragraph,parts.join(' '));root.append(paragraph);
  }
  return root;
}
// Reuse the same safe DOM-based Markdown renderer in the workbenches.
window.addEventListener('becoming:render-markdown',event=>{
  const {target,text}=event.detail||{};
  if(target instanceof HTMLElement)target.replaceChildren(renderMarkdown(text));
});
function svgNode(name,attributes={}){
  const node=document.createElementNS('http://www.w3.org/2000/svg',name);
  for(const [key,value] of Object.entries(attributes))node.setAttribute(key,String(value));
  return node;
}
const CHART_PALETTE=['#2563EB','#0EA5E9','#10B981','#F59E0B','#8B5CF6','#EC4899','#14B8A6','#F97316','#6366F1','#84CC16'];
function formatAxisTick(n){
  const v=Object.is(n,-0)||Math.abs(n)<1e-9?0:n;
  if(Math.abs(v)>=1000000)return (v/1000000).toFixed(1).replace(/\.0$/,'')+'M';
  if(Math.abs(v)>=10000)return (v/1000).toFixed(1).replace(/\.0$/,'')+'k';
  if(Number.isInteger(v))return String(v);
  return String(Number(v.toFixed(2)));
}
function renderChartBlock(block){
  const labels=Array.isArray(block.labels)?block.labels:[],values=Array.isArray(block.values)?block.values:[];
  const type=block.chartType||'bar';
  if(!labels.length||labels.length!==values.length||values.some(value=>typeof value!=='number'||!Number.isFinite(value))||(type==='pie'&&values.some(v=>v<0)))return null;
  const figure=document.createElement('figure');figure.className='agent-chart-card';
  if(block.title){const title=document.createElement('figcaption');title.className='agent-chart-title';title.textContent=block.title;figure.append(title);}
  const pieHeight=type==='pie'?Math.max(340,86+labels.length*30):340;
  const svg=svgNode('svg',{viewBox:`0 0 680 ${pieHeight}`,role:'img','aria-label':block.title||'数据图表',class:'agent-chart-svg'});
  const minVal=Math.min(0,...values),maxVal=Math.max(0,...values);
  const span=maxVal===minVal?1:maxVal-minVal;
  const left=64,right=22,top=24,bottom=70,width=680-left-right,height=340-top-bottom;
  if(type==='pie'){
    const total=values.reduce((a,b)=>a+b,0)||1,cx=215,cy=Math.min(175,pieHeight/2),r=112;let angle=-Math.PI/2;
    values.forEach((value,index)=>{
      const color=CHART_PALETTE[index%CHART_PALETTE.length];
      const next=angle+Math.PI*2*value/total,x1=cx+r*Math.cos(angle),y1=cy+r*Math.sin(angle),x2=cx+r*Math.cos(next),y2=cy+r*Math.sin(next),large=next-angle>Math.PI?1:0;
      const path=svgNode('path',{d:`M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`,class:'agent-chart-slice',style:`--slice-index:${index};fill:${color}`});
      svg.append(path);angle=next;
    });
    const legend=svgNode('g',{class:'agent-chart-legend'});
    labels.forEach((label,index)=>{
      const color=CHART_PALETTE[index%CHART_PALETTE.length];
      const y=56+index*30,swatch=svgNode('rect',{x:380,y:y-11,width:13,height:13,rx:3,class:'agent-chart-swatch',style:`--slice-index:${index};fill:${color}`}),text=svgNode('text',{x:402,y,class:'agent-chart-label'});
      const shortLabel=label.length>16?label.slice(0,15)+'…':label;
      text.textContent=shortLabel+' · '+formatAxisTick(values[index]);legend.append(swatch,text);
    });svg.append(legend);
  }else{
    for(let tick=0;tick<=4;tick++){
      const y=top+height*(tick/4),line=svgNode('line',{x1:left,y1:y,x2:left+width,y2:y,class:'agent-chart-gridline'}),label=svgNode('text',{x:left-10,y:y+4,'text-anchor':'end',class:'agent-chart-axis-label'});
      label.textContent=formatAxisTick(maxVal-span*(tick/4));svg.append(line,label);
    }
    const zeroY=top+height*(maxVal/span);
    const points=values.map((value,index)=>({x:left+width*((index+.5)/values.length),y:top+height*((maxVal-value)/span),value}));
    if(type==='line'){
      const path=svgNode('polyline',{points:points.map(p=>p.x+','+p.y).join(' '),class:'agent-chart-line'});svg.append(path);
      points.forEach(point=>svg.append(svgNode('circle',{cx:point.x,cy:point.y,r:5,class:'agent-chart-point'})));
    }else{
      const slot=width/values.length,barWidth=Math.min(64,slot*.58);
      points.forEach(point=>{
        const barTop=Math.min(point.y,zeroY),barH=Math.max(2,Math.abs(zeroY-point.y));
        svg.append(svgNode('rect',{x:point.x-barWidth/2,y:barTop,width:barWidth,height:barH,rx:5,class:'agent-chart-bar'}));
      });
    }
    points.forEach((point,index)=>{
      const valueLabel=svgNode('text',{x:point.x,y:(point.value<0?point.y+15:point.y-9),'text-anchor':'middle',class:'agent-chart-value'});valueLabel.textContent=formatAxisTick(point.value);
      const label=svgNode('text',{x:point.x,y:top+height+25,'text-anchor':'middle',class:'agent-chart-axis-label'});label.textContent=labels[index].length>10?labels[index].slice(0,9)+'…':labels[index];
      svg.append(valueLabel,label);
    });
  }
  figure.append(svg);return figure;
}
function diagramEdgeGeometry(from,to,boxW,boxH,horizontal,gap,width,height,lane){
  const x1=from.x+boxW/2,y1=from.y+boxH/2,x2=to.x+boxW/2,y2=to.y+boxH/2;
  const forward=horizontal?to.x-from.x===boxW+gap:to.y-from.y===boxH+gap;
  if(forward){
    return horizontal
      ?{d:`M ${from.x+boxW} ${y1} L ${to.x-3} ${y2}`,labelX:(from.x+boxW+to.x)/2,labelY:y1-8,anchor:'middle'}
      :{d:`M ${x1} ${from.y+boxH} L ${x2} ${to.y-3}`,labelX:x1+9,labelY:(from.y+boxH+to.y)/2+4,anchor:'start'};
  }
  // Route reverse and skipped-node edges outside the row/column rather than through nodes.
  if(horizontal){
    const y=height-20-(lane%4)*13;
    return {d:`M ${x1} ${from.y+boxH} L ${x1} ${y} L ${x2} ${y} L ${x2} ${to.y+boxH+3}`,labelX:(x1+x2)/2,labelY:y-5,anchor:'middle'};
  }
  const x=width-22-(lane%4)*24;
  return {d:`M ${from.x+boxW} ${y1} L ${x} ${y1} L ${x} ${y2} L ${to.x+boxW+3} ${y2}`,labelX:x-7,labelY:(y1+y2)/2-6,anchor:'end'};
}
function renderDiagramBlock(block){
  const nodes=Array.isArray(block.nodes)?block.nodes:[],edges=Array.isArray(block.edges)?block.edges:[];
  if(nodes.length<2||nodes.length>10)return null;
  const horizontal=block.layout==='horizontal',boxW=horizontal?176:270,boxH=72,gap=horizontal?42:34;
  const width=horizontal?48+nodes.length*(boxW+gap):680,height=horizontal?250:48+nodes.length*(boxH+gap);
  const positions=new Map();
  nodes.forEach((node,index)=>positions.set(node.id,horizontal?{x:24+index*(boxW+gap),y:(height-boxH)/2}:{x:(width-boxW)/2,y:24+index*(boxH+gap)}));
  const figure=document.createElement('figure');figure.className='agent-diagram-card';
  if(block.title){const title=document.createElement('figcaption');title.className='agent-chart-title';title.textContent=block.title;figure.append(title);}
  const svg=svgNode('svg',{viewBox:`0 0 ${width} ${height}`,role:'img','aria-label':block.title||'关系图',class:'agent-diagram-svg'});
  const defs=svgNode('defs'),markerId='diagram-arrow-'+crypto.randomUUID().replace(/-/g,'');
  const marker=svgNode('marker',{id:markerId,markerWidth:8,markerHeight:8,refX:7,refY:4,orient:'auto',markerUnits:'strokeWidth'});
  marker.append(svgNode('path',{d:'M0,0 L8,4 L0,8 Z',class:'agent-diagram-arrow'}));defs.append(marker);svg.append(defs);
  let lane=0;
  for(const edge of edges){
    const from=positions.get(edge.from),to=positions.get(edge.to);if(!from||!to)continue;
    const route=diagramEdgeGeometry(from,to,boxW,boxH,horizontal,gap,width,height,lane++);
    svg.append(svgNode('path',{d:route.d,fill:'none','stroke-linejoin':'round',class:'agent-diagram-edge','marker-end':`url(#${markerId})`}));
    if(edge.label){const label=svgNode('text',{x:route.labelX,y:route.labelY,'text-anchor':route.anchor,class:'agent-diagram-edge-label'});label.textContent=String(edge.label).slice(0,40);svg.append(label);}
  }
  for(const node of nodes){
    const pos=positions.get(node.id),group=svgNode('g',{class:'agent-diagram-node-group'});
    group.append(svgNode('rect',{x:pos.x,y:pos.y,width:boxW,height:boxH,rx:12,class:'agent-diagram-node'}));
    const label=svgNode('text',{x:pos.x+boxW/2,y:pos.y+29,'text-anchor':'middle',class:'agent-diagram-label'});label.textContent=String(node.label).slice(0,48);group.append(label);
    if(node.description){const desc=svgNode('text',{x:pos.x+boxW/2,y:pos.y+51,'text-anchor':'middle',class:'agent-diagram-description'});desc.textContent=String(node.description).slice(0,34);group.append(desc);}
    svg.append(group);
  }
  figure.append(svg);return figure;
}
const VISUAL_CARD_ICONS={
  brain:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 4.5a3 3 0 0 0-3 3v.5a2.8 2.8 0 0 0-2 2.7 2.8 2.8 0 0 0 1 2.1A3 3 0 0 0 7 18.2a2.8 2.8 0 0 0 5-1.2V6a2.5 2.5 0 0 0-2.5-1.5Z"/><path d="M14.5 4.5a3 3 0 0 1 3 3v.5a2.8 2.8 0 0 1 2 2.7 2.8 2.8 0 0 1-1 2.1 3 3 0 0 1-1.5 5.4 2.8 2.8 0 0 1-5-1.2V6a2.5 2.5 0 0 1 2.5-1.5Z"/></svg>',
  network:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="2.2"/><circle cx="5.5" cy="18" r="2.2"/><circle cx="18.5" cy="18" r="2.2"/><path d="M12 7.2v4.3m0 0-4.8 4.8m4.8-4.8 4.8 4.8"/></svg>',
  chart:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19h16"/><path d="M7 15v-3m5 3V9m5 6V6"/><path d="m6.5 9.5 4-3 3.5 2 4-4"/></svg>',
  book:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6.5C10.5 5.3 8.4 4.8 5 5v13.5c3.4-.2 5.5.3 7 1.5 1.5-1.2 3.6-1.7 7-1.5V5c-3.4-.2-5.5.3-7 1.5Z"/><path d="M12 6.5V20"/></svg>',
  atom:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(30 12 12)"/><ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(-30 12 12)"/><ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(90 12 12)"/></svg>',
  globe:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M3.8 12h16.4M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5S9.6 5.9 12 3.5Z"/></svg>',
  compass:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="m15.2 8.8-2 4.4-4.4 2 2-4.4 4.4-2Z"/></svg>',
  target:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/></svg>',
  layers:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 4 8.5 4.5L12 13 3.5 8.5 12 4Z"/><path d="m3.5 12.5 8.5 4.5 8.5-4.5"/><path d="m3.5 16.5 8.5 4.5 8.5-4.5"/></svg>',
  spark:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.1 5.4L19.5 10.5l-5.4 2.1L12 18l-2.1-5.4-5.4-2.1 5.4-2.1L12 3Z"/></svg>',
  shield:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 5.5 6v5.5c0 4.4 2.8 7.6 6.5 9 3.7-1.4 6.5-4.6 6.5-9V6L12 3.5Z"/></svg>',
  clock:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v4.8l3.2 1.9"/></svg>',
  lightbulb:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.8 10.6c.7.6 1.2 1.4 1.3 2.4h5c.1-1 .6-1.8 1.3-2.4A6 6 0 0 0 12 3Z"/></svg>',
  code:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8.5 8-4 4 4 4m7-8 4 4-4 4m-2.5-10-2 12"/></svg>',
  scale:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16M7 20h10M5 8h14"/><path d="m6 8-2.5 5.5a3 3 0 0 0 5 0L6 8Zm12 0-2.5 5.5a3 3 0 0 0 5 0L18 8Z"/></svg>',
  rocket:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 9.5 9.5 14.5M12 4.5c3.5-.5 6.5.5 7.5 1.5 1 1 2 4 1.5 7.5l-5.5 5.5-4-4L6 9.5 12 4.5Z"/><path d="M6 15.5c-1.4.4-2.2 1.6-2.5 3.5 1.9-.3 3.1-1.1 3.5-2.5"/></svg>'
};
function renderConceptDiagramBlock(block){
  const type=block.diagram_type;
  const figure=document.createElement('figure');
  figure.className='concept-diagram-card concept-type-'+(type||'concentric');
  if(block.title){
    const title=document.createElement('div');
    title.className='concept-diagram-title';
    title.textContent=block.title;
    figure.append(title);
  }
  if(type==='timeline'){
    const steps=Array.isArray(block.steps)?block.steps:[];
    if(steps.length<2)return null;
    const track=document.createElement('div');
    track.className='concept-timeline';
    steps.forEach((step,idx)=>{
      const item=document.createElement('div');
      item.className='concept-timeline-item';
      const head=document.createElement('div');
      head.className='concept-timeline-head';
      const badge=document.createElement('span');
      badge.className='concept-timeline-stage';
      badge.textContent=step.stage||String(idx+1).padStart(2,'0');
      const line=document.createElement('span');
      line.className='concept-timeline-line';
      head.append(badge,line);
      const label=document.createElement('strong');
      label.className='concept-timeline-label';
      label.textContent=step.label||'';
      item.append(head,label);
      if(step.sublabel){
        const desc=document.createElement('p');
        desc.className='concept-timeline-sub';
        desc.textContent=step.sublabel;
        item.append(desc);
      }
      track.append(item);
    });
    figure.append(track);
  }else if(type==='concentric'){
    const layers=Array.isArray(block.layers)?block.layers:[];
    if(layers.length<2)return null;
    const hasCallout=Boolean(block.callout&&Number.isInteger(block.callout.layer_index));
    const svg=svgNode('svg',{viewBox:'0 0 680 390',role:'img','aria-label':block.title||'同心圆概念图',class:'concept-diagram-svg'});
    const cx=hasCallout?274:340,cy=195;
    const count=layers.length;
    const radii=count===2?[86,158]:count===3?[68,118,166]:[54,94,132,168];
    for(let i=count-1;i>=0;i--){
      const r=radii[i],isOuter=i===count-1,isCore=i===0;
      const cls=isCore?'concept-ring-core':isOuter?'concept-ring-outer':'concept-ring-mid';
      svg.append(svgNode('circle',{cx,cy,r,class:cls,'data-layer':i}));
      const layer=layers[i];
      if(isCore){
        const hasSub=Boolean(layer.sublabel);
        const t1=svgNode('text',{x:cx,y:hasSub?cy-6:cy+5,'text-anchor':'middle',class:'concept-text-core'});
        t1.textContent=layer.label;svg.append(t1);
        if(hasSub){
          const t2=svgNode('text',{x:cx,y:cy+18,'text-anchor':'middle',class:'concept-text-core-sub'});
          t2.textContent=layer.sublabel;svg.append(t2);
        }
      }else{
        const prevR=radii[i-1];
        const midBand=(r+prevR)/2;
        const topY=cy-midBand+5;
        const tTop=svgNode('text',{x:cx,y:topY,'text-anchor':'middle',class:isOuter?'concept-text-outer':'concept-text-mid'});
        tTop.textContent=layer.label;svg.append(tTop);
        if(layer.sublabel){
          const botY=cy+midBand+5;
          const tBot=svgNode('text',{x:cx,y:botY,'text-anchor':'middle',class:isOuter?'concept-text-outer-sub':'concept-text-mid-sub'});
          tBot.textContent=layer.sublabel;svg.append(tBot);
        }
      }
    }
    if(hasCallout){
      const idx=Math.max(0,Math.min(count-1,block.callout.layer_index));
      const rTarget=radii[idx],rInner=idx>0?radii[idx-1]:0;
      const anchorX=cx+(idx===0?rTarget*0.7:(rTarget+rInner)/2);
      const lineEndX=cx+radii[count-1]+28;
      svg.append(svgNode('line',{x1:anchorX+8,y1:cy,x2:lineEndX,y2:cy,class:'concept-callout-line'}));
      svg.append(svgNode('circle',{cx:anchorX,cy,r:5.5,class:'concept-callout-dot'}));
      const callText=svgNode('text',{x:lineEndX+12,y:cy+6,'text-anchor':'start',class:'concept-callout-label'});
      callText.textContent=block.callout.label.length>15?block.callout.label.slice(0,14)+'…':block.callout.label;
      svg.append(callText);
    }
    figure.append(svg);
  }else if(type==='pyramid'){
    const layers=Array.isArray(block.layers)?block.layers:[];
    if(layers.length<3)return null;
    const svg=svgNode('svg',{viewBox:'0 0 680 340',role:'img','aria-label':block.title||'金字塔层级图',class:'concept-diagram-svg'});
    const n=layers.length,topY=24,totalH=292,gap=6,bandH=(totalH-(n-1)*gap)/n,cx=232,minW=100,maxW=350;
    layers.forEach((layer,i)=>{
      const y1=topY+i*(bandH+gap),y2=y1+bandH;
      const w1=minW+(maxW-minW)*(i/n),w2=minW+(maxW-minW)*((i+1)/n);
      const pts=`${cx-w1/2},${y1} ${cx+w1/2},${y1} ${cx+w2/2},${y2} ${cx-w2/2},${y2}`;
      svg.append(svgNode('polygon',{points:pts,class:'concept-pyramid-band','data-tier':i}));
      const midY=(y1+y2)/2+5;
      const label=svgNode('text',{x:cx,y:midY,'text-anchor':'middle',class:i===0?'concept-text-core':'concept-text-mid'});
      label.textContent=layer.label.length>16?layer.label.slice(0,15)+'…':layer.label;svg.append(label);
      if(layer.sublabel){
        const rightEdge=cx+(w1+w2)/4;
        svg.append(svgNode('line',{x1:rightEdge+8,y1:midY-4,x2:436,y2:midY-4,class:'concept-callout-line'}));
        const sub=svgNode('text',{x:446,y:midY,'text-anchor':'start',class:'concept-pyramid-sub'});
        sub.textContent=layer.sublabel.length>18?layer.sublabel.slice(0,17)+'…':layer.sublabel;svg.append(sub);
      }
    });
    figure.append(svg);
  }else if(type==='cycle'){
    const steps=Array.isArray(block.steps)?block.steps:[];
    if(steps.length<3)return null;
    const svg=svgNode('svg',{viewBox:'0 0 680 380',role:'img','aria-label':block.title||'循环飞轮图',class:'concept-diagram-svg'});
    const defs=svgNode('defs'),markerId='cycle-arr-'+crypto.randomUUID().replace(/-/g,'');
    const marker=svgNode('marker',{id:markerId,markerWidth:7,markerHeight:7,refX:6,refY:3.5,orient:'auto'});
    marker.append(svgNode('path',{d:'M0,0 L7,3.5 L0,7 Z',class:'concept-cycle-arrow'}));
    defs.append(marker);svg.append(defs);
    const cx=340,cy=190,rx=206,ry=124,n=steps.length;
    svg.append(svgNode('ellipse',{cx,cy,rx,ry,class:'concept-cycle-orbit'}));
    if(block.center_label){
      const center=svgNode('text',{x:cx,y:cy+5,'text-anchor':'middle',class:'concept-cycle-center'});
      center.textContent=block.center_label;svg.append(center);
    }
    const pts=steps.map((_,i)=>{
      const a=-Math.PI/2+(Math.PI*2*i)/n;
      return {x:cx+rx*Math.cos(a),y:cy+ry*Math.sin(a),a};
    });
    for(let i=0;i<n;i++){
      const a1=pts[i].a+0.26,a2=pts[(i+1)%n].a-0.26;
      const sx=cx+rx*Math.cos(a1),sy=cy+ry*Math.sin(a1);
      const ex=cx+rx*Math.cos(a2),ey=cy+ry*Math.sin(a2);
      svg.append(svgNode('path',{d:`M ${sx.toFixed(1)} ${sy.toFixed(1)} A ${rx} ${ry} 0 0 1 ${ex.toFixed(1)} ${ey.toFixed(1)}`,class:'concept-cycle-arc','marker-end':`url(#${markerId})`}));
    }
    steps.forEach((step,i)=>{
      const p=pts[i],boxW=148,boxH=step.sublabel?58:42;
      svg.append(svgNode('rect',{x:p.x-boxW/2,y:p.y-boxH/2,width:boxW,height:boxH,rx:12,class:'concept-cycle-node'}));
      const t1=svgNode('text',{x:p.x,y:step.sublabel?p.y-5:p.y+5,'text-anchor':'middle',class:'concept-cycle-label'});
      t1.textContent=step.label;svg.append(t1);
      if(step.sublabel){
        const t2=svgNode('text',{x:p.x,y:p.y+15,'text-anchor':'middle',class:'concept-cycle-sub'});
        t2.textContent=step.sublabel.length>18?step.sublabel.slice(0,17)+'…':step.sublabel;svg.append(t2);
      }
    });
    figure.append(svg);
  }else if(type==='quadrant'){
    const svg=svgNode('svg',{viewBox:'0 0 680 390',role:'img','aria-label':block.title||'四象限矩阵图',class:'concept-diagram-svg'});
    const left=110,right=570,top=44,bottom=332,midX=(left+right)/2,midY=(top+bottom)/2;
    svg.append(svgNode('rect',{x:left,y:top,width:right-left,height:bottom-top,rx:12,class:'concept-quad-frame'}));
    svg.append(svgNode('line',{x1:midX,y1:top,x2:midX,y2:bottom,class:'concept-quad-axis'}));
    svg.append(svgNode('line',{x1:left,y1:midY,x2:right,y2:midY,class:'concept-quad-axis'}));
    const q=Array.isArray(block.quadrants)?block.quadrants:[];
    const qCoords=[
      {x:left+16,y:top+24,anchor:'start',text:q[0]||''},
      {x:right-16,y:top+24,anchor:'end',text:q[1]||''},
      {x:left+16,y:bottom-14,anchor:'start',text:q[2]||''},
      {x:right-16,y:bottom-14,anchor:'end',text:q[3]||''}
    ];
    for(const item of qCoords){
      if(!item.text)continue;
      const t=svgNode('text',{x:item.x,y:item.y,'text-anchor':item.anchor,class:'concept-quad-label'});
      t.textContent=item.text;svg.append(t);
    }
    if(block.y_axis){
      const yHi=svgNode('text',{x:midX,y:24,'text-anchor':'middle',class:'concept-axis-caption'});yHi.textContent='↑ '+block.y_axis.high;svg.append(yHi);
      const yLo=svgNode('text',{x:midX,y:362,'text-anchor':'middle',class:'concept-axis-caption'});yLo.textContent='↓ '+block.y_axis.low;svg.append(yLo);
    }
    if(block.x_axis){
      const clip=s=>String(s||'').length>8?String(s).slice(0,7)+'…':String(s||'');
      const xLo=svgNode('text',{x:left-10,y:midY+4,'text-anchor':'end',class:'concept-axis-caption'});xLo.textContent=clip(block.x_axis.low);svg.append(xLo);
      const xHi=svgNode('text',{x:right+10,y:midY+4,'text-anchor':'start',class:'concept-axis-caption'});xHi.textContent=clip(block.x_axis.high);svg.append(xHi);
    }
    for(const pt of block.points||[]){
      const px=left+24+((right-left-48)*Math.max(0,Math.min(100,pt.x)))/100;
      const py=bottom-24-((bottom-top-48)*Math.max(0,Math.min(100,pt.y)))/100;
      svg.append(svgNode('circle',{cx:px,cy:py,r:pt.highlight?7:5.5,class:pt.highlight?'concept-point-dot is-highlight':'concept-point-dot'}));
      const lbl=svgNode('text',{x:px,y:py-11,'text-anchor':'middle',class:'concept-point-label'});
      lbl.textContent=pt.label;svg.append(lbl);
    }
    figure.append(svg);
  }else{
    return null;
  }
  if(block.caption){
    const cap=document.createElement('figcaption');
    cap.className='concept-diagram-caption';
    cap.textContent=block.caption;
    figure.append(cap);
  }
  return figure;
}
function renderCardGridBlock(block){
  const cards=Array.isArray(block.cards)?block.cards:[];
  if(!cards.length)return null;
  const section=document.createElement('section');
  section.className='visual-card-grid-wrap';
  if(block.title){
    const heading=document.createElement('div');
    heading.className='visual-card-grid-title';
    heading.textContent=block.title;
    section.append(heading);
  }
  const grid=document.createElement('div');
  grid.className='visual-card-grid cols-'+(block.columns===3?3:2);
  for(const card of cards){
    const interactive=typeof card.prompt==='string'&&card.prompt.trim().length>0;
    const el=document.createElement(interactive?'button':'div');
    if(interactive){
      el.type='button';
      el.addEventListener('click',()=>{
        if(state.busy||chatSwitching)return;
        sendMessage(card.prompt.trim());
      });
    }
    el.className='visual-grid-card'+(interactive?' is-interactive':'');
    const top=document.createElement('div');
    top.className='visual-grid-card-top';
    const icon=document.createElement('span');
    icon.className='visual-grid-card-icon';
    icon.innerHTML=VISUAL_CARD_ICONS[card.icon]||VISUAL_CARD_ICONS.spark;
    top.append(icon);
    if(card.tag){
      const tag=document.createElement('span');
      tag.className='visual-grid-card-tag';
      tag.textContent=card.tag;
      top.append(tag);
    }else if(interactive){
      const arrow=document.createElement('span');
      arrow.className='visual-grid-card-arrow';
      arrow.textContent='↗';
      arrow.setAttribute('aria-hidden','true');
      top.append(arrow);
    }
    const title=document.createElement('strong');
    title.className='visual-grid-card-title';
    title.textContent=card.title||'';
    const desc=document.createElement('p');
    desc.className='visual-grid-card-desc';
    desc.textContent=card.description||'';
    el.append(top,title,desc);
    grid.append(el);
  }
  section.append(grid);
  return section;
}
function buildActionArtworkSvg(artwork){
  const id='art-'+crypto.randomUUID().replace(/-/g,'').slice(0,8);
  const svg=svgNode('svg',{viewBox:'0 0 640 340',preserveAspectRatio:'xMidYMid slice',class:'visual-action-art-svg','aria-hidden':'true'});
  const defs=svgNode('defs');
  if(artwork==='aurora'){
    defs.innerHTML=`<linearGradient id="${id}bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#061224"/><stop offset="65%" stop-color="#0b243b"/><stop offset="100%" stop-color="#07131e"/></linearGradient>
      <linearGradient id="${id}a1" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#22d3ee" stop-opacity=".05"/><stop offset="45%" stop-color="#34d399" stop-opacity=".55"/><stop offset="100%" stop-color="#38bdf8" stop-opacity=".08"/></linearGradient>
      <filter id="${id}b"><feGaussianBlur stdDeviation="18"/></filter>`;
    svg.append(defs);
    svg.append(svgNode('rect',{width:640,height:340,fill:`url(#${id}bg)`}));
    svg.append(svgNode('path',{d:'M-20,170 C110,60 220,210 370,110 C490,30 570,150 670,85 L670,215 C530,245 430,155 310,220 C175,295 85,180 -20,240 Z',fill:`url(#${id}a1)`,filter:`url(#${id}b)`}));
    svg.append(svgNode('path',{d:'M0,268 L135,212 L255,250 L410,192 L540,242 L640,210 L640,340 L0,340 Z',fill:'#070d16'}));
  }else if(artwork==='horizon'||artwork==='ember'){
    const warm=artwork==='ember';
    defs.innerHTML=`<linearGradient id="${id}bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${warm?'#1a1026':'#0c1d3a'}"/><stop offset="58%" stop-color="${warm?'#6d2c3d':'#1f4d7a'}"/><stop offset="100%" stop-color="${warm?'#d97742':'#f0a46c'}"/></linearGradient>
      <radialGradient id="${id}sun" cx="50%" cy="68%" r="36%"><stop offset="0%" stop-color="#fff4d6" stop-opacity=".95"/><stop offset="45%" stop-color="${warm?'#fb923c':'#f59e0b'}" stop-opacity=".55"/><stop offset="100%" stop-color="#fb923c" stop-opacity="0"/></radialGradient>`;
    svg.append(defs);
    svg.append(svgNode('rect',{width:640,height:340,fill:`url(#${id}bg)`}));
    svg.append(svgNode('circle',{cx:320,cy:232,r:148,fill:`url(#${id}sun)`}));
    svg.append(svgNode('path',{d:'M0,252 Q160,232 320,246 T640,240 L640,340 L0,340 Z',fill:'#09111c',opacity:'.92'}));
  }else if(artwork==='ocean'||artwork==='forest'){
    const ocean=artwork==='ocean';
    defs.innerHTML=`<linearGradient id="${id}bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${ocean?'#061829':'#081b18'}"/><stop offset="55%" stop-color="${ocean?'#0f3b5c':'#123c31'}"/><stop offset="100%" stop-color="${ocean?'#092338':'#0a201b'}"/></linearGradient>
      <radialGradient id="${id}glow" cx="55%" cy="42%" r="50%"><stop offset="0%" stop-color="${ocean?'#38bdf8':'#34d399'}" stop-opacity=".42"/><stop offset="100%" stop-color="${ocean?'#0ea5e9':'#10b981'}" stop-opacity="0"/></radialGradient>`;
    svg.append(defs);
    svg.append(svgNode('rect',{width:640,height:340,fill:`url(#${id}bg)`}));
    svg.append(svgNode('circle',{cx:350,cy:140,r:210,fill:`url(#${id}glow)`}));
    svg.append(svgNode('path',{d:'M0,230 C130,195 250,265 390,225 C500,195 575,235 640,215 L640,340 L0,340 Z',fill:'#061018',opacity:'.72'}));
    svg.append(svgNode('path',{d:'M0,275 C160,245 310,305 470,268 C550,250 605,270 640,262 L640,340 L0,340 Z',fill:'#050b12'}));
  }else{
    // cosmos (default, homage to cosmic exploration banner)
    defs.innerHTML=`<linearGradient id="${id}bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#051324"/><stop offset="52%" stop-color="#0a2039"/><stop offset="100%" stop-color="#050d1a"/></linearGradient>
      <radialGradient id="${id}core" cx="52%" cy="48%" r="44%"><stop offset="0%" stop-color="#fff4d2" stop-opacity=".95"/><stop offset="22%" stop-color="#fb923c" stop-opacity=".82"/><stop offset="54%" stop-color="#c2410c" stop-opacity=".35"/><stop offset="100%" stop-color="#0a2039" stop-opacity="0"/></radialGradient>
      <radialGradient id="${id}neb" cx="38%" cy="32%" r="48%"><stop offset="0%" stop-color="#38bdf8" stop-opacity=".30"/><stop offset="100%" stop-color="#0a2039" stop-opacity="0"/></radialGradient>
      <filter id="${id}blur"><feGaussianBlur stdDeviation="10"/></filter>`;
    svg.append(defs);
    svg.append(svgNode('rect',{width:640,height:340,fill:`url(#${id}bg)`}));
    svg.append(svgNode('circle',{cx:260,cy:120,r:220,fill:`url(#${id}neb)`}));
    const spiral=svgNode('g',{transform:'translate(332 162) rotate(-22)'});
    spiral.append(svgNode('ellipse',{cx:0,cy:0,rx:225,ry:84,fill:`url(#${id}core)`,filter:`url(#${id}blur)`}));
    spiral.append(svgNode('ellipse',{cx:0,cy:0,rx:186,ry:62,fill:'none',stroke:'#fb923c','stroke-opacity':'.48','stroke-width':'6','stroke-dasharray':'28 16'}));
    spiral.append(svgNode('ellipse',{cx:0,cy:0,rx:124,ry:38,fill:'none',stroke:'#fde68a','stroke-opacity':'.62','stroke-width':'4','stroke-dasharray':'18 10'}));
    spiral.append(svgNode('ellipse',{cx:0,cy:0,rx:52,ry:20,fill:'#fef3c7',opacity:'.72',filter:`url(#${id}blur)`}));
    svg.append(spiral);
    for(const [sx,sy,sr,so] of [[68,48,1.3,.8],[124,94,1,.65],[192,42,1.6,.9],[478,56,1.4,.85],[545,108,1.1,.7],[590,46,1.5,.8],[96,178,1,.55],[520,210,1.2,.6],[412,38,1.1,.75],[248,74,1.2,.7],[452,146,1.3,.7]]){
      svg.append(svgNode('circle',{cx:sx,cy:sy,r:sr,fill:'#e2f1ff',opacity:so}));
    }
    svg.append(svgNode('path',{d:'M0,282 L130,256 L248,274 L320,264 L418,282 L545,254 L640,276 L640,340 L0,340 Z',fill:'#060c14'}));
    // Subtle stargazer silhouette
    svg.append(svgNode('circle',{cx:318,cy:204,r:8.5,fill:'#08111c'}));
    svg.append(svgNode('path',{d:'M306,220 C306,214 330,214 330,220 L332,254 L325,254 L324,292 L319,292 L318,258 L317,258 L316,292 L311,292 L310,254 L304,254 Z',fill:'#08111c'}));
  }
  return svg;
}
function renderActionCardBlock(block){
  if(!block?.title||!block?.primary_action?.label)return null;
  const card=document.createElement('section');
  card.className='visual-action-card';
  if(block.eyebrow){
    const eyebrow=document.createElement('div');
    eyebrow.className='visual-action-eyebrow';
    eyebrow.textContent=block.eyebrow;
    card.append(eyebrow);
  }
  const hasImage=typeof block.image_asset_id==='string'&&block.image_asset_id;
  if(hasImage||block.artwork!=='none'){
    const banner=document.createElement('div');
    banner.className='visual-action-banner';
    if(hasImage){
      const img=document.createElement('img');
      img.src='/api/assets/'+encodeURIComponent(block.image_asset_id);
      img.alt=block.title;
      img.loading='lazy';
      banner.append(img);
    }else{
      banner.append(buildActionArtworkSvg(block.artwork||'cosmos'));
    }
    if(block.source_badge){
      const badge=document.createElement('span');
      badge.className='visual-action-source';
      badge.textContent=block.source_badge;
      banner.append(badge);
    }
    card.append(banner);
  }
  const title=document.createElement('h4');
  title.className='visual-action-title';
  title.textContent=block.title;
  card.append(title);
  if(block.description){
    const desc=document.createElement('p');
    desc.className='visual-action-desc';
    desc.textContent=block.description;
    card.append(desc);
  }
  if(Array.isArray(block.tags)&&block.tags.length){
    const tagRow=document.createElement('div');
    tagRow.className='visual-action-tags';
    block.tags.forEach((tag,idx)=>{
      const pill=document.createElement('span');
      pill.className='visual-action-tag'+(idx<2?' is-accent':'');
      pill.textContent=tag;
      tagRow.append(pill);
    });
    card.append(tagRow);
  }
  const actions=document.createElement('div');
  actions.className='visual-action-buttons';
  const primary=document.createElement('button');
  primary.type='button';
  primary.className='visual-action-primary';
  primary.textContent=block.primary_action.label;
  primary.addEventListener('click',()=>{
    if(state.busy||chatSwitching)return;
    sendMessage(block.primary_action.prompt);
  });
  actions.append(primary);
  if(block.secondary_action?.label&&block.secondary_action?.prompt){
    const secondary=document.createElement('button');
    secondary.type='button';
    secondary.className='visual-action-secondary';
    secondary.textContent=block.secondary_action.label;
    secondary.addEventListener('click',()=>{
      if(state.busy||chatSwitching)return;
      sendMessage(block.secondary_action.prompt);
    });
    actions.append(secondary);
  }
  card.append(actions);
  return card;
}
function renderGoalPlanBlock(block){
  if(!block||typeof block.goal_title!=='string'||!Array.isArray(block.milestones)||!block.milestones.length)return null;
  const card=document.createElement('section');
  card.className='goal-plan-card';

  const header=document.createElement('header');
  header.className='goal-plan-header';
  const titleWrap=document.createElement('div');
  const eyebrow=document.createElement('span');
  eyebrow.className='goal-plan-eyebrow';
  eyebrow.textContent='目标推进路线';
  const h4=document.createElement('h4');
  h4.className='goal-plan-title';
  h4.textContent=block.goal_title;
  titleWrap.append(eyebrow,h4);
  const meta=document.createElement('div');
  meta.className='goal-plan-meta';
  if(block.horizon_label){
    const pill=document.createElement('span');pill.className='goal-plan-pill';pill.textContent=block.horizon_label;meta.append(pill);
  }
  if(Number.isFinite(block.daily_minutes)){
    const pill=document.createElement('span');pill.className='goal-plan-pill';pill.textContent=`每日 ${block.daily_minutes} 分钟`;meta.append(pill);
  }
  header.append(titleWrap,meta);
  card.append(header);

  if(block.rationale){
    const p=document.createElement('p');p.className='goal-plan-rationale';p.textContent=block.rationale;card.append(p);
  }

  if(block.today_first_step&&typeof block.today_first_step.text==='string'){
    const firstBox=document.createElement('div');
    firstBox.className='goal-plan-first-step';
    const top=document.createElement('div');
    top.className='goal-plan-first-top';
    const badge=document.createElement('span');
    badge.className='goal-plan-first-badge';
    badge.textContent=`今日第一步 · ${block.today_first_step.minutes||15} 分钟`;
    top.append(badge);
    const stepText=document.createElement('p');
    stepText.className='goal-plan-first-text';
    stepText.textContent=block.today_first_step.text;
    firstBox.append(top,stepText);
    if(block.today_first_step.fallback_2min){
      const fb=document.createElement('p');
      fb.className='goal-plan-fallback';
      const fbTag=document.createElement('strong');
      fbTag.textContent='2 分钟保底版：';
      fb.append(fbTag,document.createTextNode(block.today_first_step.fallback_2min));
      firstBox.append(fb);
    }
    card.append(firstBox);
  }

  const list=document.createElement('ol');
  list.className='goal-plan-milestones';
  for(const m of block.milestones){
    const li=document.createElement('li');
    li.className='goal-plan-stage';
    const stageHead=document.createElement('div');
    stageHead.className='goal-plan-stage-head';
    const stTag=document.createElement('span');stTag.className='goal-plan-stage-tag';stTag.textContent=m.stage||'阶段';
    const stTitle=document.createElement('strong');stTitle.textContent=m.title||'';
    stageHead.append(stTag,stTitle);
    li.append(stageHead);
    if(m.deliverable){
      const deliv=document.createElement('p');deliv.className='goal-plan-deliverable';deliv.textContent='阶段成果：'+m.deliverable;li.append(deliv);
    }
    if(Array.isArray(m.actions)&&m.actions.length){
      const ul=document.createElement('ul');ul.className='goal-plan-actions-list';
      for(const act of m.actions){
        const ali=document.createElement('li');ali.textContent=act;ul.append(ali);
      }
      li.append(ul);
    }
    list.append(li);
  }
  card.append(list);

  if(Array.isArray(block.obstacles)&&block.obstacles.length){
    const obsBox=document.createElement('div');obsBox.className='goal-plan-obstacles';
    const obsTitle=document.createElement('span');obsTitle.className='goal-plan-sublabel';obsTitle.textContent='常见阻力与预案';
    obsBox.append(obsTitle);
    const obsGrid=document.createElement('div');obsGrid.className='goal-plan-obs-grid';
    for(const o of block.obstacles){
      const item=document.createElement('div');item.className='goal-plan-obs-item';
      const r=document.createElement('strong');r.textContent=o.risk||'';
      const c=document.createElement('p');c.textContent=o.countermeasure||'';
      item.append(r,c);obsGrid.append(item);
    }
    obsBox.append(obsGrid);
    card.append(obsBox);
  }

  const adoptKey='becoming-adopted-goal-plans';
  const readAdopted=()=>{try{const a=JSON.parse(localStorage.getItem(adoptKey)||'[]');return new Set(Array.isArray(a)?a:[]);}catch{return new Set();}};
  const markAdopted=id=>{if(!id)return;try{const s=readAdopted();s.add(id);localStorage.setItem(adoptKey,JSON.stringify([...s].slice(-80)));}catch{}};
  const alreadyAdopted=Boolean(block.plan_id&&readAdopted().has(block.plan_id));

  const footer=document.createElement('div');
  footer.className='goal-plan-footer';
  const note=document.createElement('span');
  note.className='goal-plan-footer-note';
  note.textContent=alreadyAdopted?'已写入「未来 · 目标」与今日行动':'尚未写入目标库，确认后自动创建目标与今日行动';
  const adoptBtn=document.createElement('button');
  adoptBtn.type='button';
  adoptBtn.className='goal-plan-adopt-btn'+(alreadyAdopted?' is-adopted':'');
  adoptBtn.textContent=alreadyAdopted?'已写入「未来 · 目标」':'采纳并创建目标与今日行动';
  adoptBtn.disabled=alreadyAdopted;
  adoptBtn.addEventListener('click',async()=>{
    if(adoptBtn.disabled)return;
    adoptBtn.disabled=true;
    adoptBtn.textContent='正在写入…';
    try{
      const stageActions=block.milestones[0]?.actions?.slice(0,3)||[];
      const res=await rawApi('/api/desktop/goal-plan/adopt',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({
          goal_title:block.goal_title,
          motivation:block.motivation||block.rationale||'',
          today_first_step:block.today_first_step||null,
          actions:stageActions
        })
      });
      markAdopted(block.plan_id);
      adoptBtn.textContent='已写入「未来 · 目标」';
      adoptBtn.classList.add('is-adopted');
      note.textContent=`已创建目标「${res.goal?.text||block.goal_title}」及 ${res.actions?.length||0} 条行动`;
      toast('已将目标与今日第一步写入「未来」',{tone:'success'});
      window.dispatchEvent(new CustomEvent('becoming:goal-created',{detail:{goal:res.goal}}));
      void refreshCompanionPulse();
    }catch(error){
      adoptBtn.disabled=false;
      adoptBtn.textContent='采纳并创建目标与今日行动';
      toast(error?.message||'写入目标失败',{tone:'error'});
    }
  });
  footer.append(note,adoptBtn);
  card.append(footer);
  return card;
}
function renderContentBlocks(container,blocks=[]){
  for(const block of blocks){
    if(!block||typeof block!=='object')continue;
    if(block.type==='chart'){
      const chart=renderChartBlock(block);if(chart)container.append(chart);
    }else if(block.type==='diagram'){
      const diagram=renderDiagramBlock(block);if(diagram)container.append(diagram);
    }else if(block.type==='concept_diagram'){
      const concept=renderConceptDiagramBlock(block);if(concept)container.append(concept);
    }else if(block.type==='card_grid'){
      const grid=renderCardGridBlock(block);if(grid)container.append(grid);
    }else if(block.type==='action_card'){
      const actionCard=renderActionCardBlock(block);if(actionCard)container.append(actionCard);
    }else if(block.type==='goal_plan'){
      const goalPlan=renderGoalPlanBlock(block);if(goalPlan)container.append(goalPlan);
    }else if(block.type==='image'){
      const src=typeof block.asset_id==='string'?'/api/assets/'+encodeURIComponent(block.asset_id):(typeof block.src==='string'&&block.src.startsWith('/api/assets/')?block.src:null);
      if(!src)continue;
      const figure=document.createElement('figure');figure.className='agent-image-card';
      const img=document.createElement('img');img.src=src;img.alt=String(block.alt||'生成的图片').slice(0,300);img.loading='lazy';figure.append(img);
      if(block.caption){const caption=document.createElement('figcaption');caption.textContent=block.caption;figure.append(caption);}
      container.append(figure);
    }else if(block.type==='document'&&typeof block.asset_id==='string'){
      const link=document.createElement('a');link.className='agent-document-link';link.href='/api/assets/'+encodeURIComponent(block.asset_id);link.textContent=String(block.title||'打开文件');link.download='';container.append(link);
    }else if(block.type==='link'&&typeof block.url==='string'){
      let url=null;try{const parsed=new URL(block.url,location.origin);if(parsed.protocol==='http:'||parsed.protocol==='https:')url=parsed.href;}catch{}
      if(url){const link=document.createElement('a');link.href=url;link.target='_blank';link.rel='noopener noreferrer';link.textContent=String(block.title||url);container.append(link);}
    }
  }
}
function stripVisualMarkers(text){
  return String(text||'').replace(/^\s*\[\[visual:[A-Za-z0-9_-]{3,40}\]\]\s*$/gm,'').replace(/\[\[visual:[A-Za-z0-9_-]{3,40}\]\]/g,'').replace(/\n{3,}/g,'\n\n').trim();
}
function withoutImageLinks(text,blocks){
  const ids=new Set(blocks.filter(b=>b?.type==='image'&&typeof b.asset_id==='string').map(b=>b.asset_id));
  return stripVisualMarkers(text.replace(/!\[[^\]]*\]\(asset:\/\/([^)]+)\)/g,(all,id)=>ids.has(id)?'':all));
}
function plainSnippet(text){
  return stripVisualMarkers(text).replace(/!\[[^\]]*\]\([^)]+\)/g,'').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/(\*\*|__|~~|`)/g,'').replace(/(^|\n)\s*#{1,6}\s+/g,'$1').replace(/\s+/g,' ').trim();
}
function renderAssistantContent(container,text,blocks=[]){
  const visualBlocks=(blocks||[]).filter(block=>block&&block.type!=='archive_suggestion');
  const byId=new Map();
  for(const block of visualBlocks){
    if(typeof block.block_id==='string'&&block.block_id)byId.set(block.block_id,block);
  }
  const anchored=new Set();
  const markerRe=/\[\[visual:([A-Za-z0-9_-]{3,40})\]\]/g;
  const markerEvents=[];
  if(byId.size){
    let m;
    while((m=markerRe.exec(text))){
      const prefix=text.slice(0,m.index);
      const insideFence=(prefix.match(/^\s*```/gm)||[]).length%2!==0;
      if(!insideFence&&byId.has(m[1])&&!anchored.has(m[1])){
        anchored.add(m[1]);
        markerEvents.push({start:m.index,end:m.index+m[0].length,block:byId.get(m[1])});
      }
    }
  }
  const remaining=visualBlocks.filter(b=>!(b.block_id&&anchored.has(b.block_id)));
  const placed=[],trailing=[];
  for(const block of remaining){
    const offset=block?.text_offset;
    // Split only at a paragraph boundary, never inside a fenced code block.
    const boundary=Number.isInteger(offset)&&offset>0&&offset<text.length&&/^\s*\n\s*\n/.test(text.slice(offset));
    const prefix=boundary?text.slice(0,offset):'';
    const insideFence=boundary&&(prefix.match(/^\s*```/gm)||[]).length%2!==0;
    if(boundary&&!insideFence)placed.push({start:offset,end:offset,block});else trailing.push(block);
  }
  const allPlaced=[...markerEvents,...placed].sort((a,b)=>a.start-b.start);
  let cursor=0;
  for(const item of allPlaced){
    if(item.start<cursor)continue;
    const segment=text.slice(cursor,item.start).trim();
    const clean=withoutImageLinks(segment,visualBlocks);if(clean)container.append(renderMarkdown(clean));
    renderContentBlocks(container,[item.block]);cursor=item.end;
  }
  const rest=text.slice(cursor).trim();
  const clean=withoutImageLinks(rest,visualBlocks);if(clean)container.append(renderMarkdown(clean));
  renderContentBlocks(container,trailing);
}
let fragmentInitialValue='';
function isFragmentDialogDirty(){
  const input=$('fragment-text');
  return Boolean($('fragment-dialog')?.open&&input&&input.value!==fragmentInitialValue);
}
function openFragmentEditor({text='',source_role='note',source_turn_id=null,id=null,record_kind='fragment'}={}){
  const dialog=$('fragment-dialog'),form=$('fragment-form'),input=$('fragment-text'),button=form.querySelector('[type=submit]');
  if(dialog.open||button.disabled)return;
  $('fragment-heading').textContent=id?(record_kind==='review'?'编辑回顾':record_kind==='goal_closure'?'编辑结语':'编辑片段'):record_kind==='review'?'留存这次回顾':source_role==='note'?'随手一念':'留存为片段';
  $('fragment-source').textContent=record_kind==='review'?'来自历史回看 · 整理为一份阶段小结':record_kind==='goal_closure'?'来自目标收尾时的个人结语':source_role==='assistant'?'源自一次回应 · 可整理后留存':source_role==='user'?'源自你的表达 · 可整理后留存':'只记录此刻的想法，不发起对话';
  input.value=text;fragmentInitialValue=text;
  openDialog(dialog,{checkDirty:isFragmentDialogDirty});
  input.focus({preventScroll:true});
  form.onsubmit=async event=>{
    event.preventDefault();const content=input.value.trim();
    if(!content||content.length>4000){shakeX(input);toast('请输入 1–4000 字的片段',{tone:'warn'});return;}
    button.disabled=true;
    try{
      await api('/api/fragments'+(id?'/'+encodeURIComponent(id):''),{method:id?'PATCH':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(id?{text:content}:{text:content,source_role,source_turn_id,record_kind})});
      fragmentInitialValue=input.value;
      await closeDialog(dialog,{checkDirty:()=>false});
      toast('已记入过去',{tone:'success'});window.dispatchEvent(new Event('becoming:fragments-changed'));
    }catch(error){toast(error.message,{tone:'error'});}finally{button.disabled=false;}
  };
}
$('fragment-close').addEventListener('click',()=>void closeDialog($('fragment-dialog'),{checkDirty:isFragmentDialogDirty}));
window.addEventListener('becoming:edit-fragment',event=>openFragmentEditor(event.detail));
const ASSISTANT_STATES={thinking:'思考中',executing:'执行中',responding:'回复中',done:'已完成',stopped:'已停止',error:'未完成'};
const MSG_ICONS={
  copy:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  check:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.2 4.2L19 7"/></svg>',
  bookmark:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 4.5A1.5 1.5 0 0 1 8 3h8a1.5 1.5 0 0 1 1.5 1.5V21L12 17.4 6.5 21V4.5Z"/></svg>',
  retry:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
  alert:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v4.5"/><circle cx="12" cy="16" r=".8" fill="currentColor" stroke="none"/></svg>'
};
function assistantOrbMarkup(){
  return `<svg class="orb-svg" viewBox="0 0 32 32" aria-hidden="true">
    <circle class="orb-pulse-ring" cx="16" cy="16" r="13.5"/>
    <g class="orb-outer">
      <circle cx="16" cy="2.6" r="1.25"/><circle cx="22.7" cy="4.4" r="1.15"/><circle cx="27.6" cy="9.3" r="1.2"/>
      <circle cx="29.4" cy="16" r="1.25"/><circle cx="27.6" cy="22.7" r="1.15"/><circle cx="22.7" cy="27.6" r="1.2"/>
      <circle cx="16" cy="29.4" r="1.25"/><circle cx="9.3" cy="27.6" r="1.15"/><circle cx="4.4" cy="22.7" r="1.2"/>
      <circle cx="2.6" cy="16" r="1.25"/><circle cx="4.4" cy="9.3" r="1.15"/><circle cx="9.3" cy="4.4" r="1.2"/>
    </g>
    <g class="orb-mid">
      <ellipse class="orb-arc" cx="16" cy="16" rx="10.2" ry="4.4" transform="rotate(-24 16 16)"/>
      <ellipse class="orb-arc" cx="16" cy="16" rx="10.2" ry="4.4" transform="rotate(34 16 16)"/>
      <circle cx="16" cy="7.4" r="1.1"/><circle cx="23.4" cy="11.7" r="1.1"/><circle cx="23.4" cy="20.3" r="1.1"/>
      <circle cx="16" cy="24.6" r="1.1"/><circle cx="8.6" cy="20.3" r="1.1"/><circle cx="8.6" cy="11.7" r="1.1"/>
    </g>
    <g class="orb-core">
      <circle cx="16" cy="16" r="2.2"/>
      <circle cx="16" cy="11.6" r=".95"/><circle cx="20.4" cy="16" r=".95"/>
      <circle cx="16" cy="20.4" r=".95"/><circle cx="11.6" cy="16" r=".95"/>
    </g>
  </svg>`;
}
function makeIconButton(label,svgMarkup,onClick,extraClass=''){
  const button=document.createElement('button');
  button.type='button';
  button.className='message-action message-action-icon'+(extraClass?' '+extraClass:'');
  button.setAttribute('aria-label',label);
  button.title=label;
  button.innerHTML=svgMarkup;
  button.addEventListener('click',onClick);
  return button;
}
function setAssistantState(target,stateKey,customLabel=null){
  const key=Object.hasOwn(ASSISTANT_STATES,stateKey)?stateKey:'done';
  if(target?.avatar){
    const isActive=key==='thinking'||key==='executing'||key==='responding';
    if(isActive&&!target.avatar._orbController){
      target.avatar._orbController=createOrbController(target.avatar);
    }
    if(target.avatar._orbController){
      target.avatar._orbController.setState(isActive?key:'idle');
    }
    target.avatar.dataset.state=key;
  }
  if(target?.status)target.status.textContent=customLabel||ASSISTANT_STATES[key];
  if(target?.row)target.row.dataset.status=key;
}
function formatFileSize(bytes){
  const n=Number(bytes)||0;
  if(n<1024)return `${n} B`;
  if(n<1024*1024)return `${(n/1024).toFixed(1)} KB`;
  return `${(n/(1024*1024)).toFixed(1)} MB`;
}
function fileKindBadge(file){
  const kind=String(file?.kind||'').toLowerCase();
  if(kind==='docx')return 'DOCX';
  if(kind==='xlsx')return 'XLSX';
  if(kind==='pptx')return 'PPTX';
  if(kind==='pdf')return 'PDF';
  if(kind==='image')return 'IMG';
  if(kind==='table')return 'CSV';
  if(kind==='code')return 'CODE';
  const ext=String(file?.name||'').split('.').pop()?.toUpperCase();
  return ext&&ext.length<=5?ext:'TXT';
}
function getScopePendingFiles(scope=scopeKey()){
  if(!pendingFilesByScope.has(scope))pendingFilesByScope.set(scope,[]);
  return pendingFilesByScope.get(scope);
}
function buildAttachmentChip(file,{removable=false,onRemove=null}={}){
  const isUploading=Boolean(file.uploading);
  const isImage=!isUploading&&file.kind==='image'&&Boolean(file.id);
  if(isImage){
    const wrap=document.createElement(removable?'div':'button');
    if(!removable){
      wrap.type='button';
      wrap.addEventListener('click',()=>void openFilePreview(file));
    }
    wrap.className='file-thumb-card'+(removable?' is-composer':' is-clickable');
    wrap.title=file.name||'图片';
    const img=document.createElement('img');
    img.className='file-thumb-img';
    img.src=explorationPath('/api/files/'+encodeURIComponent(file.id)+'/content');
    img.alt=file.name||'图片附件';
    img.loading='lazy';
    wrap.append(img);
    if(removable){
      const rm=document.createElement('button');
      rm.type='button';
      rm.className='file-thumb-remove';
      rm.setAttribute('aria-label',`移除 ${file.name||'图片'}`);
      rm.title='移除图片';
      rm.textContent='×';
      rm.addEventListener('click',e=>{e.stopPropagation();onRemove?.();});
      wrap.append(rm);
    }
    return wrap;
  }
  const el=document.createElement(removable||isUploading?'div':'button');
  if(!removable&&!isUploading){
    el.type='button';
    el.addEventListener('click',()=>void openFilePreview(file));
  }
  el.className='file-chip'+(isUploading?' is-uploading':'')+(removable||isUploading?'':' is-clickable');
  el.title=file.name||'文件';
  const badge=document.createElement('span');
  badge.className='file-chip-badge';
  badge.dataset.kind=file.kind||'text';
  badge.textContent=fileKindBadge(file);
  const info=document.createElement('span');
  info.className='file-chip-info';
  const name=document.createElement('span');
  name.className='file-chip-name';
  name.textContent=file.name||'未命名文件';
  const meta=document.createElement('span');
  meta.className='file-chip-meta';
  if(isUploading){
    meta.textContent='上传解析中…';
  }else{
    const parts=[formatFileSize(file.size_bytes)];
    if(file.char_count>0)parts.push(file.char_count>=1000?`${(file.char_count/1000).toFixed(1)}k 字`:`${file.char_count} 字`);
    else if(file.kind==='image')parts.push('图片');
    else if(file.extraction_status==='empty_or_scanned')parts.push('无可选中文本');
    meta.textContent=parts.join(' · ');
  }
  info.append(name,meta);
  el.append(badge,info);
  if(removable&&!isUploading){
    const rm=document.createElement('button');
    rm.type='button';
    rm.className='file-chip-remove';
    rm.setAttribute('aria-label',`移除 ${file.name||'文件'}`);
    rm.title='移除文件';
    rm.textContent='×';
    rm.addEventListener('click',e=>{e.stopPropagation();onRemove?.();});
    el.append(rm);
  }
  return el;
}
function renderComposerAttachments(){
  const tray=$('composer-attachments');
  if(!tray)return;
  const list=getScopePendingFiles();
  tray.replaceChildren();
  if(!list.length){
    tray.hidden=true;
    updateSendState();
    return;
  }
  tray.hidden=false;
  const currentScope=scopeKey();
  list.forEach(item=>{
    tray.append(buildAttachmentChip(item,{
      removable:true,
      onRemove:()=>{
        const arr=getScopePendingFiles(currentScope);
        const idx=arr.indexOf(item);
        if(idx>=0)arr.splice(idx,1);
        renderComposerAttachments();
        if(item.id){
          void fetch(explorationPath('/api/files/'+encodeURIComponent(item.id)),{method:'DELETE'}).catch(()=>{});
        }
      }
    }));
  });
  updateSendState();
}
async function openFilePreview(file){
  const dialog=$('file-preview-dialog');
  if(!dialog||!file?.id)return;
  const titleEl=$('file-preview-title');
  const metaEl=$('file-preview-meta');
  const dlEl=$('file-preview-download');
  const bodyEl=$('file-preview-body');
  if(titleEl)titleEl.textContent=file.name||'文件预览';
  if(metaEl)metaEl.textContent=[fileKindBadge(file),formatFileSize(file.size_bytes)].join(' · ');
  const contentUrl=explorationPath('/api/files/'+encodeURIComponent(file.id)+'/content');
  if(dlEl){dlEl.href=contentUrl;dlEl.download=file.name||'file';}
  if(bodyEl){
    bodyEl.replaceChildren();
    const loading=document.createElement('p');
    loading.className='file-preview-note';
    loading.textContent='正在读取文件内容…';
    bodyEl.append(loading);
  }
  openDialog(dialog);
  try{
    const data=await api('/api/files/'+encodeURIComponent(file.id));
    if(!bodyEl)return;
    bodyEl.replaceChildren();
    const f=data.file||file;
    if(metaEl){
      const parts=[fileKindBadge(f),formatFileSize(f.size_bytes)];
      if(f.line_count>0)parts.push(`${f.line_count} 行`);
      if(f.char_count>0)parts.push(`${f.char_count} 字符`);
      metaEl.textContent=parts.join(' · ');
    }
    if(f.extraction_note){
      const note=document.createElement('p');
      note.className='file-preview-note';
      note.textContent=f.extraction_note;
      bodyEl.append(note);
    }
    if(f.kind==='image'){
      const img=document.createElement('img');
      img.className='file-preview-image';
      img.src=contentUrl;
      img.alt=f.name||'图片预览';
      bodyEl.append(img);
    }else if(data.preview_text){
      const pre=document.createElement('pre');
      pre.className='file-preview-text';
      pre.textContent=data.preview_text+(data.truncated?'\n\n…（预览已截断，完整内容可由助手按需读取或点击右上角下载原文件）':'');
      bodyEl.append(pre);
    }else if(!f.extraction_note){
      const empty=document.createElement('p');
      empty.className='file-preview-note';
      empty.textContent='该文件暂无可预览文本。';
      bodyEl.append(empty);
    }
  }catch(error){
    if(bodyEl){
      bodyEl.replaceChildren();
      const err=document.createElement('p');
      err.className='file-preview-note';
      err.textContent=error?.message||'无法读取该文件';
      bodyEl.append(err);
    }
  }
}
async function uploadSelectedFiles(fileList){
  const files=Array.from(fileList||[]).filter(Boolean);
  if(!files.length)return;
  if(state.busy||chatSwitching){toast('请等待当前回复完成后再上传文件');return;}
  const targetScope=scopeKey();
  const list=getScopePendingFiles(targetScope);
  const remaining=MAX_CHAT_ATTACHMENTS-list.length;
  if(remaining<=0){toast(`单条消息最多附加 ${MAX_CHAT_ATTACHMENTS} 个文件`,{tone:'error'});return;}
  const batch=files.slice(0,remaining);
  if(files.length>remaining)toast(`单条消息最多附加 ${MAX_CHAT_ATTACHMENTS} 个文件，已选取前 ${remaining} 个`);

  for(const rawFile of batch){
    if(rawFile.size<=0){toast(`「${rawFile.name}」是空文件`,{tone:'error'});continue;}
    if(rawFile.size>MAX_CHAT_UPLOAD_BYTES){toast(`「${rawFile.name}」超过 10 MB 大小限制`,{tone:'error'});continue;}
    const placeholder={tempId:crypto.randomUUID(),name:rawFile.name||'file',size_bytes:rawFile.size,kind:'text',uploading:true};
    list.push(placeholder);
    if(scopeKey()===targetScope)renderComposerAttachments();
    try{
      const resp=await fetch(explorationPath('/api/files'),{
        method:'POST',
        headers:{
          'Content-Type':rawFile.type||'application/octet-stream',
          'X-File-Name':encodeURIComponent(rawFile.name||'untitled.txt')
        },
        body:rawFile
      });
      const payload=await resp.json().catch(()=>({}));
      if(!resp.ok){
        if(resp.status===401&&payload?.code==='auth_required'){location.replace('/login');return;}
        throw new Error(payload.error||'文件上传失败');
      }
      const idx=list.indexOf(placeholder);
      if(idx>=0&&payload.file){
        list[idx]=payload.file;
      }else if(idx>=0){
        list.splice(idx,1);
      }
    }catch(error){
      const idx=list.indexOf(placeholder);
      if(idx>=0)list.splice(idx,1);
      toast(`${rawFile.name}: ${error?.message||'上传失败'}`,{tone:'error'});
    }finally{
      if(scopeKey()===targetScope)renderComposerAttachments();
    }
  }
}

function createMessage(role,text,turnId=null,createdAt=null,contentBlocks=[],reviewFollowup=false,statusState='done',userAttachments=[]){
  const row=document.createElement('article');row.className='message-row '+role;
  if(turnId)row.dataset.turnId=turnId;
  const body=document.createElement('div');body.className='message-body';
  let avatar=null,meta=null,status=null;
  if(role==='assistant'){
    meta=document.createElement('div');meta.className='message-meta assistant-header';
    avatar=document.createElement('span');avatar.className='message-avatar assistant-avatar assistant-orb';avatar.dataset.state=statusState;avatar.setAttribute('aria-hidden','true');
    avatar.innerHTML=assistantOrbMarkup();
    if(statusState==='thinking'||statusState==='executing'||statusState==='responding'){
      avatar._orbController=createOrbController(avatar);
      avatar._orbController.setState(statusState);
    }
    status=document.createElement('span');status.className='message-name message-status';status.textContent=ASSISTANT_STATES[statusState]||'已完成';
    meta.append(avatar,status);
    body.append(meta);
    row.dataset.status=statusState;
  }
  let attachmentsBox=null;
  if(role==='user'&&Array.isArray(userAttachments)&&userAttachments.length){
    attachmentsBox=document.createElement('div');
    attachmentsBox.className='message-attachments';
    for(const file of userAttachments)attachmentsBox.append(buildAttachmentChip(file));
    body.append(attachmentsBox);
  }
  const bubble=document.createElement('div');bubble.className='message-bubble';bubble.dataset.copyText=role==='assistant'?stripVisualMarkers(text||''):(text||'');
  if(role==='assistant'){renderAssistantContent(bubble,text||'',contentBlocks);}else bubble.textContent=text||'';
  body.append(bubble);
  const footer=document.createElement('div');footer.className='message-footer';
  const time=document.createElement('time');time.className='message-time';time.textContent=formatTime(createdAt);
  const actions=document.createElement('div');actions.className='message-actions';
  if(role==='assistant'){
    const copyBtn=makeIconButton('复制',MSG_ICONS.copy,async()=>{
      try{
        await navigator.clipboard.writeText(bubble.dataset.copyText||bubble.textContent);
        copyBtn.innerHTML=MSG_ICONS.check;copyBtn.classList.add('is-copied');
        clearTimeout(copyBtn._timer);copyBtn._timer=setTimeout(()=>{copyBtn.innerHTML=MSG_ICONS.copy;copyBtn.classList.remove('is-copied');},1400);
        toast('已复制回复');
      }catch{toast('当前环境无法访问剪贴板');}
    });
    actions.append(copyBtn);
  }
  if(turnId&&text){
    actions.append(makeIconButton('留存为片段',MSG_ICONS.bookmark,()=>{
      const selection=window.getSelection(),selected=selection?.anchorNode&&bubble.contains(selection.anchorNode)&&bubble.contains(selection.focusNode)?selection.toString().trim():'';
      openFragmentEditor({text:selected||text,source_role:role,source_turn_id:turnId});
    }));
  }
  if(role==='assistant'&&turnId&&text&&workspaceScene?.startsWith('review:')){
    actions.append(makeButton('留存这次回顾','message-action message-action-chip',()=>openFragmentEditor({text,source_role:'assistant',source_turn_id:turnId,record_kind:'review'})));
    if(reviewFollowup){
      const followup=makeButton('如果你愿意，整理成一次小尝试','message-action message-action-chip review-followup-action',()=>{followup.disabled=true;sendMessage('我们把刚才认可的方向整理成一次小尝试吧。');});
      actions.append(followup);
    }
  }
  if(role==='assistant'&&turnId&&text&&(workspaceScene?.startsWith('goal:')||workspaceScene?.startsWith('learning:'))){
    const type=workspaceScene.startsWith('goal:')?'action':'notes';
    actions.append(makeButton(type==='action'?'采纳为下一步':'收进笔记','message-action message-action-chip',()=>{
      const selection=window.getSelection(),selected=selection?.anchorNode&&bubble.contains(selection.anchorNode)&&bubble.contains(selection.focusNode)?selection.toString().trim():'';
      window.dispatchEvent(new CustomEvent('becoming:collect-reply',{detail:{type,text:selected||text,scene:workspaceScene}}));
    }));
    if(type==='action')actions.append(makeButton('收入过程记录','message-action message-action-chip',()=>window.dispatchEvent(new CustomEvent('becoming:collect-reply',{detail:{type:'reflection',text,scene:workspaceScene}}))));
  }
  if(role==='assistant')footer.append(actions,time);else footer.append(time,actions);
  body.append(footer);
  row.append(body);
  return {row,bubble,meta,avatar,status,footer,time,actions};
}
function renderGrowthCard(pending){
  const preview=pending?.preview;if(!preview)return null;
  const card=document.createElement('section');card.className='inline-card confirmation-card';
  const icon=document.createElement('div');icon.className='inline-card-icon';icon.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const content=document.createElement('div');content.className='inline-card-content';
  const title=document.createElement('strong');title.textContent='有一项变更需要你确认';
  const description=document.createElement('p'),args=preview.args||{};
  description.textContent=args.text||args.title||('操作：'+String(preview.tool||'记录变更'));
  const foot=document.createElement('div');foot.className='inline-card-foot';foot.textContent='确认后才会实际保存';
  content.append(title,description,foot);
  const actions=document.createElement('div');actions.className='inline-card-actions';
  const runAction=(cmd,displayText)=>{
    if(state.busy||chatSwitching)return;
    actions.querySelectorAll('button').forEach(b=>{b.disabled=true;});
    void sendMessage(cmd,null,{displayText});
  };
  actions.append(makeButton('暂不处理','subtle-button',()=>runAction('/cancel','取消成长记录变更')));
  actions.append(makeButton('确认保存','primary-small',()=>runAction('/confirm '+pending.token,'确认保存成长记录')));
  card.append(icon,content,actions);return card;
}
function appendDateIfNeeded(container,turn,previousDate){
  const label=dateLabel(turn.created_at);
  if(label!==previousDate){
    const divider=document.createElement('div');divider.className='date-divider';
    const text=document.createElement('span');text.textContent=label;divider.append(text);container.append(divider);
  }
  return label;
}
function renderTurn(turn,container,pending=null,reviewFollowup=false){
  const group=document.createElement('div');group.className='turn-group';group.dataset.turnId=turn.id;
  const user=createMessage('user',turn.user,turn.id,turn.created_at,[],false,'done',turn.user_attachments||[]);
  let assistantText=turn.assistant||'';
  if(assistantText.startsWith('尚未保存。请核对以下变更：'))assistantText=pending?'我整理了一项变更，先请你确认。':'有一项变更等待确认，但当前确认状态不可用，请重新发起请求。';
  if(assistantText.startsWith('已保存变更：'))assistantText='已保存这项变更。';
  const assistant=createMessage('assistant',assistantText,turn.id,turn.created_at,turn.content_blocks||[],reviewFollowup);
  appendArchiveSuggestionCards(assistant.footer,turn.content_blocks||[],turn.id);
  group.append(user.row,assistant.row);
  if(pending){const card=renderGrowthCard(pending);if(card)group.append(card);}
  container.append(group);return group;
}
// Keep the latest reply visible as the chat becomes measurable or late content
// changes its height. Browsing older messages/search results explicitly opts out.
const historyPanel=$('history');
const scrollBottomBtn=$('scroll-bottom-btn');
let followLatest=false,lastPinnedTop=0,scrollBottomVisible=false;
function animateFreshRow(row){
  if(!row||prefersReducedMotion()||typeof row.animate!=='function')return;
  row.animate(
    [{opacity:0,transform:'translate3d(0,4px,0)'},{opacity:1,transform:'translate3d(0,0,0)'}],
    {duration:200,easing:'cubic-bezier(0.16, 1, 0.3, 1)'}
  );
}
function syncScrollBottomButton(){
  if(!scrollBottomBtn||!historyPanel)return;
  if(!historyPanel.clientHeight){
    if(scrollBottomVisible){scrollBottomVisible=false;setPresence(scrollBottomBtn,false);}
    else scrollBottomBtn.hidden=true;
    return;
  }
  const gap=historyPanel.scrollHeight-historyPanel.clientHeight-historyPanel.scrollTop;
  const nextVisible=scrollBottomVisible?gap>=90:gap>140;
  if(nextVisible!==scrollBottomVisible){
    scrollBottomVisible=nextVisible;
    setPresence(scrollBottomBtn,nextVisible);
  }
}
function jumpToLatest(){
  if(!followLatest||!historyPanel.clientHeight){syncScrollBottomButton();return;}
  historyPanel.scrollTo({top:historyPanel.scrollHeight,behavior:'instant'});
  lastPinnedTop=historyPanel.scrollTop;
  syncScrollBottomButton();
}
function followLatestMessage(){
  followLatest=true;jumpToLatest();
}
function stopFollowingLatest(){followLatest=false;syncScrollBottomButton();}
const historyLayout=new ResizeObserver(jumpToLatest);
function observeHistoryLayout(){
  historyLayout.disconnect();
  if(!historyPanel)return;
  historyLayout.observe(historyPanel);
  const groups=historyPanel.querySelectorAll('.turn-group');
  const activeTurn=groups.length?groups[groups.length-1]:historyPanel.lastElementChild;
  if(activeTurn)historyLayout.observe(activeTurn);
}
historyPanel.addEventListener('scroll',()=>{
  if(!historyPanel.clientHeight)return;
  const max=Math.max(0,historyPanel.scrollHeight-historyPanel.clientHeight);
  if(followLatest&&historyPanel.scrollTop<Math.min(lastPinnedTop,max)-2)stopFollowingLatest();
  else if(followLatest)lastPinnedTop=historyPanel.scrollTop;
  syncScrollBottomButton();
},{passive:true});
historyPanel.addEventListener('load',jumpToLatest,true);
scrollBottomBtn?.addEventListener('click',()=>{
  followLatest=true;
  historyPanel.scrollTo({top:historyPanel.scrollHeight,behavior:scrollBehavior()});
  lastPinnedTop=historyPanel.scrollHeight-historyPanel.clientHeight;
  syncScrollBottomButton();
});
const MEANING_SUGGESTION_RE=/人生意义|活着的意义|活着为了什么|人生方向|人生规划|迷茫|找不到方向|方向感|不知道想要什么|不知道该怎么走|想更了解自己|系统认识自己|认识自己|了解自己|我是谁|价值感|空虚|内耗|长期方向|想清楚.{0,8}自己|重新审视.{0,8}生活|意义感/;

function shouldSuggestMeaningExploration(turns){
  if(!Array.isArray(turns)||!turns.length)return false;
  const last=turns.at(-1);
  if(!last)return false;
  // Never pop up under file/image uploads or short utility questions.
  if(Array.isArray(last.user_attachments)&&last.user_attachments.length)return false;
  const userText=String(last.user||'').trim();
  if(userText.length<6)return false;
  return MEANING_SUGGESTION_RE.test(userText);
}

function appendMeaningSuggestion(container,turns){
  if(explorationId||workspaceScene||state.demo||!turns.length||hasAnyExploration)return;
  if(localStorage.getItem('becoming-meaning-intro-skipped')==='1')return;
  if(!shouldSuggestMeaningExploration(turns))return;
  const card=document.createElement('section');
  card.className='meaning-suggestion-card';
  card.setAttribute('aria-label','推荐探索');
  const copy=document.createElement('div');copy.className='meaning-suggestion-copy';
  const icon=document.createElement('span');icon.className='meaning-suggestion-icon';icon.setAttribute('aria-hidden','true');
  icon.innerHTML='<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.2 5.4L20 10.5l-5.8 2.1L12 18l-2.2-5.4L4 10.5l5.8-2.1L12 3Z"/></svg>';
  const text=document.createElement('div');text.className='meaning-suggestion-text';
  const kicker=document.createElement('span');kicker.className='meaning-suggestion-kicker';kicker.textContent='进一步探索';
  const title=document.createElement('strong');title.textContent='开启一次「人生意义探索」';
  const desc=document.createElement('p');desc.textContent='聊完眼前的事，如果想更系统地认识自己，可以通过四个阶段的深度交流整理出专属《个人意义设计手册》。';
  text.append(kicker,title,desc);copy.append(icon,text);
  const actions=document.createElement('div');actions.className='meaning-suggestion-actions';
  const start=makeButton('开始探索','meaning-suggestion-primary',()=>{start.disabled=true;void newExploration().finally(()=>{if(start.isConnected)start.disabled=false;});});
  const dismiss=makeButton('以后再说','meaning-suggestion-dismiss',()=>{localStorage.setItem('becoming-meaning-intro-skipped','1');setPresence(card,false,{onHidden:()=>card.remove()});});
  actions.append(start,dismiss);card.append(copy,actions);
  container.append(card);
}
function renderHistory(turns,{pending=null,highlightId=null,keepScroll=false}={}){
  const history=$('history'),welcome=welcomeNode,oldHeight=history.scrollHeight,oldTop=history.scrollTop;
  if(highlightId||keepScroll)stopFollowingLatest();
  history.classList.add('is-hydrated');
  history.replaceChildren();
  if(!turns.length){if(workspaceScene){const empty=document.createElement('p');empty.className='scene-empty';empty.textContent='开始这次探讨';history.append(empty);welcome.hidden=true;}else{welcome.hidden=false;syncMeaningIntroVisibility();history.append(welcome);}}
  else welcome.hidden=true;
  let lastDate='';
  turns.forEach((turn,index)=>{
    lastDate=appendDateIfNeeded(history,turn,lastDate);
    renderTurn(turn,history,index===turns.length-1?pending:null,index===turns.length-1&&turns.length>1);
  });
  appendMeaningSuggestion(history,turns);
  syncLearningMergeButton();
  $('load-older').hidden=!state.hasMore||state.demo;
  if(highlightId){
    const target=history.querySelector('[data-turn-id="'+CSS.escape(highlightId)+'"]');
    if(target){target.classList.add('highlighted');target.scrollIntoView({block:'center',behavior:scrollBehavior()});}
  }else if(keepScroll)history.scrollTo({top:oldTop+(history.scrollHeight-oldHeight),behavior:'instant'});
  else followLatestMessage();
  observeHistoryLayout();
  syncScrollBottomButton();
}
async function loadHistory({scroll=true,around=null}={}){
  const generation=++historyGeneration;
  const page=await api(around?'/api/history?around='+encodeURIComponent(around):'/api/history');
  if(generation!==historyGeneration)return;
  state.turns=page.turns||[];state.before=page.before??null;
  state.hasMore=around?!!page.has_more_before:!!page.has_more;
  state.pendingGrowth=page.pending_growth||null;
  renderHistory(state.turns,{pending:state.pendingGrowth,highlightId:around,keepScroll:!scroll});
  if(scroll&&!around)followLatestMessage();
}
async function loadOlder(){
  if(!state.before||!state.hasMore||state.busy||chatSwitching)return;
  stopFollowingLatest();
  const scope=scopeKey(),gen=historyGeneration;
  const button=$('load-older');button.disabled=true;
  const previousHeight=$('history').scrollHeight,previousTop=$('history').scrollTop;
  try{
    const page=await api('/api/history?before='+encodeURIComponent(state.before));
    if(scope!==scopeKey()||gen!==historyGeneration)return;
    state.turns=[...page.turns,...state.turns];state.before=page.before??null;state.hasMore=!!page.has_more;
    renderHistory(state.turns,{pending:state.pendingGrowth,keepScroll:true});
    historyPanel.scrollTo({top:previousTop+(historyPanel.scrollHeight-previousHeight),behavior:'instant'});
  }catch(error){toast(error.message);}
  finally{button.disabled=false;}
}
function parseFrame(frame){
  let event='message',data='';
  for(const line of frame.split(/\r?\n/)){
    if(line.startsWith('event:'))event=line.slice(6).trim();
    else if(line.startsWith('data:'))data+=line.slice(5).trimStart();
  }
  if(!data)return null;
  try{return {event,data:JSON.parse(data)};}catch{return null;}
}
async function consumeStream(response,onEvent){
  if(!response.body)throw new Error('当前环境不支持流式响应');
  const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',done=false,result=null;
  try{
    while(!done){
      const part=await reader.read();if(part.done)break;
      buffer+=decoder.decode(part.value,{stream:true});
      let match;
      while((match=/\r?\n\r?\n/.exec(buffer))){
        const frame=buffer.slice(0,match.index);buffer=buffer.slice(match.index+match[0].length);
        const parsed=parseFrame(frame);if(!parsed)continue;
        if(parsed.event==='error')throw new Error(parsed.data.message||'回复失败');
        if(parsed.event==='done'){result=parsed.data.turn;done=true;break;}
        onEvent(parsed.event,parsed.data);
      }
    }
    if(!result&&buffer.trim()){
      const parsed=parseFrame(buffer);
      if(parsed?.event==='error')throw new Error(parsed.data.message||'回复失败');
      if(parsed?.event==='done')result=parsed.data.turn;
    }
    if(!result)throw new Error('连接中断，回复尚未完成');
    return result;
  }finally{try{reader.releaseLock();}catch{}}
}
const CHAT_STYLE_META={
  warm:{label:'自然温暖',hint:'像聊得来的聪明朋友，有温度、有画面感。'},
  playful:{label:'轻松幽默',hint:'接梗灵敏、比喻生动，聊天更放松有活力。'},
  direct:{label:'直接坦率',hint:'干脆利落、少客套，直接给出关键洞察。'},
  calm:{label:'沉静深入',hint:'从容克制、留白细腻，适合安静梳理思绪。'}
};
function getChatStyle(){
  const saved=localStorage.getItem('becoming-chat-style');
  return saved&&Object.hasOwn(CHAT_STYLE_META,saved)?saved:'warm';
}
function setChatStyle(style,{announce=false}={}){
  const next=Object.hasOwn(CHAT_STYLE_META,style)?style:'warm';
  localStorage.setItem('becoming-chat-style',next);
  document.querySelectorAll('#settings-style-group [data-chat-style]').forEach(btn=>{
    const active=btn.dataset.chatStyle===next;
    btn.classList.toggle('is-active',active);
    btn.setAttribute('aria-checked',String(active));
  });
  const hint=$('settings-style-hint');
  if(hint)hint.textContent=CHAT_STYLE_META[next].hint;
  if(announce)toast('已切换对话风格：'+CHAT_STYLE_META[next].label);
}
function streamingSafeMarkdown(text){
  const value=String(text||'');
  const fences=(value.match(/^\s*```/gm)||[]).length;
  return fences%2===1?value+'\n```':value;
}
function renderThinkingDots(){
  const wrap=document.createElement('span');
  wrap.className='thinking-dots';
  wrap.setAttribute('aria-label','正在思考');
  wrap.innerHTML='<span></span><span></span><span></span>';
  return wrap;
}
function splitMarkdownBlocks(text){
  const lines=String(text||'').replace(/\r\n/g,'\n').split('\n');
  const blocks=[];
  let i=0;
  while(i<lines.length){
    const line=lines[i];
    if(!line.trim()){i++;continue;}
    if(/^\s*```/.test(line)){
      const start=i;i++;
      while(i<lines.length&&!/^\s*```/.test(lines[i]))i++;
      if(i<lines.length)i++;
      blocks.push(lines.slice(start,i).join('\n'));
      continue;
    }
    if(/^\s*#{1,6}\s+.+$/.test(line)||/^\s*(?:---+|\*\*\*|___)\s*$/.test(line)){
      blocks.push(line);i++;continue;
    }
    if(i+1<lines.length&&line.includes('|')&&isMarkdownTableDivider(lines[i+1])){
      const start=i;i+=2;
      while(i<lines.length&&lines[i].trim().startsWith('|'))i++;
      blocks.push(lines.slice(start,i).join('\n'));
      continue;
    }
    if(/^\s*(?:[-*+]\s+|\d+\.\s+)/.test(line)){
      const start=i;
      while(i<lines.length&&/^\s*(?:[-*+]\s+|\d+\.\s+)/.test(lines[i]))i++;
      blocks.push(lines.slice(start,i).join('\n'));
      continue;
    }
    if(/^\s*>/.test(line)){
      const start=i;
      while(i<lines.length&&/^\s*>/.test(lines[i]))i++;
      blocks.push(lines.slice(start,i).join('\n'));
      continue;
    }
    const start=i;i++;
    while(i<lines.length&&lines[i].trim()&&!/^\s*(?:#{1,6}\s|```|>|[-*+]\s+|\d+\.\s+)/.test(lines[i])&&!/^\s*(?:---+|\*\*\*|___)\s*$/.test(lines[i])){
      if(i+1<lines.length&&lines[i].includes('|')&&isMarkdownTableDivider(lines[i+1]))break;
      i++;
    }
    blocks.push(lines.slice(start,i).join('\n'));
  }
  return blocks;
}
function attachStreamingCursor(container){
  const cursor=document.createElement('span');
  cursor.className='streaming-cursor';
  cursor.setAttribute('aria-hidden','true');
  const lastBlock=container.lastElementChild;
  if(lastBlock&&['P','LI','H1','H2','H3','H4','H5','H6'].includes(lastBlock.tagName)){
    lastBlock.append(cursor);
  }else if(lastBlock&&(lastBlock.tagName==='UL'||lastBlock.tagName==='OL')&&lastBlock.lastElementChild){
    lastBlock.lastElementChild.append(cursor);
  }else if(lastBlock&&lastBlock.tagName==='BLOCKQUOTE'&&lastBlock.lastElementChild){
    lastBlock.lastElementChild.append(cursor);
  }else{
    container.append(cursor);
  }
}
function renderStreamingMarkdown(bubble,rawText){
  // Strip both completed and partial trailing [[visual:... markers during streaming to prevent flicker.
  const displayRaw=stripVisualMarkers(rawText).replace(/\[\[visual:[^\]]*$/,'').replace(/\[\[v(?:i(?:s(?:u(?:a(?:l)?)?)?)?)?$/,'');
  const chunks=splitMarkdownBlocks(displayRaw);
  let streamState=bubble._streamState;
  if(!streamState||streamState.root.parentNode!==bubble){
    const root=document.createElement('div');
    root.className='markdown-content';
    bubble.replaceChildren(root);
    streamState={root,closed:[],tailNodes:[]};
    bubble._streamState=streamState;
  }
  const {root,closed}=streamState;
  const closedCount=Math.max(0,chunks.length-1);
  let diffIdx=0;
  while(diffIdx<closedCount&&diffIdx<closed.length&&closed[diffIdx].raw===chunks[diffIdx]){
    diffIdx++;
  }
  if(diffIdx<closed.length){
    for(let j=diffIdx;j<closed.length;j++){
      for(const node of closed[j].nodes)node.remove();
    }
    closed.length=diffIdx;
  }
  for(const node of streamState.tailNodes)node.remove();
  streamState.tailNodes=[];
  for(let i=diffIdx;i<closedCount;i++){
    const rendered=renderMarkdown(chunks[i]);
    const nodes=[...rendered.childNodes];
    for(const node of nodes)root.append(node);
    closed.push({raw:chunks[i],nodes});
  }
  const activeChunk=chunks.length?chunks[chunks.length-1]:'';
  const activeRendered=renderMarkdown(streamingSafeMarkdown(activeChunk));
  attachStreamingCursor(activeRendered);
  const tailNodes=[...activeRendered.childNodes];
  for(const node of tailNodes)root.append(node);
  streamState.tailNodes=tailNodes;
  bubble.dataset.copyText=displayRaw;
}
function buildMessageActions(role,bubble,text,turnId,reviewFollowup=false){
  const actions=document.createElement('div');actions.className='message-actions';
  if(role==='assistant'){
    const copyBtn=makeIconButton('复制',MSG_ICONS.copy,async()=>{
      try{
        await navigator.clipboard.writeText(bubble.dataset.copyText||bubble.textContent);
        copyBtn.innerHTML=MSG_ICONS.check;copyBtn.classList.add('is-copied');
        clearTimeout(copyBtn._timer);copyBtn._timer=setTimeout(()=>{copyBtn.innerHTML=MSG_ICONS.copy;copyBtn.classList.remove('is-copied');},1400);
        toast('已复制回复');
      }catch{toast('当前环境无法访问剪贴板');}
    });
    actions.append(copyBtn);
  }
  if(turnId&&text){
    actions.append(makeIconButton('留存为片段',MSG_ICONS.bookmark,()=>{
      const selection=window.getSelection(),selected=selection?.anchorNode&&bubble.contains(selection.anchorNode)&&bubble.contains(selection.focusNode)?selection.toString().trim():'';
      openFragmentEditor({text:selected||text,source_role:role,source_turn_id:turnId});
    }));
  }
  if(role==='assistant'&&turnId&&text&&workspaceScene?.startsWith('review:')){
    actions.append(makeButton('留存这次回顾','message-action message-action-chip',()=>openFragmentEditor({text,source_role:'assistant',source_turn_id:turnId,record_kind:'review'})));
    if(reviewFollowup){
      const followup=makeButton('如果你愿意，整理成一次小尝试','message-action message-action-chip review-followup-action',()=>{followup.disabled=true;sendMessage('我们把刚才认可的方向整理成一次小尝试吧。');});
      actions.append(followup);
    }
  }
  if(role==='assistant'&&turnId&&text&&(workspaceScene?.startsWith('goal:')||workspaceScene?.startsWith('learning:'))){
    const type=workspaceScene.startsWith('goal:')?'action':'notes';
    actions.append(makeButton(type==='action'?'采纳为下一步':'收进笔记','message-action message-action-chip',()=>{
      const selection=window.getSelection(),selected=selection?.anchorNode&&bubble.contains(selection.anchorNode)&&bubble.contains(selection.focusNode)?selection.toString().trim():'';
      window.dispatchEvent(new CustomEvent('becoming:collect-reply',{detail:{type,text:selected||text,scene:workspaceScene}}));
    }));
    if(type==='action')actions.append(makeButton('收入过程记录','message-action message-action-chip',()=>window.dispatchEvent(new CustomEvent('becoming:collect-reply',{detail:{type:'reflection',text,scene:workspaceScene}}))));
  }
  return actions;
}
function formatAssistantDisplayText(rawText,pending=null){
  let text=rawText||'';
  if(text.startsWith('尚未保存。请核对以下变更：'))text=pending?'我整理了一项变更，先请你确认。':'有一项变更等待确认，但当前确认状态不可用，请重新发起请求。';
  if(text.startsWith('已保存变更：'))text='已保存这项变更。';
  return text;
}
function createPendingGroup(text,attachments=[]){
  welcomeNode.hidden=true;
  const history=$('history');
  history.querySelector('.meaning-suggestion-card')?.remove();
  if(!welcomeNode.isConnected)history.append(welcomeNode);
  const now=new Date().toISOString();
  const prevDate=state.turns.length?dateLabel(state.turns.at(-1).created_at):'';
  appendDateIfNeeded(history,{created_at:now},prevDate);
  const group=document.createElement('div');group.className='turn-group pending-group';
  const user=createMessage('user',text,null,now,[],false,'done',attachments);
  const assistant=createMessage('assistant','',null,now,[],false,'thinking');
  assistant.bubble.replaceChildren(renderThinkingDots());
  assistant.bubble.classList.add('streaming-placeholder');
  assistant.actions.replaceChildren();
  assistant.time.textContent='';
  group.append(user.row,assistant.row);history.append(group);
  animateFreshRow(user.row);
  animateFreshRow(assistant.row);
  observeHistoryLayout();
  followLatestMessage();
  return {group,user,assistant};
}
function finalizePendingGroup(group,user,assistant,turn){
  const pending=turn.pending_growth||null;
  const finalText=formatAssistantDisplayText(turn.assistant||'',pending);
  group.classList.remove('pending-group');
  group.dataset.turnId=turn.id;
  if(user){
    user.row.dataset.turnId=turn.id;
    if(turn.user){user.bubble.textContent=turn.user;user.bubble.dataset.copyText=turn.user;}
    user.time.textContent=formatTime(turn.created_at);
    const nextUserActions=buildMessageActions('user',user.bubble,turn.user||user.bubble.textContent,turn.id,false);
    user.actions.replaceWith(nextUserActions);
    user.actions=nextUserActions;
  }
  assistant.row.dataset.turnId=turn.id;
  assistant.bubble._streamState=null;
  assistant.bubble.classList.remove('streaming-placeholder','is-streaming');
  assistant.bubble.replaceChildren();
  assistant.bubble.dataset.copyText=stripVisualMarkers(finalText);
  renderAssistantContent(assistant.bubble,finalText,turn.content_blocks||[]);
  setAssistantState(assistant,'done');
  assistant.time.textContent=formatTime(turn.created_at);
  const reviewFollowup=state.turns.length+1>1;
  const nextAssistantActions=buildMessageActions('assistant',assistant.bubble,finalText,turn.id,reviewFollowup);
  assistant.actions.replaceWith(nextAssistantActions);
  assistant.actions=nextAssistantActions;
  state.turns.push(turn);
  state.pendingGrowth=pending;
  syncMeaningIntroVisibility();
  syncLearningMergeButton();
  assistant.footer.querySelector('.archive-suggestions')?.remove();
  appendArchiveSuggestionCards(assistant.footer,turn.content_blocks||[],turn.id);
  const history=$('history');
  history.querySelectorAll('.confirmation-card').forEach(el=>el.remove());
  if(pending){const card=renderGrowthCard(pending);if(card)group.append(card);}
  history.querySelector('.meaning-suggestion-card')?.remove();
  appendMeaningSuggestion(history,state.turns);
  observeHistoryLayout();
  jumpToLatest();
}
function addRetry(assistant,text,requestId,group,stateKey,statusLabel,context=null,user=null,fileIds=[]){
  setAssistantState(assistant,stateKey,statusLabel);
  assistant.time.textContent=formatTime(new Date().toISOString());
  assistant.actions.replaceChildren();
  assistant.actions.append(makeIconButton('重试',MSG_ICONS.retry,()=>runRequest(text,requestId,group,assistant,context,user,fileIds),'retry-action'));
}
const REASONING_LEVELS=[
  {value:'low',short:'低',label:'快速响应',compact:'快速',triggerLabel:'快速'},
  {value:'medium',short:'中',label:'智能均衡',compact:'均衡',triggerLabel:'智能均衡'},
  {value:'high',short:'高',label:'深度思考',compact:'深度',triggerLabel:'深度思考'}
];
const modelControlState={models:[],defaultModel:null,selectedModel:null,popoverOpen:false,view:'main'};
function reasoningMeta(effort){
  return REASONING_LEVELS.find(item=>item.value===effort)||REASONING_LEVELS[1];
}
function getReasoningEffort(){
  const saved=localStorage.getItem('becoming-reasoning-effort');
  return ['low','medium','high'].includes(saved)?saved:'medium';
}
function syncReasoningUI(effort,{ratio=null}={}){
  const meta=reasoningMeta(effort);
  const index=REASONING_LEVELS.indexOf(meta);
  const p=ratio===null?index/(REASONING_LEVELS.length-1):Math.max(0,Math.min(1,ratio));
  const input=$('reasoning-select');
  if(input&&input.value!==meta.value)input.value=meta.value;
  const triggerEffort=$('model-trigger-effort');
  if(triggerEffort){triggerEffort.textContent=meta.triggerLabel;triggerEffort.dataset.effort=meta.value;}
  const listPill=$('model-list-effort-pill');
  if(listPill)listPill.textContent=`${meta.compact} · ${meta.short}`;
  const slider=$('effort-slider');
  if(slider){
    slider.dataset.effort=meta.value;
    if(ratio===null)slider.style.removeProperty('--slider-p');
    else slider.style.setProperty('--slider-p',String(p));
    slider.setAttribute('aria-valuenow',String(index));
    slider.setAttribute('aria-valuetext',`思考深度：${meta.short} · ${meta.label}`);
    slider.querySelectorAll('.effort-slider-dot').forEach(dot=>{
      const stop=Number(dot.dataset.stop);
      dot.dataset.filled=stop<index?'true':'false';
      dot.dataset.active=stop===index?'true':'false';
    });
  }
  document.querySelectorAll('.effort-step-btn').forEach(btn=>{
    const active=btn.dataset.effort===meta.value;
    btn.classList.toggle('is-active',active);
    btn.setAttribute('aria-pressed',String(active));
  });
  const quickLow=$('reasoning-quick-low');
  if(quickLow)quickLow.classList.toggle('is-active',meta.value==='low');
}
function setReasoningEffort(effort){
  const next=['low','medium','high'].includes(effort)?effort:'high';
  localStorage.setItem('becoming-reasoning-effort',next);
  syncReasoningUI(next);
}
function activeModelDisplayLabel(){
  const current=modelControlState.models.find(m=>m.id===modelControlState.selectedModel);
  if(current)return current.label||current.id;
  return modelControlState.selectedModel||'默认模型';
}
function syncModelTriggerUI(){
  const label=activeModelDisplayLabel();
  const hidden=$('model-select');
  if(hidden)hidden.value=modelControlState.selectedModel||'';
  const triggerName=$('model-trigger-name');
  if(triggerName)triggerName.textContent=label;
  const popoverName=$('popover-model-name');
  if(popoverName)popoverName.textContent=label;
  const entry=$('popover-model-entry');
  if(entry){
    const hasModels=modelControlState.models.length>0;
    entry.disabled=!hasModels;
    entry.classList.toggle('is-static',!hasModels);
  }
  renderModelListItems();
}
function setSelectedModel(modelId,{persist=true}={}){
  const valid=modelControlState.models.find(m=>m.id===modelId);
  modelControlState.selectedModel=valid?valid.id:(modelId||null);
  if(persist&&modelControlState.selectedModel){
    localStorage.setItem('becoming-selected-model',modelControlState.selectedModel);
  }
  syncModelTriggerUI();
}
function renderModelListItems(){
  const container=$('model-list-items');
  if(!container)return;
  container.replaceChildren();
  if(!modelControlState.models.length){
    const empty=document.createElement('div');
    empty.className='model-list-empty';
    empty.textContent='当前使用默认配置模型';
    container.append(empty);
    return;
  }
  for(const item of modelControlState.models){
    const selected=item.id===modelControlState.selectedModel;
    const isDefault=item.id===modelControlState.defaultModel;
    const btn=document.createElement('button');
    btn.type='button';
    btn.className='model-list-item'+(selected?' is-selected':'');
    btn.setAttribute('role','option');
    btn.setAttribute('aria-selected',String(selected));
    const copy=document.createElement('span');
    copy.className='model-list-item-main';
    const name=document.createElement('span');
    name.className='model-list-item-name';
    name.textContent=item.label||item.id;
    copy.append(name);
    if(isDefault){
      const badge=document.createElement('span');
      badge.className='model-list-default-badge';
      badge.textContent='默认';
      copy.append(badge);
    }
    const check=document.createElement('span');
    check.className='model-list-check';
    check.setAttribute('aria-hidden','true');
    if(selected)check.innerHTML=MSG_ICONS.check;
    btn.append(copy,check);
    btn.addEventListener('click',()=>{
      setSelectedModel(item.id);
      showModelPopoverView('main');
    });
    container.append(btn);
  }
}
function showModelPopoverView(view,{animate=true}={}){
  const nextView=view==='list'?'list':'main';
  const changed=modelControlState.view!==nextView;
  modelControlState.view=nextView;
  const main=$('model-popover-main'),listView=$('model-popover-list-view'),popover=$('model-popover');
  if(main)main.hidden=nextView!=='main';
  if(listView)listView.hidden=nextView!=='list';
  if(popover)popover.dataset.view=nextView;
  const activePane=nextView==='list'?listView:main;
  if(animate&&changed&&activePane&&!prefersReducedMotion()&&typeof activePane.animate==='function'){
    const dir=nextView==='list'?12:-12;
    activePane.animate(
      [{opacity:0,transform:`translate3d(${dir}px,0,0)`},{opacity:1,transform:'translate3d(0,0,0)'}],
      {duration:180,easing:'cubic-bezier(0.16, 1, 0.3, 1)'}
    );
  }
  if(nextView==='list'){
    const active=$('model-list-items')?.querySelector('.is-selected');
    if(active)requestAnimationFrame(()=>active.scrollIntoView({block:'nearest'}));
  }
}
function openModelPopover(view='main'){
  const popover=$('model-popover'),trigger=$('model-trigger');
  if(!popover||!trigger||trigger.disabled)return;
  modelControlState.popoverOpen=true;
  showModelPopoverView(view,{animate:false});
  setPresence(popover,true);
  trigger.setAttribute('aria-expanded','true');
  trigger.classList.add('is-open');
}
function closeModelPopover({focusTrigger=false}={}){
  const popover=$('model-popover'),trigger=$('model-trigger');
  if(!modelControlState.popoverOpen&&popover?.hidden)return;
  modelControlState.popoverOpen=false;
  if(popover)setPresence(popover,false);
  if(trigger){
    trigger.setAttribute('aria-expanded','false');
    trigger.classList.remove('is-open');
    if(focusTrigger)trigger.focus({preventScroll:true});
  }
}
const TOOL_STATUS_LABELS={
  web_search:'联网检索中…',
  web_fetch:'读取网页内容…',
  calculate:'精确计算中…',
  propose_archive_card:'整理成果卡片…',
  get_archive_card:'查看左侧成果…',
  list_archive_cards:'查看左侧成果…',
  discover_capabilities:'检索可用能力…',
  concept_diagram_create:'绘制概念模型图…',
  card_grid_create:'整理知识卡片…',
  action_card_create:'生成探索行动卡…',
  chart_create:'生成数据图表…',
  diagram_create:'绘制结构关系图…',
  image_generate:'创作辅助插画…',
  schedule_list:'查看定时任务…',
  schedule_create:'创建定时任务…',
  schedule_update:'更新定时任务…',
  schedule_delete:'删除定时任务…',
  schedule_runs:'查看执行记录…',
  push_channels_status:'查看推送渠道…',
  today_activity_summary:'回顾今日活动与进展…',
  log_activity_checkin:'记录今日活动打卡…',
  goal_execution_plan:'拆解目标推进路线…',
  workspace_recent_work:'查看授权项目近期进展…',
  list_uploaded_files:'查看已上传文件…',
  read_uploaded_file:'读取文件内容…',
  browser_list_tabs:'查看浏览器标签页…',
  browser_open_tab:'打开浏览器网页…',
  browser_switch_tab:'切换浏览器标签页…',
  browser_go_back:'返回上一页…',
  browser_observe_page:'观察当前网页画面与元素…',
  browser_click:'点击或悬停页面元素…',
  browser_type:'在网页中输入内容…',
  browser_press_key:'发送网页按键…',
  browser_scroll:'滚动浏览页面…',
  browser_wait:'等待网页加载…',
  browser_close_tab:'关闭托管标签页…',
  local_list_dir:'浏览本地目录…',
  local_find_files:'检索本地文件…',
  local_read_file:'读取本地文件…',
  local_write_file:'写入本地文件…',
  local_edit_file:'修改本地文件…'
};
function normalizeReasoningMarkdown(raw){
  return String(raw||'')
    .replace(/\r\n/g,'\n')
    .replace(/\*\*\s*\*\*/g,'**\n\n**')
    .replace(/([。！？.!?…；;])\s*(\*\*[^*\n]{2,100}\*\*)/g,'$1\n\n$2')
    .replace(/(\*\*[^*\n]{2,100}\*\*)(?=\S)/g,'$1\n\n')
    .replace(/\n{3,}/g,'\n\n')
    .trim();
}
function extractLatestReasoningHeading(raw){
  const normalized=normalizeReasoningMarkdown(raw);
  const matches=[...normalized.matchAll(/^\s*\*\*([^*\n]{2,80})\*\*\s*$/gm)];
  if(matches.length)return matches.at(-1)[1].trim();
  const inline=[...normalized.matchAll(/\*\*([^*\n]{2,60})\*\*/g)];
  if(inline.length)return inline.at(-1)[1].trim();
  return '';
}
function renderReasoningBody(body,rawText,{autoScroll=false}={}){
  if(!body)return;
  const nearBottom=body.scrollHeight-body.clientHeight-body.scrollTop<36;
  const formatted=normalizeReasoningMarkdown(rawText);
  body.replaceChildren(renderMarkdown(streamingSafeMarkdown(formatted)));
  if(autoScroll&&nearBottom)body.scrollTop=body.scrollHeight;
}
function ensureReasoningTrace(assistant){
  let trace=assistant.row.querySelector('.reasoning-trace');
  if(trace)return trace;
  trace=document.createElement('details');
  trace.className='reasoning-trace is-live';
  trace.open=true;
  trace.dataset.userToggled='0';
  const summary=document.createElement('summary');
  summary.className='reasoning-trace-summary';
  const dot=document.createElement('span');
  dot.className='reasoning-trace-dot';
  dot.setAttribute('aria-hidden','true');
  const label=document.createElement('span');
  label.className='reasoning-trace-label';
  label.textContent='思考中';
  const preview=document.createElement('span');
  preview.className='reasoning-trace-preview';
  const chevron=document.createElementNS('http://www.w3.org/2000/svg','svg');
  chevron.setAttribute('viewBox','0 0 24 24');
  chevron.setAttribute('aria-hidden','true');
  chevron.setAttribute('class','reasoning-trace-chevron');
  chevron.innerHTML='<path d="m9 6 6 6-6 6"/>';
  summary.append(dot,label,preview,chevron);
  summary.addEventListener('click',()=>{trace.dataset.userToggled='1';});
  const body=document.createElement('div');
  body.className='reasoning-trace-body';
  trace.append(summary,body);
  enhanceDetails(trace);
  assistant.bubble.before(trace);
  return trace;
}
function updateReasoningHeader(trace,{live=true,elapsedSec=null,stepNote='',previewText=''}={}){
  if(!trace)return;
  trace.classList.toggle('is-live',Boolean(live));
  const label=trace.querySelector('.reasoning-trace-label');
  const preview=trace.querySelector('.reasoning-trace-preview');
  if(label){
    if(live){
      const secText=elapsedSec!==null&&elapsedSec>=1?` · ${Math.floor(elapsedSec)}s`:'';
      label.textContent=stepNote?`思考中 · ${stepNote}`:`思考中${secText}`;
    }else{
      label.textContent=elapsedSec!==null?`已深度思考 ${elapsedSec.toFixed(1)} 秒`:'思考过程';
    }
  }
  if(preview){
    const showPreview=live&&!stepNote&&previewText;
    preview.textContent=showPreview?previewText:'';
    preview.hidden=!showPreview;
  }
}
function collapseReasoningTraceSmoothly(trace){
  if(!trace||!trace.open||trace.dataset.userToggled==='1'||trace.dataset.autoCollapsed==='1')return;
  trace.dataset.autoCollapsed='1';
  void smoothToggle(trace,false);
}
function finalizeReasoningTrace(assistant,reasoningText,elapsedSec=null){
  const text=normalizeReasoningMarkdown(reasoningText);
  const existing=assistant.row.querySelector('.reasoning-trace');
  if(!text){existing?.remove();return;}
  const trace=existing||ensureReasoningTrace(assistant);
  updateReasoningHeader(trace,{live:false,elapsedSec});
  if(trace.dataset.userToggled!=='1')collapseReasoningTraceSmoothly(trace);
  const body=trace.querySelector('.reasoning-trace-body');
  renderReasoningBody(body,text,{autoScroll:false});
}
async function runRequest(text,requestId,group,assistant,context=null,user=null,fileIds=[]){
  if(state.busy)return;
  const reqScope=scopeKey(),reqGen=historyGeneration;
  const isCurrentScope=()=>reqScope===scopeKey()&&reqGen===historyGeneration;
  const controller=new AbortController();
  state.busy=true;state.controller=controller;
  $('send-button').hidden=true;$('stop-button').hidden=false;
  if($('chat-file-upload-btn'))$('chat-file-upload-btn').disabled=true;
  closeModelPopover();
  if($('model-trigger'))$('model-trigger').disabled=true;
  group.querySelector('.stream-interruption')?.remove();
  assistant.row.querySelector('.reasoning-trace')?.remove();
  assistant.actions.replaceChildren();
  assistant.time.textContent='';
  assistant.bubble._streamState=null;
  assistant.bubble.replaceChildren(renderThinkingDots());
  assistant.bubble.classList.add('streaming-placeholder');
  assistant.bubble.classList.remove('is-streaming');
  setAssistantState(assistant,'thinking');
  let rawText='',rawReasoning='',reasoningDirty=false,textDirty=false,rafId=0,reasoningStart=0,reasoningTotalMs=0,reasoningActiveSince=0,currentToolNote='',reasoningTimerId=0;
  const getReasoningElapsedSec=()=>{
    const activeMs=reasoningActiveSince?Math.max(0,performance.now()-reasoningActiveSince):0;
    const total=(reasoningTotalMs+activeMs)/1000;
    return total>0?Math.max(0.1,total):null;
  };
  const pauseReasoningClock=()=>{
    if(reasoningActiveSince){
      reasoningTotalMs+=Math.max(0,performance.now()-reasoningActiveSince);
      reasoningActiveSince=0;
    }
  };
  const syncLiveReasoningHeader=()=>{
    const trace=assistant.row.querySelector('.reasoning-trace');
    if(!trace||!rawReasoning)return;
    const live=Boolean(reasoningActiveSince||currentToolNote);
    updateReasoningHeader(trace,{
      live,
      elapsedSec:getReasoningElapsedSec(),
      stepNote:currentToolNote,
      previewText:live&&!trace.open?extractLatestReasoningHeading(rawReasoning):''
    });
  };
  const flushStreamRender=()=>{
    rafId=0;
    if(!isCurrentScope())return;
    if(reasoningDirty&&rawReasoning){
      reasoningDirty=false;
      const trace=ensureReasoningTrace(assistant);
      const body=trace.querySelector('.reasoning-trace-body');
      renderReasoningBody(body,rawReasoning,{autoScroll:true});
      syncLiveReasoningHeader();
    }
    if(!textDirty||!rawText){jumpToLatest();return;}
    textDirty=false;
    renderStreamingMarkdown(assistant.bubble,rawText);
    jumpToLatest();
  };
  try{
    const selectedModel=$('model-select')?.value||null;
    const chatStyle=getChatStyle();
    const uiEffort=getReasoningEffort();
    // Send null when on default 'medium' (智能均衡) so backend adaptive reasoning optimizes token spend per query.
    const reasoningEffort=uiEffort==='medium'?null:uiEffort;
    const isDesktopClient=Boolean(window.becomingDesktop?.isDesktop||companionState.desktopMode);
    const response=await fetch(explorationPath('/api/chat/stream'),{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({text,request_id:requestId,style:chatStyle,...(isDesktopClient?{client_surface:'desktop'}:{}),...(fileIds?.length?{file_ids:fileIds}:{}),...(reasoningEffort?{reasoning_effort:reasoningEffort}:{}),...(selectedModel?{model:selectedModel}:{}),...(context?{context}:{})}),signal:state.controller.signal
    });
    if(!response.ok){const body=await response.json().catch(()=>({}));if(response.status===401&&body?.code==='auth_required'){location.replace('/login');return;}throw new Error(body.error||'发送失败');}
    let started=false;
    reasoningTimerId=setInterval(syncLiveReasoningHeader,1000);
    const turn=await consumeStream(response,(name,payload)=>{
      if(!isCurrentScope())return;
      if(name==='status'){
        if(payload?.phase==='executing'){
          const label=TOOL_STATUS_LABELS[payload.tool]||null;
          currentToolNote=(label||'调用工具中…').replace(/[…\.]+$/,'');
          setAssistantState(assistant,'executing',label);
          syncLiveReasoningHeader();
        }else if(payload?.phase==='thinking'){
          currentToolNote='';
          setAssistantState(assistant,'thinking');
          syncLiveReasoningHeader();
        }
      }else if(name==='reasoning'){
        currentToolNote='';
        if(!reasoningStart)reasoningStart=performance.now();
        if(!reasoningActiveSince)reasoningActiveSince=performance.now();
        const chunk=payload.text||'';
        if(rawReasoning.endsWith('**')&&chunk.startsWith('**'))rawReasoning+='\n\n';
        rawReasoning+=chunk;
        reasoningDirty=true;
        if(!rafId)rafId=requestAnimationFrame(flushStreamRender);
      }else if(name==='token'){
        pauseReasoningClock();
        currentToolNote='';
        if(!started){
          started=true;
          assistant.bubble.classList.remove('streaming-placeholder');assistant.bubble.classList.add('is-streaming');
        }
        if(rawReasoning){
          const trace=assistant.row.querySelector('.reasoning-trace');
          if(trace){
            updateReasoningHeader(trace,{live:false,elapsedSec:getReasoningElapsedSec()});
            collapseReasoningTraceSmoothly(trace);
          }
        }
        setAssistantState(assistant,'responding');
        rawText+=payload.text||'';
        textDirty=true;
        if(!rafId)rafId=requestAnimationFrame(flushStreamRender);
      }
    });
    clearInterval(reasoningTimerId);reasoningTimerId=0;
    pauseReasoningClock();
    if(rafId){cancelAnimationFrame(rafId);rafId=0;}
    if(!isCurrentScope())return;
    const finalReasoning=rawReasoning||(turn?.reasoning||'');
    if(finalReasoning){
      finalizeReasoningTrace(assistant,finalReasoning,getReasoningElapsedSec());
    }
    if(turn&&turn.id){
      finalizePendingGroup(group,user,assistant,turn);
    }else{
      await loadHistory({scroll:true});
    }
    void updateStatus();
    if(turn?.pending_growth)toast('有一项变更等待你确认');
  }catch(error){
    if(rafId){cancelAnimationFrame(rafId);rafId=0;}
    if(!isCurrentScope())return;
    const stopped=error?.name==='AbortError';
    const saved=await Promise.race([
      api('/api/requests/'+encodeURIComponent(requestId)).catch(()=>({turn:null})),
      new Promise(resolve=>setTimeout(()=>resolve({turn:null}),stopped?1200:4000))
    ]);
    if(!isCurrentScope())return;
    if(saved.turn)await loadHistory({scroll:true});
    else{
      const cleanPartial=stripVisualMarkers(rawText);
      const hadText=Boolean(cleanPartial.trim());
      assistant.bubble._streamState=null;
      assistant.bubble.classList.remove('streaming-placeholder','is-streaming');
      if(hadText){
        assistant.bubble.replaceChildren(renderMarkdown(streamingSafeMarkdown(cleanPartial)));
        assistant.bubble.dataset.copyText=cleanPartial;
      }else{
        assistant.bubble.replaceChildren();
        assistant.bubble.dataset.copyText='';
      }
      const notice=document.createElement('div');
      notice.className='stream-interruption';
      notice.dataset.kind=stopped?'stopped':'error';
      notice.setAttribute('role','status');
      const icon=document.createElement('span');
      icon.className='stream-interruption-icon';
      icon.setAttribute('aria-hidden','true');
      icon.innerHTML=MSG_ICONS.alert;
      const copy=document.createElement('span');
      copy.className='stream-interruption-text';
      copy.textContent=hadText
        ?(stopped?'回复已停止，以上内容未保存':'回复中断，以上内容未保存')
        :(stopped?'已停止回复，本轮内容未保存':'这次没有成功获取回复，请点击重试');
      notice.append(icon,copy);
      assistant.bubble.after(notice);
      addRetry(assistant,text,requestId,group,stopped?'stopped':'error',stopped?'已停止':'未完成',context,user,fileIds);
      toast(stopped?'已停止生成':error.message,{tone:stopped?'info':'error'});
    }
  }finally{
    if(reasoningTimerId){clearInterval(reasoningTimerId);reasoningTimerId=0;}
    if(rafId){cancelAnimationFrame(rafId);rafId=0;}
    if(state.controller===controller){
      state.busy=false;state.controller=null;
      if($('model-trigger'))$('model-trigger').disabled=false;
      if($('chat-file-upload-btn'))$('chat-file-upload-btn').disabled=false;
      $('stop-button').hidden=true;$('send-button').hidden=false;updateSendState();
      if(document.documentElement.dataset.space==='chat'&&!document.querySelector('dialog[open]')){
        $('message').focus({preventScroll:true});
      }
    }
  }
}
function sendMessage(raw,context=null,{displayText=null}={}){
  const fromInput=raw===undefined;
  const pendingList=fromInput?getScopePendingFiles():[];
  if(fromInput&&pendingList.some(item=>item.uploading)){toast('文件正在上传解析中，请稍候…');return;}
  const readyFiles=fromInput?pendingList.filter(item=>item.id):[];
  const fileIds=readyFiles.map(item=>item.id);
  const rawVal=(fromInput?$('message').value:raw).trim();
  if((!rawVal&&!fileIds.length)||state.busy||chatSwitching)return;
  const text=rawVal||(fileIds.length===1?'请帮我查看并分析我上传的文件。':'请帮我查看并分析我上传的这些文件。');
  context=context??workspaceContext;
  if(explorationId&&!state.turns.length&&text!==MEANING_START){toast('请先开始人生意义探索');return;}
  if(state.demo){state.demo=false;$('demo-notice').hidden=true;$('history').replaceChildren();}
  if(fromInput){
    $('message').value='';
    pendingFilesByScope.set(scopeKey(),[]);
    renderComposerAttachments();
    resizeComposer();
  }
  const requestId=crypto.randomUUID(),pending=createPendingGroup(displayText||text,readyFiles);
  return runRequest(text,requestId,pending.group,pending.assistant,context,pending.user,fileIds);
}
function updateSendState(){
  const hasText=$('message').value.trim().length>0;
  const list=getScopePendingFiles();
  const isUploading=list.some(item=>item.uploading);
  const hasFiles=list.some(item=>Boolean(item.id));
  $('send-button').disabled=(!hasText&&!hasFiles)||isUploading||state.busy||chatSwitching;
}
let composerResizeRaf=0,lastComposerHeight=0;
function resizeComposer(){
  updateSendState();
  if(composerResizeRaf)return;
  composerResizeRaf=requestAnimationFrame(()=>{
    composerResizeRaf=0;
    const input=$('message');
    if(!input)return;
    input.style.height='auto';
    const nextHeight=Math.min(input.scrollHeight,180);
    input.style.height=nextHeight+'px';
    if(nextHeight!==lastComposerHeight){
      lastComposerHeight=nextHeight;
      jumpToLatest();
    }
  });
}
const THEME_COLORS={light:'#F7F9FC',dark:'#0E141F'};
const THEME_ICON_PATHS={
  dark:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  light:'<path d="M20.5 15.5A8.5 8.5 0 0 1 8.5 3.5 8.5 8.5 0 1 0 20.5 15.5Z"/>'
};
let themeSwitchTimer=0;
function resolveInitialTheme(){
  const saved=localStorage.getItem('becoming-theme');
  if(saved==='dark'||saved==='light')return saved;
  return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches?'dark':'light';
}
function applyThemeDom(theme,{animateIcon=false}={}){
  const next=theme==='dark'?'dark':'light';
  document.documentElement.dataset.theme=next;
  const meta=document.querySelector('meta[name="theme-color"]');
  if(meta)meta.setAttribute('content',THEME_COLORS[next]);
  const button=$('theme-toggle');
  if(button){
    const label=next==='dark'?'切换浅色模式':'切换深色模式';
    button.setAttribute('aria-label',label);button.title=label;
    const svg=button.querySelector('svg');
    if(svg){
      svg.innerHTML=THEME_ICON_PATHS[next];
      if(animateIcon&&!prefersReducedMotion()&&typeof svg.animate==='function'){
        svg.animate(
          [{opacity:0,transform:'rotate(-30deg) scale(0.82)'},{opacity:1,transform:'rotate(0deg) scale(1)'}],
          {duration:200,easing:'cubic-bezier(0.34, 1.4, 0.64, 1)'}
        );
      }
    }
  }
}
function setTheme(theme,{persist=true,animate=false}={}){
  const next=theme==='dark'?'dark':'light';
  if(persist)localStorage.setItem('becoming-theme',next);
  if(animate&&!prefersReducedMotion()){
    if(typeof document.startViewTransition==='function'){
      try{
        document.startViewTransition(()=>applyThemeDom(next,{animateIcon:true}));
        return;
      }catch{}
    }
    document.documentElement.classList.add('is-theme-switching');
    applyThemeDom(next,{animateIcon:true});
    clearTimeout(themeSwitchTimer);
    themeSwitchTimer=setTimeout(()=>document.documentElement.classList.remove('is-theme-switching'),220);
    return;
  }
  applyThemeDom(next,{animateIcon:false});
}
function showDemo(){
  state.demo=true;state.hasMore=false;$('load-older').hidden=true;$('welcome').hidden=true;$('demo-notice').hidden=false;
  const history=$('history');history.replaceChildren();
  const sample=[
    {user:'最近感觉有点拖延，明明有很多想做的事，但总是迟迟不开始。',assistant:'我能理解这种状态。事情很多、想法也不少，但真正开始时又像被什么拦住了。\n\n我不想急着把它归结为缺乏自律。也许我们可以先看看：这些事情里，哪些是你真正想做的，哪些只是觉得自己应该做？'},
    {user:'你觉得我最近的状态可能是什么原因？',assistant:'从刚才的表达来看，我有一个暂时的观察：你可能不是没有行动意愿，而是同时面对太多方向时，很难判断从哪里开始。\n\n这只是一个待验证的理解，不一定准确。你觉得它和你的实际感受接近吗？'}
  ];
  let last='';
  for(const turn of sample){
    last=appendDateIfNeeded(history,{created_at:new Date().toISOString()},last);
    const group=document.createElement('div');group.className='turn-group';
    group.append(createMessage('user',turn.user,null,new Date().toISOString()).row);
    group.append(createMessage('assistant',turn.assistant,null,new Date().toISOString()).row);
    history.append(group);
  }
  const insight=document.createElement('section');insight.className='inline-card insight-card';
  const icon=document.createElement('div');icon.className='inline-card-icon insight-icon';icon.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 3.5C11 3 5 6.5 5 13a6 6 0 0 0 6 6c6.5 0 10-6 9.5-15.5Z"/><path d="M3 21c3-5 7-8 13-11"/></svg>';
  const content=document.createElement('div');content.className='inline-card-content';
  const title=document.createElement('strong');title.textContent='一个关于你的观察';
  const copy=document.createElement('p');copy.textContent='你可能更容易在方向清晰、一次只关注一件事的时候开始行动。这是一个暂时的观察，不是对你的定论。';
  const tag=document.createElement('span');tag.className='soft-tag';tag.textContent='待验证';
  content.append(title,copy,tag);
  const actions=document.createElement('div');actions.className='inline-card-actions';
  for(const label of ['认可','部分认可','不太准确'])actions.append(makeButton(label,'subtle-button',()=>{tag.textContent=label==='不太准确'?'已否定':label==='部分认可'?'部分认可':'已认可';toast('示例交互，不会写入个人认识');}));
  insight.append(icon,content,actions);history.append(insight);

  const tasks=document.createElement('section');tasks.className='inline-card task-card';
  const taskIcon=document.createElement('div');taskIcon.className='inline-card-icon';taskIcon.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><path d="m3 6 1 1 2-2m-3 7 1 1 2-2m-3 7 1 1 2-2"/></svg>';
  const taskContent=document.createElement('div');taskContent.className='inline-card-content';
  const taskTitle=document.createElement('strong');taskTitle.textContent='你今天的任务（示例）';
  const list=document.createElement('div');list.className='demo-task-list';
  for(const label of ['整理项目资料','阅读 30 分钟','出门散步']){
    const row=document.createElement('label');row.className='demo-task';
    const checkbox=document.createElement('input');checkbox.type='checkbox';
    const span=document.createElement('span');span.textContent=label;row.append(checkbox,span);list.append(row);
  }
  taskContent.append(taskTitle,list);
  const taskFoot=document.createElement('div');taskFoot.className='inline-card-foot';taskFoot.textContent='这些是界面示例，并非你的真实任务';
  taskContent.append(taskFoot);tasks.append(taskIcon,taskContent);history.append(tasks);

  const record=document.createElement('section');record.className='inline-card record-card';
  const recordIcon=document.createElement('div');recordIcon.className='inline-card-icon record-icon';recordIcon.textContent='▤';
  const recordContent=document.createElement('div');recordContent.className='inline-card-content';
  const recordTitle=document.createElement('strong');recordTitle.textContent='要把这段经历记录下来吗？';
  const recordText=document.createElement('p');recordText.textContent='以后回看时，也许能帮你重新理解今天的自己。';
  recordContent.append(recordTitle,recordText);
  const recordActions=document.createElement('div');recordActions.className='inline-card-actions';
  recordActions.append(makeButton('暂不保存','subtle-button',()=>toast('已暂时关闭示例卡片')));
  recordActions.append(makeButton('保存示例记录','primary-small',()=>toast('示例交互，不会保存真实记录')));
  record.append(recordIcon,recordContent,recordActions);history.append(record);
  observeHistoryLayout();followLatestMessage();
}
const EXPAND_ICON_EXPAND='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>';
const EXPAND_ICON_RESTORE='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>';
function syncExpandButtonUI(btn,expanded){
  if(!btn)return;
  btn.setAttribute('aria-label',expanded?'还原窗口':'展开全屏');
  btn.title=expanded?'还原窗口':'展开全屏';
  btn.innerHTML=expanded?EXPAND_ICON_RESTORE:EXPAND_ICON_EXPAND;
}
function syncSidebarSelection(listEl,dataKey,selectedId){
  if(!listEl)return false;
  let matched=false;
  listEl.querySelectorAll('.archive-sidebar-item').forEach(row=>{
    const active=Boolean(selectedId)&&row.dataset[dataKey]===selectedId;
    if(active)matched=true;
    row.classList.toggle('is-selected',active);
    row.setAttribute('aria-selected',String(active));
  });
  return matched;
}
async function updateStatus(){
  const warning=$('connection-warning');
  try{
    await api('/api/status');
    if(warning&&!warning.hidden)setPresence(warning,false);
  }catch{
    if(warning){warning.textContent='本地服务暂不可用';if(warning.hidden)setPresence(warning,true);}
  }
}
function bindWorkspaceModalChrome(dialogId,expandId,closeId,checkDirty=null){
  const modal=$(dialogId),expandBtn=$(expandId),closeBtn=$(closeId);
  if(!modal)return;
  const resetExpand=()=>{
    modal.classList.remove('is-expanded');
    syncExpandButtonUI(expandBtn,false);
  };
  expandBtn?.addEventListener('click',()=>{
    const nextExpanded=!modal.classList.contains('is-expanded');
    animateDialogExpand(modal,modal.querySelector('.archive-modal-panel'),nextExpanded);
    syncExpandButtonUI(expandBtn,nextExpanded);
  });
  closeBtn?.addEventListener('click',()=>void closeDialog(modal,{checkDirty:checkDirty||(()=>false)}));
  modal.addEventListener('close',resetExpand);
}

/* Search split-pane modal */
const searchModalState={query:'',results:[],selectedId:null,searched:false,generation:0};

function appendHighlightedText(container,text,query){
  const raw=String(text||''),needle=String(query||'').trim();
  if(!needle){container.append(document.createTextNode(raw));return;}
  const lower=raw.toLocaleLowerCase(),target=needle.toLocaleLowerCase();
  let start=0,idx=lower.indexOf(target,start);
  while(idx!==-1){
    if(idx>start)container.append(document.createTextNode(raw.slice(start,idx)));
    const mark=document.createElement('mark');
    mark.className='search-hit';
    mark.textContent=raw.slice(idx,idx+needle.length);
    container.append(mark);
    start=idx+needle.length;
    idx=lower.indexOf(target,start);
  }
  if(start<raw.length)container.append(document.createTextNode(raw.slice(start)));
}
function highlightRenderedMarkdown(root,query){
  const needle=String(query||'').trim();
  if(!root||!needle)return;
  const lowerTarget=needle.toLocaleLowerCase();
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  const textNodes=[];
  let current;
  while((current=walker.nextNode())){
    if(!current.nodeValue||!current.nodeValue.toLocaleLowerCase().includes(lowerTarget))continue;
    if(current.parentElement?.closest('code,pre,mark'))continue;
    textNodes.push(current);
  }
  for(const node of textNodes){
    const frag=document.createDocumentFragment();
    appendHighlightedText(frag,node.nodeValue,needle);
    node.parentNode?.replaceChild(frag,node);
  }
}
function showSearchPane(view){
  if($('search-detail-view'))$('search-detail-view').hidden=view!=='detail';
  if($('search-empty-view'))$('search-empty-view').hidden=view!=='empty';
}
function syncSearchResetButton(){
  const btn=$('search-reset-btn');
  if(!btn)return;
  const dirty=Boolean(searchModalState.searched||$('search-query')?.value.trim()||$('search-from')?.value||$('search-to')?.value);
  btn.hidden=!dirty;
}
function setSearchEmptyState({toolbar='检索说明',title='搜索当前会话的聊天记录',desc='在上方输入关键词或限定起止日期，选中左侧结果即可在此预览完整问答，并一键定位回原对话位置。',showTags=true,showClearFilters=false}={}){
  if($('search-empty-toolbar-label'))$('search-empty-toolbar-label').textContent=toolbar;
  if($('search-empty-title'))$('search-empty-title').textContent=title;
  if($('search-empty-desc'))$('search-empty-desc').textContent=desc;
  if($('search-empty-tags'))$('search-empty-tags').hidden=!showTags;
  if($('search-clear-filters'))$('search-clear-filters').hidden=!showClearFilters;
  showSearchPane('empty');
}
function resetSearchModalState(){
  searchModalState.query='';
  searchModalState.results=[];
  searchModalState.selectedId=null;
  searchModalState.searched=false;
  searchModalState.generation++;
  if($('search-query'))$('search-query').value='';
  if($('search-from'))$('search-from').value='';
  if($('search-to'))$('search-to').value='';
  if($('search-count')){$('search-count').textContent='0';$('search-count').hidden=true;}
  if($('search-summary'))$('search-summary').textContent='搜索结果';
  const list=$('search-results');
  if(list){
    list.replaceChildren();
    const empty=document.createElement('div');
    empty.className='archive-sidebar-empty';
    empty.textContent='输入关键词后将在此列出匹配记录';
    list.append(empty);
  }
  syncSearchResetButton();
  setSearchEmptyState();
}
function renderSearchResultDetail(result){
  if(!result){setSearchEmptyState();return;}
  searchModalState.selectedId=result.id;
  const q=searchModalState.query,needle=q.toLocaleLowerCase();
  const hitUser=(result.user||'').toLocaleLowerCase().includes(needle);
  const hitAssistant=(result.assistant||'').toLocaleLowerCase().includes(needle);
  const badge=$('search-detail-match');
  if(badge){
    badge.textContent=hitUser&&hitAssistant?'提问与回复均命中':hitUser?'命中你的提问':'命中智能体回复';
  }
  if($('search-detail-meta'))$('search-detail-meta').textContent=dateLabel(result.created_at)+' · '+formatTime(result.created_at);
  const userNode=$('search-detail-user');
  if(userNode){
    userNode.replaceChildren();
    appendHighlightedText(userNode,result.user||'',q);
  }
  const assistantNode=$('search-detail-assistant');
  if(assistantNode){
    const rendered=renderMarkdown(result.assistant||'');
    highlightRenderedMarkdown(rendered,q);
    assistantNode.replaceChildren(rendered);
  }
  showSearchPane('detail');
}
function renderSearchSidebar(){
  const list=$('search-results'),countNode=$('search-count');
  if(countNode){
    const len=searchModalState.results.length;
    countNode.hidden=len===0;
    rollNumber(countNode,String(len));
  }
  if(!list)return;
  list.replaceChildren();
  if(!searchModalState.results.length){
    const empty=document.createElement('div');
    empty.className='archive-sidebar-empty';
    empty.textContent=searchModalState.searched?'未找到匹配的记录':'输入关键词后将在此列出匹配记录';
    list.append(empty);
    return;
  }
  const queryLower=searchModalState.query.toLocaleLowerCase();
  for(const result of searchModalState.results){
    const row=document.createElement('button');
    row.type='button';
    row.role='option';
    const selected=result.id===searchModalState.selectedId;
    row.className='archive-sidebar-item'+(selected?' is-selected':'');
    row.setAttribute('aria-selected',String(selected));
    row.dataset.resultId=result.id;

    const hitUser=(result.user||'').toLocaleLowerCase().includes(queryLower);
    const sourceText=hitUser?result.user:result.assistant;
    const plain=plainSnippet(sourceText);
    const snippetText=plain.length>90?plain.slice(0,90)+'…':plain;

    const head=document.createElement('div');
    head.className='archive-sidebar-item-head';
    const dot=document.createElement('span');
    dot.className='archive-cat-dot';
    dot.dataset.category=hitUser?'idea':'plan';
    dot.title=hitUser?'命中你的消息':'命中回复';
    const snippet=document.createElement('span');
    snippet.className='search-sidebar-snippet';
    appendHighlightedText(snippet,snippetText,searchModalState.query);
    head.append(dot,snippet);

    const time=document.createElement('span');
    time.className='archive-sidebar-item-time';
    time.textContent=dateLabel(result.created_at)+' · '+formatTime(result.created_at);

    row.append(head,time);
    row.addEventListener('click',()=>{
      renderSearchResultDetail(result);
      syncSidebarSelection(list,'resultId',result.id);
    });
    row.addEventListener('dblclick',async()=>{
      await closeDialog($('search-dialog'),{checkDirty:()=>false});
      try{await loadHistory({scroll:false,around:result.id});}catch(error){toast(error.message);}
    });
    list.append(row);
  }
}
async function searchHistory(){
  const q=$('search-query').value.trim();
  const hasDateFilter=Boolean($('search-from')?.value||$('search-to')?.value);
  if(!q){
    if($('search-summary'))$('search-summary').textContent='请输入要搜索的关键词';
    $('search-query')?.focus();
    return;
  }
  const gen=++searchModalState.generation;
  searchModalState.query=q;
  searchModalState.searched=true;
  syncSearchResetButton();
  if($('search-summary'))$('search-summary').textContent='正在搜索…';
  const list=$('search-results');
  if(list){
    list.replaceChildren();
    const loading=document.createElement('div');
    loading.className='archive-sidebar-empty';
    loading.textContent='正在搜索…';
    list.append(loading);
  }
  setSearchEmptyState({toolbar:'搜索中',title:'正在查找相关记录…',desc:`正在检索包含「${q}」的历史对话。`,showTags:false,showClearFilters:false});
  const params=new URLSearchParams({q});
  if($('search-from').value)params.set('from',$('search-from').value);
  if($('search-to').value)params.set('to',$('search-to').value);
  try{
    const {results=[]}=await api('/api/search?'+params.toString());
    if(gen!==searchModalState.generation)return;
    searchModalState.results=results;
    if($('search-summary'))$('search-summary').textContent=results.length?'找到 '+results.length+' 条相关记录':'没有找到相关记录';
    if(!results.length){
      searchModalState.selectedId=null;
      renderSearchSidebar();
      setSearchEmptyState({
        toolbar:'搜索结果',
        title:'没有找到相关记录',
        desc:hasDateFilter?`在当前日期范围内没有找到包含「${q}」的对话，试试换个关键词或清空日期筛选。`:`当前会话中没有找到包含「${q}」的对话，换个关键词试试吧。`,
        showTags:false,
        showClearFilters:hasDateFilter
      });
      return;
    }
    searchModalState.selectedId=results[0].id;
    renderSearchResultDetail(results[0]);
    renderSearchSidebar();
  }catch(error){
    if(gen!==searchModalState.generation)return;
    searchModalState.results=[];
    searchModalState.selectedId=null;
    if($('search-summary'))$('search-summary').textContent=error.message||'搜索失败';
    renderSearchSidebar();
    setSearchEmptyState({toolbar:'搜索失败',title:'暂时无法完成搜索',desc:error.message||'请稍后重试。',showTags:false,showClearFilters:false});
  }
}

/* Exploration split-pane modal */
const explorationModalState={items:[],selectedId:null,listGen:0,detailGen:0,turns:[],before:null,hasMore:false};

function formatExplorationTitle(item,index,total){
  const custom=typeof item.title==='string'?item.title.trim():'';
  if(custom&&custom!=='人生意义探索')return custom;
  return `人生意义探索 #${total-index}`;
}
function showExplorationPane(view){
  if($('exploration-detail-view'))$('exploration-detail-view').hidden=view!=='detail';
  if($('exploration-empty-view'))$('exploration-empty-view').hidden=view!=='empty';
}
function setExplorationEmptyState({toolbar='探索介绍',title='开启你的第一次人生意义探索',desc='通过四个阶段的深度交流，从日常生活出发梳理价值与方向，最终沉淀为专属的《个人意义设计手册》。每次探索独立保存，随时可暂停或回顾。',showTags=true,actionLabel='开始新的探索',onAction=null}={}){
  if($('exploration-empty-toolbar-label'))$('exploration-empty-toolbar-label').textContent=toolbar;
  if($('exploration-empty-title'))$('exploration-empty-title').textContent=title;
  if($('exploration-empty-desc'))$('exploration-empty-desc').textContent=desc;
  if($('exploration-empty-tags'))$('exploration-empty-tags').hidden=!showTags;
  const actionBtn=$('exploration-empty-action');
  if(actionBtn){
    actionBtn.hidden=!actionLabel;
    if(actionLabel)actionBtn.textContent=actionLabel;
    actionBtn._customHandler=onAction||null;
  }
  showExplorationPane('empty');
}
function renderExplorationList(){
  const list=$('exploration-list'),countNode=$('exploration-count');
  const items=explorationModalState.items;
  if(countNode){
    countNode.hidden=items.length===0;
    rollNumber(countNode,String(items.length));
  }
  if(!list)return;
  list.replaceChildren();
  if(!items.length){
    const empty=document.createElement('div');
    empty.className='archive-sidebar-empty';
    empty.textContent='暂无探索记录';
    list.append(empty);
    return;
  }
  items.forEach((item,index)=>{
    const row=document.createElement('button');
    row.type='button';
    row.role='option';
    const selected=item.id===explorationModalState.selectedId;
    row.className='archive-sidebar-item'+(selected?' is-selected':'');
    row.setAttribute('aria-selected',String(selected));
    row.dataset.explorationId=item.id;

    const head=document.createElement('div');
    head.className='archive-sidebar-item-head';
    const dot=document.createElement('span');
    dot.className='exploration-status-dot'+(item.turn_count>0?'':' is-fresh');
    const title=document.createElement('span');
    title.className='archive-sidebar-item-title';
    title.textContent=formatExplorationTitle(item,index,items.length);
    head.append(dot,title);
    if(item.id===explorationId){
      const badge=document.createElement('span');
      badge.className='exploration-item-badge';
      badge.textContent='当前';
      head.append(badge);
    }

    const time=document.createElement('span');
    time.className='archive-sidebar-item-time';
    const turnText=item.turn_count>0?`${item.turn_count} 轮交流`:'尚未开始';
    time.textContent=`${formatArchiveListTime(item.created_at)} · ${turnText}`;

    row.append(head,time);
    row.addEventListener('click',()=>void selectExplorationRecord(item.id));
    list.append(row);
  });
}
function renderExplorationTurns(item){
  const body=$('exploration-detail-body');
  if(!body)return;
  body.replaceChildren();
  const turns=explorationModalState.turns;
  if(!turns.length){
    const wrap=document.createElement('div');
    wrap.className='workspace-inline-empty';
    const card=document.createElement('div');
    card.className='workspace-empty-card';
    const icon=document.createElement('span');
    icon.className='workspace-empty-icon';
    icon.setAttribute('aria-hidden','true');
    icon.innerHTML='<svg viewBox="0 0 24 24"><path d="M12 3l2.2 5.4L20 10.5l-5.8 2.1L12 18l-2.2-5.4L4 10.5l5.8-2.1L12 3Z"/></svg>';
    const title=document.createElement('h4');
    title.className='workspace-empty-title';
    title.textContent='这次探索还未开始对话';
    const desc=document.createElement('p');
    desc.className='workspace-empty-desc';
    desc.textContent='点击下方按钮即可进入本次探索，从日常生活出发慢慢梳理你的价值、热爱与方向。';
    const btn=makeButton(item.id===explorationId?'回到当前探索':'进入并开始探索','archive-tool-pill is-primary',()=>{
      if(item.id===explorationId){void closeDialog($('exploration-dialog'),{checkDirty:()=>false});return;}
      goExploration(item.id,true);
    });
    card.append(icon,title,desc,btn);
    wrap.append(card);
    body.append(wrap);
    return;
  }
  if(explorationModalState.hasMore&&explorationModalState.before){
    const olderBtn=makeButton('↑ 加载更早的探索记录','archive-tool-pill exploration-load-more',async()=>{
      olderBtn.disabled=true;
      olderBtn.textContent='加载中…';
      const gen=explorationModalState.detailGen;
      try{
        const page=await rawApi('/api/history?exploration='+encodeURIComponent(item.id)+'&before='+encodeURIComponent(explorationModalState.before));
        if(gen!==explorationModalState.detailGen)return;
        explorationModalState.turns=[...(page.turns||[]),...explorationModalState.turns];
        explorationModalState.before=page.before??null;
        explorationModalState.hasMore=Boolean(page.has_more);
        renderExplorationTurns(item);
      }catch(error){
        toast(error.message||'加载更早记录失败');
        olderBtn.disabled=false;
        olderBtn.textContent='↑ 加载更早的探索记录';
      }
    });
    body.append(olderBtn);
  }
  const offset=Math.max(0,(Number(item.turn_count)||turns.length)-turns.length);
  turns.forEach((turn,idx)=>{
    const article=document.createElement('article');
    article.className='exploration-turn';
    const meta=document.createElement('div');
    meta.className='exploration-turn-meta';
    meta.textContent=`第 ${offset+idx+1} 轮 · ${dateLabel(turn.created_at)} ${formatTime(turn.created_at)}`;
    article.append(meta);

    if(turn.user){
      const userBox=document.createElement('div');
      userBox.className='exploration-turn-user';
      const roleTag=document.createElement('span');
      roleTag.className='exploration-turn-role';
      roleTag.textContent='我';
      userBox.append(roleTag,document.createTextNode(turn.user));
      article.append(userBox);
    }
    if(turn.assistant){
      const assistantBox=document.createElement('div');
      assistantBox.className='archive-detail-body';
      assistantBox.append(renderMarkdown(turn.assistant));
      article.append(assistantBox);
    }
    body.append(article);
  });
}
async function selectExplorationRecord(id){
  const idx=explorationModalState.items.findIndex(entry=>entry.id===id);
  if(idx<0)return;
  const item=explorationModalState.items[idx];
  explorationModalState.selectedId=item.id;
  if(!syncSidebarSelection($('exploration-list'),'explorationId',item.id))renderExplorationList();

  const gen=++explorationModalState.detailGen;
  const titleText=formatExplorationTitle(item,idx,explorationModalState.items.length);
  if($('exploration-detail-title'))$('exploration-detail-title').textContent=titleText;
  if($('exploration-detail-subtitle'))$('exploration-detail-subtitle').textContent=`创建于 ${formatArchiveListTime(item.created_at)} · 共 ${item.turn_count||0} 轮交流`;
  const statusBadge=$('exploration-detail-status');
  if(statusBadge){
    statusBadge.textContent=item.id===explorationId?'当前探索':(item.turn_count>0?`已交流 ${item.turn_count} 轮`:'尚未开始');
    statusBadge.classList.toggle('is-muted',item.id!==explorationId&&!(item.turn_count>0));
  }
  if($('exploration-detail-meta'))$('exploration-detail-meta').textContent=dateLabel(item.created_at);
  const continueBtn=$('exploration-continue');
  if(continueBtn){
    continueBtn.textContent=item.id===explorationId?'回到当前探索':(item.turn_count>0?'进入继续探索':'进入并开始探索');
  }
  showExplorationPane('detail');

  const body=$('exploration-detail-body');
  if(body){
    body.replaceChildren();
    const loading=document.createElement('div');
    loading.className='workspace-inline-empty';
    const note=document.createElement('p');
    note.className='workspace-empty-desc';
    note.textContent='正在读取此次探索记录…';
    loading.append(note);
    body.append(loading);
  }
  try{
    const page=await rawApi('/api/history?exploration='+encodeURIComponent(item.id));
    if(gen!==explorationModalState.detailGen)return;
    explorationModalState.turns=Array.isArray(page.turns)?page.turns:[];
    explorationModalState.before=page.before??null;
    explorationModalState.hasMore=Boolean(page.has_more);
    renderExplorationTurns(item);
  }catch(error){
    if(gen!==explorationModalState.detailGen)return;
    if(body){
      body.replaceChildren();
      const wrap=document.createElement('div');
      wrap.className='workspace-inline-empty';
      const card=document.createElement('div');
      card.className='workspace-empty-card';
      const title=document.createElement('h4');
      title.className='workspace-empty-title';
      title.textContent='读取探索内容失败';
      const desc=document.createElement('p');
      desc.className='workspace-empty-desc';
      desc.textContent=error.message||'请稍后重试。';
      const retry=makeButton('重新加载','archive-tool-pill',()=>void selectExplorationRecord(item.id));
      card.append(title,desc,retry);
      wrap.append(card);
      body.append(wrap);
    }
  }
}
async function openExplorations(){
  const gen=++explorationModalState.listGen;
  const list=$('exploration-list');
  if(list){
    list.replaceChildren();
    const loading=document.createElement('div');
    loading.className='archive-sidebar-empty';
    loading.textContent='正在读取历史探索…';
    list.append(loading);
  }
  setExplorationEmptyState({toolbar:'探索记录',title:'正在读取探索记录…',desc:'请稍候，正在加载你保存的人生意义探索记录。',showTags:false,actionLabel:''});
  openDialog($('exploration-dialog'));
  try{
    const {explorations=[]}=await api('/api/meaning-explorations');
    if(gen!==explorationModalState.listGen)return;
    explorationModalState.items=explorations;
    if(explorations.length){hasAnyExploration=true;syncMeaningIntroVisibility();}
    if(!explorations.length){
      explorationModalState.selectedId=null;
      renderExplorationList();
      setExplorationEmptyState();
      return;
    }
    const preferred=explorations.some(item=>item.id===explorationId)
      ?explorationId
      :(explorations.some(item=>item.id===explorationModalState.selectedId)?explorationModalState.selectedId:explorations[0].id);
    explorationModalState.selectedId=preferred;
    renderExplorationList();
    await selectExplorationRecord(preferred);
  }catch(error){
    if(gen!==explorationModalState.listGen)return;
    explorationModalState.items=[];
    explorationModalState.selectedId=null;
    renderExplorationList();
    setExplorationEmptyState({
      toolbar:'读取失败',
      title:'暂时无法读取探索记录',
      desc:error.message||'请检查本地服务连接后重试。',
      showTags:false,
      actionLabel:'重新加载',
      onAction:()=>void openExplorations()
    });
  }
}
async function newExploration(){
  if(state.busy)return;
  const buttons=[welcomeNode.querySelector('#meaning-first'),$('exploration-new')].filter(Boolean);
  if(buttons.some(b=>b.disabled))return;
  buttons.forEach(b=>b.disabled=true);
  try{const {exploration}=await api('/api/meaning-explorations',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});goExploration(exploration.id,true);}
  catch(error){toast(error.message);buttons.forEach(b=>b.disabled=false);}
}
$('exploration-open').addEventListener('click',openExplorations);
window.addEventListener('becoming:open-explorations',()=>void openExplorations());
bindWorkspaceModalChrome('exploration-dialog','exploration-modal-expand','exploration-close');
$('exploration-new').addEventListener('click',newExploration);
$('exploration-empty-action')?.addEventListener('click',()=>{
  const btn=$('exploration-empty-action');
  if(typeof btn?._customHandler==='function'){btn._customHandler();return;}
  void newExploration();
});
$('exploration-continue')?.addEventListener('click',()=>{
  const item=explorationModalState.items.find(entry=>entry.id===explorationModalState.selectedId);
  if(!item)return;
  if(item.id===explorationId){void closeDialog($('exploration-dialog'),{checkDirty:()=>false});return;}
  goExploration(item.id,!(item.turn_count>0));
});
$('exploration-back').addEventListener('click',()=>{returnFromExploration();});
$('meaning-first').addEventListener('click',()=>explorationId?sendMessage(MEANING_START):newExploration());
$('meaning-skip').addEventListener('click',()=>{if(explorationId){returnFromExploration();return;}localStorage.setItem('becoming-meaning-intro-skipped','1');setPresence($('meaning-intro'),false);$('message').focus();});
syncExplorationChrome();

$('chat-form').addEventListener('submit',event=>{event.preventDefault();if(!state.busy)sendMessage();});
async function selectChat(scene,context){
  if(explorationId)return true;
  if(scene===workspaceScene){
    workspaceContext=context;
    syncArchiveDockVisibility();
    syncLearningMergeButton();
    return true;
  }
  if(state.busy||chatSwitching){toast('当前对话正在生成中，请稍候或停止后再切换会话',{tone:'warn'});return false;}
  chatSwitching=true;updateSendState();
  const oldScene=workspaceScene,oldContext=workspaceContext;
  try{
    if(scene){
      const response=await fetch('/api/workspace-conversations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scene})});
      if(!response.ok)throw Error('无法打开此工作台对话');
    }
    drafts.set(scopeKey(),$('message').value);
    workspaceScene=scene;workspaceContext=context;state.demo=false;$('demo-notice').hidden=true;
    syncArchiveDockVisibility();
    syncLearningMergeButton();
    resetArchivePaneView();
    resetSearchModalState();
    await Promise.all([loadHistory({scroll:true}),loadChatArchives()]);
    $('message').value=drafts.get(scopeKey())||'';resizeComposer();
    return true;
  }catch(error){workspaceScene=oldScene;workspaceContext=oldContext;syncArchiveDockVisibility();syncLearningMergeButton();toast(error.message,{tone:'error'});return false;}
  finally{chatSwitching=false;updateSendState();}
}
window.addEventListener('becoming:select-chat',event=>{event.detail.promise=selectChat(event.detail.scene??null,event.detail.context??null);});
window.addEventListener('becoming:send-message',event=>{const text=event.detail?.text;if(typeof text==='string'&&text.trim())sendMessage(text,event.detail?.context??null);});
$('message').addEventListener('input',resizeComposer);
$('message').addEventListener('keydown',event=>{
  if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){
    event.preventDefault();
    if(state.busy){shakeX($('stop-button'));return;}
    sendMessage();
  }
});
$('stop-button').addEventListener('click',()=>state.controller?.abort());

/* Learning sub-scene AI merge notes */
let learningMergeState={learningId:null,initialNotes:''};
function isLearningMergeDirty(){
  const preview=$('learning-merge-preview');
  return Boolean($('learning-merge-dialog')?.open&&preview&&preview.value!==learningMergeState.initialNotes);
}
function buildRecentLearningExcerpt(){
  const recent=state.turns.slice(-3);
  if(!recent.length)return '';
  const parts=[];
  for(const t of recent){
    if(t.user)parts.push(`我：${String(t.user).trim()}`);
    if(t.assistant)parts.push(`助手：${stripVisualMarkers(t.assistant).trim()}`);
  }
  return parts.join('\n\n').slice(0,4000);
}
$('learning-merge-notes-btn')?.addEventListener('click',async()=>{
  if(!workspaceScene?.startsWith('learning:'))return;
  const learningId=workspaceScene.slice('learning:'.length);
  const excerpt=buildRecentLearningExcerpt();
  if(!excerpt){toast('当前还没有可提炼的对话内容');return;}
  const btn=$('learning-merge-notes-btn');
  if(btn.disabled)return;
  const labelSpan=btn.querySelector('span');
  const origLabel=labelSpan?.textContent||'AI 提炼本轮合并进笔记';
  btn.disabled=true;
  if(labelSpan)labelSpan.textContent='正在提炼要点…';
  try{
    const data=await rawApi('/api/learning/'+encodeURIComponent(learningId)+'/merge-notes',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({excerpt})
    });
    const merged=String(data?.merged_notes||'').trim();
    if(!merged)throw new Error('未能生成可合并的笔记内容');
    learningMergeState={learningId,initialNotes:merged};
    if($('learning-merge-preview'))$('learning-merge-preview').value=merged;
    if($('learning-merge-source'))$('learning-merge-source').textContent=data.source==='llm'?'AI 智能融合':'结构化整理';
    openDialog($('learning-merge-dialog'),{checkDirty:isLearningMergeDirty});
    $('learning-merge-preview')?.focus({preventScroll:true});
  }catch(error){
    toast(error.message||'提炼笔记失败，请稍后重试',{tone:'error'});
  }finally{
    btn.disabled=false;
    if(labelSpan)labelSpan.textContent=origLabel;
  }
});
$('learning-merge-close')?.addEventListener('click',()=>void closeDialog($('learning-merge-dialog'),{checkDirty:isLearningMergeDirty}));
$('learning-merge-cancel')?.addEventListener('click',()=>void closeDialog($('learning-merge-dialog'),{checkDirty:isLearningMergeDirty}));
$('learning-merge-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const learningId=learningMergeState.learningId;
  const preview=$('learning-merge-preview');
  const submit=$('learning-merge-save');
  if(!learningId||!preview||submit?.disabled)return;
  const notes=preview.value.trim();
  if(notes.length>4000){shakeX(preview);toast('笔记内容请控制在 4000 字以内',{tone:'warn'});return;}
  submit.disabled=true;
  try{
    const data=await rawApi('/api/learning/'+encodeURIComponent(learningId),{
      method:'PATCH',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({notes})
    });
    learningMergeState.initialNotes=preview.value;
    await closeDialog($('learning-merge-dialog'),{checkDirty:()=>false});
    toast('已合并更新学习笔记',{tone:'success'});
    window.dispatchEvent(new CustomEvent('becoming:learning-updated',{detail:{id:learningId,record:data?.record||null}}));
  }catch(error){
    toast(error.message||'保存学习笔记失败',{tone:'error'});
  }finally{
    submit.disabled=false;
  }
});

$('load-older').addEventListener('click',()=>void loadOlder());
$('search-open').addEventListener('click',()=>{
  openDialog($('search-dialog'));
  if(!searchModalState.searched)setSearchEmptyState();
  $('search-query')?.focus();
});
bindWorkspaceModalChrome('search-dialog','search-modal-expand','search-close');
$('search-form').addEventListener('submit',event=>{event.preventDefault();void searchHistory();});
$('search-detail-jump')?.addEventListener('click',async()=>{
  const selected=searchModalState.results.find(item=>item.id===searchModalState.selectedId);
  if(!selected)return;
  await closeDialog($('search-dialog'),{checkDirty:()=>false});
  try{await loadHistory({scroll:false,around:selected.id});}catch(error){toast(error.message);}
});
$('search-detail-copy')?.addEventListener('click',async()=>{
  const selected=searchModalState.results.find(item=>item.id===searchModalState.selectedId);
  if(!selected)return;
  try{await navigator.clipboard.writeText(selected.assistant||selected.user||'');toast('已复制回复内容');}
  catch{toast('复制失败，请手动选择复制');}
});
$('search-clear-filters')?.addEventListener('click',()=>{
  if($('search-from'))$('search-from').value='';
  if($('search-to'))$('search-to').value='';
  syncSearchResetButton();
  if($('search-query')?.value.trim())void searchHistory();
  else setSearchEmptyState();
});
$('search-reset-btn')?.addEventListener('click',()=>{
  resetSearchModalState();
  $('search-query')?.focus();
});
$('search-query')?.addEventListener('input',syncSearchResetButton);
$('search-from')?.addEventListener('change',syncSearchResetButton);
$('search-to')?.addEventListener('change',syncSearchResetButton);
$('demo-open').addEventListener('click',showDemo);
$('demo-exit').addEventListener('click',()=>{state.demo=false;$('demo-notice').hidden=true;void loadHistory({scroll:true});});
document.querySelectorAll('[data-prompt]').forEach(button=>button.addEventListener('click',()=>{
  $('message').value=button.dataset.prompt;resizeComposer();$('message').focus();
}));
document.querySelectorAll('[data-nav]').forEach(button=>button.addEventListener('click',()=>{
  const section=button.dataset.nav;
  if(explorationId){
    void exitExplorationSpa({targetSection:section,push:true,dispatchNav:true});
    return;
  }
  window.dispatchEvent(new CustomEvent('becoming:navigate',{detail:{section}}));
}));
$('global-chat-button').addEventListener('click',()=>{
  if(explorationId){
    void exitExplorationSpa({targetSection:'chat',push:true,dispatchNav:false});
    return;
  }
  window.dispatchEvent(new CustomEvent('becoming:toggle-chat'));
});
async function readModelStatus(){
  const node=$('settings-model-status');node.textContent='正在检查模型服务状态…';
  try{
    const {gateway_reachable,model_configured}=await api('/api/model-status');
    node.textContent=!gateway_reachable
      ?'未连接到模型服务，请检查本地网关是否已启动'
      :model_configured===true
        ?'模型服务已就绪（点击下方可验证实际响应）'
        :model_configured===false
          ?'尚未配置模型，请检查本地网关环境变量设置'
          :'模型服务已连接，配置状态待确认（可点击下方验证）';
  }catch{node.textContent='未连接到本地服务，请稍后重试';}
}
function isSettingsDialogDirty(){
  const form=$('push-add-form');
  if(!form||form.hidden)return false;
  return Boolean($('push-channel-name')?.value.trim()||$('push-channel-endpoint')?.value.trim());
}
function isRecordEditDialogDirty(){
  const dialog=$('record-edit-dialog'),input=$('record-edit-text');
  if(!dialog?.open||!input)return false;
  const baseline=input.dataset.initialValue??input.defaultValue??'';
  return input.value!==baseline;
}
function isDialogDirty(dialog){
  if(!dialog)return false;
  if(dialog.id==='archive-modal')return isArchiveDialogDirty();
  if(dialog.id==='schedule-dialog')return isScheduleDialogDirty();
  if(dialog.id==='fragment-dialog')return isFragmentDialogDirty();
  if(dialog.id==='learning-merge-dialog')return isLearningMergeDirty();
  if(dialog.id==='settings-dialog')return isSettingsDialogDirty();
  if(dialog.id==='record-edit-dialog')return isRecordEditDialogDirty();
  return false;
}
$('settings-button').addEventListener('click',()=>{openDialog($('settings-dialog'),{checkDirty:isSettingsDialogDirty});void readModelStatus();void loadAccountInfo();void loadPushConfig();});
async function loadAccountInfo(){
  const section=$('settings-account-section'),info=$('settings-account-info');
  if(!section||!info)return;
  try{
    const data=await api('/api/auth/me');
    if(!data.auth_enabled||!data.user){section.hidden=true;return;}
    const contact=data.user.phone||data.user.email||'';
    const name=data.user.display_name||'';
    info.textContent=name&&name!==contact?`${name}（${contact}）`:contact||'已登录';
    section.hidden=false;
  }catch{section.hidden=true;}
}
$('settings-logout')?.addEventListener('click',async()=>{
  const btn=$('settings-logout');
  if(btn.disabled)return;
  btn.disabled=true;
  try{
    await fetch('/api/auth/logout',{method:'POST'});
    location.replace('/login');
  }catch{
    toast('退出登录失败，请重试',{tone:'error'});
    btn.disabled=false;
  }
});
$('settings-model-test').addEventListener('click',async()=>{
  const button=$('settings-model-test'),node=$('settings-model-status');button.disabled=true;node.textContent='正在验证模型实际响应…';
  try{const result=await api('/api/model-test',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});node.textContent=result.ok?'模型连接正常，已成功收到响应':'模型测试未通过，请检查 API 配置与可用额度';}
  catch{node.textContent='模型测试失败，请稍后重试';}finally{button.disabled=false;}
});
async function performClearDailyChat(){
  const button=$('settings-clear-chat');
  if(button.disabled)return;
  button.disabled=true;
  try{
    await api('/api/local-data/daily-chat',{method:'DELETE'});
    drafts.delete('default');
    if(!workspaceScene&&!explorationId){
      $('message').value='';
      resizeComposer();
      await Promise.all([loadHistory({scroll:true}),loadChatArchives()]);
    }
    window.dispatchEvent(new Event('becoming:archive-updated'));
    toast('日常聊聊记录已清空',{tone:'success'});
  }catch(error){toast(error.message,{tone:'error'});}
  finally{button.disabled=false;}
}
function triggerLocalDataExport(){
  const link=document.createElement('a');
  link.href='/api/local-data/export';
  link.download='becoming-text-data.json';
  link.style.display='none';
  document.body.append(link);
  link.click();
  link.remove();
}
$('settings-clear-chat').addEventListener('click',async()=>{
  if(state.busy||chatSwitching){toast('请先结束或停止当前回复',{tone:'warn'});return;}
  const ok=await confirmDialog({
    title:'清空日常聊聊记录',
    description:'将永久删除日常聊聊的全部对话，仅来源于该会话的记忆与个人理解也会一并清除；未来/现在/过去工作台记录及主动留存的片段不受影响。此操作不可撤销。',
    confirmLabel:'确认清空',
    cancelLabel:'取消',
    danger:true,
    extraActionLabel:'先导出再清空',
    onExtraAction:async()=>{
      triggerLocalDataExport();
      toast('已开始导出本地备份，正在清空…');
      await new Promise(resolve=>setTimeout(resolve,350));
      await performClearDailyChat();
      return 'close';
    }
  });
  if(ok)await performClearDailyChat();
});
$('settings-close').addEventListener('click',()=>void closeDialog($('settings-dialog'),{checkDirty:isSettingsDialogDirty}));
$('record-edit-close').addEventListener('click',()=>void closeDialog($('record-edit-dialog'),{checkDirty:isRecordEditDialogDirty}));
for(const dialog of document.querySelectorAll('dialog.search-dialog')){
  let outside=false;
  dialog.addEventListener('pointerdown',event=>{outside=event.target===dialog;});
  dialog.addEventListener('click',event=>{if(outside&&event.target===dialog)void closeDialog(dialog,{checkDirty:()=>isDialogDirty(dialog)});outside=false;});
}
window.addEventListener('becoming:chat-visible',()=>{
  clearChatUnread();
  syncArchiveDockVisibility();
  syncLearningMergeButton();
  void sendPresencePing();
  if(pendingProactiveReload&&!explorationId&&!workspaceScene&&!state.busy){
    pendingProactiveReload=false;
    void loadHistory({scroll:true});
  }
  resizeComposer();followLatestMessage();observeHistoryLayout();
  requestAnimationFrame(jumpToLatest);
});
window.addEventListener('becoming:return-exploration',()=>{returnFromExploration();});
window.addEventListener('becoming:start-exploration',()=>void newExploration());

$('theme-toggle').addEventListener('click',()=>setTheme(document.documentElement.dataset.theme==='dark'?'light':'dark',{persist:true,animate:true}));
setTheme(resolveInitialTheme(),{persist:false,animate:false});
window.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change',event=>{
  if(!localStorage.getItem('becoming-theme'))setTheme(event.matches?'dark':'light',{persist:false,animate:true});
});
document.querySelectorAll('#settings-style-group [data-chat-style]').forEach(btn=>{
  btn.addEventListener('click',()=>setChatStyle(btn.dataset.chatStyle,{announce:true}));
});
setChatStyle(getChatStyle());
setReasoningEffort(getReasoningEffort());
function initModelReasoningPopover(){
  const control=$('model-control'),trigger=$('model-trigger'),slider=$('effort-slider');
  if(!control||!trigger)return;
  trigger.addEventListener('click',()=>{
    if(modelControlState.popoverOpen)closeModelPopover();
    else openModelPopover('main');
  });
  $('popover-model-entry')?.addEventListener('click',()=>{
    if(modelControlState.models.length)showModelPopoverView('list');
  });
  $('model-list-back')?.addEventListener('click',()=>showModelPopoverView('main'));
  $('reasoning-quick-low')?.addEventListener('click',()=>setReasoningEffort('low'));
  $('model-popover-reset')?.addEventListener('click',event=>{
    const btn=event.currentTarget;
    spinOnce(btn);
    setReasoningEffort('high');
    if(modelControlState.models.length){
      const fallback=modelControlState.models.some(m=>m.id===modelControlState.defaultModel)
        ?modelControlState.defaultModel
        :modelControlState.models[0].id;
      setSelectedModel(fallback);
    }
    toast('已恢复默认模型与深度思考');
  });
  document.querySelectorAll('.effort-step-btn').forEach(btn=>{
    btn.addEventListener('click',()=>setReasoningEffort(btn.dataset.effort));
  });
  if(slider){
    let dragging=false,activePointerId=null,lastRatio=1;
    const ratioFromClientX=clientX=>{
      const rect=slider.getBoundingClientRect();
      const pad=15;
      const span=Math.max(1,rect.width-pad*2);
      return Math.max(0,Math.min(1,(clientX-(rect.left+pad))/span));
    };
    const updateDrag=clientX=>{
      lastRatio=ratioFromClientX(clientX);
      const stopIndex=Math.round(lastRatio*(REASONING_LEVELS.length-1));
      const level=REASONING_LEVELS[stopIndex]?.value||'high';
      syncReasoningUI(level,{ratio:lastRatio});
    };
    slider.addEventListener('pointerdown',event=>{
      if(event.button!==0)return;
      event.preventDefault();
      dragging=true;
      activePointerId=event.pointerId;
      slider.classList.add('is-dragging');
      slider.setPointerCapture?.(event.pointerId);
      slider.focus({preventScroll:true});
      updateDrag(event.clientX);
    });
    slider.addEventListener('pointermove',event=>{
      if(!dragging||event.pointerId!==activePointerId)return;
      updateDrag(event.clientX);
    });
    const finishDrag=event=>{
      if(!dragging||event.pointerId!==activePointerId)return;
      dragging=false;
      activePointerId=null;
      slider.classList.remove('is-dragging');
      slider.releasePointerCapture?.(event.pointerId);
      const stopIndex=Math.round(lastRatio*(REASONING_LEVELS.length-1));
      setReasoningEffort(REASONING_LEVELS[stopIndex]?.value||'high');
    };
    slider.addEventListener('pointerup',finishDrag);
    slider.addEventListener('pointercancel',finishDrag);
    slider.addEventListener('keydown',event=>{
      const currentIdx=Math.max(0,REASONING_LEVELS.findIndex(item=>item.value===getReasoningEffort()));
      let nextIdx=null;
      if(event.key==='ArrowLeft'||event.key==='ArrowDown')nextIdx=Math.max(0,currentIdx-1);
      else if(event.key==='ArrowRight'||event.key==='ArrowUp')nextIdx=Math.min(REASONING_LEVELS.length-1,currentIdx+1);
      else if(event.key==='Home')nextIdx=0;
      else if(event.key==='End')nextIdx=REASONING_LEVELS.length-1;
      if(nextIdx!==null){
        event.preventDefault();
        setReasoningEffort(REASONING_LEVELS[nextIdx].value);
      }
    });
  }
  document.addEventListener('pointerdown',event=>{
    if(modelControlState.popoverOpen&&!control.contains(event.target))closeModelPopover();
  });
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&modelControlState.popoverOpen){
      event.preventDefault();
      closeModelPopover({focusTrigger:true});
    }
  });
}
initModelReasoningPopover();
async function loadAvailableModels(){
  try{
    const data=await api('/api/models');
    const models=Array.isArray(data?.models)?data.models:[];
    modelControlState.models=models;
    modelControlState.defaultModel=data?.default_model||null;
    if(!models.length){
      modelControlState.selectedModel=null;
      syncModelTriggerUI();
      return;
    }
    const saved=localStorage.getItem('becoming-selected-model');
    const chosen=models.some(m=>m.id===saved)?saved:(models.some(m=>m.id===data.default_model)?data.default_model:models[0].id);
    setSelectedModel(chosen,{persist:false});
  }catch{
    modelControlState.models=[];
    modelControlState.selectedModel=null;
    syncModelTriggerUI();
  }
}

/* Scheduled tasks split-pane modal & execution history */
const WEEKDAY_LABELS=['周日','周一','周二','周三','周四','周五','周六'];
const RUN_STATUS_LABELS={running:'执行中',success:'成功',failed:'失败'};
const WATCH_KEYWORD_RE=/监听|新闻|动态|报名|开售/;
let activeScheduleTaskId=null,scheduleNotifyManual=false,scheduleFormBaseline='';
const scheduleModalState={tasks:[],view:'empty',editingId:null,listGen:0,detailGen:0};

function captureScheduleFormState(){
  return JSON.stringify([
    $('schedule-name')?.value||'',
    $('schedule-kind')?.value||'',
    $('schedule-weekday')?.value||'',
    $('schedule-time')?.value||'',
    $('schedule-interval')?.value||'',
    $('schedule-runat')?.value||'',
    $('schedule-notify-mode')?.value||'',
    Boolean($('schedule-push-enabled')?.checked),
    $('schedule-prompt')?.value||''
  ]);
}
function isScheduleDialogDirty(){
  const dialog=$('schedule-dialog'),form=$('schedule-create-form');
  if(!dialog?.open||!form||form.hidden)return false;
  return captureScheduleFormState()!==scheduleFormBaseline;
}
function syncScheduleActiveBadge(tasks=scheduleModalState.tasks){
  const badge=$('schedule-active-badge');
  if(!badge)return;
  const activeCount=(Array.isArray(tasks)?tasks:[]).filter(t=>t&&t.enabled).length;
  badge.hidden=activeCount===0;
  rollNumber(badge,activeCount>99?'99+':String(activeCount));
}
async function refreshScheduleBadge(){
  try{
    const {tasks=[]}=await api('/api/scheduled-tasks');
    scheduleModalState.tasks=tasks;
    syncScheduleActiveBadge(tasks);
  }catch{}
}
function formatDateTime(iso){
  if(!iso)return '—';
  const d=new Date(iso);
  if(Number.isNaN(d.getTime()))return '—';
  return new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(d);
}
function formatDurationMs(ms){
  if(typeof ms!=='number'||!Number.isFinite(ms))return '';
  if(ms<1000)return ms+'ms';
  const sec=ms/1000;
  return sec<60?sec.toFixed(1)+'s':Math.floor(sec/60)+'分'+Math.round(sec%60)+'秒';
}
function formatScheduleRule(task){
  if(task.schedule_kind==='daily')return '每天 '+(task.time_of_day||'09:00');
  if(task.schedule_kind==='weekly')return '每'+(WEEKDAY_LABELS[task.weekday]||'周一')+' '+(task.time_of_day||'09:00');
  if(task.schedule_kind==='interval'){
    const m=Number(task.interval_minutes||60);
    if(m%1440===0)return '每 '+(m/1440)+' 天';
    if(m%60===0)return '每 '+(m/60)+' 小时';
    return '每 '+m+' 分钟';
  }
  return '单次 · '+formatDateTime(task.next_run_at||task.last_run_at);
}
function localDatetimeInputValue(offsetMinutes=10){
  const d=new Date(Date.now()+offsetMinutes*60_000);
  const pad=n=>String(n).padStart(2,'0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function isoToLocalDatetimeInputValue(iso){
  if(!iso)return localDatetimeInputValue(10);
  const d=new Date(iso);
  if(Number.isNaN(d.getTime()))return localDatetimeInputValue(10);
  const pad=n=>String(n).padStart(2,'0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function syncScheduleFormFields(){
  const kind=$('schedule-kind')?.value||'daily';
  if($('schedule-weekday-wrap'))$('schedule-weekday-wrap').hidden=kind!=='weekly';
  if($('schedule-time-wrap'))$('schedule-time-wrap').hidden=!['daily','weekly'].includes(kind);
  if($('schedule-interval-wrap'))$('schedule-interval-wrap').hidden=kind!=='interval';
  if($('schedule-runat-wrap'))$('schedule-runat-wrap').hidden=kind!=='once';
  if(kind==='once'&&$('schedule-runat')&&!$('schedule-runat').value){
    $('schedule-runat').value=localDatetimeInputValue(10);
  }
}
function showScheduleView(view){
  scheduleModalState.view=view;
  if($('schedule-detail-view'))$('schedule-detail-view').hidden=view!=='detail';
  if($('schedule-create-form'))$('schedule-create-form').hidden=view!=='create';
  if($('schedule-empty-view'))$('schedule-empty-view').hidden=view!=='empty';
  const newBtn=$('schedule-new-toggle');
  if(newBtn)newBtn.classList.toggle('is-active',view==='create'&&!scheduleModalState.editingId);
}
function setScheduleEmptyState({toolbar='任务说明',title='还没有定时任务',desc='定时任务到期后会自动在日常聊聊中执行并保存记录，也可以直接在聊天里告诉智能体你想定时做什么。',showTags=true,actionLabel='+ 新建定时任务',onAction=null}={}){
  if($('schedule-empty-toolbar-label'))$('schedule-empty-toolbar-label').textContent=toolbar;
  if($('schedule-empty-title'))$('schedule-empty-title').textContent=title;
  if($('schedule-empty-desc'))$('schedule-empty-desc').textContent=desc;
  if($('schedule-empty-tags'))$('schedule-empty-tags').hidden=!showTags;
  const actionBtn=$('schedule-empty-new');
  if(actionBtn){
    actionBtn.hidden=!actionLabel;
    if(actionLabel)actionBtn.textContent=actionLabel;
    actionBtn._customHandler=onAction||null;
  }
  showScheduleView('empty');
}
function applySchedulePrefill(prefill={}){
  if(!prefill||typeof prefill!=='object')return;
  const title=prefill.title??prefill.name;
  if(typeof title==='string'&&$('schedule-name'))$('schedule-name').value=title.slice(0,120);
  if(typeof prefill.prompt==='string'&&$('schedule-prompt'))$('schedule-prompt').value=prefill.prompt.slice(0,2000);
  if(['daily','weekly','interval','once'].includes(prefill.schedule_kind)&&$('schedule-kind')){
    $('schedule-kind').value=prefill.schedule_kind;
  }
  syncScheduleFormFields();
  const val=prefill.schedule_value;
  const kind=$('schedule-kind')?.value||'daily';
  if(val!==undefined&&val!==null&&val!==''){
    if(kind==='daily'&&typeof val==='string'&&/^\d{2}:\d{2}$/.test(val.trim())&&$('schedule-time')){
      $('schedule-time').value=val.trim();
    }else if(kind==='weekly'){
      if(typeof val==='object'){
        if(val.weekday!==undefined&&$('schedule-weekday'))$('schedule-weekday').value=String(val.weekday);
        if(val.time_of_day&&$('schedule-time'))$('schedule-time').value=String(val.time_of_day);
      }else if(typeof val==='string'){
        const parts=val.trim().split(/\s+/);
        if(parts[0]&&/^[0-6]$/.test(parts[0])&&$('schedule-weekday'))$('schedule-weekday').value=parts[0];
        if(parts[1]&&/^\d{2}:\d{2}$/.test(parts[1])&&$('schedule-time'))$('schedule-time').value=parts[1];
      }
    }else if(kind==='interval'&&$('schedule-interval')){
      const mins=Number(val);
      if(Number.isFinite(mins)&&mins>=1)$('schedule-interval').value=String(Math.min(10080,Math.round(mins)));
    }else if(kind==='once'&&$('schedule-runat')){
      $('schedule-runat').value=isoToLocalDatetimeInputValue(String(val));
    }
  }
  if(prefill.time_of_day&&$('schedule-time'))$('schedule-time').value=prefill.time_of_day;
  if(prefill.weekday!==undefined&&prefill.weekday!==null&&$('schedule-weekday'))$('schedule-weekday').value=String(prefill.weekday);
  if(prefill.interval_minutes&&$('schedule-interval'))$('schedule-interval').value=String(prefill.interval_minutes);
  if(prefill.run_at&&$('schedule-runat'))$('schedule-runat').value=isoToLocalDatetimeInputValue(prefill.run_at);
  if(['always','on_change'].includes(prefill.notify_mode)&&$('schedule-notify-mode')){
    $('schedule-notify-mode').value=prefill.notify_mode;
    scheduleNotifyManual=true;
  }else if(WATCH_KEYWORD_RE.test(`${$('schedule-name')?.value||''} ${$('schedule-prompt')?.value||''}`)&&$('schedule-notify-mode')){
    $('schedule-notify-mode').value='on_change';
  }
  if(typeof prefill.push_enabled==='boolean'&&$('schedule-push-enabled')){
    $('schedule-push-enabled').checked=prefill.push_enabled;
  }
}
function openScheduleCreateView(prefill=null){
  const form=$('schedule-create-form');
  if(!form)return;
  scheduleModalState.editingId=null;
  scheduleNotifyManual=false;
  form.reset();
  if($('schedule-form-heading'))$('schedule-form-heading').textContent='新建定时任务';
  if($('schedule-create-submit'))$('schedule-create-submit').textContent='创建任务';
  syncScheduleFormFields();
  if(prefill)applySchedulePrefill(prefill);
  scheduleFormBaseline=captureScheduleFormState();
  showScheduleView('create');
  syncSidebarSelection($('schedule-list'),'taskId',null);
  $('schedule-name')?.focus({preventScroll:true});
}
function openScheduleEditView(task){
  const form=$('schedule-create-form');
  if(!form||!task)return;
  scheduleModalState.editingId=task.id;
  scheduleNotifyManual=true;
  form.reset();
  if($('schedule-form-heading'))$('schedule-form-heading').textContent='编辑定时任务';
  if($('schedule-create-submit'))$('schedule-create-submit').textContent='保存修改';
  if($('schedule-name'))$('schedule-name').value=task.name||'';
  if($('schedule-kind'))$('schedule-kind').value=task.schedule_kind||'daily';
  syncScheduleFormFields();
  if((task.schedule_kind==='daily'||task.schedule_kind==='weekly')&&task.time_of_day&&$('schedule-time')){
    $('schedule-time').value=task.time_of_day;
  }
  if(task.schedule_kind==='weekly'&&task.weekday!==null&&task.weekday!==undefined&&$('schedule-weekday')){
    $('schedule-weekday').value=String(task.weekday);
  }
  if(task.schedule_kind==='interval'&&task.interval_minutes&&$('schedule-interval')){
    $('schedule-interval').value=String(task.interval_minutes);
  }
  if(task.schedule_kind==='once'&&$('schedule-runat')){
    $('schedule-runat').value=isoToLocalDatetimeInputValue(task.next_run_at||task.last_run_at);
  }
  if($('schedule-notify-mode'))$('schedule-notify-mode').value=task.notify_mode||'always';
  if($('schedule-push-enabled'))$('schedule-push-enabled').checked=task.push_enabled!==false;
  if($('schedule-prompt'))$('schedule-prompt').value=task.prompt||'';
  scheduleFormBaseline=captureScheduleFormState();
  showScheduleView('create');
  syncSidebarSelection($('schedule-list'),'taskId',task.id);
  $('schedule-name')?.focus({preventScroll:true});
}
function renderScheduleSidebar(){
  const list=$('schedule-list'),countNode=$('schedule-count');
  const tasks=scheduleModalState.tasks;
  syncScheduleActiveBadge(tasks);
  if(countNode){
    countNode.hidden=tasks.length===0;
    rollNumber(countNode,String(tasks.length));
  }
  if(!list)return;
  list.replaceChildren();
  if(!tasks.length){
    const empty=document.createElement('div');
    empty.className='archive-sidebar-empty';
    empty.textContent='暂无定时任务';
    list.append(empty);
    return;
  }
  for(const task of tasks){
    const row=document.createElement('button');
    row.type='button';
    row.role='option';
    const selected=(scheduleModalState.view==='detail'||scheduleModalState.editingId===task.id)&&task.id===activeScheduleTaskId;
    row.className='archive-sidebar-item'+(selected?' is-selected':'');
    row.setAttribute('aria-selected',String(selected));
    row.dataset.taskId=task.id;

    const head=document.createElement('div');
    head.className='archive-sidebar-item-head';
    const dot=document.createElement('span');
    dot.className='schedule-status-dot '+(!task.enabled?'is-paused':task.last_status==='failed'?'is-failed':'is-enabled');
    const title=document.createElement('span');
    title.className='archive-sidebar-item-title';
    title.textContent=task.name;
    head.append(dot,title);
    if(!task.enabled){
      const tag=document.createElement('span');
      tag.className='schedule-mini-tag';
      tag.textContent='已暂停';
      head.append(tag);
    }else if(task.notify_mode==='on_change'){
      const tag=document.createElement('span');
      tag.className='schedule-mini-tag is-watch';
      tag.textContent='监听';
      head.append(tag);
    }

    const meta=document.createElement('span');
    meta.className='archive-sidebar-item-time';
    meta.textContent=`${formatScheduleRule(task)} · 已执行 ${task.run_count||0} 次`;

    row.append(head,meta);
    row.addEventListener('click',()=>void openScheduledTaskDetail(task.id));
    list.append(row);
  }
}
async function loadScheduledTasks({preferredId=null,keepCreate=false}={}){
  const gen=++scheduleModalState.listGen;
  const list=$('schedule-list');
  if(!list)return;
  if(!scheduleModalState.tasks.length){
    list.replaceChildren();
    const loading=document.createElement('div');
    loading.className='archive-sidebar-empty';
    loading.textContent='正在读取定时任务…';
    list.append(loading);
    if(!keepCreate){
      setScheduleEmptyState({toolbar:'定时任务',title:'正在读取定时任务…',desc:'请稍候，正在加载已配置的定时任务。',showTags:false,actionLabel:''});
    }
  }
  try{
    const {tasks=[]}=await api('/api/scheduled-tasks');
    if(gen!==scheduleModalState.listGen)return;
    scheduleModalState.tasks=tasks;
    syncScheduleActiveBadge(tasks);
    if(!tasks.length){
      activeScheduleTaskId=null;
      renderScheduleSidebar();
      if(!keepCreate)setScheduleEmptyState();
      return;
    }
    if(keepCreate&&scheduleModalState.view==='create'){
      renderScheduleSidebar();
      return;
    }
    const targetId=preferredId&&tasks.some(t=>t.id===preferredId)
      ?preferredId
      :(activeScheduleTaskId&&tasks.some(t=>t.id===activeScheduleTaskId)?activeScheduleTaskId:tasks[0].id);
    activeScheduleTaskId=targetId;
    renderScheduleSidebar();
    await openScheduledTaskDetail(targetId);
  }catch(error){
    if(gen!==scheduleModalState.listGen)return;
    scheduleModalState.tasks=[];
    activeScheduleTaskId=null;
    renderScheduleSidebar();
    setScheduleEmptyState({
      toolbar:'读取失败',
      title:'暂时无法读取定时任务',
      desc:error.message||'请检查本地服务连接后重试。',
      showTags:false,
      actionLabel:'重新加载',
      onAction:()=>void loadScheduledTasks()
    });
  }
}
function renderScheduleDetailMeta(task){
  const meta=$('schedule-detail-meta');
  if(!meta)return;
  meta.replaceChildren();
  const nextText=task.enabled&&task.next_run_at?formatDateTime(task.next_run_at):'未排期';
  const modeLabel=task.notify_mode==='on_change'?'仅变化时推送（去重监听）':'每次到点发送';
  const pushLabel=task.push_enabled===false?'仅站内通知':'站内 + 离线外部推送';
  const chips=[
    formatScheduleRule(task),
    `下次执行：${nextText}`,
    `累计执行 ${task.run_count||0} 次`,
    modeLabel,
    pushLabel
  ];
  for(const text of chips){
    const chip=document.createElement('span');
    chip.className='schedule-meta-chip';
    chip.textContent=text;
    meta.append(chip);
  }
}
async function openScheduledTaskDetail(taskId){
  activeScheduleTaskId=taskId;
  scheduleModalState.editingId=null;
  showScheduleView('detail');
  if(!syncSidebarSelection($('schedule-list'),'taskId',taskId))renderScheduleSidebar();
  const gen=++scheduleModalState.detailGen;
  const cached=scheduleModalState.tasks.find(t=>t.id===taskId);
  if(cached){
    if($('schedule-detail-title'))$('schedule-detail-title').textContent=cached.name;
    if($('schedule-detail-prompt'))$('schedule-detail-prompt').textContent=cached.prompt;
    renderScheduleDetailMeta(cached);
  }
  const runsList=$('schedule-runs-list');
  if(runsList){
    runsList.replaceChildren();
    const loading=document.createElement('div');
    loading.className='schedule-empty';
    loading.textContent='正在读取执行记录…';
    runsList.append(loading);
  }
  try{
    const {task,runs=[]}=await api('/api/scheduled-tasks/'+encodeURIComponent(taskId)+'/runs');
    if(gen!==scheduleModalState.detailGen||activeScheduleTaskId!==taskId)return;
    const idx=scheduleModalState.tasks.findIndex(t=>t.id===task.id);
    if(idx>=0)scheduleModalState.tasks[idx]=task;
    syncScheduleActiveBadge();
    if($('schedule-detail-title'))$('schedule-detail-title').textContent=task.name;
    const stateBadge=$('schedule-detail-state');
    if(stateBadge){
      stateBadge.textContent=task.enabled?'已启用':'已暂停';
      stateBadge.className='schedule-pill '+(task.enabled?'is-enabled':'is-paused');
    }
    const watchBadge=$('schedule-detail-watch');
    if(watchBadge)watchBadge.hidden=task.notify_mode!=='on_change';
    const toggleBtn=$('schedule-toggle-enabled');
    if(toggleBtn){
      toggleBtn.textContent=task.enabled?'暂停任务':'启用任务';
      toggleBtn.dataset.enabled=String(!!task.enabled);
    }
    renderScheduleDetailMeta(task);
    if($('schedule-detail-prompt'))$('schedule-detail-prompt').textContent=task.prompt;
    if(!runsList)return;
    runsList.replaceChildren();
    if(!runs.length){
      const empty=document.createElement('div');
      empty.className='schedule-empty';
      empty.textContent='该任务还没有执行记录，可点击右上角「立即执行」试跑一次。';
      runsList.append(empty);
      return;
    }
    for(const run of runs){
      const item=document.createElement('article');
      item.className='schedule-run-card is-'+run.status;
      const top=document.createElement('div');top.className='schedule-run-head';
      const statusBadge=document.createElement('span');
      statusBadge.className='schedule-pill is-'+run.status;
      statusBadge.textContent=RUN_STATUS_LABELS[run.status]||run.status;
      const triggerText=document.createElement('span');
      triggerText.className='schedule-run-trigger';
      triggerText.textContent=run.trigger==='manual'?'手动触发':'定时触发';
      const timeText=document.createElement('small');
      const dur=formatDurationMs(run.duration_ms);
      timeText.textContent=formatDateTime(run.started_at)+(dur?' · '+dur:'');
      top.append(statusBadge,triggerText,timeText);
      item.append(top);
      if(run.push_summary){
        const pushNote=document.createElement('div');
        pushNote.className='schedule-run-push is-'+(run.push_status||'delivered');
        pushNote.textContent=run.push_summary;
        item.append(pushNote);
      }
      if(run.error){
        const errNode=document.createElement('p');
        errNode.className='schedule-run-error';
        errNode.textContent='错误：'+run.error;
        item.append(errNode);
      }else if(run.output_preview){
        const preview=document.createElement('p');
        preview.className='schedule-run-output';
        preview.textContent=run.output_preview;
        item.append(preview);
      }
      if(run.turn_id&&!explorationId&&!workspaceScene){
        const jump=makeButton('定位到对话 →','schedule-run-jump',async()=>{
          await closeDialog($('schedule-dialog'),{checkDirty:()=>false});
          try{await loadHistory({scroll:false,around:run.turn_id});}catch(error){toast(error.message);}
        });
        item.append(jump);
      }
      runsList.append(item);
    }
  }catch(error){
    if(gen!==scheduleModalState.detailGen)return;
    if(runsList){
      runsList.replaceChildren();
      const err=document.createElement('div');
      err.className='schedule-empty';
      err.textContent=error.message||'读取执行记录失败';
      runsList.append(err);
    }
  }
}
function openScheduleModal(detail=null){
  syncScheduleFormFields();
  openDialog($('schedule-dialog'),{checkDirty:isScheduleDialogDirty});
  if(detail&&detail.mode==='create'){
    openScheduleCreateView(detail);
    void loadScheduledTasks({keepCreate:true});
    return;
  }
  void loadScheduledTasks({preferredId:detail?.taskId||detail?.id||null});
}
$('schedule-open')?.addEventListener('click',()=>openScheduleModal());
window.addEventListener('becoming:open-schedule',event=>openScheduleModal(event.detail||null));
bindWorkspaceModalChrome('schedule-dialog','schedule-modal-expand','schedule-close',isScheduleDialogDirty);
$('schedule-new-toggle')?.addEventListener('click',()=>openScheduleCreateView());
$('schedule-edit-btn')?.addEventListener('click',()=>{
  const task=scheduleModalState.tasks.find(t=>t.id===activeScheduleTaskId);
  if(task)openScheduleEditView(task);
});
$('schedule-empty-new')?.addEventListener('click',()=>{
  const btn=$('schedule-empty-new');
  if(typeof btn?._customHandler==='function'){btn._customHandler();return;}
  openScheduleCreateView();
});
$('schedule-create-cancel')?.addEventListener('click',()=>{
  const form=$('schedule-create-form');
  scheduleModalState.editingId=null;
  if(form){form.reset();syncScheduleFormFields();scheduleFormBaseline=captureScheduleFormState();}
  if(scheduleModalState.tasks.length){
    const fallbackId=activeScheduleTaskId&&scheduleModalState.tasks.some(t=>t.id===activeScheduleTaskId)
      ?activeScheduleTaskId
      :scheduleModalState.tasks[0].id;
    void openScheduledTaskDetail(fallbackId);
  }else{
    setScheduleEmptyState();
    renderScheduleSidebar();
  }
});
$('schedule-kind')?.addEventListener('change',syncScheduleFormFields);
$('schedule-notify-mode')?.addEventListener('change',()=>{scheduleNotifyManual=true;});
const maybeAutoSelectWatchMode=()=>{
  if(scheduleModalState.editingId||scheduleNotifyManual)return;
  const combined=`${$('schedule-name')?.value||''} ${$('schedule-prompt')?.value||''}`;
  if(WATCH_KEYWORD_RE.test(combined)&&$('schedule-notify-mode')&&$('schedule-notify-mode').value!=='on_change'){
    $('schedule-notify-mode').value='on_change';
  }
};
$('schedule-name')?.addEventListener('input',maybeAutoSelectWatchMode);
$('schedule-prompt')?.addEventListener('input',maybeAutoSelectWatchMode);
$('schedule-create-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  const submit=$('schedule-create-submit');
  if(submit.disabled)return;
  const kind=$('schedule-kind').value;
  const payload={
    name:$('schedule-name').value.trim(),
    prompt:$('schedule-prompt').value.trim(),
    schedule_kind:kind,
    notify_mode:$('schedule-notify-mode')?.value||'always',
    push_enabled:$('schedule-push-enabled')?$('schedule-push-enabled').checked:true,
    tz_offset_minutes:new Date().getTimezoneOffset()
  };
  if(kind==='daily'||kind==='weekly')payload.time_of_day=$('schedule-time').value;
  if(kind==='weekly')payload.weekday=Number($('schedule-weekday').value);
  if(kind==='interval')payload.interval_minutes=Number($('schedule-interval').value);
  if(kind==='once'){
    const raw=$('schedule-runat').value;
    if(!raw){shakeX($('schedule-runat'));toast('请选择执行时间',{tone:'warn'});return;}
    payload.run_at=new Date(raw).toISOString();
  }
  const editingId=scheduleModalState.editingId;
  if(!editingId){
    const selectedModel=$('model-select')?.value||null;
    if(selectedModel)payload.model=selectedModel;
  }
  submit.disabled=true;
  try{
    let savedId=editingId;
    if(editingId){
      const updated=await api('/api/scheduled-tasks/'+encodeURIComponent(editingId),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      savedId=updated?.task?.id||editingId;
      scheduleModalState.editingId=null;
      form.reset();
      syncScheduleFormFields();
      scheduleFormBaseline=captureScheduleFormState();
      toast('定时任务已更新',{tone:'success'});
    }else{
      const created=await api('/api/scheduled-tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      savedId=created?.task?.id||null;
      form.reset();
      syncScheduleFormFields();
      scheduleFormBaseline=captureScheduleFormState();
      toast('定时任务已创建',{tone:'success'});
    }
    window.dispatchEvent(new Event('becoming:schedule-updated'));
    await loadScheduledTasks({preferredId:savedId});
  }catch(error){
    toast(error.message,{tone:'error'});
  }finally{submit.disabled=false;}
});
$('schedule-run-now')?.addEventListener('click',async()=>{
  if(!activeScheduleTaskId)return;
  const btn=$('schedule-run-now');
  if(btn.disabled)return;
  const original=btn.textContent;
  btn.disabled=true;btn.textContent='执行中…';
  try{
    const result=await api('/api/scheduled-tasks/'+encodeURIComponent(activeScheduleTaskId)+'/run',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    toast(result?.run?.status==='success'?'任务执行完成':'任务执行失败，请查看记录',{tone:result?.run?.status==='success'?'success':'error'});
    window.dispatchEvent(new Event('becoming:schedule-updated'));
    await openScheduledTaskDetail(activeScheduleTaskId);
    if(!explorationId&&!workspaceScene&&!state.busy)void loadHistory({scroll:true});
  }catch(error){
    toast(error.message,{tone:'error'});
  }finally{btn.disabled=false;btn.textContent=original;}
});
$('schedule-toggle-enabled')?.addEventListener('click',async()=>{
  if(!activeScheduleTaskId)return;
  const btn=$('schedule-toggle-enabled');
  if(btn.disabled)return;
  const nextEnabled=btn.dataset.enabled!=='true';
  btn.disabled=true;
  try{
    await api('/api/scheduled-tasks/'+encodeURIComponent(activeScheduleTaskId),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:nextEnabled})});
    toast(nextEnabled?'任务已启用':'任务已暂停',{tone:'success'});
    window.dispatchEvent(new Event('becoming:schedule-updated'));
    await openScheduledTaskDetail(activeScheduleTaskId);
    renderScheduleSidebar();
  }catch(error){
    toast(error.message,{tone:'error'});
  }finally{btn.disabled=false;}
});
$('schedule-delete')?.addEventListener('click',async()=>{
  if(!activeScheduleTaskId)return;
  const task=scheduleModalState.tasks.find(t=>t.id===activeScheduleTaskId);
  const ok=await confirmDialog({
    title:'删除定时任务',
    description:`确定删除定时任务「${task?.name||'该任务'}」及其所有执行记录吗？此操作不可撤销。`,
    confirmLabel:'确认删除',
    cancelLabel:'取消',
    danger:true
  });
  if(!ok)return;
  const btn=$('schedule-delete');
  btn.disabled=true;
  try{
    await api('/api/scheduled-tasks/'+encodeURIComponent(activeScheduleTaskId),{method:'DELETE'});
    toast('定时任务已删除');
    activeScheduleTaskId=null;
    window.dispatchEvent(new Event('becoming:schedule-updated'));
    await loadScheduledTasks();
  }catch(error){
    toast(error.message,{tone:'error'});
  }finally{btn.disabled=false;}
});
/* Chat outcome vertical category dock, frosted-glass modal & below-reply suggestion cards */
const ARCHIVE_CATEGORY_META={
  all:{label:'全部',heading:'全部聊天成果',subtitle:'对话中沉淀的想法、方案、洞察、结论与笔记，随时翻看或继续讨论。'},
  idea:{label:'想法',heading:'想法卡片',subtitle:'聊出来的灵感、方向与创意构想。'},
  plan:{label:'方案',heading:'方案卡片',subtitle:'梳理出的行动框架、步骤与可执行计划。'},
  insight:{label:'洞察',heading:'洞察卡片',subtitle:'对话中浮现的深层理解、规律与视角。'},
  decision:{label:'结论',heading:'结论卡片',subtitle:'经过讨论敲定的取舍、原则与决定。'},
  note:{label:'笔记',heading:'笔记卡片',subtitle:'值得随手查阅的参考摘要与知识记录。'}
};
const ARCHIVE_ICONS={
  create:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5.5A2.5 2.5 0 0 1 7.5 3h9A2.5 2.5 0 0 1 19 5.5v13a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 18.5v-13Z"/><path d="M12 8.5v7M8.5 12h7"/></svg>',
  update:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 0 1-15.4 6.4L3 16"/><path d="M3 12a9 9 0 0 1 15.4-6.4L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/></svg>',
  done:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.4 2.4 2.4 4.8-5"/></svg>',
  pin:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17v5M8 4h8l-1 5 3 3v2H6v-2l3-3-1-5Z"/></svg>',
  all:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></svg>',
  idea:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.8 10.6c.7.6 1.2 1.4 1.3 2.4h5c.1-1 .6-1.8 1.3-2.4A6 6 0 0 0 12 3Z"/></svg>',
  plan:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1.2" fill="currentColor" stroke="none"/></svg>',
  insight:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2 2-5Z"/><path d="M18.5 16l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z"/></svg>',
  decision:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="m8.8 12.2 2.2 2.2 4.5-4.6"/></svg>',
  note:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4.5A2 2 0 0 1 8 2.5h8.5A2 2 0 0 1 18.5 4.5v15a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-15Z"/><path d="M9.5 8h5.5M9.5 12h5.5M9.5 16h3.5"/></svg>'
};
const archiveState={
  items:[],
  receipts:{},
  filter:'all',
  selectedId:null,
  preview:null,
  editing:null,
  flashId:null,
  pendingSuggestions:new Set()
};
let archiveGeneration=0,archiveFlashTimer=0,archiveDockPulseTimer=0,archiveEditorBaseline='';

function captureArchiveEditorState(){
  return JSON.stringify([
    $('archive-editor-title')?.value||'',
    $('archive-editor-category')?.value||'',
    $('archive-editor-summary')?.value||'',
    $('archive-editor-content')?.value||'',
    $('archive-editor-target')?.value||''
  ]);
}
function isArchiveDialogDirty(){
  const dialog=$('archive-modal'),form=$('archive-editor-form');
  if(!dialog?.open||!form||form.hidden)return false;
  return captureArchiveEditorState()!==archiveEditorBaseline;
}
function archiveCategoryLabel(category){
  return ARCHIVE_CATEGORY_META[category]?.label||'想法';
}
function ensureArchiveModalOpen(){
  const dialog=$('archive-modal');
  if(dialog&&!dialog.open)openDialog(dialog,{checkDirty:isArchiveDialogDirty});
  syncArchiveDockActive();
}
async function closeArchiveModal({force=false}={}){
  const dialog=$('archive-modal');
  if(dialog?.open){
    const closed=await closeDialog(dialog,{checkDirty:force?(()=>false):isArchiveDialogDirty});
    if(!closed)return false;
  }
  syncArchiveDockActive();
  return true;
}
function syncArchiveDockActive(){
  const open=!!$('archive-modal')?.open;
  document.querySelectorAll('#chat-archive-dock [data-archive-category]').forEach(btn=>{
    const active=open&&btn.dataset.archiveCategory===archiveState.filter;
    btn.classList.toggle('is-active',active);
    btn.setAttribute('aria-pressed',String(active));
  });
}
function pulseArchiveDock(category){
  const targetCat=Object.hasOwn(ARCHIVE_CATEGORY_META,category)?category:'all';
  const buttons=[
    document.querySelector(`#chat-archive-dock [data-archive-category="${targetCat}"]`),
    document.querySelector('#chat-archive-dock [data-archive-category="all"]')
  ].filter(Boolean);
  buttons.forEach(btn=>btn.classList.remove('is-pulse'));
  requestAnimationFrame(()=>{
    buttons.forEach(btn=>btn.classList.add('is-pulse'));
  });
  clearTimeout(archiveDockPulseTimer);
  archiveDockPulseTimer=setTimeout(()=>buttons.forEach(btn=>btn.classList.remove('is-pulse')),1500);
}
function resetArchivePaneView(){
  archiveState.selectedId=null;
  archiveState.preview=null;
  archiveState.editing=null;
  archiveState.filter='all';
  $('archive-modal')?.classList.remove('is-expanded');
  syncExpandButtonUI($('archive-modal-expand'),false);
  showArchiveView('editor');
  void closeArchiveModal({force:true});
}
function showArchiveView(view){
  if($('archive-detail-view'))$('archive-detail-view').hidden=view!=='detail';
  if($('archive-preview-view'))$('archive-preview-view').hidden=view!=='preview';
  if($('archive-editor-form'))$('archive-editor-form').hidden=view!=='editor';
  const newBtn=$('archive-new-btn');
  if(newBtn)newBtn.classList.toggle('is-active',view==='editor'&&archiveState.editing?.mode==='create');
}
function formatArchiveListTime(iso){
  if(!iso)return '';
  const d=new Date(iso);
  if(Number.isNaN(d.getTime()))return '';
  const hh=String(d.getHours()).padStart(2,'0'),mm=String(d.getMinutes()).padStart(2,'0');
  return `${d.getFullYear()}/${d.getMonth()+1}/${d.getDate()} ${hh}:${mm}`;
}
function deriveArchiveSummary(rawSummary,content,title){
  const explicit=String(rawSummary||'').trim();
  if(explicit)return explicit.slice(0,240);
  const firstLine=String(content||'').split(/\r?\n/).map(line=>line.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s+)/,'').replace(/[`*_~]/g,'').trim()).find(Boolean)||String(title||'').trim();
  return firstLine.slice(0,160);
}
function getVisibleArchives(){
  const filterKey=Object.hasOwn(ARCHIVE_CATEGORY_META,archiveState.filter)?archiveState.filter:'all';
  return filterKey==='all'
    ?archiveState.items
    :archiveState.items.filter(item=>item.category===filterKey);
}
function archiveReceiptFor(suggestionId){
  if(!suggestionId)return null;
  const receipt=archiveState.receipts[suggestionId];
  if(!receipt)return null;
  const target=archiveState.items.find(item=>item.id===receipt.archive_id);
  return target?{...receipt,archive:target}:null;
}
function flashArchiveCard(id){
  archiveState.flashId=id;
  clearTimeout(archiveFlashTimer);
  archiveFlashTimer=setTimeout(()=>{
    if(archiveState.flashId===id){
      archiveState.flashId=null;
      $('archive-list')?.querySelectorAll('.archive-sidebar-item.is-flash').forEach(node=>node.classList.remove('is-flash'));
    }
  },2200);
}
function renderArchiveDockCounts(){
  const counts={all:archiveState.items.length,idea:0,plan:0,insight:0,decision:0,note:0};
  for(const item of archiveState.items){
    if(Object.hasOwn(counts,item.category))counts[item.category]++;
  }
  for(const [cat,count] of Object.entries(counts)){
    const badge=document.querySelector(`#chat-archive-dock [data-archive-badge="${cat}"]`);
    if(badge){
      badge.hidden=count===0;
      rollNumber(badge,count>99?'99+':String(count));
    }
  }
}
function renderArchiveList(){
  renderArchiveDockCounts();
  const list=$('archive-list'),countNode=$('archive-count');
  const filterKey=Object.hasOwn(ARCHIVE_CATEGORY_META,archiveState.filter)?archiveState.filter:'all';
  const metaInfo=ARCHIVE_CATEGORY_META[filterKey];
  const visible=getVisibleArchives();

  if(countNode){
    countNode.hidden=visible.length===0;
    rollNumber(countNode,String(visible.length));
  }
  if($('archive-modal-title'))$('archive-modal-title').textContent=metaInfo.label;
  const newBtn=$('archive-new-btn');
  if(newBtn){
    newBtn.textContent=filterKey==='all'?'+ 新记录':`+ 新${metaInfo.label}`;
    newBtn.classList.toggle('is-active',!$('archive-editor-form')?.hidden&&archiveState.editing?.mode==='create');
  }
  syncArchiveDockActive();
  if(!list)return;
  list.replaceChildren();
  if(!visible.length){
    const empty=document.createElement('div');
    empty.className='archive-sidebar-empty';
    empty.textContent=filterKey==='all'?'暂无归档记录':`暂无${metaInfo.label}记录`;
    list.append(empty);
    return;
  }
  const activeId=archiveState.selectedId||(archiveState.preview?.block?.mode==='update'?archiveState.preview.block.target_id:null);
  for(const item of visible){
    const row=document.createElement('button');
    row.type='button';
    row.role='option';
    const selected=item.id===activeId;
    row.className='archive-sidebar-item'+(selected?' is-selected':'')+(item.id===archiveState.flashId?' is-flash':'');
    row.setAttribute('aria-selected',String(selected));
    row.dataset.archiveId=item.id;
    if(item.id===archiveState.flashId){
      row.addEventListener('animationend',()=>{row.classList.remove('is-flash');if(archiveState.flashId===item.id)archiveState.flashId=null;},{once:true});
    }

    const titleRow=document.createElement('div');
    titleRow.className='archive-sidebar-item-head';
    if(filterKey==='all'){
      const dot=document.createElement('span');
      dot.className='archive-cat-dot';
      dot.dataset.category=item.category;
      dot.title=archiveCategoryLabel(item.category);
      titleRow.append(dot);
    }
    const title=document.createElement('span');
    title.className='archive-sidebar-item-title';
    title.textContent=item.title;
    titleRow.append(title);
    if(item.pinned){
      const pin=document.createElement('span');
      pin.className='archive-pin-mark';
      pin.title='已置顶';
      pin.innerHTML=ARCHIVE_ICONS.pin;
      titleRow.append(pin);
    }

    const time=document.createElement('span');
    time.className='archive-sidebar-item-time';
    time.textContent=formatArchiveListTime(item.updated_at)+(item.version>1?` · v${item.version}`:'');

    row.append(titleRow,time);
    row.addEventListener('click',()=>{
      archiveState.preview=null;
      archiveState.editing=null;
      renderArchiveDetail(item);
      syncSidebarSelection(list,'archiveId',item.id);
    });
    list.append(row);
  }
}
function openArchiveCategoryModal(category='all'){
  const filterKey=Object.hasOwn(ARCHIVE_CATEGORY_META,category)?category:'all';
  archiveState.filter=filterKey;
  archiveState.preview=null;
  archiveState.editing=null;
  const visible=getVisibleArchives();
  if(visible.length){
    renderArchiveDetail(visible[0]);
    renderArchiveList();
    ensureArchiveModalOpen();
  }else{
    archiveState.selectedId=null;
    openArchiveEditor({mode:'create',defaultCategory:filterKey==='all'?'idea':filterKey,focus:false});
    renderArchiveList();
  }
}
function renderArchiveDetail(item){
  if(!item){
    archiveState.selectedId=null;
    const defaultCat=archiveState.filter==='all'?'idea':archiveState.filter;
    openArchiveEditor({mode:'create',defaultCategory:defaultCat,focus:false});
    return;
  }
  archiveState.selectedId=item.id;
  archiveState.editing=null;
  archiveState.preview=null;
  const cat=$('archive-detail-category');
  if(cat){cat.textContent=archiveCategoryLabel(item.category);cat.dataset.category=item.category;}
  const meta=$('archive-detail-meta');
  if(meta)meta.textContent=`v${item.version||1} · 更新于 ${formatArchiveListTime(item.updated_at)}`;
  if($('archive-detail-title'))$('archive-detail-title').textContent=item.title;
  const sumNode=$('archive-detail-summary');
  if(sumNode){
    sumNode.textContent=item.summary||'';
    sumNode.hidden=!item.summary||item.summary.trim()===item.title.trim();
  }
  const bodyNode=$('archive-detail-body');
  if(bodyNode)bodyNode.replaceChildren(renderMarkdown(item.content));
  const pinBtn=$('archive-detail-pin');
  if(pinBtn){
    pinBtn.classList.toggle('is-pinned',!!item.pinned);
    pinBtn.title=item.pinned?'取消置顶':'置顶';
    pinBtn.setAttribute('aria-label',item.pinned?'取消置顶':'置顶');
  }
  const jumpBtn=$('archive-detail-jump');
  if(jumpBtn)jumpBtn.hidden=!item.source_turn_id;
  showArchiveView('detail');
}
function openArchiveDetail(id){
  const item=archiveState.items.find(entry=>entry.id===id);
  if(!item)return;
  archiveState.preview=null;
  archiveState.editing=null;
  if(archiveState.filter!=='all'&&archiveState.filter!==item.category)archiveState.filter=item.category;
  renderArchiveDetail(item);
  renderArchiveList();
  ensureArchiveModalOpen();
}
function renderArchiveSuggestionPreview(){
  const preview=archiveState.preview;
  if(!preview?.block){openArchiveCategoryModal(archiveState.filter);return;}
  const {block,turnId}=preview;
  const receipt=archiveReceiptFor(block.suggestion_id);
  if(receipt){openArchiveDetail(receipt.archive.id);return;}
  const target=block.mode==='update'&&block.target_id
    ?archiveState.items.find(item=>item.id===block.target_id)||null
    :null;
  const isUpdate=!!target;
  const busy=archiveState.pendingSuggestions.has(block.suggestion_id);

  const cat=$('archive-preview-category');
  if(cat){cat.textContent=archiveCategoryLabel(block.category);cat.dataset.category=block.category||'idea';}
  const modeBadge=$('archive-preview-mode');
  if(modeBadge){
    modeBadge.textContent=isUpdate?`合并更新 · v${target.version||1} → v${(target.version||1)+1}`:'待归档';
    modeBadge.classList.toggle('is-update',isUpdate);
  }
  if($('archive-preview-title'))$('archive-preview-title').textContent=block.title||'未命名成果';
  const sumNode=$('archive-preview-summary');
  if(sumNode){
    sumNode.textContent=block.summary||'';
    sumNode.hidden=!block.summary;
  }
  const bodyNode=$('archive-preview-body');
  if(bodyNode)bodyNode.replaceChildren(renderMarkdown(block.content||''));

  const callout=$('archive-preview-callout');
  if(callout){
    callout.replaceChildren();
    callout.classList.toggle('is-update',isUpdate);
    const liveRelated=!isUpdate&&Array.isArray(block.related_cards)
      ?block.related_cards.map(r=>archiveState.items.find(item=>item.id===r.id)).filter(Boolean)
      :[];
    if(isUpdate){
      const lead=document.createElement('div');
      lead.className='archive-preview-callout-lead';
      lead.textContent=`将合并更新已有记录「${target.title}」`;
      callout.append(lead);
      if(block.change_note){
        const note=document.createElement('p');
        note.className='archive-preview-callout-note';
        note.textContent='本次补充 / 修改：'+block.change_note;
        callout.append(note);
      }
      const origin=document.createElement('details');
      origin.className='archive-preview-origin';
      const sum=document.createElement('summary');
      sum.textContent=`查看原内容（v${target.version||1}）`;
      const originBody=document.createElement('div');
      originBody.className='archive-preview-origin-body';
      if(target.summary){
        const os=document.createElement('p');
        os.className='archive-preview-origin-summary';
        os.textContent=target.summary;
        originBody.append(os);
      }
      originBody.append(renderMarkdown(target.content||''));
      origin.append(sum,originBody);
      enhanceDetails(origin);
      callout.append(origin);
      callout.hidden=false;
    }else if(liveRelated.length||block.change_note){
      if(block.change_note){
        const note=document.createElement('p');
        note.className='archive-preview-callout-note';
        note.textContent='整理说明：'+block.change_note;
        callout.append(note);
      }
      if(liveRelated.length){
        const relRow=document.createElement('div');
        relRow.className='archive-preview-related';
        const tip=document.createElement('span');
        tip.textContent='发现相关已有记录：';
        relRow.append(tip);
        for(const rel of liveRelated.slice(0,2)){
          const mergeBtn=makeButton(`合并到「${rel.title}」`,'archive-preview-related-btn',()=>{
            const mergedContent=`${rel.content}\n\n---\n\n### 补充：${block.title}\n${block.content}`;
            openArchiveEditor({
              mode:'suggestion',
              suggestion:{...block,mode:'update',target_id:rel.id,target_title:rel.title,title:rel.title,summary:block.summary||rel.summary,content:mergedContent,category:rel.category},
              turnId
            });
          });
          relRow.append(mergeBtn);
        }
        callout.append(relRow);
      }
      callout.hidden=false;
    }else{
      callout.hidden=true;
    }
  }

  const confirmBtn=$('archive-preview-confirm');
  if(confirmBtn){
    confirmBtn.disabled=busy;
    confirmBtn.textContent=busy?'保存中…':(isUpdate?'确认合并更新':'确认归档');
  }
  showArchiveView('preview');
}
function openArchiveSuggestionPreview(block,turnId){
  const cat=Object.hasOwn(ARCHIVE_CATEGORY_META,block.category)&&block.category!=='all'?block.category:'idea';
  archiveState.filter=cat;
  archiveState.selectedId=block.mode==='update'?block.target_id:null;
  archiveState.editing=null;
  archiveState.preview={block,turnId};
  renderArchiveSuggestionPreview();
  renderArchiveList();
  ensureArchiveModalOpen();
}
function syncArchiveEditorSubmitLabel(){
  const editing=archiveState.editing;
  if(!editing)return;
  const targetVal=$('archive-editor-target')?.value||'';
  const isUpdate=editing.mode==='edit'||(editing.mode==='suggestion'&&!!targetVal);
  if($('archive-editor-heading'))$('archive-editor-heading').textContent=editing.mode==='edit'?'编辑内容':isUpdate?'调整并合并':'新建记录';
  if($('archive-editor-submit'))$('archive-editor-submit').textContent=editing.mode==='edit'?'保存修改':isUpdate?'确认合并更新':'保存';
}
function openArchiveEditor({mode='create',archive=null,suggestion=null,turnId=null,defaultCategory='idea',focus=true}={}){
  const initialTargetId=mode==='suggestion'&&suggestion?.mode==='update'&&archiveState.items.some(item=>item.id===suggestion.target_id)
    ?suggestion.target_id
    :'';
  archiveState.editing={mode,archiveId:archive?.id||initialTargetId||null,suggestion,turnId:turnId||archive?.source_turn_id||null};
  if(mode==='create')archiveState.selectedId=null;
  const targetSelect=$('archive-editor-target');
  if(targetSelect){
    if(mode==='suggestion'&&archiveState.items.length){
      targetSelect.replaceChildren();
      const createOpt=document.createElement('option');
      createOpt.value='';
      createOpt.textContent='新建独立记录';
      targetSelect.append(createOpt);
      for(const item of archiveState.items){
        const opt=document.createElement('option');
        opt.value=item.id;
        opt.textContent=`合并至：[${archiveCategoryLabel(item.category)}] ${item.title}`;
        targetSelect.append(opt);
      }
      targetSelect.value=initialTargetId;
      targetSelect.hidden=false;
    }else{
      targetSelect.replaceChildren();
      targetSelect.hidden=true;
    }
  }
  syncArchiveEditorSubmitLabel();
  const source=archive||suggestion||{};
  if($('archive-editor-title'))$('archive-editor-title').value=source.title||'';
  const fallbackCat=Object.hasOwn(ARCHIVE_CATEGORY_META,defaultCategory)&&defaultCategory!=='all'?defaultCategory:'idea';
  const catSelect=$('archive-editor-category');
  if(catSelect){
    catSelect.value=source.category&&source.category!=='all'&&Object.hasOwn(ARCHIVE_CATEGORY_META,source.category)?source.category:fallbackCat;
    catSelect.hidden=archiveState.filter!=='all'&&mode==='create';
  }
  if($('archive-editor-summary'))$('archive-editor-summary').value=source.summary||'';
  if($('archive-editor-content'))$('archive-editor-content').value=source.content||'';
  const cancelBtn=$('archive-editor-cancel');
  if(cancelBtn)cancelBtn.hidden=mode==='create'&&getVisibleArchives().length===0;
  archiveEditorBaseline=captureArchiveEditorState();
  showArchiveView('editor');
  renderArchiveList();
  ensureArchiveModalOpen();
  if(focus)$('archive-editor-title')?.focus({preventScroll:true});
}
function renderArchiveSuggestionCard(block,turnId){
  const card=document.createElement('button');
  card.type='button';
  const receipt=archiveReceiptFor(block.suggestion_id);
  const busy=archiveState.pendingSuggestions.has(block.suggestion_id);
  const isUpdate=block.mode==='update'&&archiveState.items.some(item=>item.id===block.target_id);
  card.className='archive-suggestion-card'+(isUpdate?' is-update':'')+(receipt?' is-archived':'')+(busy?' is-busy':'');
  card.dataset.suggestionId=block.suggestion_id||'';
  card.dataset.turnId=turnId||'';
  const displayTitle=receipt?receipt.archive.title:(block.title||'未命名成果');
  const displayCat=receipt?receipt.archive.category:(block.category||'idea');
  const statusText=busy?'保存中…':receipt?(receipt.mode==='update'?'已更新':'已归档'):(isUpdate?'待更新':'待归档');
  card.title=`[${archiveCategoryLabel(displayCat)}] ${displayTitle}（${statusText}，点击预览）`;
  card.setAttribute('aria-label',`${archiveCategoryLabel(displayCat)}：${displayTitle}，${statusText}，点击预览完整内容`);

  const catPill=document.createElement('span');
  catPill.className='archive-cat-pill';
  catPill.dataset.category=displayCat;
  catPill.textContent=archiveCategoryLabel(displayCat);

  const title=document.createElement('span');
  title.className='archive-suggestion-title';
  title.textContent=displayTitle;

  const status=document.createElement('span');
  status.className='archive-suggestion-status';
  status.textContent=statusText;

  card.append(catPill,title,status);
  card._archiveBlock=block;
  card._archiveTurnId=turnId;

  card.addEventListener('click',()=>{
    if(archiveState.pendingSuggestions.has(block.suggestion_id))return;
    const latestReceipt=archiveReceiptFor(block.suggestion_id);
    if(latestReceipt){openArchiveDetail(latestReceipt.archive.id);return;}
    openArchiveSuggestionPreview(block,turnId);
  });
  return card;
}
function appendArchiveSuggestionCards(container,blocks=[],turnId=null){
  const suggestions=(blocks||[]).filter(block=>block&&block.type==='archive_suggestion'&&typeof block.title==='string'&&typeof block.content==='string');
  if(!suggestions.length)return;
  const wrap=document.createElement('div');
  wrap.className='archive-suggestions';
  for(const block of suggestions)wrap.append(renderArchiveSuggestionCard(block,turnId));
  container.append(wrap);
}
function syncArchiveSuggestionCards(){
  const history=$('history');
  if(!history)return;
  history.querySelectorAll('.archive-suggestion-card').forEach(node=>{
    if(!node._archiveBlock)return;
    node.replaceWith(renderArchiveSuggestionCard(node._archiveBlock,node._archiveTurnId));
  });
}
function upsertLocalArchive(archive){
  if(!archive)return;
  const rest=archiveState.items.filter(item=>item.id!==archive.id);
  archiveState.items=[archive,...rest].sort((a,b)=>Number(b.pinned)-Number(a.pinned)||String(b.updated_at).localeCompare(String(a.updated_at))||String(b.id).localeCompare(String(a.id)));
}
async function applyArchiveSuggestion(block,turnId,{override=null,targetId=undefined,openAfter=false}={}){
  const suggestionId=block?.suggestion_id||null;
  if(suggestionId&&archiveState.pendingSuggestions.has(suggestionId))return false;
  if(suggestionId)archiveState.pendingSuggestions.add(suggestionId);
  syncArchiveSuggestionCards();
  try{
    const fields=override||{title:block.title,summary:block.summary,content:block.content,category:block.category||'idea'};
    const payload={
      title:fields.title,
      summary:fields.summary,
      content:fields.content,
      category:fields.category||'idea',
      ...(turnId?{source_turn_id:turnId}:{}),
      ...(suggestionId?{suggestion_id:suggestionId}:{})
    };
    const resolvedTargetId=targetId!==undefined?targetId:(block?.mode==='update'?block?.target_id:null);
    const targetExists=!!resolvedTargetId&&archiveState.items.some(item=>item.id===resolvedTargetId);
    let data,updated=false,fallbackCreated=false;
    if(targetExists){
      data=await api('/api/chat-archives/'+encodeURIComponent(resolvedTargetId),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      updated=true;
    }else{
      data=await api('/api/chat-archives',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      fallbackCreated=block?.mode==='update'&&targetId===undefined;
    }
    if(data.receipts)archiveState.receipts=data.receipts;
    const savedCat=data.archive?.category||fields.category||'idea';
    if(data.archive){
      upsertLocalArchive(data.archive);
      flashArchiveCard(data.archive.id);
    }
    archiveState.editing=null;
    archiveState.preview=null;
    archiveState.selectedId=null;
    if(openAfter&&data.archive){
      archiveState.filter=savedCat;
      renderArchiveDetail(data.archive);
      renderArchiveList();
      ensureArchiveModalOpen();
    }else{
      renderArchiveList();
      if($('archive-modal')?.open&&data.archive)renderArchiveDetail(data.archive);
    }
    pulseArchiveDock(savedCat);
    window.dispatchEvent(new Event('becoming:archive-updated'));
    const label=archiveCategoryLabel(savedCat);
    toast(updated?`已合并更新「${label}」`:fallbackCreated?`原记录已删除，已归档至「${label}」`:`已归档到「${label}」`,{tone:'success'});
    return true;
  }catch(error){
    toast(error.message||'归档失败，请稍后重试',{tone:'error'});
    return false;
  }finally{
    if(suggestionId)archiveState.pendingSuggestions.delete(suggestionId);
    syncArchiveSuggestionCards();
  }
}
async function loadChatArchives(){
  const generation=++archiveGeneration;
  try{
    const data=await api('/api/chat-archives');
    if(generation!==archiveGeneration)return;
    archiveState.items=Array.isArray(data.archives)?data.archives:[];
    archiveState.receipts=data.receipts&&typeof data.receipts==='object'?data.receipts:{};
    if(archiveState.selectedId){
      const current=archiveState.items.find(item=>item.id===archiveState.selectedId);
      if(current)renderArchiveDetail(current);
      else{
        const next=getVisibleArchives()[0]||null;
        if(next)renderArchiveDetail(next);
        else archiveState.selectedId=null;
      }
    }
    renderArchiveList();
    syncArchiveSuggestionCards();
  }catch{
    if(generation===archiveGeneration)renderArchiveList();
  }
}

window.addEventListener('becoming:open-archive',async event=>{
  const detail=event.detail||{};
  if(!archiveState.items.length){
    await loadChatArchives();
  }
  if(detail.id){
    const found=archiveState.items.find(entry=>entry.id===detail.id);
    if(found){openArchiveDetail(found.id);return;}
    await loadChatArchives();
    if(archiveState.items.some(entry=>entry.id===detail.id)){
      openArchiveDetail(detail.id);
      return;
    }
  }
  openArchiveCategoryModal(detail.category||'all');
});

$('chat-archive-dock')?.addEventListener('click',event=>{
  const catBtn=event.target.closest('[data-archive-category]');
  if(catBtn){
    openArchiveCategoryModal(catBtn.dataset.archiveCategory||'all');
    return;
  }
});
$('archive-dock-new')?.addEventListener('click',()=>{
  archiveState.filter='all';
  openArchiveEditor({mode:'create',defaultCategory:'idea'});
});
$('archive-modal-expand')?.addEventListener('click',()=>{
  const modal=$('archive-modal'),btn=$('archive-modal-expand');
  if(!modal)return;
  const nextExpanded=!modal.classList.contains('is-expanded');
  animateDialogExpand(modal,modal.querySelector('.archive-modal-panel'),nextExpanded);
  syncExpandButtonUI(btn,nextExpanded);
});
$('archive-modal-close')?.addEventListener('click',()=>void closeArchiveModal());
$('archive-preview-cancel')?.addEventListener('click',()=>void closeArchiveModal({force:true}));
$('archive-preview-confirm')?.addEventListener('click',async()=>{
  const preview=archiveState.preview;
  if(!preview?.block)return;
  const btn=$('archive-preview-confirm');
  if(btn)btn.disabled=true;
  const ok=await applyArchiveSuggestion(preview.block,preview.turnId,{openAfter:true});
  if(!ok&&btn)btn.disabled=false;
});
$('archive-preview-edit')?.addEventListener('click',()=>{
  const preview=archiveState.preview;
  if(!preview?.block)return;
  openArchiveEditor({mode:'suggestion',suggestion:preview.block,turnId:preview.turnId});
});
$('archive-editor-target')?.addEventListener('change',syncArchiveEditorSubmitLabel);
$('archive-modal')?.addEventListener('close',()=>{
  $('archive-modal')?.classList.remove('is-expanded');
  syncExpandButtonUI($('archive-modal-expand'),false);
  syncArchiveDockActive();
});
$('archive-new-btn')?.addEventListener('click',()=>openArchiveEditor({mode:'create',defaultCategory:archiveState.filter==='all'?'idea':archiveState.filter}));
$('archive-detail-pin')?.addEventListener('click',async()=>{
  const item=archiveState.items.find(entry=>entry.id===archiveState.selectedId);
  if(!item)return;
  const btn=$('archive-detail-pin');btn.disabled=true;
  try{
    const data=await api('/api/chat-archives/'+encodeURIComponent(item.id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({pinned:!item.pinned})});
    if(data.archive){
      upsertLocalArchive(data.archive);
      renderArchiveDetail(data.archive);
      flipList($('archive-list'),'.archive-sidebar-item',()=>renderArchiveList());
      window.dispatchEvent(new Event('becoming:archive-updated'));
    }
    toast(data.archive?.pinned?'已置顶':'已取消置顶');
  }catch(error){toast(error.message,{tone:'error'});}
  finally{btn.disabled=false;}
});
$('archive-detail-edit')?.addEventListener('click',()=>{
  const item=archiveState.items.find(entry=>entry.id===archiveState.selectedId);
  if(item)openArchiveEditor({mode:'edit',archive:item});
});
$('archive-to-goal-btn')?.addEventListener('click',async()=>{
  const item=archiveState.items.find(entry=>entry.id===archiveState.selectedId);
  if(!item)return;
  const btn=$('archive-to-goal-btn');
  if(btn.disabled)return;
  btn.disabled=true;
  try{
    const motivation=item.summary||deriveArchiveSummary('',item.content,item.title);
    const data=await rawApi('/api/goals',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({text:item.title,motivation})
    });
    window.dispatchEvent(new CustomEvent('becoming:goal-created',{detail:{goal:data?.goal||null}}));
    toast(`已转为未来目标「${item.title}」`,{
      tone:'success',
      actionLabel:'去未来查看',
      onAction:()=>{
        void closeArchiveModal({force:true});
        window.dispatchEvent(new CustomEvent('becoming:navigate',{detail:{section:'future'}}));
      }
    });
  }catch(error){
    toast(error.message||'转为目标失败',{tone:'error'});
  }finally{btn.disabled=false;}
});
$('archive-to-schedule-btn')?.addEventListener('click',async()=>{
  const item=archiveState.items.find(entry=>entry.id===archiveState.selectedId);
  if(!item)return;
  const closed=await closeArchiveModal({force:true});
  if(!closed)return;
  const bodySnippet=plainSnippet(item.summary||item.content).slice(0,260);
  openScheduleModal({
    mode:'create',
    title:item.title,
    prompt:`围绕成果卡片「${item.title}」提醒并推进下一步：${bodySnippet}`
  });
});
$('archive-detail-delete')?.addEventListener('click',async()=>{
  const item=archiveState.items.find(entry=>entry.id===archiveState.selectedId);
  if(!item)return;
  const ok=await confirmDialog({
    title:'删除成果卡片',
    description:`确定删除「${item.title}」吗？原始对话记录不会被删除。`,
    confirmLabel:'确认删除',
    cancelLabel:'取消',
    danger:true
  });
  if(!ok)return;
  const btn=$('archive-detail-delete');btn.disabled=true;
  try{
    const data=await api('/api/chat-archives/'+encodeURIComponent(item.id),{method:'DELETE'});
    archiveState.items=archiveState.items.filter(entry=>entry.id!==item.id);
    if(data.receipts)archiveState.receipts=data.receipts;
    archiveState.selectedId=null;
    const next=getVisibleArchives()[0]||null;
    if(next)renderArchiveDetail(next);
    else openArchiveEditor({mode:'create',defaultCategory:archiveState.filter==='all'?'idea':archiveState.filter,focus:false});
    renderArchiveList();
    syncArchiveSuggestionCards();
    window.dispatchEvent(new Event('becoming:archive-updated'));
    toast('已删除成果卡片');
  }catch(error){toast(error.message,{tone:'error'});}
  finally{btn.disabled=false;}
});
$('archive-detail-discuss')?.addEventListener('click',async()=>{
  const item=archiveState.items.find(entry=>entry.id===archiveState.selectedId);
  if(!item)return;
  const input=$('message');
  const prefix=`关于左侧成果卡片「${item.title}」，我想继续补充和讨论：`;
  input.value=input.value.trim()?`${prefix}\n${input.value}`:prefix;
  await closeArchiveModal({force:true});
  if(document.documentElement.dataset.space!=='chat'){
    window.dispatchEvent(new CustomEvent('becoming:open-chat',{detail:{prompt:input.value,send:false}}));
    return;
  }
  resizeComposer();
  input.focus({preventScroll:true});
});
$('archive-detail-jump')?.addEventListener('click',async()=>{
  const item=archiveState.items.find(entry=>entry.id===archiveState.selectedId);
  if(!item?.source_turn_id)return;
  await closeArchiveModal({force:true});
  if(document.documentElement.dataset.space!=='chat'){
    window.dispatchEvent(new CustomEvent('becoming:open-chat',{detail:{prompt:'',send:false}}));
  }
  const existing=$('history')?.querySelector('[data-turn-id="'+CSS.escape(item.source_turn_id)+'"]');
  if(existing){
    stopFollowingLatest();
    existing.classList.remove('highlighted');
    requestAnimationFrame(()=>{
      existing.classList.add('highlighted');
      existing.scrollIntoView({block:'center',behavior:scrollBehavior()});
    });
    return;
  }
  try{await loadHistory({scroll:false,around:item.source_turn_id});}
  catch(error){toast(error.message||'找不到对应的历史消息');}
});
$('archive-detail-copy')?.addEventListener('click',async()=>{
  const item=archiveState.items.find(entry=>entry.id===archiveState.selectedId);
  if(!item)return;
  try{
    await navigator.clipboard.writeText(`# ${item.title}\n\n${item.summary}\n\n${item.content}`);
    toast('已复制内容');
  }catch{toast('当前环境无法访问剪贴板');}
});
$('archive-editor-cancel')?.addEventListener('click',()=>{
  const prevId=archiveState.editing?.mode==='edit'?archiveState.editing.archiveId:null;
  const wasSuggestion=archiveState.editing?.mode==='suggestion';
  archiveState.editing=null;
  archiveEditorBaseline=captureArchiveEditorState();
  if(wasSuggestion){
    if(archiveState.preview?.block){renderArchiveSuggestionPreview();renderArchiveList();return;}
    void closeArchiveModal({force:true});
    return;
  }
  const fallback=prevId
    ?archiveState.items.find(entry=>entry.id===prevId)
    :getVisibleArchives()[0]||null;
  if(fallback){renderArchiveDetail(fallback);renderArchiveList();return;}
  void closeArchiveModal({force:true});
});
$('archive-editor-form')?.addEventListener('keydown',event=>{
  if((event.metaKey||event.ctrlKey)&&(event.key==='Enter'||event.key.toLowerCase()==='s')){
    event.preventDefault();
    $('archive-editor-form')?.requestSubmit();
  }
});
$('archive-editor-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const submit=$('archive-editor-submit');
  if(submit.disabled)return;
  const title=$('archive-editor-title').value.trim();
  const category=$('archive-editor-category').value||'idea';
  const content=$('archive-editor-content').value.trim();
  const summary=deriveArchiveSummary($('archive-editor-summary').value,content,title);
  if(!title||!content){shakeX(!title?$('archive-editor-title'):$('archive-editor-content'));toast('请填写标题和正文内容',{tone:'warn'});return;}
  submit.disabled=true;
  const editing=archiveState.editing;
  try{
    if(editing?.mode==='suggestion'&&editing.suggestion){
      const targetEl=$('archive-editor-target');
      const chosenTarget=targetEl?.hidden?undefined:(targetEl?.value||null);
      archiveEditorBaseline=captureArchiveEditorState();
      await applyArchiveSuggestion(editing.suggestion,editing.turnId,{override:{title,summary,content,category},targetId:chosenTarget,openAfter:true});
      return;
    }
    if(editing?.mode==='edit'&&editing.archiveId){
      const data=await api('/api/chat-archives/'+encodeURIComponent(editing.archiveId),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({title,summary,content,category})});
      if(data.receipts)archiveState.receipts=data.receipts;
      archiveEditorBaseline=captureArchiveEditorState();
      if(data.archive){
        upsertLocalArchive(data.archive);
        if(archiveState.filter!=='all'&&archiveState.filter!==data.archive.category)archiveState.filter=data.archive.category;
        renderArchiveDetail(data.archive);
        renderArchiveList();
        syncArchiveSuggestionCards();
        window.dispatchEvent(new Event('becoming:archive-updated'));
      }
      toast('已保存修改',{tone:'success'});
      return;
    }
    const data=await api('/api/chat-archives',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title,summary,content,category})});
    if(data.receipts)archiveState.receipts=data.receipts;
    if(data.archive){upsertLocalArchive(data.archive);flashArchiveCard(data.archive.id);}
    archiveState.editing=null;
    archiveEditorBaseline=captureArchiveEditorState();
    if(archiveState.filter!=='all'&&archiveState.filter!==category)archiveState.filter=category;
    if(data.archive)renderArchiveDetail(data.archive);
    renderArchiveList();
    pulseArchiveDock(category);
    window.dispatchEvent(new Event('becoming:archive-updated'));
    toast(`已保存到「${archiveCategoryLabel(category)}」`,{tone:'success'});
  }catch(error){
    toast(error.message||'保存失败',{tone:'error'});
  }finally{submit.disabled=false;}
});

/* Proactive push settings, live in-app SSE delivery & presence (no Browser Notification API) */
const PUSH_STATUS_LABELS={
  delivered:'已送达',
  skipped_duplicate:'重复已拦截',
  skipped_online:'在线已跳过',
  skipped_already_delivered:'主通道已送达',
  failed:'推送失败'
};
const pushClientId=(()=>{
  try{
    let id=sessionStorage.getItem('becoming-tab-id');
    if(!id){id=crypto.randomUUID();sessionStorage.setItem('becoming-tab-id',id);}
    return id;
  }catch{return 'tab-'+Math.random().toString(36).slice(2,10);}
})();
let proactiveEventSource=null,proactiveReconnectTimer=0,pendingProactiveReload=false;

function isDefaultChatVisible(){
  return document.visibilityState==='visible'
    &&document.documentElement.dataset.space==='chat'
    &&!explorationId
    &&!workspaceScene;
}
function markChatUnread(){
  const dot=$('chat-unread-dot');
  if(dot)dot.hidden=false;
}
function clearChatUnread(){
  const dot=$('chat-unread-dot');
  if(dot)dot.hidden=true;
}
async function sendPresencePing(){
  try{
    await fetch('/api/presence',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        client_id:pushClientId,
        active_in_chat:isDefaultChatVisible(),
        conversation_id:'default'
      })
    });
  }catch{}
}
function appendProactiveTurnToHistory(turn){
  if(!turn||!turn.id)return false;
  if(state.turns.some(t=>t.id===turn.id))return false;
  const history=$('history');
  if(!history)return false;
  if(welcomeNode)welcomeNode.hidden=true;
  const prevDate=state.turns.length?dateLabel(state.turns.at(-1).created_at):'';
  appendDateIfNeeded(history,turn,prevDate);
  const group=renderTurn(turn,history,null,false);
  group.querySelectorAll('.message-row').forEach(animateFreshRow);
  state.turns.push(turn);
  syncMeaningIntroVisibility();
  observeHistoryLayout();
  const gap=history.scrollHeight-history.clientHeight-history.scrollTop;
  if(gap<180)followLatestMessage();
  else syncScrollBottomButton();
  return true;
}
function handleProactiveMessage(payload){
  if(!payload||typeof payload!=='object')return;
  const label=payload.task_name||'定时消息';
  const conv=payload.conversation_id||'default';
  if(conv==='default'&&isDefaultChatVisible()&&!state.busy&&!state.demo){
    if(payload.turn&&payload.turn.id){
      if(appendProactiveTurnToHistory(payload.turn))toast(`收到定时消息：${label}`);
    }else{
      void loadHistory({scroll:true});
      toast(`收到定时消息：${label}`);
    }
    return;
  }
  if(conv==='default'){
    pendingProactiveReload=true;
    markChatUnread();
    toast(`收到新推送：${label}`);
  }
}
function connectProactiveEventStream(){
  if(typeof EventSource!=='function')return;
  if(proactiveEventSource){try{proactiveEventSource.close();}catch{}proactiveEventSource=null;}
  const params=new URLSearchParams({
    client_id:pushClientId,
    active_in_chat:isDefaultChatVisible()?'1':'0',
    conversation:'default'
  });
  const es=new EventSource('/api/events?'+params.toString());
  proactiveEventSource=es;
  es.addEventListener('proactive_message',event=>{
    try{handleProactiveMessage(JSON.parse(event.data));}catch{}
  });
  es.addEventListener('conversation_sync',event=>{
    try{
      const payload=JSON.parse(event.data);
      if((payload?.source_surface==='browser_extension'||payload?.source_surface==='desktop')&&(payload.conversation_id||'default')==='default'){
        if(isDefaultChatVisible()&&!state.busy&&!state.demo)void loadHistory({scroll:true});
        else if(payload.source_surface==='browser_extension'){pendingProactiveReload=true;markChatUnread();}
      }
    }catch{}
  });
  es.onerror=()=>{
    if(proactiveEventSource===es){
      try{es.close();}catch{}
      proactiveEventSource=null;
    }
    clearTimeout(proactiveReconnectTimer);
    proactiveReconnectTimer=setTimeout(connectProactiveEventStream,6000);
  };
}
document.addEventListener('visibilitychange',()=>void sendPresencePing());
window.addEventListener('becoming:navigate',()=>setTimeout(()=>void sendPresencePing(),60));

const PUSH_ENDPOINT_PLACEHOLDERS={
  feishu:'https://open.feishu.cn/open-apis/bot/v2/hook/...',
  wecom:'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
  dingtalk:'https://oapi.dingtalk.com/robot/send?access_token=...',
  bark:'https://api.day.app/你的Key/',
  serverchan:'https://sctapi.ftqq.com/你的SendKey.send',
  webhook:'https://your-service.example.com/webhook'
};
let cachedPushChannels=[];
function syncPushEndpointPlaceholder(){
  const kind=$('push-channel-kind')?.value||'feishu';
  const input=$('push-channel-endpoint');
  if(input)input.placeholder=PUSH_ENDPOINT_PLACEHOLDERS[kind]||PUSH_ENDPOINT_PLACEHOLDERS.webhook;
}
async function movePushChannel(index,delta){
  const target=index+delta;
  if(target<0||target>=cachedPushChannels.length)return;
  const current=cachedPushChannels[index],other=cachedPushChannels[target];
  let curPrio=Number(current.priority)||((index+1)*10);
  let otherPrio=Number(other.priority)||((target+1)*10);
  if(curPrio===otherPrio){
    curPrio=(index+1)*10;
    otherPrio=(target+1)*10;
  }
  try{
    await Promise.all([
      api('/api/push/channels/'+encodeURIComponent(current.id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({priority:otherPrio})}),
      api('/api/push/channels/'+encodeURIComponent(other.id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({priority:curPrio})})
    ]);
    await loadPushConfig({animate:true});
  }catch(error){
    toast(error.message||'调整通道顺序失败',{tone:'error'});
  }
}
async function loadPushConfig({animate=false}={}){
  const list=$('push-channel-list'),deliveryList=$('push-delivery-list'),meta=$('push-delivery-meta');
  if(!list)return;
  try{
    const data=await api('/api/push/config');
    const settings=data.settings||{};
    if($('push-delivery-mode'))$('push-delivery-mode').value=settings.delivery_mode||'smart_single';
    if($('push-skip-online'))$('push-skip-online').checked=settings.skip_external_when_online!==false;
    const channels=Array.isArray(data.channels)?data.channels:[];
    cachedPushChannels=channels;
    const nextPriority=channels.length?Math.min(999,Math.max(...channels.map(c=>Number(c.priority)||10))+10):10;
    if($('push-channel-priority'))$('push-channel-priority').value=String(nextPriority);
    const renderRows=()=>{
      list.replaceChildren();
      if(!channels.length){
        const empty=document.createElement('div');
        empty.className='push-empty';
        empty.textContent='尚未配置外部渠道。目前定时任务会实时送达站内对话；添加飞书、企微、钉钉、Bark 等渠道后可在离线时自动送达。';
        list.append(empty);
        return;
      }
      channels.forEach((ch,idx)=>{
        const row=document.createElement('div');
        row.className='push-channel-row'+(ch.enabled?'':' is-disabled');
        row.dataset.channelId=ch.id;
        const info=document.createElement('div');info.className='push-channel-info';
        const titleRow=document.createElement('div');titleRow.className='push-channel-title-row';
        const name=document.createElement('strong');name.textContent=ch.name;
        const kindTag=document.createElement('span');kindTag.className='push-tag';kindTag.textContent=ch.kind_label||ch.kind;
        const prioTag=document.createElement('span');prioTag.className='push-tag is-muted';prioTag.textContent=idx===0?'主通道':`第 ${idx+1} 顺位`;
        titleRow.append(name,kindTag,prioTag);
        const urlLine=document.createElement('small');urlLine.className='push-channel-url';urlLine.textContent=ch.endpoint_masked;
        info.append(titleRow,urlLine);
        const actions=document.createElement('div');actions.className='push-channel-actions';
        if(channels.length>1){
          const upBtn=makeButton('上移','subtle-button',()=>void movePushChannel(idx,-1));
          upBtn.disabled=idx===0;
          const downBtn=makeButton('下移','subtle-button',()=>void movePushChannel(idx,1));
          downBtn.disabled=idx===channels.length-1;
          actions.append(upBtn,downBtn);
        }
        const testBtn=makeButton('测试','subtle-button',async()=>{
          testBtn.disabled=true;testBtn.textContent='发送中…';
          try{
            await api('/api/push/channels/'+encodeURIComponent(ch.id)+'/test',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
            toast(`测试消息已送达「${ch.name}」`,{tone:'success'});
          }catch(error){toast('测试失败：'+error.message,{tone:'error'});}
          finally{testBtn.disabled=false;testBtn.textContent='测试';}
        });
        const toggleBtn=makeButton(ch.enabled?'暂停':'启用','subtle-button',async()=>{
          toggleBtn.disabled=true;
          try{
            await api('/api/push/channels/'+encodeURIComponent(ch.id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:!ch.enabled})});
            await loadPushConfig();
          }catch(error){toast(error.message,{tone:'error'});toggleBtn.disabled=false;}
        });
        const delBtn=makeButton('删除','subtle-button danger-text',async()=>{
          const ok=await confirmDialog({
            title:'删除推送渠道',
            description:`确定删除推送渠道「${ch.name}」吗？`,
            confirmLabel:'确认删除',
            cancelLabel:'取消',
            danger:true
          });
          if(!ok)return;
          delBtn.disabled=true;
          try{
            await api('/api/push/channels/'+encodeURIComponent(ch.id),{method:'DELETE'});
            toast('推送渠道已删除');
            await loadPushConfig({animate:true});
          }catch(error){toast(error.message,{tone:'error'});delBtn.disabled=false;}
        });
        actions.append(testBtn,toggleBtn,delBtn);
        row.append(info,actions);
        list.append(row);
      });
    };
    if(animate)flipList(list,'.push-channel-row',renderRows);
    else renderRows();
    const deliveries=Array.isArray(data.deliveries)?data.deliveries.slice(0,6):[];
    if(meta)meta.textContent=`全局去重库已记住 ${data.known_items_count||0} 条已知动态/链接`+(deliveries.length?' · 最近投递记录':'');
    if(deliveryList){
      deliveryList.replaceChildren();
      for(const d of deliveries){
        const item=document.createElement('div');
        item.className='push-delivery-item is-'+d.status;
        const left=document.createElement('span');
        left.className='push-delivery-left';
        left.textContent=`${d.channel_name} · ${PUSH_STATUS_LABELS[d.status]||d.status}`;
        const right=document.createElement('small');
        right.textContent=formatDateTime(d.created_at);
        item.append(left,right);
        if(d.detail)item.title=d.detail;
        deliveryList.append(item);
      }
    }
  }catch{}
}
async function savePushPolicy(){
  try{
    await api('/api/push/settings',{
      method:'PATCH',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        delivery_mode:$('push-delivery-mode')?.value||'smart_single',
        skip_external_when_online:$('push-skip-online')?$('push-skip-online').checked:true
      })
    });
    toast('推送防重策略已更新');
  }catch(error){toast(error.message,{tone:'error'});}
}
$('push-delivery-mode')?.addEventListener('change',()=>void savePushPolicy());
$('push-skip-online')?.addEventListener('change',()=>void savePushPolicy());
$('push-channel-kind')?.addEventListener('change',syncPushEndpointPlaceholder);
syncPushEndpointPlaceholder();
$('push-add-toggle')?.addEventListener('click',()=>{
  const form=$('push-add-form');
  if(!form)return;
  const open=form.hidden;
  syncPushEndpointPlaceholder();
  void smoothToggle(form,open);
  if(open)$('push-channel-name')?.focus();
});
$('push-channel-cancel')?.addEventListener('click',()=>{
  const form=$('push-add-form');
  if(form){form.reset();syncPushEndpointPlaceholder();void smoothToggle(form,false);}
});
$('push-add-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  const btn=$('push-channel-submit');
  if(btn.disabled)return;
  btn.disabled=true;
  const nextPriority=cachedPushChannels.length
    ?Math.min(999,Math.max(...cachedPushChannels.map(c=>Number(c.priority)||10))+10)
    :10;
  try{
    await api('/api/push/channels',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        name:$('push-channel-name').value.trim(),
        kind:$('push-channel-kind').value,
        endpoint:$('push-channel-endpoint').value.trim(),
        priority:nextPriority
      })
    });
    form.reset();
    syncPushEndpointPlaceholder();
    void smoothToggle(form,false);
    toast('推送渠道已添加',{tone:'success'});
    await loadPushConfig({animate:true});
  }catch(error){toast(error.message,{tone:'error'});}
  finally{btn.disabled=false;}
});

async function checkInitialExplorations(){
  try{
    const {explorations=[]}=await rawApi('/api/meaning-explorations');
    if(explorations.length){
      hasAnyExploration=true;
      syncMeaningIntroVisibility();
      $('history')?.querySelector('.meaning-suggestion-card')?.remove();
    }
  }catch{}
}
window.addEventListener('becoming:schedule-updated',()=>void refreshScheduleBadge());

const COMPANION_CAT_COLORS={
  coding:'#1677ff',
  writing:'#6366f1',
  reading:'#0891b2',
  research:'#0ea5e9',
  communication:'#f59e0b',
  design:'#ec4899',
  planning:'#10b981',
  media:'#8b5cf6',
  life:'#22c55e',
  other:'#94a3b8'
};
let companionState={desktopMode:false,allowLocalWorkspace:false,localServiceUrl:'',browserBridge:{connected:false,session_count:0},settings:{tracking_enabled:true,workspace_roots:[],blocked_apps:[]},summary:null};
let companionLoadSeq=0;
let companionMutating=false;

function formatMinutesBrief(mins){
  const m=Math.max(0,Math.round(Number(mins)||0));
  if(m<60)return `${m} 分钟`;
  const h=Math.floor(m/60),rem=m%60;
  return rem?`${h}h ${rem}m`:`${h} 小时`;
}

function updateCompanionPulseUI(){
  const pill=$('companion-pulse-pill'),dot=$('companion-pulse-dot'),text=$('companion-pulse-text');
  if(!pill||!text)return;
  const enabled=companionState.settings?.tracking_enabled!==false;
  const mins=companionState.summary?.total_active_minutes||0;
  pill.classList.toggle('is-paused',!enabled);
  pill.classList.toggle('is-desktop',Boolean(companionState.desktopMode||window.becomingDesktop?.isDesktop));
  if(dot)dot.classList.toggle('is-paused',!enabled);
  if(!enabled){
    text.textContent='感知已暂停';
  }else if(mins>0){
    text.textContent=`今日 ${formatMinutesBrief(mins)}`;
  }else{
    text.textContent=(companionState.desktopMode||window.becomingDesktop?.isDesktop)?'桌面陪伴中':'今日动态';
  }
}

async function refreshCompanionPulse(){
  if($('companion-dialog')?.open){
    return loadCompanionDialogData({silent:true});
  }
  try{
    const data=await rawApi('/api/desktop/status');
    companionState.desktopMode=Boolean(data.desktop_mode||window.becomingDesktop?.isDesktop);
    companionState.allowLocalWorkspace=Boolean(data.allow_local_workspace);
    companionState.localServiceUrl=typeof data.local_service_url==='string'?data.local_service_url:location.origin;
    companionState.browserBridge=data.browser_bridge||{connected:false,session_count:0};
    companionState.settings=data.settings||companionState.settings;
    const prevTimeline=companionState.summary?.timeline;
    companionState.summary=data.today?(prevTimeline?{...data.today,timeline:prevTimeline}:data.today):null;
    updateCompanionPulseUI();
  }catch{}
}

function renderCompanionDialogContent(){
  const summary=companionState.summary;
  const settings=companionState.settings||{tracking_enabled:true,workspace_roots:[]};
  const isElectron=Boolean(window.becomingDesktop?.isDesktop||companionState.desktopMode);
  const badge=$('companion-mode-badge');
  if(badge)badge.textContent=isElectron?(settings.tracking_enabled?'桌面陪伴 · 感知中':'桌面陪伴 · 已暂停'):(settings.tracking_enabled?'本地动态 · 运行中':'本地动态 · 已暂停');
  const toggleBtn=$('companion-tracking-toggle');
  if(toggleBtn)toggleBtn.textContent=settings.tracking_enabled?'暂停感知':'恢复感知';

  if($('companion-stat-minutes'))$('companion-stat-minutes').textContent=formatMinutesBrief(summary?.total_active_minutes||0);
  if($('companion-stat-longest')){
    const longest=summary?.longest_focus_block;
    $('companion-stat-longest').textContent=longest?`${longest.app_name} · ${longest.minutes}m`:'暂无';
  }
  if($('companion-stat-becoming')){
    const b=summary?.becoming_activity;
    const count=(b?.learning_touched?.length||0)+(b?.practices_completed_count||0)+(b?.goals?.completed_actions_today?.length||0);
    $('companion-stat-becoming').textContent=`${count} 项`;
  }

  const catSection=$('companion-categories-section'),catList=$('companion-cat-list');
  if(catSection&&catList){
    catList.replaceChildren();
    const cats=summary?.categories||[];
    catSection.hidden=!cats.length;
    for(const item of cats){
      const row=document.createElement('div');row.className='companion-cat-row';
      const head=document.createElement('div');head.className='companion-cat-head';
      const label=document.createElement('span');label.textContent=item.label||item.category;
      const val=document.createElement('span');val.textContent=`${formatMinutesBrief(item.minutes)} (${item.share_pct}%)`;
      head.append(label,val);
      const track=document.createElement('div');track.className='companion-cat-track';
      const fill=document.createElement('div');fill.className='companion-cat-fill';
      fill.style.width=`${Math.max(4,Math.min(100,item.share_pct||0))}%`;
      fill.style.background=COMPANION_CAT_COLORS[item.category]||'#1677ff';
      track.append(fill);
      row.append(head,track);
      catList.append(row);
    }
  }

  const wsSection=$('companion-workspace-section');
  if(wsSection)wsSection.hidden=!companionState.allowLocalWorkspace;
  const fsModeSelect=$('companion-local-fs-mode');
  if(fsModeSelect&&companionState.allowLocalWorkspace){
    fsModeSelect.value=settings.local_fs_access_mode||'full';
  }
  const wsList=$('companion-workspace-list');
  if(wsList&&companionState.allowLocalWorkspace){
    wsList.replaceChildren();
    const roots=settings.workspace_roots||[];
    if(!roots.length){
      const empty=document.createElement('p');empty.className='companion-empty';empty.textContent='尚未授权本地项目文件夹';wsList.append(empty);
    }else{
      for(const root of roots){
        const chip=document.createElement('div');chip.className='companion-ws-item';
        const pathEl=document.createElement('code');pathEl.textContent=root;
        const rmBtn=document.createElement('button');rmBtn.type='button';rmBtn.className='companion-ws-rm';rmBtn.textContent='移除';
        rmBtn.addEventListener('click',async()=>{
          if(companionMutating)return;
          companionMutating=true;
          rmBtn.disabled=true;
          try{
            const latestRoots=companionState.settings?.workspace_roots||[];
            const next=latestRoots.filter(r=>r!==root);
            const res=await rawApi('/api/desktop/settings',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({workspace_roots:next})});
            companionState.settings=res.settings;
            renderCompanionDialogContent();
            toast('已移除授权目录',{tone:'success'});
          }catch(e){toast(e.message||'操作失败',{tone:'error'});}
          finally{companionMutating=false;}
        });
        chip.append(pathEl,rmBtn);
        wsList.append(chip);
      }
    }
  }

  const cloudSection=$('companion-cloud-section');
  if(cloudSection)cloudSection.hidden=!Boolean(window.becomingDesktop?.getCloudConfig);
  if(window.becomingDesktop?.getCloudConfig){
    void loadDesktopCloudUI();
  }

  const timelineEl=$('companion-timeline');
  if(timelineEl){
    timelineEl.replaceChildren();
    const items=(summary?.timeline||[]).slice().reverse();
    if(!items.length){
      const empty=document.createElement('p');empty.className='companion-empty';
      empty.textContent=isElectron?'今天还没有采集到桌面活动，切换几个窗口或手动补记一条即可看到时间轴。':'今天还没有活动记录。你可以上方手动补记线下/专注活动，或通过 Becoming 桌面助手自动感知。';
      timelineEl.append(empty);
    }else{
      for(const item of items){
        const row=document.createElement('div');row.className='companion-timeline-item';
        const dot=document.createElement('span');dot.className='companion-tl-dot';
        dot.style.background=COMPANION_CAT_COLORS[item.category]||'#1677ff';
        const main=document.createElement('div');main.className='companion-tl-main';
        const titleRow=document.createElement('div');titleRow.className='companion-tl-title';
        const appSpan=document.createElement('strong');appSpan.textContent=item.app_name;
        const catSpan=document.createElement('span');catSpan.className='companion-tl-cat';catSpan.textContent=item.category_label||item.category;
        const durSpan=document.createElement('span');durSpan.className='companion-tl-dur';durSpan.textContent=formatMinutesBrief(item.minutes);
        titleRow.append(appSpan,catSpan,durSpan);
        main.append(titleRow);
        if(item.window_title||item.note){
          const sub=document.createElement('p');sub.className='companion-tl-sub';sub.textContent=item.window_title||item.note;main.append(sub);
        }
        const del=document.createElement('button');del.type='button';del.className='companion-tl-del';del.textContent='×';del.title='删除此条记录';del.setAttribute('aria-label','删除此条记录');
        del.addEventListener('click',async()=>{
          if(companionMutating)return;
          companionMutating=true;
          del.disabled=true;
          try{
            await rawApi('/api/desktop/activity/'+encodeURIComponent(item.id),{method:'DELETE'});
            await loadCompanionDialogData();
            toast('已删除记录',{tone:'success'});
          }catch(e){toast(e.message||'删除失败',{tone:'error'});}
          finally{companionMutating=false;}
        });
        row.append(dot,main,del);
        timelineEl.append(row);
      }
    }
  }
}

function renderCompanionBrowserBridge(){
  const section=$('companion-browser-section');
  if(!section)return;
  const isDesktop=Boolean(window.becomingDesktop?.isDesktop||companionState.desktopMode);
  section.hidden=!isDesktop;
  if(!isDesktop)return;
  const badge=$('companion-browser-badge');
  const urlInput=$('companion-browser-url');
  const openDirBtn=$('companion-browser-open-dir');
  const bridge=companionState.browserBridge||{connected:false,session_count:0};
  if(badge){
    if(!bridge.connected){
      badge.textContent='等待扩展连接';
    }else if(bridge.has_outdated_session){
      const curVer=bridge.sessions?.[0]?.version||'旧版';
      const expVer=bridge.expected_extension_version||'新版';
      badge.textContent=`已连接 v${curVer}（需在 chrome://extensions 点刷新升级至 v${expVer}）`;
    }else{
      const curVer=bridge.sessions?.[0]?.version||'';
      badge.textContent=`已连接（${bridge.session_count||1} 个浏览器扩展${curVer?` · v${curVer}`:''}）`;
    }
  }
  if(urlInput)urlInput.value=companionState.localServiceUrl||location.origin;
  if(openDirBtn)openDirBtn.hidden=!window.becomingDesktop?.openExtensionFolder;
}

$('companion-browser-copy')?.addEventListener('click',async()=>{
  const val=$('companion-browser-url')?.value||companionState.localServiceUrl||location.origin;
  try{
    await navigator.clipboard.writeText(val);
    toast(`已复制本地服务地址：${val}`,{tone:'success'});
  }catch{
    toast(val,{tone:'info'});
  }
});

$('companion-browser-open-dir')?.addEventListener('click',async()=>{
  if(!window.becomingDesktop?.openExtensionFolder)return;
  try{
    await window.becomingDesktop.openExtensionFolder();
    toast('已打开 browser-extension 目录，可在 chrome://extensions 中加载',{tone:'success'});
  }catch(e){
    toast(e?.message||'无法打开扩展目录',{tone:'error'});
  }
});

$('companion-browser-refresh')?.addEventListener('click',()=>{
  void loadCompanionDialogData();
});

async function loadCompanionDialogData({silent=false}={}){
  const seq=++companionLoadSeq;
  try{
    const [statusData,summaryData]=await Promise.all([
      rawApi('/api/desktop/status'),
      rawApi('/api/desktop/activity/summary?timeline=1')
    ]);
    if(seq!==companionLoadSeq)return;
    companionState.desktopMode=Boolean(statusData.desktop_mode||window.becomingDesktop?.isDesktop);
    companionState.allowLocalWorkspace=Boolean(statusData.allow_local_workspace);
    companionState.localServiceUrl=typeof statusData.local_service_url==='string'?statusData.local_service_url:location.origin;
    companionState.browserBridge=statusData.browser_bridge||{connected:false,session_count:0};
    companionState.settings=statusData.settings||companionState.settings;
    companionState.summary=summaryData.summary||statusData.today||null;
    updateCompanionPulseUI();
    renderCompanionDialogContent();
    renderCompanionBrowserBridge();
  }catch(e){
    if(!silent)toast(e?.message||'加载今日动态失败',{tone:'error'});
  }
}

async function openCompanionDialog(){
  const dialog=$('companion-dialog');
  if(!dialog)return;
  if($('companion-workspace-manual'))$('companion-workspace-manual').hidden=true;
  openDialog(dialog);
  await loadCompanionDialogData();
  $('companion-ask-today')?.focus({preventScroll:true});
}

async function switchToDefaultChatCleanly(){
  if(state.busy){
    toast('当前正在回复中，请稍候再发起',{tone:'warn'});
    return false;
  }
  if(explorationId){
    await exitExplorationSpa({targetSection:'chat',push:true,dispatchNav:false});
  }else if(workspaceScene){
    await selectChat(null,null);
  }
  $('global-chat-button')?.click();
  await new Promise(r=>setTimeout(r,60));
  return true;
}

async function triggerCompanionPrompt(promptText,{autoSend=true}={}){
  const dialog=$('companion-dialog');
  if(dialog?.open)closeDialog(dialog);
  const ready=await switchToDefaultChatCleanly();
  if(!ready)return;
  if(autoSend){
    if(state.busy){toast('当前正在回复中，请稍候',{tone:'warn'});return;}
    void sendMessage(promptText);
  }else if($('message')){
    $('message').value=promptText;
    resizeComposer();
    $('message').focus();
  }
}

$('companion-local-fs-mode')?.addEventListener('change',async event=>{
  if(companionMutating)return;
  const select=event.currentTarget;
  const nextMode=select.value;
  companionMutating=true;
  select.disabled=true;
  try{
    const res=await rawApi('/api/desktop/settings',{
      method:'PATCH',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({local_fs_access_mode:nextMode})
    });
    companionState.settings=res.settings;
    const labels={full:'已开启完整本地文件读写',workspace:'已切换为仅限授权项目目录',off:'已关闭本地文件读写'};
    toast(labels[nextMode]||'已更新本地文件权限',{tone:'success'});
  }catch(err){
    select.value=companionState.settings?.local_fs_access_mode||'full';
    toast(err?.message||'权限更新失败',{tone:'error'});
  }finally{
    select.disabled=false;
    companionMutating=false;
  }
});

$('companion-pulse-pill')?.addEventListener('click',()=>void openCompanionDialog());
$('settings-open-companion')?.addEventListener('click',async()=>{
  const settings=$('settings-dialog');
  if(settings?.open)await closeDialog(settings,{force:true});
  void openCompanionDialog();
});
$('companion-close')?.addEventListener('click',()=>{if($('companion-dialog')?.open)closeDialog($('companion-dialog'));});
$('companion-tracking-toggle')?.addEventListener('click',async()=>{
  if(companionMutating)return;
  const btn=$('companion-tracking-toggle');
  const next=!(companionState.settings?.tracking_enabled!==false);
  companionMutating=true;
  if(btn)btn.disabled=true;
  try{
    let res;
    if(window.becomingDesktop?.setTracking){
      res=await window.becomingDesktop.setTracking(next);
    }else{
      res=await rawApi('/api/desktop/settings',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({tracking_enabled:next})});
    }
    if(res?.settings)companionState.settings=res.settings;
    updateCompanionPulseUI();
    renderCompanionDialogContent();
    toast(next?'已恢复桌面活动感知':'已暂停桌面活动感知',{tone:'success'});
  }catch(e){toast(e.message||'切换失败',{tone:'error'});}
  finally{companionMutating=false;if(btn)btn.disabled=false;}
});
$('companion-ask-today')?.addEventListener('click',()=>{
  void triggerCompanionPrompt('帮我看看我今天做了什么，结合我的记录做一个简洁真诚的今日复盘，并建议接下来最小的一步。',{autoSend:true});
});
$('companion-ask-plan')?.addEventListener('click',()=>{
  void triggerCompanionPrompt('我想认真规划一个目标的达成路线，请你帮我拆解成阶段里程碑和今天就能开始的最小第一步：',{autoSend:false});
});
$('companion-checkin-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  if(companionMutating)return;
  const title=$('companion-checkin-title')?.value.trim();
  const category=$('companion-checkin-category')?.value||'life';
  const duration_minutes=Number($('companion-checkin-minutes')?.value||30);
  if(!title)return;
  const submitBtn=event.currentTarget.querySelector('[type=submit]');
  companionMutating=true;
  if(submitBtn)submitBtn.disabled=true;
  try{
    await rawApi('/api/desktop/activity/checkin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title,category,duration_minutes})});
    $('companion-checkin-title').value='';
    await loadCompanionDialogData();
    toast('已记入今日动态',{tone:'success'});
  }catch(e){toast(e.message||'记录失败',{tone:'error'});}
  finally{companionMutating=false;if(submitBtn)submitBtn.disabled=false;}
});
$('companion-pick-workspace')?.addEventListener('click',async()=>{
  if(companionMutating)return;
  if(window.becomingDesktop?.selectWorkspaceFolder){
    companionMutating=true;
    try{
      const picked=await window.becomingDesktop.selectWorkspaceFolder();
      if(!picked)return;
      const roots=[...(companionState.settings?.workspace_roots||[])];
      if(!roots.includes(picked))roots.push(picked);
      const res=await rawApi('/api/desktop/settings',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({workspace_roots:roots})});
      companionState.settings=res.settings;
      renderCompanionDialogContent();
      toast('已授权本地项目文件夹',{tone:'success'});
    }catch(e){toast(e.message||'添加失败',{tone:'error'});}
    finally{companionMutating=false;}
    return;
  }
  const manual=$('companion-workspace-manual');
  if(manual){manual.hidden=!manual.hidden;if(!manual.hidden)$('companion-workspace-path')?.focus();}
});
$('companion-workspace-manual')?.addEventListener('submit',async event=>{
  event.preventDefault();
  if(companionMutating)return;
  const input=$('companion-workspace-path');
  const val=input?.value.trim();
  if(!val)return;
  const submitBtn=event.currentTarget.querySelector('[type=submit]');
  companionMutating=true;
  if(submitBtn)submitBtn.disabled=true;
  try{
    const roots=[...(companionState.settings?.workspace_roots||[])];
    if(!roots.includes(val))roots.push(val);
    const res=await rawApi('/api/desktop/settings',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({workspace_roots:roots})});
    companionState.settings=res.settings;
    input.value='';
    $('companion-workspace-manual').hidden=true;
    renderCompanionDialogContent();
    toast('已授权本地项目目录',{tone:'success'});
  }catch(e){toast(e.message||'路径无效或无权限',{tone:'error'});}
  finally{companionMutating=false;if(submitBtn)submitBtn.disabled=false;}
});
$('companion-clear-day')?.addEventListener('click',async()=>{
  if(companionMutating)return;
  const ok=await confirmDialog({
    title:'清空今日活动记录',
    message:'确定清空今天的桌面活动与手动打卡记录吗？（不会删除对话、目标与学习记录）',
    confirmText:'确认清空',
    danger:true
  });
  if(!ok)return;
  const btn=$('companion-clear-day');
  companionMutating=true;
  if(btn)btn.disabled=true;
  try{
    await rawApi('/api/desktop/activity/day',{method:'DELETE'});
    await loadCompanionDialogData();
    toast('已清空今日活动记录',{tone:'success'});
  }catch(e){toast(e.message||'清空失败',{tone:'error'});}
  finally{companionMutating=false;if(btn)btn.disabled=false;}
});
let cloudConfigState=null;

function renderUpdateBox(info){
  const box=$('companion-update-box');
  if(!box)return;
  box.replaceChildren();
  if(!info){box.hidden=true;return;}
  box.hidden=false;
  const line=document.createElement('div');line.className='companion-update-head';
  const title=document.createElement('strong');
  if(!info.configured){
    title.textContent=info.message||'尚未配置线上后端地址';
    line.append(title);box.append(line);return;
  }
  if(!info.update_available){
    title.textContent=info.latest_version?`当前已是最新版本 (v${info.current_version})`:'线上暂未发布桌面安装包';
    line.append(title);box.append(line);return;
  }
  title.textContent=`发现新版本 v${info.latest_version}（当前 v${info.current_version}）`;
  line.append(title);
  box.append(line);
  if(info.notes){
    const p=document.createElement('p');p.className='companion-update-notes';p.textContent=info.notes;box.append(p);
  }
  if(info.asset&&window.becomingDesktop?.downloadUpdate){
    const btn=document.createElement('button');
    btn.type='button';btn.className='search-submit';
    btn.textContent=`下载并校验安装包 (${info.asset.filename})`;
    btn.addEventListener('click',async()=>{
      if(btn.disabled)return;
      btn.disabled=true;btn.textContent='正在下载并校验 SHA-256…';
      try{
        const dl=await window.becomingDesktop.downloadUpdate(info.asset);
        btn.textContent='打开安装包所在文件夹';
        btn.disabled=false;
        btn.onclick=()=>void window.becomingDesktop.openDownloadedFile(dl.filePath);
        toast(`已下载并校验通过：${dl.filename}`,{tone:'success'});
      }catch(e){
        btn.disabled=false;
        btn.textContent=`重试下载 (${info.asset.filename})`;
        toast(e?.message||'下载更新失败',{tone:'error'});
      }
    });
    box.append(btn);
  }
}

async function loadDesktopCloudUI(){
  if(!window.becomingDesktop?.getCloudConfig)return;
  try{
    const cfg=await window.becomingDesktop.getCloudConfig();
    cloudConfigState=cfg;
    if($('companion-app-version'))$('companion-app-version').textContent=`v${cfg.current_version} · ${cfg.using_remote_gateway?'云端后端':'本机网关'}`;
    if($('companion-cloud-url')&&document.activeElement!==$('companion-cloud-url'))$('companion-cloud-url').value=cfg.remote_gateway_url||'';
    if($('companion-cloud-token'))$('companion-cloud-token').placeholder=cfg.has_gateway_token?`已配置 (${cfg.gateway_token_masked})，留空保持不变`:'访问令牌 BECOMING_GATEWAY_TOKEN（选填）';
    if($('companion-open-downloads'))$('companion-open-downloads').hidden=!Boolean(cfg.update_server_url);
  }catch{}
}

$('companion-cloud-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  if(!window.becomingDesktop?.saveCloudConfig||companionMutating)return;
  const btn=$('companion-cloud-save');
  const urlVal=$('companion-cloud-url')?.value.trim()||'';
  const tokenVal=$('companion-cloud-token')?.value.trim()||'';
  companionMutating=true;
  if(btn){btn.disabled=true;btn.textContent='正在测试并连接…';}
  try{
    await window.becomingDesktop.saveCloudConfig({
      remote_gateway_url:urlVal,
      ...(tokenVal?{gateway_token:tokenVal}:{})
    });
    if($('companion-cloud-token'))$('companion-cloud-token').value='';
    await loadDesktopCloudUI();
    toast(urlVal?'已切换到云端 Python 后端':'已切回本机 Python 网关',{tone:'success'});
  }catch(e){
    toast(e?.message||'连接云端后端失败',{tone:'error'});
  }finally{
    companionMutating=false;
    if(btn){btn.disabled=false;btn.textContent='保存并连接';}
  }
});

$('companion-update-check')?.addEventListener('click',async()=>{
  if(!window.becomingDesktop?.checkForUpdate)return;
  const btn=$('companion-update-check');
  if(btn){btn.disabled=true;btn.textContent='检查中…';}
  try{
    const res=await window.becomingDesktop.checkForUpdate();
    renderUpdateBox(res);
  }catch(e){
    toast(e?.message||'检查更新失败',{tone:'error'});
  }finally{
    if(btn){btn.disabled=false;btn.textContent='检查更新';}
  }
});

$('companion-open-downloads')?.addEventListener('click',()=>{
  const base=cloudConfigState?.update_server_url;
  if(base&&window.becomingDesktop?.openExternal)void window.becomingDesktop.openExternal(base+'/download');
});

function syncDesktopMaximizeButton(maximized){
  const btn=$('desktop-win-max');
  if(!btn)return;
  const isMax=Boolean(maximized);
  btn.setAttribute('aria-label',isMax?'还原窗口':'最大化');
  btn.title=isMax?'还原窗口':'最大化';
  btn.innerHTML=isMax
    ?'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="4.5" width="12" height="12" rx="1.6"/><path d="M17 17v1.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 5 18.5v-9A1.5 1.5 0 0 1 6.5 8H8"/></svg>'
    :'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5.5" y="5.5" width="13" height="13" rx="1.8"/></svg>';
}

if(window.becomingDesktop?.isDesktop){
  if(window.becomingDesktop.platform==='darwin'){
    document.documentElement.classList.add('desktop-macos-inset');
  }else{
    document.documentElement.classList.add('desktop-frameless');
    const controls=$('desktop-window-controls');
    if(controls)controls.hidden=false;
    $('desktop-win-min')?.addEventListener('click',()=>void window.becomingDesktop.windowMinimize?.());
    $('desktop-win-max')?.addEventListener('click',async()=>{
      const res=await window.becomingDesktop.windowToggleMaximize?.();
      if(res&&typeof res.maximized==='boolean')syncDesktopMaximizeButton(res.maximized);
    });
    $('desktop-win-close')?.addEventListener('click',()=>void window.becomingDesktop.windowClose?.());
    window.becomingDesktop.getWindowState?.().then(res=>{
      if(res&&typeof res.maximized==='boolean')syncDesktopMaximizeButton(res.maximized);
    }).catch(()=>{});
  }
}

if(window.becomingDesktop?.onDesktopEvent){
  window.becomingDesktop.onDesktopEvent(payload=>{
    if(!payload||typeof payload!=='object')return;
    if(payload.type==='open-companion')void openCompanionDialog();
    else if(payload.type==='today-review')void triggerCompanionPrompt('帮我看看我今天做了什么，做一个简洁真诚的今日复盘，并建议接下来最小的一步。',{autoSend:true});
    else if(payload.type==='goal-plan')void triggerCompanionPrompt('我想规划一个目标的达成路线，请你帮我拆解成阶段里程碑和今天就能开始的最小第一步：',{autoSend:false});
    else if(payload.type==='open-chat'){
      $('global-chat-button')?.click();
      if(!explorationId&&!workspaceScene&&!state.busy)void loadHistory({scroll:true});
    }
    else if(payload.type==='update-available'){
      toast(`发现 Becoming 新版本 v${payload.latest_version}，可在「设置」→「桌面陪伴与更新」中下载`,{tone:'success'});
    }
    else if(payload.type==='window-maximized'){
      syncDesktopMaximizeButton(payload.maximized);
    }
    else if(payload.type==='activity-updated'||payload.type==='tracking-changed')void refreshCompanionPulse();
  });
}

$('chat-file-upload-btn')?.addEventListener('click',()=>{
  if(state.busy||chatSwitching)return;
  $('chat-file-input')?.click();
});
$('chat-file-input')?.addEventListener('change',event=>{
  const input=event.currentTarget;
  if(input?.files?.length)void uploadSelectedFiles(input.files);
  input.value='';
});
{
  const shell=$('composer-shell');
  if(shell){
    let dragDepth=0;
    shell.addEventListener('dragenter',event=>{
      if(!event.dataTransfer?.types?.includes('Files'))return;
      event.preventDefault();
      dragDepth++;
      shell.classList.add('is-drag-over');
    });
    shell.addEventListener('dragover',event=>{
      if(!event.dataTransfer?.types?.includes('Files'))return;
      event.preventDefault();
      event.dataTransfer.dropEffect='copy';
    });
    shell.addEventListener('dragleave',()=>{
      dragDepth=Math.max(0,dragDepth-1);
      if(dragDepth===0)shell.classList.remove('is-drag-over');
    });
    shell.addEventListener('drop',event=>{
      dragDepth=0;
      shell.classList.remove('is-drag-over');
      if(!event.dataTransfer?.files?.length)return;
      event.preventDefault();
      void uploadSelectedFiles(event.dataTransfer.files);
    });
  }
}
$('message')?.addEventListener('paste',event=>{
  const files=event.clipboardData?.files;
  if(files&&files.length){
    event.preventDefault();
    void uploadSelectedFiles(files);
  }
});
$('file-preview-close')?.addEventListener('click',()=>{
  const dialog=$('file-preview-dialog');
  if(dialog)closeDialog(dialog);
});
$('file-preview-dialog')?.addEventListener('click',event=>{
  if(event.target===event.currentTarget)closeDialog(event.currentTarget);
});

resizeComposer();
syncArchiveDockVisibility();
syncLearningMergeButton();
void loadAvailableModels();
void loadChatArchives();
void refreshScheduleBadge();
void checkInitialExplorations();
void refreshCompanionPulse();
loadHistory({scroll:true}).then(()=>{
  if(explorationId&&location.hash==='#start'){
    history.replaceState(null,'',location.pathname+location.search);
    if(!state.turns.length&&!state.busy)sendMessage(MEANING_START);
  }
}).catch(error=>toast(error.message));
void updateStatus();
connectProactiveEventStream();
void sendPresencePing();
setInterval(()=>{void updateStatus();void refreshCompanionPulse();if(document.visibilityState==='visible')void sendPresencePing();},15000);
