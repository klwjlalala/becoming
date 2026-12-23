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
  // Strip HTML tags first, then decode entities; if entities encoded tags (e.g. RSS &lt;b&gt;), strip recognized HTML tags after decoding without eating "a < b and c > d".
  const step1 = unwrapped.replace(/<[^>]+>/g, ' ');
  return decodeEntities(step1)
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s+[^>]*)?>/gi, ' ')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseIpv6Hextets(ip) {
  const raw = String(ip || '').toLowerCase().split('%')[0];
  let work = raw;
  const lastColon = work.lastIndexOf(':');
  if (lastColon !== -1 && work.slice(lastColon + 1).includes('.')) {
    const v4 = work.slice(lastColon + 1).split('.').map(Number);
    if (v4.length !== 4 || v4.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    work = work.slice(0, lastColon + 1) + hi + ':' + lo;
  }
  const halves = work.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const full = halves.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;
  if (full.length !== 8) return null;
  const hextets = full.map(part => Number.parseInt(part, 16));
  if (hextets.some(n => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return hextets;
}

export function isPrivateIp(ip) {
  const clean = String(ip || '').replace(/^\[|\]$/g, '').split('%')[0];
  const version = isIP(clean);
  if (version === 4) {
    const parts = clean.split('.').map(Number);
    const [a, b, c] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    const h = parseIpv6Hextets(clean);
    if (!h) return true;
    // Unspecified ::/128 and loopback ::1/128
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) return true;
    // IPv4-mapped ::ffff:0:0/96, IPv4-compatible ::/96, and SIIT IPv4-translated ::ffff:0:0:0/96
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && ((h[4] === 0 && (h[5] === 0xffff || h[5] === 0)) || (h[4] === 0xffff && h[5] === 0))) {
      const v4 = `${(h[6] >> 8) & 0xff}.${h[6] & 0xff}.${(h[7] >> 8) & 0xff}.${h[7] & 0xff}`;
      return isPrivateIp(v4);
    }
    // NAT64 well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48
    if (h[0] === 0x0064 && h[1] === 0xff9b) {
      if (h[2] === 0x0001) return true;
      if (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
        const v4 = `${(h[6] >> 8) & 0xff}.${h[6] & 0xff}.${(h[7] >> 8) & 0xff}.${h[7] & 0xff}`;
        return isPrivateIp(v4);
      }
    }
    // 6to4 2002::/16 (embeds IPv4 in h[1]..h[2])
    if (h[0] === 0x2002) {
      const v4 = `${(h[1] >> 8) & 0xff}.${h[1] & 0xff}.${(h[2] >> 8) & 0xff}.${h[2] & 0xff}`;
      if (isPrivateIp(v4)) return true;
    }
    // Unique local fc00::/7
    if ((h[0] & 0xfe00) === 0xfc00) return true;
    // Link-local fe80::/10 and deprecated site-local fec0::/10
    if ((h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xffc0) === 0xfec0) return true;
    // Multicast ff00::/8
    if ((h[0] & 0xff00) === 0xff00) return true;
    // Discard-only 100::/64 and documentation 2001:db8::/32
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
    if (h[0] === 0x2001 && h[1] === 0x0db8) return true;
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
  const mainMatch = raw.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const articleMatches = raw.match(/<article\b[^>]*>[\s\S]*?<\/article>/gi);
  const singleArticle = articleMatches && articleMatches.length === 1 ? articleMatches[0] : '';
  const source = mainMatch && mainMatch[1].length >= 160
    ? mainMatch[1]
    : (singleArticle.length >= 160 ? singleArticle : raw);
  const cleaned = source
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, ' ')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, ' ')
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
  const looksBlocked = !results.length && /<html\b|captcha|challenge/i.test(xml) && !/<rss\b/i.test(xml);
  return {
    query: cleanQuery,
    provider: 'bing_rss',
    count: results.length,
    results,
    ...(looksBlocked ? {note: 'Search endpoint returned non-RSS/anti-bot page; configure BECOMING_SEARCH_PROVIDER (tavily/brave) for reliable web search.'} : {})
  };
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
      try { await res.body?.cancel(); } catch {}
      const location = res.headers.get('location');
      if (!location) throw Error('Redirect without location');
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = (await assertPublicHttpUrl(nextUrl, {lookupImpl})).toString();
      continue;
    }
    break;
  }
  if (!res) throw Error('Failed to fetch URL');
  if (res.status >= 300 && res.status < 400) { try { await res.body?.cancel(); } catch {} throw Error('Too many redirects'); }
  if (!res.ok) { try { await res.body?.cancel(); } catch {} throw Error('Fetch HTTP ' + res.status); }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType && !/(?:text\/|application\/json|application\/xml|application\/xhtml\+xml)/.test(contentType)) {
    try { await res.body?.cancel(); } catch {}
    throw Error('Unsupported content type: ' + contentType.split(';')[0]);
  }

  const charsetMatch = contentType.match(/charset\s*=\s*["']?([a-z0-9._-]+)["']?/i);
  let decoder;
  try {
    decoder = new TextDecoder(charsetMatch ? charsetMatch[1] : 'utf-8');
  } catch {
    decoder = new TextDecoder('utf-8');
  }

  let rawText = '';
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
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
const requireArity = (name, args, min, max = min) => {
  if (args.length < min || args.length > max) {
    throw Error(`${name} requires ${min === max ? min : `${min}..${max}`} argument(s)`);
  }
};
const MATH_FUNCTIONS = Object.freeze({
  sqrt: args => { requireArity('sqrt', args, 1); return Math.sqrt(args[0]); },
  abs: args => { requireArity('abs', args, 1); return Math.abs(args[0]); },
  floor: args => { requireArity('floor', args, 1); return Math.floor(args[0]); },
  ceil: args => { requireArity('ceil', args, 1); return Math.ceil(args[0]); },
  round: args => {
    requireArity('round', args, 1, 2);
    const d = Math.max(0, Math.min(10, Math.trunc(args[1] ?? 0)));
    const factor = 10 ** d;
    return Math.round(args[0] * factor) / factor;
  },
  log: args => { requireArity('log', args, 1); return Math.log(args[0]); },
  log10: args => { requireArity('log10', args, 1); return Math.log10(args[0]); },
  exp: args => { requireArity('exp', args, 1); return Math.exp(args[0]); },
  pow: args => { requireArity('pow', args, 2); return Math.pow(args[0], args[1]); },
  sin: args => { requireArity('sin', args, 1); return Math.sin(args[0]); },
  cos: args => { requireArity('cos', args, 1); return Math.cos(args[0]); },
  tan: args => { requireArity('tan', args, 1); return Math.tan(args[0]); },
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
  compound: args => {
    requireArity('compound', args, 3);
    const [principal, rate, periods] = args;
    return principal * Math.pow(1 + rate, periods);
  },
  pmt: args => {
    requireArity('pmt', args, 3);
    const [rate, nper, pv] = args;
    if (nper <= 0) throw Error('pmt requires (rate, nper > 0, pv)');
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
    if (ch === '*' && expr[i + 1] === '*') {
      tokens.push({type: 'op', value: '^'});
      i += 2;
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
  const peek = (offset = 0) => tokens[pos + offset] || null;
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
    let left = parseUnary();
    while (peek()?.type === 'op' && ['*', '/', '%'].includes(peek().value)) {
      const op = consume().value;
      const right = parseUnary();
      if ((op === '/' || op === '%') && right === 0) throw Error('Division by zero');
      left = op === '*' ? left * right : op === '/' ? left / right : left % right;
    }
    return left;
  }

  function parseUnary() {
    if (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const val = parseUnary();
      return op === '-' ? -val : val;
    }
    return parsePower();
  }

  function parsePower() {
    let base = parsePostfix();
    if (peek()?.type === 'op' && peek().value === '^') {
      consume();
      const exponent = parseUnary();
      base = Math.pow(base, exponent);
    }
    return base;
  }

  function parsePostfix() {
    let val = parsePrimary();
    // Support percentage suffix (e.g. 5% -> 0.05) when '%' is not followed by an operand (otherwise '%' is binary modulo).
    while (peek()?.type === 'op' && peek().value === '%') {
      const after = peek(1);
      const startsOperand = after && (after.type === 'num' || after.type === 'id' || (after.type === 'op' && after.value === '('));
      if (startsOperand) break;
      consume();
      val /= 100;
    }
    return val;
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
        if (!Object.hasOwn(MATH_FUNCTIONS, tok.value)) throw Error('Unknown function: ' + tok.value);
        const fn = MATH_FUNCTIONS[tok.value];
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
  const rounded = Number.isSafeInteger(value) ? value : Number(value.toPrecision(12));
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
    description: 'Search the live web for up-to-date facts, docs, news, or benchmarks.',
    category: 'research',
    parallelSafe: true,
    keywords: ['搜索', '联网', '查资料', '最新', '调研', '竞品', 'web', 'search', 'lookup', 'news'],
    alwaysAvailable: true,
    parameters: {
      type: 'object',
      properties: {
        query: {type: 'string', minLength: 1, maxLength: 300},
        max_results: {type: 'integer', minimum: 1, maximum: 10}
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
    description: 'Fetch readable text from a public HTTP/HTTPS web page.',
    category: 'research',
    parallelSafe: true,
    keywords: ['读取网页', '打开链接', '抓取', '文章', 'url', 'fetch', 'webpage', 'browse'],
    alwaysAvailable: true,
    parameters: {
      type: 'object',
      properties: {
        url: {type: 'string', minLength: 8, maxLength: 2000},
        max_chars: {type: 'integer', minimum: 500, maximum: 12000}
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
    description: 'Evaluate math/stats/finance expressions (+ - * / % ^ **, sqrt, round, log, pow, sum, avg, median, compound(p,r,n), pmt(r,n,pv)).',
    category: 'research',
    parallelSafe: true,
    keywords: ['计算', '算术', '复利', '房贷', '统计', '预算', 'math', 'calculate', 'finance'],
    alwaysAvailable: true,
    parameters: {
      type: 'object',
      properties: {
        expression: {type: 'string', minLength: 1, maxLength: 400}
      },
      required: ['expression'],
      additionalProperties: false
    },
    handler: args => evaluateMathExpression(args.expression)
  });

  return registry;
}
