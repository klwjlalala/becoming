import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../store.mjs';
import {Agent} from '../agent.mjs';
import {CapabilityRegistry} from '../capabilities/registry.mjs';
import {
  buildConceptDiagramBlock,
  buildCardGridBlock,
  buildActionCardBlock,
  registerRichVisualCapabilities
} from '../capabilities/visual-widgets.mjs';

test('Rich visual builders validate all 5 concept diagrams, card grids, action cards, and error boundaries',()=>{
  // 1. Concentric diagram with callout
  const concentric=buildConceptDiagramBlock({
    diagram_type:'concentric',
    title:'基于最近发展区的学习策略',
    caption:'在熟悉与未知之间寻找具有适度挑战性的知识。',
    layers:[
      {label:'已掌握',sublabel:'独立理解'},
      {label:'最近发展区',sublabel:'适当引导即可掌握'},
      {label:'暂时难以理解'}
    ],
    callout:{layer_index:1,label:'每日学习区'}
  });
  assert.equal(concentric.type,'concept_diagram');
  assert.match(concentric.block_id,/^vis_[0-9a-f]{8}$/);
  assert.equal(concentric.layers.length,3);
  assert.equal(concentric.callout.label,'每日学习区');

  // 2. Pyramid, cycle, timeline, quadrant
  const pyramid=buildConceptDiagramBlock({
    diagram_type:'pyramid',
    layers:[{label:'元认知'},{label:'迁移应用'},{label:'概念理解'}]
  });
  assert.equal(pyramid.diagram_type,'pyramid');

  const cycle=buildConceptDiagramBlock({
    diagram_type:'cycle',
    center_label:'学习飞轮',
    steps:[{label:'输入'},{label:'费曼输出'},{label:'检验反馈'}]
  });
  assert.equal(cycle.steps.length,3);

  const timeline=buildConceptDiagramBlock({
    diagram_type:'timeline',
    steps:[{label:'建立基线'},{label:'每日拓展'},{label:'月度复盘'}]
  });
  assert.equal(timeline.steps[0].stage,'01');

  const quadrant=buildConceptDiagramBlock({
    diagram_type:'quadrant',
    x_axis:{low:'低投入',high:'高投入'},
    y_axis:{low:'低杠杆',high:'高杠杆'},
    quadrants:['优先做','战略投入','少做','避免'],
    points:[{label:'每日 20 分钟精读',x:25,y:85,highlight:true}]
  });
  assert.equal(quadrant.points[0].x,25);

  // Boundaries & errors
  assert.throws(()=>buildConceptDiagramBlock({diagram_type:'unknown'}),/Unsupported diagram_type/);
  assert.throws(()=>buildConceptDiagramBlock({diagram_type:'concentric',layers:[{label:'only one'}]}),/2\.\.4 layers/);
  assert.throws(()=>buildConceptDiagramBlock({diagram_type:'concentric',layers:[{label:'a'},{label:'b'}],callout:{layer_index:5,label:'x'}}),/out of range/);
  assert.throws(()=>buildConceptDiagramBlock({diagram_type:'quadrant',x_axis:{low:'a',high:'b'},y_axis:{low:'c',high:'d'},points:[{label:'bad',x:120,y:50}]}),/0\.\.100/);

  // 3. Card grid
  const grid=buildCardGridBlock({
    columns:2,
    cards:[
      {icon:'brain',title:'认知科学',description:'思维偏差、元认知、学习机制',prompt:'带我探索认知科学'},
      {icon:'network',title:'复杂系统',description:'涌现、反馈回路、非线性'}
    ]
  });
  assert.equal(grid.type,'card_grid');
  assert.equal(grid.cards.length,2);
  assert.equal(grid.cards[0].prompt,'带我探索认知科学');
  assert.throws(()=>buildCardGridBlock({cards:[{icon:'brain',title:'one',description:'only one'}]}),/2\.\.9 cards/);

  // 4. Action card
  const action=buildActionCardBlock({
    eyebrow:'为你生成的专属探索主题',
    title:'为什么知道得越多，反而越容易发现自己的无知？',
    artwork:'cosmos',
    tags:['30 分钟','进阶难度','认知探索'],
    primary_action:{label:'开启探索 →',prompt:'我们从达克效应和知识边界开始探索今天这个主题吧'},
    secondary_action:{label:'换一个方向',prompt:'帮我换一个偏复杂系统方向的探索主题'}
  });
  assert.equal(action.type,'action_card');
  assert.equal(action.tags.length,3);
  assert.equal(action.primary_action.label,'开启探索 →');
  assert.throws(()=>buildActionCardBlock({title:'缺少按钮'}),/primary_action is required/);
});

test('Agent capability loop executes rich visual tools in parallel, embeds markers inline, and persists blocks across reopen',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-visual-widgets-'));
  const dbPath=join(dir,'agent.sqlite3');
  let store=new Store(dbPath);
  try{
    const registry=new CapabilityRegistry();
    registerRichVisualCapabilities(registry);
    assert.ok(registry.initialNames().includes('concept_diagram_create'));
    assert.ok(registry.initialNames().includes('card_grid_create'));
    assert.ok(registry.initialNames().includes('action_card_create'));

    let round=0;
    const mockModel={
      async completeStructured(messages){
        round++;
        if(round===1){
          assert.match(messages[0].content,/结构化视觉辅助表达/);
          return {
            text:'',
            tool_calls:[
              {
                id:'v-1',
                type:'function',
                function:{
                  name:'concept_diagram_create',
                  arguments:JSON.stringify({
                    diagram_type:'concentric',
                    caption:'在熟悉与未知之间寻找适度挑战。',
                    layers:[
                      {label:'已掌握',sublabel:'独立理解'},
                      {label:'最近发展区',sublabel:'适当引导即可掌握'},
                      {label:'暂时难以理解'}
                    ],
                    callout:{layer_index:1,label:'每日学习区'}
                  })
                }
              },
              {
                id:'v-2',
                type:'function',
                function:{
                  name:'card_grid_create',
                  arguments:JSON.stringify({
                    columns:2,
                    cards:[
                      {icon:'brain',title:'认知科学',description:'思维偏差、元认知、学习机制',prompt:'探索认知科学'},
                      {icon:'network',title:'复杂系统',description:'涌现、反馈回路、非线性',prompt:'探索复杂系统'}
                    ]
                  })
                }
              },
              {
                id:'v-3',
                type:'function',
                function:{
                  name:'action_card_create',
                  arguments:JSON.stringify({
                    eyebrow:'为你生成的专属探索主题',
                    title:'为什么知道得越多，反而越容易发现自己的无知？',
                    artwork:'cosmos',
                    tags:['30 分钟','进阶难度','认知探索'],
                    primary_action:{label:'开启探索 →',prompt:'开始探索知识边界与元认知'},
                    secondary_action:{label:'重置选项',prompt:'帮我重新生成其他探索主题'}
                  })
                }
              }
            ]
          };
        }
        const toolResults=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content).result);
        const markers=toolResults.map(r=>r.embed_marker);
        assert.equal(markers.length,3);
        return {
          text:`### 一、基于最近发展区的学习策略\n\n${markers[0]}\n\n### 二、主动探索你的知识盲区\n\n${markers[1]}\n\n${markers[2]}`,
          tool_calls:[]
        };
      }
    };

    const agent=new Agent(store,mockModel,{capabilities:registry});
    const turn=await agent.reply('帮我设计一套每日拓展认知边界的学习计划');
    assert.equal(turn.content_blocks.length,3);
    assert.deepEqual(turn.content_blocks.map(b=>b.type),['concept_diagram','card_grid','action_card']);
    for(const block of turn.content_blocks){
      assert.ok(turn.assistant.includes(`[[visual:${block.block_id}]]`),`Answer should embed marker for ${block.type}`);
    }

    // Reopen SQLite and verify all 3 rich blocks persist intact
    store.close();
    store=new Store(dbPath);
    const reloaded=store.history(10);
    assert.equal(reloaded.length,1);
    assert.equal(reloaded[0].content_blocks.length,3);
    assert.equal(reloaded[0].content_blocks[0].diagram_type,'concentric');
    assert.equal(reloaded[0].content_blocks[1].cards.length,2);
    assert.equal(reloaded[0].content_blocks[2].primary_action.label,'开启探索 →');
  }finally{
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
