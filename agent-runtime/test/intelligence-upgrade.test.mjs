import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer as createHttpServer} from 'node:http';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import {Store} from '../store.mjs';
import {Agent, BackgroundWorker} from '../agent.mjs';
import {CapabilityRegistry} from '../capabilities/registry.mjs';
import {
  evaluateMathExpression,
  parseBingRss,
  extractReadablePage,
  isPrivateIp,
  assertPublicHttpUrl,
  performWebSearch,
  performWebFetch,
  registerResearchCapabilities
} from '../capabilities/research.mjs';
import {ConversationCompactor} from '../context-compaction.mjs';

async function freePort() {
  const s = createHttpServer();
  await new Promise(resolve => s.listen(0, '127.0.0.1', resolve));
  const port = s.address().port;
  await new Promise(resolve => s.close(resolve));
  return port;
}

test('calculate evaluates arithmetic, statistics, and financial functions safely while rejecting invalid expressions', () => {
  assert.equal(evaluateMathExpression('(4200 - 1850) / 4200 * 100').value, 55.9523809524);
  assert.equal(evaluateMathExpression('2 ^ 3 ^ 2').value, 512);
  assert.equal(evaluateMathExpression('12 × 3 ÷ 4').value, 9);
  assert.equal(evaluateMathExpression('round(compound(100000, 0.05, 10), 2)').value, 162889.46);
  assert.equal(evaluateMathExpression('round(pmt(0.04/12, 360, 1000000), 2)').value, 4774.15);
  assert.equal(evaluateMathExpression('median(10, 2, 38, 23, 38, 23, 21)').value, 23);
  assert.equal(evaluateMathExpression('avg(10, 20, 30)').value, 20);
  assert.equal(evaluateMathExpression('round(pi, 4)').value, 3.1416);

  assert.throws(() => evaluateMathExpression('10 / 0'), /Division by zero/);
  assert.throws(() => evaluateMathExpression('process.exit(1)'), /Invalid number|Unsupported character|Unknown identifier/);
  assert.throws(() => evaluateMathExpression('eval("1+1")'), /Unsupported character|Unknown function/);
  assert.throws(() => evaluateMathExpression('((1+2)'), /Unclosed parenthesis/);
  assert.throws(() => evaluateMathExpression(''), /Invalid mathematical expression/);
});

test('web_search parses Bing RSS and optional providers cleanly and handles errors', async () => {
  const rss = `<?xml version="1.0" encoding="utf-8"?>
  <rss version="2.0"><channel>
    <item>
      <title><![CDATA[OpenAI Reasoning &amp; Best Practices]]></title>
      <link>https://example.com/reasoning</link>
      <description>Use &lt;b&gt;reasoning_effort&lt;/b&gt; for deep tasks.</description>
      <pubDate>Tue, 22 Dec 2026 00:00:00 GMT</pubDate>
    </item>
    <item>
      <title>Ignored Non-HTTP</title>
      <link>javascript:alert(1)</link>
      <description>bad</description>
    </item>
  </channel></rss>`;

  const parsed = parseBingRss(rss, 5);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].title, 'OpenAI Reasoning & Best Practices');
  assert.equal(parsed[0].url, 'https://example.com/reasoning');
  assert.equal(parsed[0].snippet, 'Use reasoning_effort for deep tasks.');

  const result = await performWebSearch('reasoning effort', {
    maxResults: 3,
    fetchImpl: async () => new Response(rss, {status: 200, headers: {'Content-Type': 'application/rss+xml'}})
  });
  assert.equal(result.provider, 'bing_rss');
  assert.equal(result.count, 1);

  const tavilyResult = await performWebSearch('deep thinking', {
    env: {BECOMING_SEARCH_PROVIDER: 'tavily', BECOMING_SEARCH_API_KEY: 'key-1'},
    fetchImpl: async (url, opts) => {
      assert.equal(url, 'https://api.tavily.com/search');
      assert.equal(opts.method, 'POST');
      return new Response(JSON.stringify({results: [{title: 'T1', url: 'https://t.example.com', content: 'Snippet 1'}]}), {status: 200});
    }
  });
  assert.equal(tavilyResult.provider, 'tavily');
  assert.equal(tavilyResult.results[0].title, 'T1');

  await assert.rejects(() => performWebSearch('   '), /Invalid search query/);
  await assert.rejects(() => performWebSearch('fail', {fetchImpl: async () => new Response('err', {status: 503})}), /HTTP 503/);
});

test('web_fetch extracts clean page content and enforces strict SSRF boundaries', async () => {
  assert.equal(isPrivateIp('127.0.0.1'), true);
  assert.equal(isPrivateIp('10.0.0.5'), true);
  assert.equal(isPrivateIp('192.168.1.1'), true);
  assert.equal(isPrivateIp('172.16.4.2'), true);
  assert.equal(isPrivateIp('::1'), true);
  assert.equal(isPrivateIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateIp('93.184.216.34'), false);

  await assert.rejects(() => assertPublicHttpUrl('http://localhost:8000/health'), /local or private/);
  await assert.rejects(() => assertPublicHttpUrl('http://127.0.0.1:4310/'), /private IP/);
  await assert.rejects(() => assertPublicHttpUrl('file:///etc/passwd'), /http and https/);
  await assert.rejects(() => assertPublicHttpUrl('https://user:pass@example.com/'), /credentials/);
  await assert.rejects(
    () => assertPublicHttpUrl('https://internal.example.com/', {lookupImpl: async () => [{address: '10.1.2.3'}]}),
    /private network/
  );

  const html = `<!doctype html><html><head><title>Becoming Guide</title><style>.x{color:red}</style></head>
    <body><nav>Menu</nav><main><h1>Core Idea</h1><p>First paragraph &amp; insight.</p><script>alert(1)</script></main><footer>Footer</footer></body></html>`;
  const extracted = extractReadablePage(html, 500);
  assert.equal(extracted.title, 'Becoming Guide');
  assert.match(extracted.content, /Core Idea/);
  assert.match(extracted.content, /First paragraph & insight\./);
  assert.doesNotMatch(extracted.content, /alert\(1\)|Menu|Footer/);

  const fetched = await performWebFetch('https://example.com/article', {
    lookupImpl: async () => [{address: '93.184.216.34'}],
    fetchImpl: async () => new Response(html, {status: 200, headers: {'Content-Type': 'text/html; charset=utf-8'}})
  });
  assert.equal(fetched.title, 'Becoming Guide');
  assert.equal(fetched.truncated, false);

  // Redirect to private IP must be blocked
  await assert.rejects(() => performWebFetch('https://example.com/redir', {
    lookupImpl: async host => host === 'example.com' ? [{address: '93.184.216.34'}] : [{address: '127.0.0.1'}],
    fetchImpl: async () => new Response('', {status: 302, headers: {Location: 'http://127.0.0.1:8000/secret'}})
  }), /private IP/);

  // Binary MIME rejected
  await assert.rejects(() => performWebFetch('https://example.com/file.pdf', {
    lookupImpl: async () => [{address: '93.184.216.34'}],
    fetchImpl: async () => new Response('PDF', {status: 200, headers: {'Content-Type': 'application/pdf'}})
  }), /Unsupported content type/);
});

test('ConversationCompactor incrementally folds older turns, persists across reopen, and cleans up on clear', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'becoming-compact-'));
  const dbPath = join(dir, 'agent.sqlite3');
  try {
    const store = new Store(dbPath);
    const prompts = [];
    const mockModel = {
      complete: async messages => {
        prompts.push(messages[1].content);
        return '- 核心目标：设计个人成长产品\n- 关键约束：先做轻量 MVP，不做重社交';
      }
    };
    const compactor = new ConversationCompactor(store, mockModel, {keepRecent: 2, minBatch: 2});

    // Append 5 turns -> 3 older turns beyond keepRecent=2 -> needs compaction
    for (let i = 1; i <= 5; i++) {
      store.append(`问题 ${i}`, `回答 ${i}`);
    }
    assert.equal(compactor.needsCompaction('default', 2), true);
    const res1 = await compactor.compact('default', {keepRecent: 2});
    assert.equal(res1.status, 'compacted');
    assert.equal(res1.added_turns, 3);
    assert.equal(res1.summary.covered_turns, 3);
    assert.match(prompts[0], /问题 1/);
    assert.match(prompts[0], /问题 3/);
    assert.doesNotMatch(prompts[0], /问题 4/);

    // No new older turns yet -> noop
    assert.equal(compactor.needsCompaction('default', 2), false);
    const noop = await compactor.compact('default', {keepRecent: 2});
    assert.equal(noop.status, 'noop');
    store.close();

    // Persists across SQLite reopen
    const reopened = new Store(dbPath);
    const reopenedCompactor = new ConversationCompactor(reopened, mockModel, {keepRecent: 2, minBatch: 2});
    assert.match(reopenedCompactor.contextBlock('default'), /已覆盖更早的 3 轮/);
    assert.match(reopenedCompactor.contextBlock('default'), /轻量 MVP/);
    assert.equal(reopenedCompactor.clear('default'), true);
    assert.equal(reopenedCompactor.contextBlock('default'), '');
    reopened.close();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Agent integrates reasoningEffort, live reasoning stream, research tools, date context, and rolling compaction end-to-end', async () => {
  const store = new Store(':memory:');
  try {
    const registry = new CapabilityRegistry();
    registerResearchCapabilities(registry, {
      lookupImpl: async () => [{address: '93.184.216.34'}],
      fetchImpl: async url => {
        if (String(url).includes('bing.com')) {
          return new Response('<rss><channel><item><title>Rate Benchmark</title><link>https://example.com/rates</link><description>Average rate is 4.5%.</description></item></channel></rss>', {status: 200});
        }
        return new Response('<html><head><title>Rates</title></head><body><p>Standard annual rate is 4.5%.</p></body></html>', {status: 200, headers: {'Content-Type': 'text/html'}});
      }
    });

    const compactModel = {complete: async () => '- 早期约束：用户预算 10 万元，目标稳健增值'};
    const compactor = new ConversationCompactor(store, compactModel, {keepRecent: 2, minBatch: 2});
    for (let i = 1; i <= 4; i++) store.append(`历史问题 ${i}`, `历史回答 ${i}`);
    await compactor.compact('default', {keepRecent: 2});

    let round = 0;
    const seenEfforts = [];
    const seenReasoning = [];
    const agent = new Agent(store, {
      streamStructured: async (messages, opts) => {
        round++;
        seenEfforts.push(opts.reasoningEffort);
        if (round === 1) {
          assert.match(messages[0].content, /【当前时间】/);
          assert.match(messages[0].content, /较早对话脉络摘要/);
          assert.match(messages[0].content, /用户预算 10 万元/);
          opts.onReasoning?.('**先检索基准利率并精确计算复利**');
          return {
            text: '',
            reasoning: '**先检索基准利率并精确计算复利**',
            tool_calls: [
              {id: 'tc-search', type: 'function', function: {name: 'web_search', arguments: JSON.stringify({query: 'rate benchmark'})}},
              {id: 'tc-calc', type: 'function', function: {name: 'calculate', arguments: JSON.stringify({expression: 'round(compound(100000, 0.045, 5), 2)'})}}
            ],
            streamed: true
          };
        }
        if (round === 2) {
          const calcMsg = messages.find(m => m.role === 'tool' && m.tool_call_id === 'tc-calc');
          assert.ok(calcMsg && calcMsg.content.includes('124618.19'));
          opts.onReasoning?.('**核对原始来源页面**');
          return {
            text: '',
            reasoning: '**核对原始来源页面**',
            tool_calls: [{id: 'tc-fetch', type: 'function', function: {name: 'web_fetch', arguments: JSON.stringify({url: 'https://example.com/rates'})}}],
            streamed: true
          };
        }
        opts.onToken?.('按 4.5% 复利 5 年后约为 124,618.19 元。');
        return {text: '按 4.5% 复利 5 年后约为 124,618.19 元。', tool_calls: [], streamed: true};
      }
    }, {capabilities: registry, compactor, historyTurns: 2, defaultReasoningEffort: 'high'});

    const turn = await agent.replyStream('帮我查一下基准利率，算下 10 万存 5 年复利是多少', 'default', {
      onReasoning: chunk => seenReasoning.push(chunk)
    });

    assert.deepEqual(seenEfforts, ['high', 'high', 'high']);
    assert.equal(seenReasoning.join(''), '**先检索基准利率并精确计算复利**\n\n**核对原始来源页面**');
    assert.equal(turn.reasoning_effort, 'high');
    assert.equal(turn.reasoning, '**先检索基准利率并精确计算复利**\n\n**核对原始来源页面**');
    assert.deepEqual(turn.event.capabilities.map(e => e.name), ['web_search', 'calculate', 'web_fetch']);
    assert.match(turn.assistant, /124,618\.19/);

    // Adding more turns enqueues conversation.compact job and BackgroundWorker executes it
    const worker = new BackgroundWorker(store, {
      'conversation.compact': id => {
        const t = store.turn(id);
        return t ? compactor.compact(t.conversation_id, {keepRecent: 2}) : null;
      }
    });
    store.append('继续讨论 5', '回应 5');
    store.append('继续讨论 6', '回应 6');
    const simpleAgent = new Agent(store, {
      completeStructured: async () => ({text: '好的，明白。', tool_calls: []})
    }, {capabilities: registry, compactor, historyTurns: 2});
    const t7 = await simpleAgent.reply('继续讨论 7');
    assert.ok(t7.event.queued_job_ids.length >= 1);
    assert.equal(await worker.tick(), true);
    assert.ok(compactor.getSummary('default').covered_turns > 2);
  } finally {
    store.close();
  }
});

test('Web server accepts reasoning_effort on /api/chat/stream, streams reasoning SSE, and rejects invalid effort', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'becoming-reason-web-'));
  let seenEffort = null;
  const gateway = createHttpServer(async (req, res) => {
    if (req.url === '/v1/llm/stream') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      seenEffort = body.reasoning_effort ?? null;
      res.writeHead(200, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache'});
      res.write('data: ' + JSON.stringify({choices: [{delta: {reasoning_content: '逐步推演中…'}}]}) + '\n\n');
      res.write('data: ' + JSON.stringify({choices: [{delta: {content: '最终清晰回答。'}, finish_reason: 'stop'}]}) + '\n\n');
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
  const gwPort = gateway.address().port;
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const runtimeDir = fileURLToPath(new URL('..', import.meta.url));
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: runtimeDir,
    stdio: 'ignore',
    env: {
      ...process.env,
      BECOMING_LOCAL_PORT: String(port),
      BECOMING_LOCAL_DB: join(dir, 'agent.sqlite3'),
      BECOMING_LOCAL_GROWTH_DB: join(dir, 'growth.sqlite3'),
      BECOMING_GATEWAY: 'http://127.0.0.1:' + gwPort,
      BECOMING_ENABLE_LONG_MEMORY: '0',
      BECOMING_ENABLE_PERSONAL_UNDERSTANDING: '0',
      BECOMING_DISABLE_SCHEDULER: '1',
      BECOMING_DISABLE_AUTH: '1'
    }
  });
  try {
    let ready = false;
    for (let i = 0; i < 50; i++) {
      try { const r = await fetch(base + '/api/status'); if (r.ok) { ready = true; break; } } catch {}
      await delay(50);
    }
    assert.equal(ready, true, 'server did not start');

    // Invalid reasoning_effort rejected with 400
    const badRes = await fetch(base + '/api/chat/stream', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Origin: base},
      body: JSON.stringify({text: 'hi', request_id: '22222222-2222-4222-8222-222222222222', reasoning_effort: 'ultra'})
    });
    assert.equal(badRes.status, 400);

    // Valid stream emits reasoning SSE event and forwards reasoning_effort to gateway
    const okRes = await fetch(base + '/api/chat/stream', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Origin: base},
      body: JSON.stringify({text: '请深度分析', request_id: '33333333-3333-4333-8333-333333333333', reasoning_effort: 'high'})
    });
    assert.equal(okRes.status, 200);
    const sse = await okRes.text();
    assert.equal(seenEffort, 'high');
    assert.match(sse, /event: reasoning/);
    assert.match(sse, /逐步推演中/);
    assert.match(sse, /最终清晰回答/);
  } finally {
    child.kill('SIGTERM');
    await new Promise(resolve => setTimeout(resolve, 80));
    await new Promise(resolve => gateway.close(resolve));
    rmSync(dir, {recursive: true, force: true});
  }
});
