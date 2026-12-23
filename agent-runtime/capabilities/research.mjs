import {lookup as dnsLookup} from 'node:dns/promises';
import {isIP} from 'node:net';

const USER_AGENT = 'BecomingAgent/1.0 (+https://becoming.local)';
const MAX_FETCH_BYTES = 512 * 1024;

function decodeEntities(text) {
  return String(text || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'");
}

function stripTags(html) {
  const unwrapped = String(html || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return decodeEntities(unwrapped)
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function isPrivateIp(ip) {
  const version = isIP(ip);
  if (version === 4) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    const low = ip.toLowerCase();
    if (low === '::' || low === '::1') return true;
    if (low.startsWith('fc') || low.startsWith('fd')) return true;
    if (/^fe[89ab]/i.test(low)) return true;
    if (low.startsWith('ff')) return true;
    const mapped = low.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    return false;
  }
  return true;
}

export async function assertPublicHttpUrl(rawUrl, {lookupImpl = dnsLookup} = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 2000) {
    throw Error('Invalid URL');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw Error('Invalid URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw Error('Only http and https URLs are supported');
  }
  if (parsed.username || parsed.password) {
    throw Error('URLs with embedded credentials are not allowed');
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw Error('Access to local or private hosts is blocked');
  }
  if (isIP(hostname)) {
    if (isPrivateIp(hostname)) throw Error('Access to private IP addresses is blocked');
    return parsed;
  }
  const records = await lookupImpl(hostname, {all: true});
  if (!Array.isArray(records) || !records.length) {
    throw Error('Unable to resolve host');
  }
  for (const record of records) {
    if (!record?.address || isPrivateIp(record.address)) {
      throw Error('Access to private network addresses is blocked');
    }
  }
  return parsed;
}

export function parseBingRss(xml, maxResults = 6) {
  const results = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRe.exec(String(xml || ''))) && results.length < maxResults) {
    const chunk = match[1];
    const readTag = name => {
      const m = chunk.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'));
      return m ? stripTags(m[1]) : '';
    };
    const title = readTag('title');
    const url = readTag('link');
    const snippet = readTag('description');
    const published_at = readTag('pubDate') || null;
    if (!title || !url || !/^https?:\/\//i.test(url)) continue;
    results.push({title, url, snippet, ...(published_at ? {published_at} : {})});
  }
  return results;
}

export function extractReadablePage(html, maxChars = 8000) {
  const raw = String(html || '');
  const titleMatch = raw.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]).slice(0, 200) : '';
  const cleaned = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(?:nav|header|footer|aside|form)\b[^>]*>[\s\S]*?<\/(?:nav|header|footer|aside|form)>/gi, ' ')
    .replace(/<(?:br|hr)\b[^>]*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|article|main|li|tr|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<(?:h[1-6])\b[^>]*>/gi, '\n## ')
    .replace(/<li\b[^>]*>/gi, '\n- ');
  const text = decodeEntities(cleaned.replace(/<[^>]+>/g, ' '))
    .split('\n')
    .map(line => line.replace(/[ \t\r\f\v]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  const truncated = text.length > maxChars;
  return {
    title,
    content: truncated ? text.slice(0, maxChars).trimEnd() + '\n…（内容已截断）' : text,
    truncated
  };
}

export async function performWebSearch(query, {maxResults = 6, signal = null, fetchImpl = fetch, env = process.env} = {}) {
  if (typeof query !== 'string' || !query.trim() || query.trim().length > 300) {
    throw Error('Invalid search query');
  }
  const limit = Number.isInteger(maxResults) ? Math.max(1, Math.min(10, maxResults)) : 6;
  const cleanQuery = query.trim();
  const timeout = AbortSignal.timeout(15000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const provider = (env.BECOMING_SEARCH_PROVIDER || '').trim().toLowerCase();
  const apiKey = (env.BECOMING_SEARCH_API_KEY || '').trim();

  if (apiKey && provider === 'tavily') {
    const res = await fetchImpl('https://api.tavily.com/search', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'User-Agent': USER_AGENT},
      body: JSON.stringify({api_key: apiKey, query: cleanQuery, max_results: limit, search_depth: 'basic'}),
      signal: combined
    });
    if (!res.ok) throw Error('Web search upstream HTTP ' + res.status);
    const data = await res.json();
    const results = (Array.isArray(data?.results) ? data.results : []).slice(0, limit).map(item => ({
      title: String(item.title || '').trim(),
      url: String(item.url || '').trim(),
      snippet: String(item.content || '').trim().slice(0, 400)
    })).filter(r => r.title && r.url);
    return {query: cleanQuery, provider: 'tavily', count: results.length, results};
  }

  if (apiKey && provider === 'brave') {
    const url = 'https://api.search.brave.com/res/v1/web/search?q=' + encodeURIComponent(cleanQuery) + '&count=' + limit;
    const res = await fetchImpl(url, {
      headers: {'Accept': 'application/json', 'X-Subscription-Token': apiKey, 'User-Agent': USER_AGENT},
      signal: combined
    });
    if (!res.ok) throw Error('Web search upstream HTTP ' + res.status);
    const data = await res.json();
    const results = (Array.isArray(data?.web?.results) ? data.web.results : []).slice(0, limit).map(item => ({
      title: String(item.title || '').trim(),
      url: String(item.url || '').trim(),
      snippet: stripTags(item.description || '').slice(0, 400)
    })).filter(r => r.title && r.url);
    return {query: cleanQuery, provider: 'brave', count: results.length, results};
  }

  const rssUrl = 'https://www.bing.com/search?format=rss&q=' + encodeURIComponent(cleanQuery);
  const res = await fetchImpl(rssUrl, {
    headers: {'User-Agent': USER_AGENT, 'Accept': 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8'},
    signal: combined
  });
  if (!res.ok) throw Error('Web search upstream HTTP ' + res.status);
  const xml = await res.text();
  const results = parseBingRss(xml, limit);
  return {query: cleanQuery, provider: 'bing_rss', count: results.length, results};
}

export async function performWebFetch(rawUrl, {maxChars = 8000, signal = null, fetchImpl = fetch, lookupImpl = dnsLookup} = {}) {
  const limit = Number.isInteger(maxChars) ? Math.max(500, Math.min(12000, maxChars)) : 8000;
  const timeout = AbortSignal.timeout(15000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let currentUrl = (await assertPublicHttpUrl(rawUrl, {lookupImpl})).toString();
  let res = null;
  for (let hops = 0; hops < 4; hops++) {
    res = await fetchImpl(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {'User-Agent': USER_AGENT, 'Accept': 'text/html, text/plain, application/json, application/xhtml+xml;q=0.9, */*;q=0.1'},
      signal: combined
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw Error('Redirect without location');
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = (await assertPublicHttpUrl(nextUrl, {lookupImpl})).toString();
      continue;
    }
    break;
  }
  if (!res) throw Error('Failed to fetch URL');
  if (res.status >= 300 && res.status < 400) throw Error('Too many redirects');
  if (!res.ok) throw Error('Fetch HTTP ' + res.status);

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType && !/(?:text\/|application\/json|application\/xml|application\/xhtml\+xml)/.test(contentType)) {
    throw Error('Unsupported content type: ' + contentType.split(';')[0]);
  }

  let rawText = '';
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let totalBytes = 0;
    try {
      while (totalBytes < MAX_FETCH_BYTES) {
        const {value, done} = await reader.read();
        if (done) break;
        const remaining = MAX_FETCH_BYTES - totalBytes;
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        totalBytes += slice.byteLength;
        rawText += decoder.decode(slice, {stream: true});
        if (totalBytes >= MAX_FETCH_BYTES) break;
      }
      rawText += decoder.decode();
    } finally {
      try { await reader.cancel(); } catch {}
    }
  } else {
    rawText = (await res.text()).slice(0, MAX_FETCH_BYTES);
  }

  if (contentType.includes('application/json') || contentType.includes('text/plain')) {
    const trimmed = rawText.trim();
    const truncated = trimmed.length > limit;
    return {
      url: rawUrl,
      final_url: currentUrl,
      title: '',
      content: truncated ? trimmed.slice(0, limit) + '\n…（内容已截断）' : trimmed,
      truncated
    };
  }

  const parsed = extractReadablePage(rawText, limit);
  return {
    url: rawUrl,
    final_url: currentUrl,
    title: parsed.title,
    content: parsed.content,
    truncated: parsed.truncated
  };
}

/* Safe recursive-descent math & finance evaluator (no eval/Function) */
const MATH_CONSTANTS = Object.freeze({pi: Math.PI, e: Math.E});
const MATH_FUNCTIONS = Object.freeze({
  sqrt: ([x]) => Math.sqrt(x),
  abs: ([x]) => Math.abs(x),
  floor: ([x]) => Math.floor(x),
  ceil: ([x]) => Math.ceil(x),
  round: ([x, digits = 0]) => {
    const d = Math.max(0, Math.min(10, Math.trunc(digits)));
    const factor = 10 ** d;
    return Math.round(x * factor) / factor;
  },
  log: ([x]) => Math.log(x),
  log10: ([x]) => Math.log10(x),
  exp: ([x]) => Math.exp(x),
  pow: ([a, b]) => Math.pow(a, b),
  sin: ([x]) => Math.sin(x),
  cos: ([x]) => Math.cos(x),
  tan: ([x]) => Math.tan(x),
  min: args => { if (!args.length) throw Error('min requires arguments'); return Math.min(...args); },
  max: args => { if (!args.length) throw Error('max requires arguments'); return Math.max(...args); },
  sum: args => args.reduce((a, b) => a + b, 0),
  avg: args => { if (!args.length) throw Error('avg requires arguments'); return args.reduce((a, b) => a + b, 0) / args.length; },
  mean: args => { if (!args.length) throw Error('mean requires arguments'); return args.reduce((a, b) => a + b, 0) / args.length; },
  median: args => {
    if (!args.length) throw Error('median requires arguments');
    const sorted = [...args].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  },
  compound: ([principal, rate, periods]) => {
    if (principal === undefined || rate === undefined || periods === undefined) throw Error('compound requires (principal, rate, periods)');
    return principal * Math.pow(1 + rate, periods);
  },
  pmt: ([rate, nper, pv]) => {
    if (rate === undefined || nper === undefined || pv === undefined || nper <= 0) throw Error('pmt requires (rate, nper, pv)');
    if (rate === 0) return pv / nper;
    return (pv * rate) / (1 - Math.pow(1 + rate, -nper));
  }
});

function tokenizeMath(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < expr.length && /[0-9._]/.test(expr[j])) j++;
      if (j < expr.length && (expr[j] === 'e' || expr[j] === 'E')) {
        j++;
        if (j < expr.length && (expr[j] === '+' || expr[j] === '-')) j++;
        while (j < expr.length && /[0-9]/.test(expr[j])) j++;
      }
      const raw = expr.slice(i, j).replace(/_/g, '');
      const num = Number(raw);
      if (!Number.isFinite(num)) throw Error('Invalid number: ' + raw);
      tokens.push({type: 'num', value: num});
      i = j;
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      let j = i;
      while (j < expr.length && /[a-zA-Z0-9]/.test(expr[j])) j++;
      tokens.push({type: 'id', value: expr.slice(i, j).toLowerCase()});
      i = j;
      continue;
    }
    if ('+-*/%^(),'.includes(ch)) {
      tokens.push({type: 'op', value: ch});
      i++;
      continue;
    }
    throw Error('Unsupported character in expression: ' + ch);
  }
  return tokens;
}

export function evaluateMathExpression(expression) {
  if (typeof expression !== 'string' || !expression.trim() || expression.trim().length > 400) {
    throw Error('Invalid mathematical expression');
  }
  const normalized = expression.trim()
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/，/g, ',');
  const tokens = tokenizeMath(normalized);
  if (!tokens.length) throw Error('Empty expression');
  let pos = 0;
  let depth = 0;
  const peek = () => tokens[pos] || null;
  const consume = () => tokens[pos++];

  function parseExpression() {
    if (++depth > 40) throw Error('Expression too deeply nested');
    let left = parseTerm();
    while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    depth--;
    return left;
  }

  function parseTerm() {
    let left = parsePower();
    while (peek()?.type === 'op' && ['*', '/', '%'].includes(peek().value)) {
      const op = consume().value;
      const right = parsePower();
      if ((op === '/' || op === '%') && right === 0) throw Error('Division by zero');
      left = op === '*' ? left * right : op === '/' ? left / right : left % right;
    }
    return left;
  }

  function parsePower() {
    let base = parseUnary();
    if (peek()?.type === 'op' && peek().value === '^') {
      consume();
      const exponent = parsePower();
      base = Math.pow(base, exponent);
    }
    return base;
  }

  function parseUnary() {
    if (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const val = parseUnary();
      return op === '-' ? -val : val;
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const tok = peek();
    if (!tok) throw Error('Unexpected end of expression');
    if (tok.type === 'num') {
      consume();
      return tok.value;
    }
    if (tok.type === 'op' && tok.value === '(') {
      consume();
      const val = parseExpression();
      if (peek()?.type !== 'op' || peek().value !== ')') throw Error('Unclosed parenthesis');
      consume();
      return val;
    }
    if (tok.type === 'id') {
      consume();
      if (peek()?.type === 'op' && peek().value === '(') {
        consume();
        const fn = MATH_FUNCTIONS[tok.value];
        if (!fn) throw Error('Unknown function: ' + tok.value);
        const args = [];
        if (!(peek()?.type === 'op' && peek().value === ')')) {
          while (true) {
            args.push(parseExpression());
            if (peek()?.type === 'op' && peek().value === ',') { consume(); continue; }
            break;
          }
        }
        if (peek()?.type !== 'op' || peek().value !== ')') throw Error('Missing closing parenthesis for ' + tok.value);
        consume();
        return fn(args);
      }
      if (Object.hasOwn(MATH_CONSTANTS, tok.value)) return MATH_CONSTANTS[tok.value];
      throw Error('Unknown identifier: ' + tok.value);
    }
    throw Error('Unexpected token: ' + tok.value);
  }

  const value = parseExpression();
  if (pos !== tokens.length) throw Error('Unexpected trailing token: ' + tokens[pos].value);
  if (!Number.isFinite(value)) throw Error('Result is not a finite number');
  const rounded = Number(value.toPrecision(12));
  return {
    expression: expression.trim(),
    value: rounded,
    formatted: Number.isInteger(rounded) ? rounded.toLocaleString('en-US') : String(rounded)
  };
}

export function registerResearchCapabilities(registry, {fetchImpl = fetch, lookupImpl = dnsLookup, env = process.env} = {}) {
  if (!registry) throw Error('Capability registry is required');

  registry.register({
    name: 'web_search',
    description: 'Search the live web for up-to-date facts, product benchmarks, documentation, news, or reference cases. Use whenever current or external information would make your answer materially more accurate and grounded.',
    category: 'research',
    keywords: ['搜索', '联网', '查资料', '最新', '调研', '竞品', 'web', 'search', 'lookup', 'news'],
    alwaysAvailable: true,
    parameters: {
      type: 'object',
      properties: {
        query: {type: 'string', minLength: 1, maxLength: 300, description: 'Focused search keywords.'},
        max_results: {type: 'integer', minimum: 1, maximum: 10, description: 'Maximum results to return (default 6).'}
      },
      required: ['query'],
      additionalProperties: false
    },
    handler: async (args, {signal} = {}) => performWebSearch(args.query, {
      maxResults: args.max_results ?? 6,
      signal,
      fetchImpl,
      env
    })
  });

  registry.register({
    name: 'web_fetch',
    description: 'Fetch and extract clean readable text from a public HTTP/HTTPS web page. Use to read articles shared by the user or inspect promising URLs returned by web_search.',
    category: 'research',
    keywords: ['读取网页', '打开链接', '抓取', '文章', 'url', 'fetch', 'webpage', 'browse'],
    alwaysAvailable: true,
    parameters: {
      type: 'object',
      properties: {
        url: {type: 'string', minLength: 8, maxLength: 2000, description: 'Public http:// or https:// URL to read.'},
        max_chars: {type: 'integer', minimum: 500, maximum: 12000, description: 'Maximum readable characters to extract (default 8000).'}
      },
      required: ['url'],
      additionalProperties: false
    },
    handler: async (args, {signal} = {}) => performWebFetch(args.url, {
      maxChars: args.max_chars ?? 8000,
      signal,
      fetchImpl,
      lookupImpl
    })
  });

  registry.register({
    name: 'calculate',
    description: 'Evaluate mathematical, statistical, or financial expressions accurately (supports + - * / % ^, sqrt, round, log, pow, sum, avg, median, compound(principal, rate, periods), pmt(rate, nper, pv)). Use whenever exact numbers, percentages, budgets, or timelines matter.',
    category: 'research',
    keywords: ['计算', '算术', '复利', '房贷', '统计', '预算', 'math', 'calculate', 'finance'],
    alwaysAvailable: true,
    parameters: {
      type: 'object',
      properties: {
        expression: {type: 'string', minLength: 1, maxLength: 400, description: 'Mathematical expression, e.g. "compound(100000, 0.05, 10)" or "(4200 - 1850) / 4200 * 100".'}
      },
      required: ['expression'],
      additionalProperties: false
    },
    handler: args => evaluateMathExpression(args.expression)
  });

  return registry;
}
