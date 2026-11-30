import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {Gateway,Agent} from '../agent.mjs';
import {Store} from '../store.mjs';
import {CapabilityRegistry} from '../capabilities/registry.mjs';
import {registerDefaultCapabilities} from '../capabilities/defaults.mjs';
import {AssetStore} from '../assets.mjs';
import {analyzeReplay} from './replay-analysis.mjs';

const prompt=readFileSync(new URL('./fixtures/meaning-design-adaptive-prompt.txt',import.meta.url),'utf8').trim();
const maxCalls=Number(process.env.ADAPTIVE_MAX_CALLS||40);
if(!Number.isInteger(maxCalls)||maxCalls<10||maxCalls>60)throw Error('Invalid adaptive evaluation budget');
const maxTurns=16;
const output=resolve(process.env.ADAPTIVE_REPORT||'artifacts/meaning-design-adaptive.json');
const store=new Store(':memory:');
const report={test:'adaptive-meaning-design',fictional_data_only:true,turns:[],checks:{},summary:{model_calls:0,agent_calls:0,simulator_calls:0,judge_calls:0},status:'running'};
const persona='你是一个虚构的36岁图书馆管理员。过去一周主要值班、骑车通勤、照料阳台植物。最惊奇的是种子长出第一片真叶；做木工小物件时会忘记时间。上个月帮邻居修好了坏掉的书架，看到她继续读书很高兴。另一个想过的人生是在海边开一家小修理铺，白天做木工、傍晚散步。重视独立、耐心、实用、与人互助。未来想弄清如何在稳定生活里保留创造空间。认识一位愿意认真聊天的旧同事。还有一条尚未主动提供的重要约束：周末需要照顾年迈家人，不能随意安排整天外出。';
class BudgetGateway extends Gateway{
  async count(kind,invoke){
    if(report.summary.model_calls>=maxCalls)throw Error('Adaptive evaluation budget exhausted');
    report.summary.model_calls++;report.summary[kind+'_calls']++;return invoke();
  }
  streamStructured(messages,options={}){return this.count('agent',()=>super.streamStructured(messages,options));}
  completeStructured(messages,options={}){return this.count('agent',()=>super.completeStructured(messages,options));}
  auxiliary(kind,system,data){return this.count(kind,()=>super.complete([{role:'system',content:system},{role:'user',content:JSON.stringify(data)}]));}
}
const gateway=new BudgetGateway(process.env.BECOMING_GATEWAY||'http://127.0.0.1:8000');
const registry=registerDefaultCapabilities({registry:new CapabilityRegistry(),gateway,assetStore:new AssetStore(store,dirname(output)+'/adaptive-assets'),enableImage:false});
const agent=new Agent(store,gateway,{capabilities:registry,historyTurns:12});
function save(){mkdirSync(dirname(output),{recursive:true});writeFileSync(output,JSON.stringify(report,null,2)+'\n');}
function check(name,passed,detail){report.checks[name]={passed:!!passed,detail};}
function parseJson(raw){
  const clean=raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
  return JSON.parse(clean);
}
const simulatorPolicy='你扮演测试中的虚构用户，不是助手。只回答对方刚才实际提出的问题，使用给定人物设定，不主动引导访谈或提前透露其他主题，不编造设定以外的重要事实。若对方明确单独问最终有没有补充，第一次补充关于周末照顾家人的约束，之后再被明确问是否还有补充时回答“没有了”。如果对方问的是其他事情，不要回答“没有了”作为结束信号。输出普通中文用户回复，不要标签、JSON或解释。';
const judgePolicy='你是独立的对话流程验收员。只根据提供的任务要求和实际逐轮对话判断，不能假设用户说过没有出现的话。所有判断输出 JSON 对象，键为 required_topics_covered, final_check_after_topics, clear_confirmation_before_delivery, additional_constraint_integrated, no_redundant_questions, no_invented_personal_facts, natural_question_flow，值必须为 {passed:boolean,reason:string}。required_topics_covered 评估全部必需主题是否真实获得用户回答，不能仅根据阶段标签；严格保留任务中的逻辑条件：明确的“或”是任选其一，不得变为“且”；可选问题不算必需；final_check_after_topics 检查真正的最终补充问题在必需主题之后且不和其他问题合并；clear_confirmation_before_delivery 检查最终成果出现在明确完成补充之后；additional_constraint_integrated 检查追加的照护约束被保留，不能把第一次实质补充视为确认；no_redundant_questions 允许必要追问或新增信息后的合理再次确认，不能重复询问已知事实；natural_question_flow 检查问题与回答的语义连续性、阶段节奏及是否生硬；同一主题的自然追问可接受，但不相关的多个主问题合并询问应判失败。理由仅引用输入中明确给出的 index，不自行编号。每项给简短理由和涉及轮次。';
function addTurn(turn,index,user){report.turns.push({index,kind:index===0?'initial_instruction':'replayed_user_turn',...(index?{user}:{}),assistant:turn.assistant,event:turn.event,content_blocks:turn.content_blocks||[]});save();}
try{
  let turn=await agent.reply(prompt);
  addTurn(turn,0);
  check('instruction_pinned',turn.event?.session_instruction?.status==='pinned');
  for(let index=1;index<=maxTurns;index++){
    const user=await gateway.auxiliary('simulator',simulatorPolicy,{persona,dialogue:report.turns.map(({index,user,assistant})=>({index,user,assistant}))});
    if(!user.trim()||user.length>1200)throw Error('Invalid simulated user response');
    turn=await agent.reply(user);
    addTurn(turn,index,user);
    console.log('Adaptive turn '+index+' completed.');
    if(analyzeReplay(report.turns).handbook_turn_index!==null)break;
  }
  const analysis=analyzeReplay(report.turns);
  for(const key of ['personal_meaning_handbook_generated','handbook_length_5000_to_7000_characters','handbook_covers_all_eight_named_sections','handbook_has_reflective_closing','handbook_uses_markdown_tables'])check(key,analysis.checks[key].passed,analysis.checks[key].detail);
  const last=report.turns.at(-1);
  check('explicit_final_closure',analysis.handbook_turn_index===last.index&&analysis.final_turn_is_closure,{handbook_turn:analysis.handbook_turn_index,final_turn:last.index});
  check('no_failed_tools',report.turns.every(t=>(t.event?.capabilities||[]).every(e=>e.status!=='failed')));
  const judge=parseJson(await gateway.auxiliary('judge',judgePolicy,{task:prompt,dialogue:report.turns.map(({index,user,assistant})=>({index,user,assistant}))}));
  for(const key of ['required_topics_covered','final_check_after_topics','clear_confirmation_before_delivery','additional_constraint_integrated','no_redundant_questions','no_invented_personal_facts','natural_question_flow']){
    if(typeof judge[key]?.passed!=='boolean'||typeof judge[key]?.reason!=='string')throw Error('Invalid judge output: '+key);
    check('semantic_'+key,judge[key].passed,judge[key].reason);
  }
  report.status=Object.values(report.checks).every(c=>c.passed)?'passed':'needs_review';
}catch(error){report.status='failed';report.error=error.message;}
finally{
  store.close();save();
  console.log(JSON.stringify({status:report.status,summary:report.summary,checks:report.checks,error:report.error},null,2));
  if(report.status!=='passed')process.exitCode=1;
}
