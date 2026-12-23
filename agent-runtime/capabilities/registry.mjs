const NAME=/^[A-Za-z0-9_-]{1,64}$/;
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const jsonSize=value=>Buffer.byteLength(JSON.stringify(value));

function validateValue(schema,value,path='args'){
  if(!isObject(schema))throw Error('Invalid capability schema');
  if(value===null&&schema.nullable===true)return value;
  const rawType=schema.type;
  if(Array.isArray(rawType)){
    const errors=[];
    for(const candidate of rawType){
      try{return validateValue({...schema,type:candidate},value,path);}
      catch(e){errors.push(e.message);}
    }
    throw Error(errors.find(m=>!m.includes('expected '))||`Invalid arguments at ${path}: expected ${rawType.join(' or ')}`);
  }
  const type=rawType;
  const fail=reason=>{throw Error(`Invalid arguments at ${path}${reason?': '+reason:''}`);};
  if(type==='object'){
    if(!isObject(value))fail('expected object');
    const properties=schema.properties??{};
    if(!isObject(properties))throw Error('Invalid capability object schema');
    const required=schema.required??[];
    if(!Array.isArray(required)||required.some(k=>typeof k!=='string'))throw Error('Invalid capability required list');
    for(const key of required)if(!Object.hasOwn(value,key))fail(`missing required field "${key}"`);
    if(schema.additionalProperties!==true){
      const extra=Object.keys(value).filter(key=>!Object.hasOwn(properties,key));
      if(extra.length)fail(`unexpected field(s): ${extra.join(', ')}`);
    }
    for(const [key,item] of Object.entries(value))if(Object.hasOwn(properties,key))validateValue(properties[key],item,path+'.'+key);
    return value;
  }
  if(type==='array'){
    if(!Array.isArray(value))fail('expected array');
    if(schema.minItems!==undefined&&value.length<schema.minItems)fail(`length ${value.length} < minItems ${schema.minItems}`);
    if(schema.maxItems!==undefined&&value.length>schema.maxItems)fail(`length ${value.length} > maxItems ${schema.maxItems}`);
    if(schema.items)for(let i=0;i<value.length;i++)validateValue(schema.items,value[i],path+'['+i+']');
    return value;
  }
  if(type==='string'){
    if(typeof value!=='string')fail('expected string');
    if(schema.minLength!==undefined&&value.length<schema.minLength)fail(`length ${value.length} < minLength ${schema.minLength}`);
    if(schema.maxLength!==undefined&&value.length>schema.maxLength)fail(`length ${value.length} > maxLength ${schema.maxLength}`);
    if(schema.enum&&!schema.enum.includes(value))fail(`must be one of [${schema.enum.join(', ')}]`);
    return value;
  }
  if(type==='integer'){
    if(!Number.isSafeInteger(value))fail('expected integer');
    if(schema.minimum!==undefined&&value<schema.minimum)fail(`value ${value} < minimum ${schema.minimum}`);
    if(schema.maximum!==undefined&&value>schema.maximum)fail(`value ${value} > maximum ${schema.maximum}`);
    if(schema.enum&&!schema.enum.includes(value))fail(`must be one of [${schema.enum.join(', ')}]`);
    return value;
  }
  if(type==='number'){
    if(typeof value!=='number'||!Number.isFinite(value))fail('expected finite number');
    if(schema.minimum!==undefined&&value<schema.minimum)fail(`value ${value} < minimum ${schema.minimum}`);
    if(schema.maximum!==undefined&&value>schema.maximum)fail(`value ${value} > maximum ${schema.maximum}`);
    if(schema.enum&&!schema.enum.includes(value))fail(`must be one of [${schema.enum.join(', ')}]`);
    return value;
  }
  if(type==='boolean'){if(typeof value!=='boolean')fail('expected boolean');return value;}
  if(type==='null'){if(value!==null)fail('expected null');return value;}
  throw Error('Unsupported capability schema type: '+String(type));
}

function queryTerms(query){
  const terms=new Set((query.toLowerCase().match(/[a-z0-9_-]+/g)||[]));
  for(const run of query.match(/[\u3400-\u9fff]+/g)||[]){
    if(run.length<=2){
      terms.add(run);
      if(run.length===2){terms.add(run[0]);terms.add(run[1]);}
    }else{
      for(let i=0;i<run.length-1;i++)terms.add(run.slice(i,i+2));
    }
  }
  return [...terms].filter(term=>term.length>=1&&(/[\u3400-\u9fff]/.test(term)||term.length>1));
}

function canonicalArgsKey(name,rawArgs){
  try{
    const parsed=typeof rawArgs==='string'?(rawArgs.trim()?JSON.parse(rawArgs):{}):rawArgs;
    const sortKeys=v=>{
      if(Array.isArray(v))return v.map(sortKeys);
      if(isObject(v))return Object.fromEntries(Object.keys(v).sort().map(k=>[k,sortKeys(v[k])]));
      return v;
    };
    return name+'::'+JSON.stringify(sortKeys(parsed));
  }catch{
    return name+'::'+String(rawArgs||'');
  }
}

function truncateValue(val,maxStr=2000,maxArr=24,depth=0){
  if(depth>6)return '[nested]';
  if(typeof val==='string')return val.length>maxStr?val.slice(0,maxStr)+'…（已截断）':val;
  if(Array.isArray(val)){
    const sliced=val.slice(0,maxArr).map(item=>truncateValue(item,maxStr,maxArr,depth+1));
    if(val.length>maxArr)sliced.push(`…（共 ${val.length} 项，已截断）`);
    return sliced;
  }
  if(isObject(val)){
    const out={};
    for(const [k,v] of Object.entries(val))out[k]=truncateValue(v,maxStr,maxArr,depth+1);
    return out;
  }
  return val;
}

function compactEnvelope(envelope,maxBytes=44000){
  if(jsonSize(envelope)<=maxBytes)return envelope;
  let compacted={...envelope,truncated:true,result:truncateValue(envelope.result,1600,15)};
  if(jsonSize(compacted)<=maxBytes)return compacted;
  compacted={...envelope,truncated:true,result:truncateValue(envelope.result,600,8)};
  if(jsonSize(compacted)<=maxBytes)return compacted;
  return {ok:envelope.ok,truncated:true,result:{summary:JSON.stringify(envelope.result).slice(0,4000)+'…（结果过大已截断）'}};
}

function stripInternalSchemaFields(schema){
  if(!isObject(schema))return schema;
  const out={};
  for(const [k,v] of Object.entries(schema)){
    if(k==='nullable')continue;
    if(k==='properties'&&isObject(v)){
      out[k]=Object.fromEntries(Object.entries(v).map(([pk,pv])=>[pk,stripInternalSchemaFields(pv)]));
    }else if(k==='items'&&isObject(v)){
      out[k]=stripInternalSchemaFields(v);
    }else{
      out[k]=structuredClone(v);
    }
  }
  return out;
}

function sanitizeForLlmContext(name,execution){
  if(!execution||!execution.ok||!isObject(execution.result))return execution;
  // Strip UI-only blocks (already captured for frontend rendering) to avoid echoing kilobytes of JSON back to the model.
  const {blocks:ignoredBlocks,...rest}=execution.result;
  const truncatedFlag=execution.truncated?{truncated:true}:{};
  if(name==='propose_archive_card'){
    const {content:ignoredContent,...slim}=rest;
    return {ok:true,...truncatedFlag,result:slim};
  }
  const hasRest=Object.keys(rest).length>0;
  return {ok:true,...truncatedFlag,result:hasRest?rest:{rendered:true}};
}

function mergeUsage(acc,usage){
  if(!usage||typeof usage!=='object')return acc;
  const next=acc||{prompt_tokens:0,completion_tokens:0,total_tokens:0};
  const pt=Number(usage.prompt_tokens)||0;
  const ct=Number(usage.completion_tokens)||0;
  const tt=Number(usage.total_tokens)||(pt+ct);
  next.prompt_tokens+=pt;
  next.completion_tokens+=ct;
  next.total_tokens+=tt;
  const cached=Number(usage.prompt_tokens_details?.cached_tokens??usage.cached_tokens??0)||0;
  if(cached>0)next.cached_tokens=(next.cached_tokens||0)+cached;
  const reasoningTok=Number(usage.completion_tokens_details?.reasoning_tokens??0)||0;
  if(reasoningTok>0)next.reasoning_tokens=(next.reasoning_tokens||0)+reasoningTok;
  return next;
}

export class CapabilityRegistry{
  constructor({maxDiscovery=8}={}){
    this.tools=new Map();
    this.maxDiscovery=maxDiscovery;
    this.register({
      name:'discover_capabilities',
      description:'Discover additional tools when a required capability is not in the currently available list.',
      category:'system',
      parallelSafe:true,
      keywords:['discover','search tools','find tools','能力','工具','发现'],
      alwaysAvailable:true,
      parameters:{type:'object',properties:{query:{type:'string',minLength:2,maxLength:160}},required:['query'],additionalProperties:false},
      handler:({query},ctx)=>this.discover(query,{exclude:ctx?.activeNames,disabled:ctx?.disabledTools})
    });
  }
  register({name,description,parameters,handler,category='general',keywords=[],alwaysAvailable=false,parallelSafe=false,enabled=true,replace=false}){
    if(typeof name!=='string'||!NAME.test(name)||name==='discover_capabilities'&&this.tools.has(name))throw Error('Invalid or reserved capability name');
    if(typeof description!=='string'||!description.trim()||description.length>2048)throw Error('Invalid capability description');
    if(!isObject(parameters)||parameters.type!=='object'||typeof handler!=='function')throw Error('Invalid capability registration');
    if(!Array.isArray(keywords)||keywords.some(k=>typeof k!=='string'||k.length>80))throw Error('Invalid capability keywords');
    if(this.tools.has(name)&&!replace)throw Error('Capability already registered: '+name);
    this.tools.set(name,{name,description:description.trim(),parameters:structuredClone(parameters),handler,category,keywords:[...keywords],alwaysAvailable:!!alwaysAvailable,parallelSafe:!!parallelSafe,enabled:!!enabled});
    return this;
  }
  has(name){return this.tools.has(name)&&this.tools.get(name).enabled;}
  isParallelSafe(name){return Boolean(this.tools.get(name)?.parallelSafe);}
  list({enabledOnly=true}={}){
    return [...this.tools.values()].filter(item=>!enabledOnly||item.enabled).map(({name,description,parameters,category,keywords,alwaysAvailable,parallelSafe})=>({name,description,parameters:structuredClone(parameters),category,keywords:[...keywords],alwaysAvailable,parallelSafe}));
  }
  initialNames(disabledTools=null){
    return [...this.tools.values()].filter(item=>item.enabled&&item.alwaysAvailable&&(!disabledTools||!disabledTools.has(item.name))).map(item=>item.name);
  }
  toolSpecs(names){
    return names.map(name=>this.tools.get(name)).filter(item=>item?.enabled).map(item=>({type:'function',function:{name:item.name,description:item.description,parameters:stripInternalSchemaFields(item.parameters)}}));
  }
  discover(query,{exclude=null,disabled=null}={}){
    if(typeof query!=='string'||query.trim().length<2||query.length>160)throw Error('Invalid discovery query');
    const terms=queryTerms(query),matches=[];
    for(const item of this.tools.values()){
      if(!item.enabled||item.name==='discover_capabilities')continue;
      if(disabled&&disabled.has(item.name))continue;
      if(exclude&&exclude.has(item.name))continue;
      const haystack=[item.name,item.description,item.category,...item.keywords].join(' ').toLowerCase();
      let score=haystack.includes(query.toLowerCase())?10:0;
      for(const term of terms)if(haystack.includes(term))score+=1;
      if(score>0)matches.push({item,score});
    }
    matches.sort((a,b)=>b.score-a.score||a.item.name.localeCompare(b.item.name));
    const selected=matches.slice(0,this.maxDiscovery).map(x=>x.item);
    return {activate:selected.map(item=>item.name),capabilities:selected.map(({name,description,category})=>({name,description,category}))};
  }
  async execute(name,args,context={}){
    const item=this.tools.get(name);
    if(!item||!item.enabled)return {ok:false,error:'capability_unavailable'};
    if(context?.disabledTools?.has(name))return {ok:false,error:'capability_disabled_for_turn'};
    try{
      if(typeof args==='string')args=args.trim()?JSON.parse(args):{};
      validateValue(item.parameters,args);
      const result=await item.handler(args,{...context,capability:name,registry:this});
      return compactEnvelope({ok:true,result});
    }catch(error){
      return {ok:false,error:error?.message?.slice(0,300)||'capability_execution_failed'};
    }
  }
}

export async function runCapabilityLoop(model,messages,registry,{signal,onToken,onReasoning,onStatus,modelName=null,reasoningEffort=null,conversationId='default',disabledTools=null,maxRounds=10,maxCalls=16}={}){
  if(!model||typeof model.completeStructured!=='function'&&typeof model.streamStructured!=='function')throw Error('Model does not support structured tool calling');
  const context=messages.map(message=>({...message}));
  const disabled=disabledTools instanceof Set?disabledTools:(Array.isArray(disabledTools)?new Set(disabledTools):null);
  const active=new Set(registry.initialNames(disabled));
  const events=[],blocks=[];
  const seenCalls=new Map();
  let totalCalls=0,accumulatedText='',accumulatedReasoning='',totalUsage=null,limitHit=null;

  const invokeModel=async(specs,toolChoice,roundIdx)=>{
    onStatus?.({phase:'thinking',round:roundIdx+1});
    let roundText='',roundReasoningText='';
    const roundToken=chunk=>{
      if(!roundText&&accumulatedText){accumulatedText+='\n\n';onToken?.('\n\n');}
      roundText+=chunk;onToken?.(chunk);
    };
    const roundReasoning=chunk=>{
      if(!chunk)return;
      if(!roundReasoningText&&accumulatedReasoning){
        const sep=accumulatedReasoning.endsWith('\n\n')?'':(accumulatedReasoning.endsWith('\n')?'\n':'\n\n');
        if(sep){accumulatedReasoning+=sep;onReasoning?.(sep);}
      }else if(accumulatedReasoning.endsWith('**')&&chunk.startsWith('**')){
        accumulatedReasoning+='\n\n';onReasoning?.('\n\n');
      }
      const normalized=chunk.replace(/\*\*\*\*/g,'**\n\n**');
      roundReasoningText+=normalized;
      accumulatedReasoning+=normalized;
      onReasoning?.(normalized);
    };
    const callOptions={tools:specs,tool_choice:toolChoice,signal,...(modelName?{model:modelName}:{}),...(reasoningEffort?{reasoningEffort}:{})};
    const response=typeof model.streamStructured==='function'
      ?await model.streamStructured(context,{...callOptions,onToken:roundToken,onReasoning:roundReasoning})
      :await model.completeStructured(context,callOptions);
    totalUsage=mergeUsage(totalUsage,response.usage);
    if(response.reasoning&&!response.streamed)roundReasoning(response.reasoning);
    if(response.text){
      if(!response.streamed){if(accumulatedText){accumulatedText+='\n\n';onToken?.('\n\n');}onToken?.(response.text);}
      accumulatedText+=response.text;
    }
    return response;
  };

  const finalize=(rounds)=>{
    const answer=accumulatedText.trim();
    if(!answer)return null;
    const leading=accumulatedText.length-accumulatedText.trimStart().length;
    const placed=blocks.map(block=>Number.isInteger(block.text_offset)?{...block,text_offset:Math.max(0,Math.min(answer.length,block.text_offset-leading))}:block);
    return {answer,reasoning:accumulatedReasoning.trim()||null,events,blocks:placed,tool_calls:totalCalls,rounds,usage:totalUsage};
  };

  const runSingleCall=async(call,round)=>{
    const name=call.function.name;
    if(totalCalls>=maxCalls){
      limitHit='call';
      return {call,name,execution:{ok:false,error:'tool_call_budget_exhausted',hint:'Tool call budget reached. Synthesize your final answer now using the information already gathered.'},skipped:true};
    }
    totalCalls++;
    const key=canonicalArgsKey(name,call.function.arguments);
    const prevCount=seenCalls.get(key)||0;
    if(prevCount>=2){
      return {call,name,execution:{ok:false,error:'duplicate_tool_call_blocked',hint:`Repeated identical call to ${name} blocked to prevent looping. Proceed with available information or try different arguments.`},skipped:true};
    }
    seenCalls.set(key,prevCount+1);
    onStatus?.({phase:'executing',tool:name,round:round+1});
    let execution;
    if(!active.has(name)){
      execution={ok:false,error:'capability_not_activated',hint:`Tool "${name}" is not activated yet. Call discover_capabilities with a relevant query first.`};
    }else{
      try{
        execution=await registry.execute(name,call.function.arguments,{signal,conversationId,round,callId:call.id,activeNames:active,disabledTools:disabled});
      }catch{
        execution={ok:false,error:'capability_execution_failed'};
      }
    }
    return {call,name,execution,skipped:false};
  };

  for(let round=0;round<maxRounds;round++){
    const specs=registry.toolSpecs([...active]);
    const response=await invokeModel(specs,'auto',round);
    const calls=response.tool_calls??[];
    if(!calls.length){
      const done=finalize(round+1);
      if(!done)throw Error('Model returned neither text nor tool calls');
      return done;
    }
    context.push({role:'assistant',content:response.text||null,tool_calls:calls});

    // Execute batch: parallelize when all calls are read-only/parallelSafe (and budget allows), else run sequentially.
    const canParallel=calls.length>1&&calls.length<=6&&calls.every(c=>active.has(c.function.name)&&registry.isParallelSafe(c.function.name))&&(totalCalls+calls.length<=maxCalls);
    let outcomes;
    if(canParallel){
      outcomes=await Promise.all(calls.map(call=>runSingleCall(call,round)));
    }else{
      outcomes=[];
      for(const call of calls)outcomes.push(await runSingleCall(call,round));
    }

    for(const {call,name,execution} of outcomes){
      const result=execution.result;
      if(Array.isArray(result?.activate))for(const item of result.activate)if(registry.has(item)&&(!disabled||!disabled.has(item)))active.add(item);
      if(Array.isArray(result?.blocks))for(const block of result.blocks){
        const {text_offset:ignored,...safeBlock}=block;
        blocks.push(accumulatedText.trim()?{...safeBlock,text_offset:accumulatedText.trimEnd().length}:safeBlock);
      }
      events.push({name,status:execution.ok?'completed':'failed',result:execution.ok?result:null,error:execution.ok?null:execution.error,call_id:call.id});
      const llmPayload=sanitizeForLlmContext(name,execution);
      context.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(llmPayload)});
    }

    // If budget is exhausted or this was the final round, force one tool-free synthesis turn while keeping active specs + tool_choice:'none' (OpenAI-compatible & cache-friendly).
    if(limitHit==='call'||round===maxRounds-1){
      context.push({role:'user',content:'工具调用已达到本轮上限，请不再调用工具，直接基于已有结果给出清晰完整的最终答复。'});
      const activeSpecs=registry.toolSpecs([...active]);
      const synth=await invokeModel(activeSpecs,'none',round+1);
      const done=finalize(round+2);
      if(done&&!synth.tool_calls?.length&&Boolean(synth.text?.trim()))return done;
      throw Error(limitHit==='call'?'Capability tool-call limit reached':'Capability tool-call round limit reached');
    }
  }
  throw Error('Capability tool-call round limit reached');
}
