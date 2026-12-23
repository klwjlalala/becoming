import {randomBytes} from 'node:crypto';

export const CONCEPT_DIAGRAM_TYPES=Object.freeze(['concentric','quadrant','pyramid','cycle','timeline']);
export const CARD_GRID_ICONS=Object.freeze([
  'brain','network','chart','book','atom','globe',
  'compass','target','layers','spark','shield','clock',
  'lightbulb','code','scale','rocket'
]);
export const ACTION_CARD_ARTWORKS=Object.freeze(['cosmos','aurora','horizon','ocean','forest','ember','none']);

function cleanStr(value,{name,min=0,max=200,optional=false}){
  if(value===undefined||value===null){
    if(optional)return '';
    throw Error(`${name} is required`);
  }
  if(typeof value!=='string')throw Error(`${name} must be a string`);
  const trimmed=value.trim().replace(/\r\n/g,'\n');
  if(trimmed.length<min||trimmed.length>max)throw Error(`${name} length must be ${min}..${max}`);
  return trimmed;
}

function nextBlockId(){
  return 'vis_'+randomBytes(4).toString('hex');
}

export function buildConceptDiagramBlock(args){
  if(!args||typeof args!=='object'||Array.isArray(args))throw Error('Invalid concept diagram arguments');
  const diagramType=args.diagram_type;
  if(!CONCEPT_DIAGRAM_TYPES.includes(diagramType))throw Error('Unsupported diagram_type');
  const title=cleanStr(args.title,{name:'title',min:0,max:120,optional:true});
  const caption=cleanStr(args.caption,{name:'caption',min:0,max:260,optional:true});
  const blockId=nextBlockId();

  if(diagramType==='concentric'){
    if(!Array.isArray(args.layers)||args.layers.length<2||args.layers.length>4){
      throw Error('concentric diagram requires 2..4 layers (innermost to outermost)');
    }
    const layers=args.layers.map((layer,idx)=>({
      label:cleanStr(layer?.label,{name:`layers[${idx}].label`,min:1,max:40}),
      sublabel:cleanStr(layer?.sublabel,{name:`layers[${idx}].sublabel`,min:0,max:60,optional:true})
    }));
    let callout=null;
    if(args.callout){
      const layerIdx=args.callout.layer_index;
      if(!Number.isInteger(layerIdx)||layerIdx<0||layerIdx>=layers.length){
        throw Error('callout.layer_index out of range');
      }
      callout={
        layer_index:layerIdx,
        label:cleanStr(args.callout.label,{name:'callout.label',min:1,max:32})
      };
    }
    return {type:'concept_diagram',block_id:blockId,diagram_type:'concentric',title,caption,layers,callout};
  }

  if(diagramType==='pyramid'){
    if(!Array.isArray(args.layers)||args.layers.length<3||args.layers.length>5){
      throw Error('pyramid diagram requires 3..5 layers (top to bottom)');
    }
    const layers=args.layers.map((layer,idx)=>({
      label:cleanStr(layer?.label,{name:`layers[${idx}].label`,min:1,max:40}),
      sublabel:cleanStr(layer?.sublabel,{name:`layers[${idx}].sublabel`,min:0,max:80,optional:true})
    }));
    return {type:'concept_diagram',block_id:blockId,diagram_type:'pyramid',title,caption,layers};
  }

  if(diagramType==='cycle'){
    if(!Array.isArray(args.steps)||args.steps.length<3||args.steps.length>6){
      throw Error('cycle diagram requires 3..6 steps');
    }
    const steps=args.steps.map((step,idx)=>({
      label:cleanStr(step?.label,{name:`steps[${idx}].label`,min:1,max:36}),
      sublabel:cleanStr(step?.sublabel,{name:`steps[${idx}].sublabel`,min:0,max:64,optional:true})
    }));
    const centerLabel=cleanStr(args.center_label,{name:'center_label',min:0,max:32,optional:true});
    return {type:'concept_diagram',block_id:blockId,diagram_type:'cycle',title,caption,center_label:centerLabel,steps};
  }

  if(diagramType==='timeline'){
    if(!Array.isArray(args.steps)||args.steps.length<3||args.steps.length>6){
      throw Error('timeline diagram requires 3..6 steps');
    }
    const steps=args.steps.map((step,idx)=>({
      stage:cleanStr(step?.stage,{name:`steps[${idx}].stage`,min:0,max:20,optional:true})||`0${idx+1}`,
      label:cleanStr(step?.label,{name:`steps[${idx}].label`,min:1,max:36}),
      sublabel:cleanStr(step?.sublabel,{name:`steps[${idx}].sublabel`,min:0,max:90,optional:true})
    }));
    return {type:'concept_diagram',block_id:blockId,diagram_type:'timeline',title,caption,steps};
  }

  // quadrant
  if(!args.x_axis||!args.y_axis)throw Error('quadrant diagram requires x_axis and y_axis');
  const xAxis={
    low:cleanStr(args.x_axis.low,{name:'x_axis.low',min:1,max:24}),
    high:cleanStr(args.x_axis.high,{name:'x_axis.high',min:1,max:24})
  };
  const yAxis={
    low:cleanStr(args.y_axis.low,{name:'y_axis.low',min:1,max:24}),
    high:cleanStr(args.y_axis.high,{name:'y_axis.high',min:1,max:24})
  };
  const quadrants=Array.isArray(args.quadrants)&&args.quadrants.length===4
    ?args.quadrants.map((q,idx)=>cleanStr(q,{name:`quadrants[${idx}]`,min:1,max:28}))
    :['高影响 · 低投入','高影响 · 高投入','低影响 · 低投入','低影响 · 高投入'];
  const points=Array.isArray(args.points)
    ?args.points.slice(0,10).map((pt,idx)=>{
      const x=Number(pt?.x),y=Number(pt?.y);
      if(!Number.isFinite(x)||x<0||x>100||!Number.isFinite(y)||y<0||y>100){
        throw Error(`points[${idx}] coordinates must be 0..100`);
      }
      return {
        label:cleanStr(pt?.label,{name:`points[${idx}].label`,min:1,max:32}),
        x:Math.round(x),
        y:Math.round(y),
        highlight:Boolean(pt?.highlight)
      };
    })
    :[];
  return {type:'concept_diagram',block_id:blockId,diagram_type:'quadrant',title,caption,x_axis:xAxis,y_axis:yAxis,quadrants,points};
}

export function buildCardGridBlock(args){
  if(!args||typeof args!=='object'||Array.isArray(args))throw Error('Invalid card grid arguments');
  if(!Array.isArray(args.cards)||args.cards.length<2||args.cards.length>9){
    throw Error('card_grid requires 2..9 cards');
  }
  const title=cleanStr(args.title,{name:'title',min:0,max:120,optional:true});
  const columns=args.columns===3?3:2;
  const cards=args.cards.map((card,idx)=>{
    const icon=typeof card?.icon==='string'&&CARD_GRID_ICONS.includes(card.icon)?card.icon:'spark';
    const itemTitle=cleanStr(card?.title,{name:`cards[${idx}].title`,min:1,max:48});
    const description=cleanStr(card?.description,{name:`cards[${idx}].description`,min:1,max:160});
    const tag=cleanStr(card?.tag,{name:`cards[${idx}].tag`,min:0,max:20,optional:true});
    const prompt=cleanStr(card?.prompt,{name:`cards[${idx}].prompt`,min:0,max:300,optional:true});
    return {icon,title:itemTitle,description,...(tag?{tag}:{}),...(prompt?{prompt}:{})};
  });
  return {type:'card_grid',block_id:nextBlockId(),title,columns,cards};
}

export function buildActionCardBlock(args){
  if(!args||typeof args!=='object'||Array.isArray(args))throw Error('Invalid action card arguments');
  const eyebrow=cleanStr(args.eyebrow,{name:'eyebrow',min:0,max:60,optional:true});
  const title=cleanStr(args.title,{name:'title',min:1,max:120});
  const description=cleanStr(args.description,{name:'description',min:0,max:280,optional:true});
  const artwork=typeof args.artwork==='string'&&ACTION_CARD_ARTWORKS.includes(args.artwork)?args.artwork:'cosmos';
  const sourceBadge=cleanStr(args.source_badge,{name:'source_badge',min:0,max:36,optional:true});
  const imageAssetId=typeof args.image_asset_id==='string'&&/^[0-9a-f-]{36}$/i.test(args.image_asset_id.trim())
    ?args.image_asset_id.trim()
    :null;
  const tags=Array.isArray(args.tags)
    ?args.tags.slice(0,4).map((t,idx)=>cleanStr(t,{name:`tags[${idx}]`,min:1,max:24}))
    :[];
  if(!args.primary_action||typeof args.primary_action!=='object')throw Error('primary_action is required');
  const primaryAction={
    label:cleanStr(args.primary_action.label,{name:'primary_action.label',min:1,max:40}),
    prompt:cleanStr(args.primary_action.prompt,{name:'primary_action.prompt',min:1,max:400})
  };
  let secondaryAction=null;
  if(args.secondary_action){
    secondaryAction={
      label:cleanStr(args.secondary_action.label,{name:'secondary_action.label',min:1,max:40}),
      prompt:cleanStr(args.secondary_action.prompt,{name:'secondary_action.prompt',min:1,max:400})
    };
  }
  return {
    type:'action_card',
    block_id:nextBlockId(),
    eyebrow,
    title,
    description,
    artwork,
    source_badge:sourceBadge,
    ...(imageAssetId?{image_asset_id:imageAssetId}:{}),
    tags,
    primary_action:primaryAction,
    ...(secondaryAction?{secondary_action:secondaryAction}:{})
  };
}

export function registerRichVisualCapabilities(registry){
  if(!registry)throw Error('Capability registry is required');

  registry.register({
    name:'concept_diagram_create',
    description:'Create an inline editorial conceptual diagram (SVG) to visualize mental models, frameworks, or learning strategies. Supports 5 schemas: "concentric" (2-4 rings from core to outer with optional callout pointer, great for Zone of Proximal Development / core-to-edge models), "pyramid" (3-5 hierarchical layers top to bottom), "cycle" (3-6 steps in a feedback loop/flywheel), "timeline" (3-6 sequential milestones), and "quadrant" (2x2 matrix with x_axis, y_axis, 4 quadrant labels, and plotted points 0..100). Place the returned embed_marker on its own line where the visual should appear.',
    category:'visualization',
    keywords:['概念图','模型图','同心圆','最近发展区','金字塔','四象限','矩阵','闭环','飞轮','时间线','concept diagram','concentric','pyramid','quadrant','cycle','timeline'],
    alwaysAvailable:true,
    parameters:{
      type:'object',
      properties:{
        diagram_type:{type:'string',enum:[...CONCEPT_DIAGRAM_TYPES]},
        title:{type:'string',maxLength:120},
        caption:{type:'string',maxLength:260},
        layers:{
          type:'array',
          minItems:2,
          maxItems:5,
          items:{
            type:'object',
            properties:{
              label:{type:'string',minLength:1,maxLength:40},
              sublabel:{type:'string',maxLength:80}
            },
            required:['label'],
            additionalProperties:false
          }
        },
        callout:{
          type:'object',
          properties:{
            layer_index:{type:'integer',minimum:0,maximum:3},
            label:{type:'string',minLength:1,maxLength:32}
          },
          required:['layer_index','label'],
          additionalProperties:false
        },
        center_label:{type:'string',maxLength:32},
        steps:{
          type:'array',
          minItems:3,
          maxItems:6,
          items:{
            type:'object',
            properties:{
              stage:{type:'string',maxLength:20},
              label:{type:'string',minLength:1,maxLength:36},
              sublabel:{type:'string',maxLength:90}
            },
            required:['label'],
            additionalProperties:false
          }
        },
        x_axis:{
          type:'object',
          properties:{low:{type:'string',minLength:1,maxLength:24},high:{type:'string',minLength:1,maxLength:24}},
          required:['low','high'],
          additionalProperties:false
        },
        y_axis:{
          type:'object',
          properties:{low:{type:'string',minLength:1,maxLength:24},high:{type:'string',minLength:1,maxLength:24}},
          required:['low','high'],
          additionalProperties:false
        },
        quadrants:{type:'array',minItems:4,maxItems:4,items:{type:'string',minLength:1,maxLength:28}},
        points:{
          type:'array',
          maxItems:10,
          items:{
            type:'object',
            properties:{
              label:{type:'string',minLength:1,maxLength:32},
              x:{type:'number',minimum:0,maximum:100},
              y:{type:'number',minimum:0,maximum:100},
              highlight:{type:'boolean'}
            },
            required:['label','x','y'],
            additionalProperties:false
          }
        }
      },
      required:['diagram_type'],
      additionalProperties:false
    },
    handler:args=>{
      const block=buildConceptDiagramBlock(args);
      const embedMarker=`[[visual:${block.block_id}]]`;
      return {
        status:'created',
        block_id:block.block_id,
        block_type:block.type,
        diagram_type:block.diagram_type,
        embed_marker:embedMarker,
        note:`Place ${embedMarker} on its own line in your reply right where this diagram belongs.`,
        blocks:[block]
      };
    }
  });

  registry.register({
    name:'card_grid_create',
    description:'Create a minimalist 2-column or 3-column icon card grid to present parallel knowledge domains, dimensions, options, or blind spots cleanly instead of plain bullet lists. Each card has a monochrome icon, title, concise description, optional tag, and optional click-to-explore prompt. Place the returned embed_marker on its own line where the grid should appear.',
    category:'visualization',
    keywords:['卡片网格','知识领域','多维对比','模块展示','知识盲区','card grid','domains','grid','cards'],
    alwaysAvailable:true,
    parameters:{
      type:'object',
      properties:{
        title:{type:'string',maxLength:120},
        columns:{type:'integer',enum:[2,3]},
        cards:{
          type:'array',
          minItems:2,
          maxItems:9,
          items:{
            type:'object',
            properties:{
              icon:{type:'string',enum:[...CARD_GRID_ICONS]},
              title:{type:'string',minLength:1,maxLength:48},
              description:{type:'string',minLength:1,maxLength:160},
              tag:{type:'string',maxLength:20},
              prompt:{type:'string',maxLength:300,description:'Optional follow-up chat prompt sent when the user clicks this card.'}
            },
            required:['icon','title','description'],
            additionalProperties:false
          }
        }
      },
      required:['cards'],
      additionalProperties:false
    },
    handler:args=>{
      const block=buildCardGridBlock(args);
      const embedMarker=`[[visual:${block.block_id}]]`;
      return {
        status:'created',
        block_id:block.block_id,
        block_type:block.type,
        card_count:block.cards.length,
        columns:block.columns,
        embed_marker:embedMarker,
        note:`Place ${embedMarker} on its own line in your reply right where this card grid belongs.`,
        blocks:[block]
      };
    }
  });

  registry.register({
    name:'action_card_create',
    description:'Create an interactive hero exploration/action card with atmospheric artwork, topic headline, metadata pill tags (e.g. duration, difficulty, theme), a primary CTA button (clicking sends its prompt in chat), and an optional secondary action button. Ideal for proposing a concrete next exploration, learning session, or exercise at the end of a plan.',
    category:'visualization',
    keywords:['探索卡片','行动卡片','开启探索','主题推荐','交互卡片','action card','hero card','exploration'],
    alwaysAvailable:true,
    parameters:{
      type:'object',
      properties:{
        eyebrow:{type:'string',maxLength:60},
        title:{type:'string',minLength:1,maxLength:120},
        description:{type:'string',maxLength:280},
        artwork:{type:'string',enum:[...ACTION_CARD_ARTWORKS]},
        source_badge:{type:'string',maxLength:36},
        image_asset_id:{type:'string',minLength:36,maxLength:36},
        tags:{type:'array',maxItems:4,items:{type:'string',minLength:1,maxLength:24}},
        primary_action:{
          type:'object',
          properties:{
            label:{type:'string',minLength:1,maxLength:40},
            prompt:{type:'string',minLength:1,maxLength:400}
          },
          required:['label','prompt'],
          additionalProperties:false
        },
        secondary_action:{
          type:'object',
          properties:{
            label:{type:'string',minLength:1,maxLength:40},
            prompt:{type:'string',minLength:1,maxLength:400}
          },
          required:['label','prompt'],
          additionalProperties:false
        }
      },
      required:['title','primary_action'],
      additionalProperties:false
    },
    handler:args=>{
      const block=buildActionCardBlock(args);
      const embedMarker=`[[visual:${block.block_id}]]`;
      return {
        status:'created',
        block_id:block.block_id,
        block_type:block.type,
        artwork:block.artwork,
        embed_marker:embedMarker,
        note:`Place ${embedMarker} on its own line where this interactive card belongs (usually at the end of the reply).`,
        blocks:[block]
      };
    }
  });

  return registry;
}
