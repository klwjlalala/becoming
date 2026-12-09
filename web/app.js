const $ = id => document.getElementById(id);
const welcomeNode = $('welcome');
const explorationId=new URLSearchParams(location.search).get('exploration');
let workspaceScene=null,workspaceContext=null,chatSwitching=false,historyGeneration=0;
const drafts=new Map();
const explorationPath=path=>{const scoped=/^\/api\/(?:history|search|requests\/|chat\/)/.test(path);const key=explorationId?'exploration':workspaceScene&&scoped?'scene':null;return key?path+(path.includes('?')?'&':'?')+key+'='+encodeURIComponent(explorationId||workspaceScene):path;};
const scopeKey=()=>explorationId||workspaceScene||'default';
const goExploration=(id,start=false)=>{if(!explorationId)sessionStorage.setItem('becoming-exploration-return',document.documentElement.dataset.space==='chat'?'chat':(localStorage.getItem('becoming-section')||'future'));location.href='/?exploration='+encodeURIComponent(id)+(start?'#start':'');};
const returnFromExploration=()=>{const section=sessionStorage.getItem('becoming-exploration-return');location.href=section&&section!=='chat'?'/?section='+encodeURIComponent(section):'/?chat=1';};
const MEANING_START='开始人生意义探索';
const state = {turns:[],before:null,hasMore:false,pendingGrowth:null,busy:false,controller:null,demo:false};

function toast(message){
  const node=$('toast');node.textContent=message;node.classList.add('visible');
  clearTimeout(toast.timer);toast.timer=setTimeout(()=>node.classList.remove('visible'),2600);
}
async function api(path,options={}){
  const response=await fetch(explorationPath(path),options),data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||'请求失败，请稍后重试');
  return data;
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
      const pre=document.createElement('pre'),code=document.createElement('code');if(language)code.dataset.language=language;code.textContent=parts.join('\n');pre.append(code);root.append(pre);continue;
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
function renderChartBlock(block){
  const labels=Array.isArray(block.labels)?block.labels:[],values=Array.isArray(block.values)?block.values:[];
  if(!labels.length||labels.length!==values.length||values.some(value=>typeof value!=='number'||!Number.isFinite(value)||value<0))return null;
  const figure=document.createElement('figure');figure.className='agent-chart-card';
  if(block.title){const title=document.createElement('figcaption');title.className='agent-chart-title';title.textContent=block.title;figure.append(title);}
  const svg=svgNode('svg',{viewBox:'0 0 680 340',role:'img','aria-label':block.title||'数据图表',class:'agent-chart-svg'});
  const type=block.chartType||'bar',max=Math.max(...values,1),left=54,right=22,top=24,bottom=70,width=680-left-right,height=340-top-bottom;
  if(type==='pie'){
    const total=values.reduce((a,b)=>a+b,0)||1,cx=245,cy=165,r=118;let angle=-Math.PI/2;
    values.forEach((value,index)=>{
      const next=angle+Math.PI*2*value/total,x1=cx+r*Math.cos(angle),y1=cy+r*Math.sin(angle),x2=cx+r*Math.cos(next),y2=cy+r*Math.sin(next),large=next-angle>Math.PI?1:0;
      const path=svgNode('path',{d:`M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`,class:'agent-chart-slice',style:`--slice-index:${index}`});
      svg.append(path);angle=next;
    });
    const legend=svgNode('g',{class:'agent-chart-legend'});
    labels.forEach((label,index)=>{
      const y=70+index*34,swatch=svgNode('rect',{x:430,y:y-12,width:13,height:13,rx:3,class:'agent-chart-swatch',style:`--slice-index:${index}`}),text=svgNode('text',{x:452,y,class:'agent-chart-label'});
      text.textContent=label+' · '+values[index];legend.append(swatch,text);
    });svg.append(legend);
  }else{
    for(let tick=0;tick<=4;tick++){
      const y=top+height*(tick/4),line=svgNode('line',{x1:left,y1:y,x2:left+width,y2:y,class:'agent-chart-gridline'}),label=svgNode('text',{x:left-10,y:y+4,'text-anchor':'end',class:'agent-chart-axis-label'});
      label.textContent=String(Math.round(max*(1-tick/4)));svg.append(line,label);
    }
    const points=values.map((value,index)=>({x:left+width*((index+.5)/values.length),y:top+height*(1-value/max),value}));
    if(type==='line'){
      const path=svgNode('polyline',{points:points.map(p=>p.x+','+p.y).join(' '),class:'agent-chart-line'});svg.append(path);
      points.forEach(point=>svg.append(svgNode('circle',{cx:point.x,cy:point.y,r:5,class:'agent-chart-point'})));
    }else{
      const slot=width/values.length,barWidth=Math.min(64,slot*.58);
      points.forEach(point=>svg.append(svgNode('rect',{x:point.x-barWidth/2,y:point.y,width:barWidth,height:top+height-point.y,rx:5,class:'agent-chart-bar'})));
    }
    points.forEach((point,index)=>{
      const valueLabel=svgNode('text',{x:point.x,y:point.y-9,'text-anchor':'middle',class:'agent-chart-value'});valueLabel.textContent=String(point.value);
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
function renderContentBlocks(container,blocks=[]){
  for(const block of blocks){
    if(!block||typeof block!=='object')continue;
    if(block.type==='chart'){
      const chart=renderChartBlock(block);if(chart)container.append(chart);
    }else if(block.type==='diagram'){
      const diagram=renderDiagramBlock(block);if(diagram)container.append(diagram);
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
function withoutImageLinks(text,blocks){
  const ids=new Set(blocks.filter(b=>b?.type==='image'&&typeof b.asset_id==='string').map(b=>b.asset_id));
  return text.replace(/!\[[^\]]*\]\(asset:\/\/([^)]+)\)/g,(all,id)=>ids.has(id)?'':all).trim();
}
function plainSnippet(text){
  return String(text||'').replace(/!\[[^\]]*\]\([^)]+\)/g,'').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/(\*\*|__|~~|`)/g,'').replace(/(^|\n)\s*#{1,6}\s+/g,'$1').replace(/\s+/g,' ').trim();
}
function renderAssistantContent(container,text,blocks=[]){
  const placed=[],trailing=[];
  for(const block of blocks){
    const offset=block?.text_offset;
    // Split only at a paragraph boundary, never inside a fenced code block.
    const boundary=Number.isInteger(offset)&&offset>0&&offset<text.length&&/^\s*\n\s*\n/.test(text.slice(offset));
    const prefix=boundary?text.slice(0,offset):'';
    const insideFence=boundary&&(prefix.match(/^\s*```/gm)||[]).length%2!==0;
    if(boundary&&!insideFence)placed.push(block);else trailing.push(block);
  }
  placed.sort((a,b)=>a.text_offset-b.text_offset);
  let cursor=0;
  for(const block of placed){
    const segment=text.slice(cursor,block.text_offset).trim();
    const clean=withoutImageLinks(segment,blocks);if(clean)container.append(renderMarkdown(clean));
    renderContentBlocks(container,[block]);cursor=block.text_offset;
  }
  const rest=text.slice(cursor).trim();
  const clean=withoutImageLinks(rest,blocks);if(clean)container.append(renderMarkdown(clean));
  renderContentBlocks(container,trailing);
}
function openFragmentEditor({text='',source_role='note',source_turn_id=null,id=null,record_kind='fragment'}={}){
  const dialog=$('fragment-dialog'),form=$('fragment-form'),input=$('fragment-text'),button=form.querySelector('[type=submit]');
  if(!id)delete form.dataset.idempotencyKey;
  if(dialog.open||button.disabled)return;
  $('fragment-heading').textContent=id?(record_kind==='review'?'编辑回顾':record_kind==='goal_closure'?'编辑结语':'编辑片段'):record_kind==='review'?'留存这次回顾':source_role==='note'?'随手一念':'留存为片段';
  $('fragment-source').textContent=record_kind==='review'?'来自历史回看 · 整理为一份阶段小结':record_kind==='goal_closure'?'来自目标收尾时的个人结语':source_role==='assistant'?'源自一次回应 · 可整理后留存':source_role==='user'?'源自你的表达 · 可整理后留存':'只记录此刻的想法，不发起对话';
  input.value=text;dialog.showModal();input.focus({preventScroll:true});
  form.onsubmit=async event=>{
    event.preventDefault();const content=input.value.trim();
    if(!content||content.length>4000){toast('请输入 1–4000 字的片段');return;}
    button.disabled=true;
    try{
      const idempotencyKey=id?null:(form.dataset.idempotencyKey||(form.dataset.idempotencyKey=crypto.randomUUID()));
      const headers={'Content-Type':'application/json'};if(idempotencyKey)headers['Idempotency-Key']=idempotencyKey;
      await api('/api/fragments'+(id?'/'+encodeURIComponent(id):''),{method:id?'PATCH':'POST',headers,body:JSON.stringify(id?{text:content}:{text:content,source_role,source_turn_id,record_kind})});
      dialog.close();toast('已记入过去');window.dispatchEvent(new Event('becoming:fragments-changed'));
    }catch(error){toast(error.message);}finally{button.disabled=false;}
  };
}
$('fragment-close').addEventListener('click',()=>$('fragment-dialog').close());
window.addEventListener('becoming:edit-fragment',event=>openFragmentEditor(event.detail));
function createMessage(role,text,turnId=null,createdAt=null,contentBlocks=[]){
  const row=document.createElement('article');row.className='message-row '+role;
  if(turnId)row.dataset.turnId=turnId;
  const avatar=document.createElement('div');avatar.className='message-avatar '+(role==='assistant'?'assistant-avatar':'user-avatar');
  if(role==='assistant')avatar.innerHTML='<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21v-8"/><path d="M12 13C6 13 4 9 4 5c4 0 8 2 8 8Z"/><path d="M12 15c0-5 3-8 8-9 0 5-2 9-8 9Z"/></svg>';
  else avatar.textContent='你';
  const body=document.createElement('div');body.className='message-body';
  const meta=document.createElement('div');meta.className='message-meta';
  const name=document.createElement('span');name.className='message-name';name.textContent=role==='assistant'?'回应':'你';
  const time=document.createElement('time');time.className='message-time';time.textContent=formatTime(createdAt);
  meta.append(name,time);
  const bubble=document.createElement('div');bubble.className='message-bubble';bubble.dataset.copyText=text||'';
  if(role==='assistant'){renderAssistantContent(bubble,text||'',contentBlocks);}else bubble.textContent=text||'';
  body.append(meta,bubble);
  const actions=document.createElement('div');actions.className='message-actions';
  if(role==='assistant'){
    actions.append(makeButton('复制','message-action',async()=>{
      try{await navigator.clipboard.writeText(bubble.dataset.copyText||bubble.textContent);toast('已复制回复');}
      catch{toast('当前环境无法访问剪贴板');}
    }));
  }
  if(turnId&&text){
    actions.append(makeButton('留存为片段','message-action',()=>{
      const selection=window.getSelection(),selected=selection?.anchorNode&&bubble.contains(selection.anchorNode)&&bubble.contains(selection.focusNode)?selection.toString().trim():'';
      openFragmentEditor({text:selected||text,source_role:role,source_turn_id:turnId});
    }));
  }
  if(role==='assistant'&&turnId&&text&&workspaceScene?.startsWith('review:')){
    actions.append(makeButton('留存这次回顾','message-action',()=>openFragmentEditor({text,source_role:'assistant',source_turn_id:turnId,record_kind:'review'})));
  }
  if(role==='assistant'&&turnId&&text&&(workspaceScene?.startsWith('goal:')||workspaceScene?.startsWith('learning:'))){
    const type=workspaceScene.startsWith('goal:')?'action':'notes';
    actions.append(makeButton(type==='action'?'采纳为下一步':'收进笔记','message-action',()=>{
      const selection=window.getSelection(),selected=selection?.anchorNode&&bubble.contains(selection.anchorNode)&&bubble.contains(selection.focusNode)?selection.toString().trim():'';
      window.dispatchEvent(new CustomEvent('becoming:collect-reply',{detail:{type,text:selected||text,scene:workspaceScene}}));
    }));
    if(type==='action')actions.append(makeButton('收入过程记录','message-action',()=>window.dispatchEvent(new CustomEvent('becoming:collect-reply',{detail:{type:'reflection',text,scene:workspaceScene}}))));
  }
  body.append(actions);
  if(role==='assistant')row.append(avatar,body);else row.append(body,avatar);
  return {row,bubble,meta,actions};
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
  actions.append(makeButton('暂不处理','subtle-button',()=>sendMessage('/cancel')));
  actions.append(makeButton('确认保存','primary-small',()=>sendMessage('/confirm '+pending.token)));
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
function renderTurn(turn,container,pending=null){
  const group=document.createElement('div');group.className='turn-group';group.dataset.turnId=turn.id;
  const user=createMessage('user',turn.user,turn.id,turn.created_at);
  let assistantText=turn.assistant||'';
  if(assistantText.startsWith('尚未保存。请核对以下变更：'))assistantText=pending?'我整理了一项变更，先请你确认。':'有一项变更等待确认，但当前确认状态不可用，请重新发起请求。';
  if(assistantText.startsWith('已保存变更：'))assistantText='已保存这项变更。';
  const assistant=createMessage('assistant',assistantText,turn.id,turn.created_at,turn.content_blocks||[]);
  group.append(user.row,assistant.row);
  if(pending){const card=renderGrowthCard(pending);if(card)group.append(card);}
  container.append(group);return group;
}
// Keep the latest reply visible as the chat becomes measurable or late content
// changes its height. Browsing older messages/search results explicitly opts out.
const historyPanel=$('history');
let followLatest=false,lastPinnedTop=0;
function jumpToLatest(){
  if(!followLatest||!historyPanel.clientHeight)return;
  historyPanel.scrollTo({top:historyPanel.scrollHeight,behavior:'instant'});
  lastPinnedTop=historyPanel.scrollTop;
}
function followLatestMessage(){
  followLatest=true;jumpToLatest();
}
function stopFollowingLatest(){followLatest=false;}
const historyLayout=new ResizeObserver(jumpToLatest);
function observeHistoryLayout(){
  historyLayout.disconnect();historyLayout.observe(historyPanel);
  for(const child of historyPanel.children)historyLayout.observe(child);
}
historyPanel.addEventListener('scroll',()=>{
  if(!historyPanel.clientHeight)return;
  const max=Math.max(0,historyPanel.scrollHeight-historyPanel.clientHeight);
  if(followLatest&&historyPanel.scrollTop<Math.min(lastPinnedTop,max)-2)stopFollowingLatest();
  else if(followLatest)lastPinnedTop=historyPanel.scrollTop;
},{passive:true});
historyPanel.addEventListener('load',jumpToLatest,true);
function renderHistory(turns,{pending=null,highlightId=null,keepScroll=false}={}){
  const history=$('history'),welcome=welcomeNode,oldHeight=history.scrollHeight,oldTop=history.scrollTop;
  if(highlightId||keepScroll)stopFollowingLatest();
  history.replaceChildren();
  if(!turns.length){if(workspaceScene){const empty=document.createElement('p');empty.className='scene-empty';empty.textContent='开始这次探讨';history.append(empty);welcome.hidden=true;}else{welcome.hidden=false;history.append(welcome);}}
  else welcome.hidden=true;
  let lastDate='';
  turns.forEach((turn,index)=>{
    lastDate=appendDateIfNeeded(history,turn,lastDate);
    renderTurn(turn,history,index===turns.length-1?pending:null);
  });
  $('load-older').hidden=!state.hasMore||state.demo;
  if(highlightId){
    const target=history.querySelector('[data-turn-id="'+CSS.escape(highlightId)+'"]');
    if(target){target.classList.add('highlighted');target.scrollIntoView({block:'center',behavior:'smooth'});}
  }else if(keepScroll)history.scrollTo({top:oldTop+(history.scrollHeight-oldHeight),behavior:'instant'});
  else followLatestMessage();
  observeHistoryLayout();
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
  const scope=scopeKey();
  const button=$('load-older');button.disabled=true;
  const previousHeight=$('history').scrollHeight,previousTop=$('history').scrollTop;
  try{
    const page=await api('/api/history?before='+encodeURIComponent(state.before));
    if(scope!==scopeKey())return;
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
function createPendingGroup(text){
  welcomeNode.hidden=true;
  if(!welcomeNode.isConnected)$('history').append(welcomeNode);
  const group=document.createElement('div');group.className='turn-group pending-group';
  const user=createMessage('user',text,null,new Date().toISOString());
  const assistant=createMessage('assistant','正在认真组织回复…',null,new Date().toISOString());
  assistant.bubble.classList.add('streaming-placeholder');
  group.append(user.row,assistant.row);$('history').append(group);historyLayout.observe(group);followLatestMessage();
  return {group,assistant};
}
function addRetry(assistant,text,requestId,group,statusLabel,context=null){
  assistant.actions.replaceChildren();assistant.meta.querySelector('.message-time').textContent=statusLabel;
  assistant.actions.append(makeButton('重试','message-action retry-action',()=>runRequest(text,requestId,group,assistant,context)));
}
async function runRequest(text,requestId,group,assistant,context=null){
  if(state.busy)return;
  state.busy=true;state.controller=new AbortController();
  $('send-button').hidden=true;$('stop-button').hidden=false;$('message').disabled=true;
  group.querySelector('.stream-interruption')?.remove();
  assistant.bubble.textContent='';assistant.bubble.classList.add('streaming-placeholder');
  assistant.meta.querySelector('.message-time').textContent='正在回复';
  try{
    const response=await fetch(explorationPath('/api/chat/stream'),{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({text,request_id:requestId,...(context?{context}:{})}),signal:state.controller.signal
    });
    if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.error||'发送失败');}
    const turn=await consumeStream(response,(name,payload)=>{
      if(name==='token'){assistant.bubble.classList.remove('streaming-placeholder');assistant.bubble.textContent+=payload.text||'';jumpToLatest();}
    });
    await loadHistory({scroll:true});
    void updateStatus();
    if(turn.pending_growth)toast('有一项变更等待你确认');
    if(turn.event?.context_degraded)toast('本轮回复可能缺少部分个人历史背景');
    if(turn.event?.errors?.includes('confirmation_failed'))toast('本轮个人理解确认未能完成，请稍后重试');
  }catch(error){
    const saved=await api('/api/requests/'+encodeURIComponent(requestId)).catch(()=>({turn:null}));
    if(saved.turn)await loadHistory({scroll:true});
    else{
      assistant.bubble.classList.remove('streaming-placeholder');
      const stopped=error?.name==='AbortError';
      if(!assistant.bubble.textContent)assistant.bubble.textContent=stopped?'已停止回复，本轮内容未保存。':'这次没有成功获取回复。';
      else{
        const notice=document.createElement('div');notice.className='stream-interruption';
        notice.textContent=stopped?'回复已停止，以上内容未保存。':'回复中断，以上内容未保存。';
        assistant.bubble.after(notice);
      }
      addRetry(assistant,text,requestId,group,stopped?'已停止 · 未保存':'发送失败 · 未保存',context);
      toast(stopped?'已停止生成':error.message);
    }
  }finally{
    state.busy=false;state.controller=null;$('message').disabled=false;
    $('stop-button').hidden=true;$('send-button').hidden=false;updateSendState();$('message').focus({preventScroll:true});
  }
}
function sendMessage(raw,context=null){
  const text=(raw??$('message').value).trim();if(!text||state.busy||chatSwitching)return;
  context=context??workspaceContext;
  if(explorationId&&!state.turns.length&&text!==MEANING_START){toast('请先开始人生意义探索');return;}
  if(state.demo){state.demo=false;$('demo-notice').hidden=true;$('history').replaceChildren();}
  $('message').value='';resizeComposer();
  const requestId=crypto.randomUUID(),pending=createPendingGroup(text);
  return runRequest(text,requestId,pending.group,pending.assistant,context);
}
function updateSendState(){
  const hasText=$('message').value.trim().length>0;
  $('send-button').disabled=!hasText||state.busy||chatSwitching;
  $('char-count').textContent=$('message').value.length+' / 16000';
}
function resizeComposer(){
  const input=$('message');input.style.height='auto';input.style.height=Math.min(input.scrollHeight,180)+'px';updateSendState();jumpToLatest();
}
function setTheme(theme){
  document.documentElement.dataset.theme=theme;localStorage.setItem('becoming-theme',theme);
  const button=$('theme-toggle');
  if(button){
    const label=theme==='dark'?'切换浅色模式':'切换深色模式';
    button.setAttribute('aria-label',label);button.title=label;
    button.querySelector('svg').innerHTML=theme==='dark'?'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>':'<path d="M20.5 15.5A8.5 8.5 0 0 1 8.5 3.5 8.5 8.5 0 1 0 20.5 15.5Z"/>';
  }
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
async function updateStatus(){
  const warning=$('connection-warning');
  try{
    await api('/api/status');
    if(warning)warning.hidden=true;
  }catch{
    if(warning){warning.textContent='本地服务暂不可用';warning.hidden=false;}
  }
}
async function searchHistory(){
  const q=$('search-query').value.trim();
  if(!q){$('search-summary').textContent='请输入要搜索的关键词';return;}
  $('search-summary').textContent='正在搜索…';$('search-results').replaceChildren();
  const params=new URLSearchParams({q});
  if($('search-from').value)params.set('from',$('search-from').value);
  if($('search-to').value)params.set('to',$('search-to').value);
  try{
    const {results}=await api('/api/search?'+params.toString());
    $('search-summary').textContent=results.length?'找到 '+results.length+' 条相关记录':'没有找到相关记录';
    for(const result of results){
      const button=document.createElement('button');button.type='button';button.className='search-result';
      const snippet=document.createElement('span');snippet.className='search-result-snippet';
      const query=q.toLocaleLowerCase(),text=(result.user||'').toLocaleLowerCase().includes(query)?result.user:result.assistant;
      const plain=plainSnippet(text);snippet.textContent=plain.length>150?plain.slice(0,150)+'…':plain;
      const meta=document.createElement('small');meta.textContent=dateLabel(result.created_at)+' · '+formatTime(result.created_at);
      button.append(snippet,meta);
      button.addEventListener('click',async()=>{
        $('search-dialog').close();
        try{await loadHistory({scroll:false,around:result.id});}catch(error){toast(error.message);}
      });
      $('search-results').append(button);
    }
  }catch(error){$('search-summary').textContent=error.message;}
}

async function openExplorations(){
  if(state.busy){toast('请先结束或停止当前回复');return;}
  const list=$('exploration-list');list.textContent='正在读取历史探索…';
  $('exploration-dialog').showModal();
  try{
    const {explorations}=await api('/api/meaning-explorations');
    list.replaceChildren();
    for(const item of explorations){
      const button=makeButton('人生意义探索 · '+dateLabel(item.created_at)+' · '+item.turn_count+' 轮交流','search-result',()=>goExploration(item.id));
      list.append(button);
    }
    if(!explorations.length)list.textContent='暂无历史探索';
  }catch(error){list.textContent=error.message;}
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
$('exploration-close').addEventListener('click',()=>$('exploration-dialog').close());
$('exploration-new').addEventListener('click',newExploration);
$('exploration-back').addEventListener('click',()=>{if(state.busy){toast('请先停止当前回复');return;}returnFromExploration();});
$('meaning-first').addEventListener('click',()=>explorationId?sendMessage(MEANING_START):newExploration());
$('meaning-skip').addEventListener('click',()=>{if(explorationId){returnFromExploration();return;}localStorage.setItem('becoming-meaning-intro-skipped','1');$('meaning-intro').hidden=true;$('message').focus();});
if(explorationId){
  $('chat-context-label').textContent='人生意义探索';
  $('exploration-back').hidden=false;
  welcomeNode.querySelector('h2').textContent='开始这一次探索';
  welcomeNode.querySelector('.welcome-description').textContent='从日常生活出发，慢慢认识自己。你可以随时暂停，返回聊聊。';
  welcomeNode.querySelector('.starter-prompts').hidden=true;
  $('demo-open').hidden=true;
  $('meaning-skip').textContent='返回聊聊';
}else if(localStorage.getItem('becoming-meaning-intro-skipped')==='1')$('meaning-intro').hidden=true;

$('chat-form').addEventListener('submit',event=>{event.preventDefault();sendMessage();});
async function selectChat(scene,context){
  if(explorationId)return true;
  if(state.busy||chatSwitching){toast('请先结束或停止当前回复');return false;}
  if(scene===workspaceScene){workspaceContext=context;return true;}
  chatSwitching=true;updateSendState();
  const oldScene=workspaceScene,oldContext=workspaceContext;
  try{
    if(scene){
      const response=await fetch('/api/workspace-conversations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scene})});
      if(!response.ok)throw Error('无法打开此工作台对话');
    }
    drafts.set(scopeKey(),$('message').value);
    workspaceScene=scene;workspaceContext=context;state.demo=false;$('demo-notice').hidden=true;
    await loadHistory({scroll:true});
    $('message').value=drafts.get(scopeKey())||'';resizeComposer();
    return true;
  }catch(error){workspaceScene=oldScene;workspaceContext=oldContext;toast(error.message);return false;}
  finally{chatSwitching=false;updateSendState();}
}
window.addEventListener('becoming:select-chat',event=>{event.detail.promise=selectChat(event.detail.scene??null,event.detail.context??null);});
window.addEventListener('becoming:send-message',event=>{const text=event.detail?.text;if(typeof text==='string'&&text.trim())sendMessage(text,event.detail?.context??null);});
$('message').addEventListener('input',resizeComposer);
$('message').addEventListener('keydown',event=>{
  if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();sendMessage();}
});
$('stop-button').addEventListener('click',()=>state.controller?.abort());
$('load-older').addEventListener('click',()=>void loadOlder());
$('search-open').addEventListener('click',()=>{$('search-dialog').showModal();$('search-query').focus();});
$('search-close').addEventListener('click',()=>$('search-dialog').close());
$('search-form').addEventListener('submit',event=>{event.preventDefault();void searchHistory();});
$('demo-open').addEventListener('click',showDemo);
$('demo-exit').addEventListener('click',()=>{state.demo=false;$('demo-notice').hidden=true;void loadHistory({scroll:true});});
document.querySelectorAll('[data-prompt]').forEach(button=>button.addEventListener('click',()=>{
  $('message').value=button.dataset.prompt;resizeComposer();$('message').focus();
}));
document.querySelectorAll('[data-nav]').forEach(button=>button.addEventListener('click',()=>{
  window.dispatchEvent(new CustomEvent('becoming:navigate',{detail:{section:button.dataset.nav}}));
}));
$('global-chat-button').addEventListener('click',()=>window.dispatchEvent(new CustomEvent('becoming:toggle-chat')));
async function readModelStatus(){
  const node=$('settings-model-status');node.textContent='正在读取状态…';
  try{const {gateway_reachable,model_configured}=await api('/api/model-status');node.textContent=!gateway_reachable?'模型网关未连通':model_configured===true?'网关已连通，模型已配置（尚未验证实际调用）':model_configured===false?'网关已连通，模型未配置':'网关已连通，模型配置状态未知';}
  catch{node.textContent='本地服务暂不可用';}
}
$('settings-button').addEventListener('click',()=>{$('settings-dialog').showModal();void readModelStatus();});
$('settings-model-test').addEventListener('click',async()=>{
  const button=$('settings-model-test'),node=$('settings-model-status');button.disabled=true;node.textContent='正在测试模型…';
  try{const result=await api('/api/model-test',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});node.textContent=result.ok?'模型实际调用成功':'模型测试失败，请检查配置与额度';}
  catch{node.textContent='模型测试失败';}finally{button.disabled=false;}
});
$('settings-clear-chat').addEventListener('click',async()=>{
  if(state.busy||chatSwitching){toast('请先结束或停止当前回复');return;}
  if(!confirm('确定清空日常聊聊记录？仅来源于该会话的记忆与个人理解可能被一并删除。此操作不可撤销。'))return;
  const button=$('settings-clear-chat');button.disabled=true;
  try{await api('/api/local-data/daily-chat',{method:'DELETE'});drafts.delete('default');if(!workspaceScene){$('message').value='';resizeComposer();await loadHistory({scroll:true});}toast('日常聊聊记录已清空');}
  catch(error){toast(error.message);}finally{button.disabled=false;}
});
$('settings-close').addEventListener('click',()=>$('settings-dialog').close());
$('record-edit-close').addEventListener('click',()=>$('record-edit-dialog').close());
for(const dialog of document.querySelectorAll('dialog.search-dialog')){
  let outside=false;
  dialog.addEventListener('pointerdown',event=>{outside=event.target===dialog;});
  dialog.addEventListener('click',event=>{if(outside&&event.target===dialog)dialog.close();outside=false;});
}
window.addEventListener('becoming:chat-visible',()=>{
  resizeComposer();followLatestMessage();observeHistoryLayout();
  requestAnimationFrame(jumpToLatest);
});
window.addEventListener('becoming:return-exploration',()=>{if(state.busy){toast('请先停止当前回复');return;}returnFromExploration();});
window.addEventListener('becoming:start-exploration',()=>void newExploration());

$('theme-toggle').addEventListener('click',()=>setTheme(document.documentElement.dataset.theme==='dark'?'light':'dark'));
setTheme(localStorage.getItem('becoming-theme')||'light');
resizeComposer();
loadHistory({scroll:true}).then(()=>{
  if(explorationId&&location.hash==='#start'){
    history.replaceState(null,'',location.pathname+location.search);
    if(!state.turns.length&&!state.busy)sendMessage(MEANING_START);
  }
}).catch(error=>toast(error.message));
void updateStatus();
setInterval(()=>void updateStatus(),15000);
