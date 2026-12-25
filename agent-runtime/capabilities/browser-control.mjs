import {validateBrowserNavigationUrl} from '../browser-bridge.mjs';

const REF_RE=/^e[1-9]\d{0,4}$/;
const SAFE_KEY_RE=/^(?:(?:Control|Alt|Shift|Meta)\+){0,3}[A-Za-z0-9_]{1,20}$/;

export function registerBrowserControlCapabilities({registry,browserBridge}){
  if(!registry)throw Error('Capability registry is required');
  if(!browserBridge)throw Error('BrowserBridgeService is required');

  const exec=(action,params,ctx,timeoutMs=null)=>browserBridge.execute(action,params,{
    sessionId:ctx?.bridgeSessionId??null,
    signal:ctx?.signal??null,
    conversationId:ctx?.conversationId??'default',
    timeoutMs
  });

  registry.register({
    name:'browser_list_tabs',
    description:'List open tabs in the user\'s connected Chrome/Chromium browser window (returns tab_id, title, url, active status, and whether the tab is in Becoming\'s controlled tab group). Call this first when you need to see what pages are open.',
    category:'browser',
    parallelSafe:true,
    repeatable:true,
    alwaysAvailable:true,
    keywords:['标签页','浏览器','当前网页','打开的页面','tabs','browser','chrome'],
    parameters:{
      type:'object',
      properties:{
        only_controlled:{type:'boolean',description:'If true, return only tabs currently managed in Becoming\'s tab group.'}
      },
      additionalProperties:false
    },
    handler:(args={},ctx)=>exec('list_tabs',{only_controlled:Boolean(args.only_controlled)},ctx,12000)
  });

  registry.register({
    name:'browser_open_tab',
    description:'Open a new browser tab or navigate an existing tab to an http/https URL, automatically placing controlled tabs into Becoming\'s dedicated Chrome tab group. Automatically returns a fresh post-navigation page snapshot (with element refs) in "page".',
    category:'browser',
    parallelSafe:false,
    alwaysAvailable:true,
    keywords:['打开网页','跳转','导航','访问网站','新标签页','open','navigate','url','browser'],
    parameters:{
      type:'object',
      properties:{
        url:{type:'string',minLength:8,maxLength:2048,description:'Target http:// or https:// URL.'},
        tab_id:{type:'integer',minimum:1,maximum:2147483647,description:'Optional existing tab_id to navigate instead of creating a new tab.'},
        activate:{type:'boolean',description:'Whether to focus the tab (default true).'}
      },
      required:['url'],
      additionalProperties:false
    },
    handler:(args,ctx)=>{
      const safeUrl=validateBrowserNavigationUrl(args.url);
      return exec('open_tab',{
        url:safeUrl,
        ...(args.tab_id!==undefined?{tab_id:args.tab_id}:{}),
        activate:args.activate!==false
      },ctx,30000);
    }
  });

  registry.register({
    name:'browser_switch_tab',
    description:'Switch focus to an existing browser tab by tab_id and immediately return its fresh page snapshot and visual screenshot.',
    category:'browser',
    parallelSafe:false,
    repeatable:true,
    alwaysAvailable:true,
    keywords:['切换标签页','切到标签','切回','switch tab','activate tab','browser'],
    parameters:{
      type:'object',
      properties:{
        tab_id:{type:'integer',minimum:1,maximum:2147483647,description:'Target tab_id from browser_list_tabs or opened_new_tab.'}
      },
      required:['tab_id'],
      additionalProperties:false
    },
    handler:(args,ctx)=>exec('switch_tab',{tab_id:args.tab_id},ctx,20000)
  });

  registry.register({
    name:'browser_go_back',
    description:'Navigate back, forward, or reload the current/specified browser tab history, returning the updated page snapshot and screenshot.',
    category:'browser',
    parallelSafe:false,
    repeatable:true,
    alwaysAvailable:true,
    keywords:['返回上一页','后退','前进','刷新页面','back','forward','reload','browser'],
    parameters:{
      type:'object',
      properties:{
        tab_id:{type:'integer',minimum:1,maximum:2147483647,description:'Optional tab_id.'},
        direction:{type:'string',enum:['back','forward','reload'],description:'History action: back (default), forward, or reload.'}
      },
      additionalProperties:false
    },
    handler:(args={},ctx)=>exec('go_back',{
      ...(args.tab_id!==undefined?{tab_id:args.tab_id}:{}),
      direction:args.direction||'back'
    },ctx,20000)
  });

  registry.register({
    name:'browser_observe_page',
    description:'Inspect the active or specified browser tab via CDP: captures a live visual screenshot (enabled by default) PLUS title, URL, headings/nav landmarks, open dialogs, readable text, and numbered interactive elements (including Vue/Vant/React clickable cards, Shadow DOM, same-origin iframes, ref IDs, and link hrefs). Pass "query" (e.g. "权益" or "兑换") or include_offscreen=true to locate and index buttons/links anywhere on the page (even below the fold) in one call.',
    category:'browser',
    parallelSafe:true,
    repeatable:true,
    alwaysAvailable:true,
    keywords:['查看页面','读取网页','页面内容','页面元素','观察页面','截图','observe','snapshot','dom','browser'],
    parameters:{
      type:'object',
      properties:{
        tab_id:{type:'integer',minimum:1,maximum:2147483647,description:'Optional tab_id (defaults to the currently active tab).'},
        query:{type:'string',minLength:1,maxLength:120,description:'Optional keyword to search across the entire page (including offscreen elements & text) and prioritize matching elements with ref IDs.'},
        include_offscreen:{type:'boolean',description:'Include clickable elements outside the current viewport (default false; auto-enabled when query is set).'},
        max_elements:{type:'integer',minimum:10,maximum:160,description:'Maximum interactive elements to index (default 90).'},
        max_text_chars:{type:'integer',minimum:400,maximum:12000,description:'Maximum readable text characters to extract (default 5000).'},
        include_screenshot:{type:'boolean',description:'Capture a live visual screenshot for multimodal grounding (default true).'}
      },
      additionalProperties:false
    },
    handler:(args={},ctx)=>exec('observe_page',{
      ...(args.tab_id!==undefined?{tab_id:args.tab_id}:{}),
      ...(args.query?{query:args.query}:{}),
      include_offscreen:Boolean(args.include_offscreen),
      max_elements:args.max_elements??90,
      max_text_chars:args.max_text_chars??5000,
      include_screenshot:args.include_screenshot!==false
    },ctx,25000)
  });

  registry.register({
    name:'browser_click',
    description:'Click or hover an interactive element in the browser via real CDP mouse events. Auto-activates the tab, detects occlusion ("obscured_by"), detects newly opened tabs ("opened_new_tab"), computes "effect" & newly appeared "added_text", and returns a fresh post-action page snapshot + visual screenshot. Pass ref (e.g. "e5") or viewport CSS pixel coordinates (x, y) seen on the screenshot; set hover=true to trigger hover menus/tooltips without clicking.',
    category:'browser',
    parallelSafe:false,
    alwaysAvailable:true,
    keywords:['点击','悬停','按钮','链接','选择','click','hover','tap','browser'],
    parameters:{
      type:'object',
      properties:{
        tab_id:{type:'integer',minimum:1,maximum:2147483647,description:'Optional tab_id (defaults to the currently active/controlled tab).'},
        ref:{type:'string',minLength:2,maxLength:8,description:'Element reference ID from browser_observe_page or previous action\'s "page.elements" (e.g. "e1").'},
        x:{type:'number',minimum:0,maximum:10000,description:'Viewport CSS X coordinate (used when ref is omitted or clicking a visual card/banner directly).'},
        y:{type:'number',minimum:0,maximum:10000,description:'Viewport CSS Y coordinate (used when ref is omitted or clicking a visual card/banner directly).'},
        double_click:{type:'boolean',description:'Perform a double-click instead of single click (default false).'},
        hover:{type:'boolean',description:'Move mouse over target to reveal hover menus/tooltips without clicking (default false).'}
      },
      additionalProperties:false
    },
    handler:(args={},ctx)=>{
      const hasRef=typeof args.ref==='string'&&args.ref.length>0;
      const hasCoords=typeof args.x==='number'&&typeof args.y==='number';
      if(!hasRef&&!hasCoords)throw Error('Either ref or both x and y coordinates are required');
      if(hasRef&&!REF_RE.test(args.ref))throw Error('ref must match pattern like "e1", "e12"');
      return exec('click',{
        ...(args.tab_id!==undefined?{tab_id:args.tab_id}:{}),
        ...(hasRef?{ref:args.ref}:{x:args.x,y:args.y}),
        double_click:Boolean(args.double_click),
        hover:Boolean(args.hover)
      },ctx,25000);
    }
  });

  registry.register({
    name:'browser_type',
    description:'Type text into an input, search box, or editable area in the browser using real CDP input events. When press_enter=true, automatically returns updated post-submit page snapshot. Never use on password, OTP, or payment card fields without explicit user confirmation.',
    category:'browser',
    parallelSafe:false,
    alwaysAvailable:true,
    keywords:['输入','填写','搜索框','打字','表单','type','input','fill','browser'],
    parameters:{
      type:'object',
      properties:{
        tab_id:{type:'integer',minimum:1,maximum:2147483647,description:'Optional tab_id (defaults to active/controlled tab).'},
        ref:{type:'string',minLength:2,maxLength:8,description:'Optional element ref ID to focus before typing.'},
        text:{type:'string',minLength:1,maxLength:4000,description:'Text to type into the field.'},
        clear_first:{type:'boolean',description:'Select all and clear existing content before typing (default true).'},
        press_enter:{type:'boolean',description:'Press Enter after typing (default false).'}
      },
      required:['text'],
      additionalProperties:false
    },
    handler:(args,ctx)=>{
      if(args.ref!==undefined&&!REF_RE.test(args.ref))throw Error('ref must match pattern like "e1", "e12"');
      return exec('type',{
        ...(args.tab_id!==undefined?{tab_id:args.tab_id}:{}),
        ...(args.ref?{ref:args.ref}:{}),
        text:args.text,
        clear_first:args.clear_first!==false,
        press_enter:Boolean(args.press_enter)
      },ctx,25000);
    }
  });

  registry.register({
    name:'browser_press_key',
    description:'Press a keyboard key or shortcut in the browser via CDP (e.g. "Enter", "Escape", "Tab", "ArrowDown", "Control+a"). Automatically returns updated page snapshot.',
    category:'browser',
    parallelSafe:false,
    repeatable:true,
    alwaysAvailable:true,
    keywords:['按键','回车','快捷键','键盘','press','key','enter','escape','browser'],
    parameters:{
      type:'object',
      properties:{
        tab_id:{type:'integer',minimum:1,maximum:2147483647,description:'Optional tab_id.'},
        key:{type:'string',minLength:1,maxLength:40,description:'Key name or combo such as "Enter", "Escape", "Tab", "ArrowDown", "Control+a".'}
      },
      required:['key'],
      additionalProperties:false
    },
    handler:(args,ctx)=>{
      if(!SAFE_KEY_RE.test(args.key))throw Error('Invalid key format');
      return exec('press_key',{
        ...(args.tab_id!==undefined?{tab_id:args.tab_id}:{}),
        key:args.key
      },ctx,18000);
    }
  });

  registry.register({
    name:'browser_scroll',
    description:'Scroll the current browser page or scroll a referenced element into view. Automatically returns an updated page snapshot with newly visible element refs.',
    category:'browser',
    parallelSafe:false,
    repeatable:true,
    alwaysAvailable:true,
    keywords:['滚动','翻页','往下看','scroll','browser'],
    parameters:{
      type:'object',
      properties:{
        tab_id:{type:'integer',minimum:1,maximum:2147483647,description:'Optional tab_id.'},
        direction:{type:'string',enum:['down','up','left','right'],description:'Scroll direction (default "down").'},
        amount:{type:'integer',minimum:100,maximum:4000,description:'Scroll distance in pixels (default 600).'},
        ref:{type:'string',minLength:2,maxLength:8,description:'Optional element ref ID to scroll directly into view.'}
      },
      additionalProperties:false
    },
    handler:(args={},ctx)=>{
      if(args.ref!==undefined&&!REF_RE.test(args.ref))throw Error('ref must match pattern like "e1", "e12"');
      return exec('scroll',{
        ...(args.tab_id!==undefined?{tab_id:args.tab_id}:{}),
        direction:args.direction||'down',
        amount:args.amount??600,
        ...(args.ref?{ref:args.ref}:{})
      },ctx,18000);
    }
  });

  registry.register({
    name:'browser_wait',
    description:'Wait for a browser tab to finish loading, wait for specific text to appear on the page, or pause briefly (up to 15 seconds) after triggering navigation/actions.',
    category:'browser',
    parallelSafe:true,
    repeatable:true,
    alwaysAvailable:true,
    keywords:['等待','加载完成','wait','loading','browser'],
    parameters:{
      type:'object',
      properties:{
        tab_id:{type:'integer',minimum:1,maximum:2147483647,description:'Optional tab_id.'},
        ms:{type:'integer',minimum:200,maximum:15000,description:'Wait duration or max timeout in milliseconds (default 1500).'},
        wait_for_text:{type:'string',minLength:1,maxLength:160,description:'Optional text snippet to poll until visible on the page.'}
      },
      additionalProperties:false
    },
    handler:(args={},ctx)=>{
      const ms=args.ms??1500;
      return exec('wait',{
        ...(args.tab_id!==undefined?{tab_id:args.tab_id}:{}),
        ms,
        ...(args.wait_for_text?{wait_for_text:args.wait_for_text}:{})
      },ctx,ms+8000);
    }
  });

  registry.register({
    name:'browser_close_tab',
    description:'Close a browser tab that was opened/managed by Becoming. By default refuses to close user tabs outside Becoming\'s controlled tab group unless force=true.',
    category:'browser',
    parallelSafe:false,
    alwaysAvailable:true,
    keywords:['关闭标签页','关掉网页','close tab','browser'],
    parameters:{
      type:'object',
      properties:{
        tab_id:{type:'integer',minimum:1,maximum:2147483647,description:'Tab ID to close.'},
        force:{type:'boolean',description:'Allow closing a tab outside Becoming\'s controlled group (default false).'}
      },
      required:['tab_id'],
      additionalProperties:false
    },
    handler:(args,ctx)=>exec('close_tab',{
      tab_id:args.tab_id,
      force:Boolean(args.force)
    },ctx,12000)
  });

  return registry;
}
