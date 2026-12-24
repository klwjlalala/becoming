import {randomBytes} from 'node:crypto';
import {VALID_ACTIVITY_CATEGORIES,ACTIVITY_CATEGORIES,isValidDateKey} from '../desktop-activity.mjs';

function cleanStr(value,{name,min=0,max=240,optional=false}){
  if(value===undefined||value===null){
    if(optional)return '';
    throw Error(`${name} is required`);
  }
  if(typeof value!=='string')throw Error(`${name} must be a string`);
  const trimmed=value.trim().replace(/\r\n/g,'\n');
  if(trimmed.length<min||trimmed.length>max)throw Error(`${name} length must be ${min}..${max}`);
  return trimmed;
}

export function buildGoalPlanBlock(args){
  if(!args||typeof args!=='object'||Array.isArray(args))throw Error('Invalid goal plan arguments');
  const goalTitle=cleanStr(args.goal_title,{name:'goal_title',min:1,max:120});
  const horizonLabel=cleanStr(args.horizon_label,{name:'horizon_label',min:1,max:40});
  const dailyMinutes=Number(args.daily_minutes);
  if(!Number.isSafeInteger(dailyMinutes)||dailyMinutes<5||dailyMinutes>480){
    throw Error('daily_minutes must be an integer between 5 and 480');
  }
  const rationale=cleanStr(args.rationale,{name:'rationale',min:0,max:280,optional:true});
  const motivation=cleanStr(args.motivation,{name:'motivation',min:0,max:200,optional:true});

  if(!Array.isArray(args.milestones)||args.milestones.length<2||args.milestones.length>6){
    throw Error('milestones must contain 2..6 stages');
  }
  const milestones=args.milestones.map((m,idx)=>{
    if(!m||typeof m!=='object'||Array.isArray(m))throw Error(`milestones[${idx}] must be an object`);
    const stage=cleanStr(m.stage,{name:`milestones[${idx}].stage`,min:0,max:24,optional:true})||`阶段 ${idx+1}`;
    const title=cleanStr(m.title,{name:`milestones[${idx}].title`,min:1,max:80});
    const deliverable=cleanStr(m.deliverable,{name:`milestones[${idx}].deliverable`,min:1,max:160});
    if(!Array.isArray(m.actions)||m.actions.length<1||m.actions.length>4){
      throw Error(`milestones[${idx}].actions must contain 1..4 items`);
    }
    const actions=m.actions.map((a,ai)=>cleanStr(a,{name:`milestones[${idx}].actions[${ai}]`,min:1,max:140}));
    return {stage,title,deliverable,actions};
  });

  if(!args.today_first_step||typeof args.today_first_step!=='object'||Array.isArray(args.today_first_step)){
    throw Error('today_first_step is required');
  }
  const firstStepText=cleanStr(args.today_first_step.text,{name:'today_first_step.text',min:1,max:160});
  const firstStepMins=Number(args.today_first_step.minutes);
  if(!Number.isSafeInteger(firstStepMins)||firstStepMins<2||firstStepMins>180){
    throw Error('today_first_step.minutes must be an integer between 2 and 180');
  }
  const fallback2min=cleanStr(args.today_first_step.fallback_2min,{name:'today_first_step.fallback_2min',min:1,max:140});

  const obstacles=Array.isArray(args.obstacles)
    ?args.obstacles.slice(0,4).map((o,idx)=>({
      risk:cleanStr(o?.risk,{name:`obstacles[${idx}].risk`,min:1,max:100}),
      countermeasure:cleanStr(o?.countermeasure,{name:`obstacles[${idx}].countermeasure`,min:1,max:160})
    }))
    :[];

  const planId='plan_'+randomBytes(4).toString('hex');
  return {
    type:'goal_plan',
    plan_id:planId,
    goal_title:goalTitle,
    horizon_label:horizonLabel,
    daily_minutes:dailyMinutes,
    rationale,
    motivation,
    milestones,
    today_first_step:{
      text:firstStepText,
      minutes:firstStepMins,
      fallback_2min:fallback2min
    },
    obstacles
  };
}

export function registerDesktopCompanionCapabilities({registry,companionStore,growth}){
  if(!registry)throw Error('Capability registry is required');
  if(!companionStore)throw Error('DesktopCompanionStore is required');

  registry.register({
    name:'today_activity_summary',
    description:'Inspect what the user did today (or on a specific YYYY-MM-DD date): desktop app focus durations, manual check-ins, and Becoming learning/practice/goal progress. Always call this before answering "what did I do today" or doing a daily review; never fabricate activity.',
    category:'companion',
    parallelSafe:true,
    alwaysAvailable:true,
    keywords:['今天做了什么','今日动态','今天进度','桌面活动','复盘今天','专注时长','today','activity','summary','review'],
    parameters:{
      type:'object',
      properties:{
        date:{type:'string',maxLength:10},
        include_timeline:{type:'boolean'}
      },
      additionalProperties:false
    },
    handler:(args={})=>{
      if(args.date!==undefined&&!isValidDateKey(args.date)){
        throw Error('date must be a valid YYYY-MM-DD date');
      }
      return companionStore.summarizeDay({
        dateKey:args.date??null,
        includeTimeline:args.include_timeline!==false,
        growthStore:growth?.store??null
      });
    }
  });

  registry.register({
    name:'log_activity_checkin',
    description:'Record a manual or offline activity check-in into today\'s activity timeline (e.g., offline reading, workout, deep work, meeting) when the user explicitly reports finishing something and wants it tracked.',
    category:'companion',
    parallelSafe:false,
    alwaysAvailable:true,
    keywords:['打卡','记录活动','刚做了','完成了','记一下','checkin','log activity','offline'],
    parameters:{
      type:'object',
      properties:{
        title:{type:'string',minLength:1,maxLength:80},
        category:{type:'string',enum:VALID_ACTIVITY_CATEGORIES},
        duration_minutes:{type:'integer',minimum:1,maximum:720},
        note:{type:'string',maxLength:400},
        date:{type:'string',maxLength:10}
      },
      required:['title','duration_minutes'],
      additionalProperties:false
    },
    handler:(args)=>{
      if(args.date!==undefined&&!isValidDateKey(args.date)){
        throw Error('date must be a valid YYYY-MM-DD date');
      }
      const res=companionStore.logManualCheckin({
        title:args.title,
        category:args.category||'life',
        duration_minutes:args.duration_minutes,
        note:args.note||'',
        date_key:args.date??null
      });
      if(!res.recorded||!res.session){
        return {status:'skipped',reason:res.reason||'not_recorded'};
      }
      return {
        status:'logged',
        session_id:res.session.id,
        date:res.session.date_key,
        title:res.session.app_name,
        category:res.session.category,
        category_label:ACTIVITY_CATEGORIES[res.session.category]||res.session.category,
        duration_minutes:Math.max(1,Math.round(res.session.duration_seconds/60))
      };
    }
  });

  registry.register({
    name:'goal_execution_plan',
    description:'Create an interactive, structured Goal Execution Roadmap card with phased milestones, today\'s minimum viable first step, a 2-minute anti-guilt fallback, and obstacle countermeasures. Users can click a button on the card to save it into their Growth goals/actions. Use when helping plan how to achieve a goal.',
    category:'companion',
    parallelSafe:true,
    alwaysAvailable:true,
    keywords:['目标规划','怎么达成','拆解目标','行动路线','达成计划','微步','goal plan','roadmap','milestone'],
    parameters:{
      type:'object',
      properties:{
        goal_title:{type:'string',minLength:1,maxLength:120},
        horizon_label:{type:'string',minLength:1,maxLength:40},
        daily_minutes:{type:'integer',minimum:5,maximum:480},
        rationale:{type:'string',maxLength:280},
        motivation:{type:'string',maxLength:200},
        milestones:{
          type:'array',
          minItems:2,
          maxItems:6,
          items:{
            type:'object',
            properties:{
              stage:{type:'string',maxLength:24},
              title:{type:'string',minLength:1,maxLength:80},
              deliverable:{type:'string',minLength:1,maxLength:160},
              actions:{type:'array',minItems:1,maxItems:4,items:{type:'string',minLength:1,maxLength:140}}
            },
            required:['title','deliverable','actions'],
            additionalProperties:false
          }
        },
        today_first_step:{
          type:'object',
          properties:{
            text:{type:'string',minLength:1,maxLength:160},
            minutes:{type:'integer',minimum:2,maximum:180},
            fallback_2min:{type:'string',minLength:1,maxLength:140}
          },
          required:['text','minutes','fallback_2min'],
          additionalProperties:false
        },
        obstacles:{
          type:'array',
          maxItems:4,
          items:{
            type:'object',
            properties:{
              risk:{type:'string',minLength:1,maxLength:100},
              countermeasure:{type:'string',minLength:1,maxLength:160}
            },
            required:['risk','countermeasure'],
            additionalProperties:false
          }
        }
      },
      required:['goal_title','horizon_label','daily_minutes','milestones','today_first_step'],
      additionalProperties:false
    },
    handler:(args)=>{
      const block=buildGoalPlanBlock(args);
      const existingGoals=growth?.store
        ?growth.store.listGoals({limit:10}).filter(g=>g.status==='active').map(g=>({id:g.id,text:g.text}))
        :[];
      return {
        rendered:true,
        plan_id:block.plan_id,
        goal_title:block.goal_title,
        milestone_count:block.milestones.length,
        existing_active_goals:existingGoals,
        note:'目标推进规划卡片已由前端自动渲染展示，用户可点击卡片上的一键采纳按钮将其落盘为成长目标与行动；在用户点击确认前切勿宣称已写入目标库，也勿输出假图片链接。',
        blocks:[block]
      };
    }
  });

  if(companionStore.allowLocalWorkspace){
    registry.register({
      name:'workspace_recent_work',
      description:'Inspect recently modified files and recent Git commit headlines ONLY inside user-authorized local project folders. Use when the user asks what code/files/projects they worked on today.',
      category:'companion',
      parallelSafe:true,
      alwaysAvailable:false,
      keywords:['工作目录','项目进度','今天写了什么代码','git提交','本地文件','修改记录','workspace','git','files','commits'],
      parameters:{
        type:'object',
        properties:{
          hours:{type:'integer',minimum:1,maximum:168},
          max_files:{type:'integer',minimum:1,maximum:40}
        },
        additionalProperties:false
      },
      handler:(args={})=>companionStore.scanAuthorizedWorkspaces({
        hours:args.hours??24,
        maxFiles:args.max_files??20
      })
    });
  }

  return registry;
}
