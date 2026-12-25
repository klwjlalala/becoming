import {randomUUID} from 'node:crypto';

export const ARCHIVE_CATEGORIES = Object.freeze({
  idea: '想法',
  plan: '方案',
  insight: '洞察',
  decision: '结论',
  note: '笔记'
});

const CATEGORY_KEYS = Object.keys(ARCHIVE_CATEGORIES);
const ALLOWED_FIELDS = new Set(['title', 'summary', 'content', 'category', 'pinned', 'source_turn_id', 'suggestion_id']);

function cleanString(value, {name, min = 1, max = 200, optional = false} = {}) {
  if (value === undefined || value === null) {
    if (optional) return '';
    throw Error(`Invalid ${name}`);
  }
  if (typeof value !== 'string') throw Error(`Invalid ${name}`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) throw Error(`Invalid ${name}`);
  return trimmed;
}

function normalizeCategory(value, fallback = 'idea') {
  const next = value === undefined || value === null || value === '' ? fallback : value;
  if (typeof next !== 'string' || !CATEGORY_KEYS.includes(next)) throw Error('Invalid archive category');
  return next;
}

const TOKEN_STOPWORDS = new Set(['模块', '功能', '想法', '方案', '思路', '笔记', '总结', '记录', '建议', '优化', '问题', '系统', '内容', '设计', '计划', '使用', '通过', '以及', '可以', '这个', '一个', '用户', '增加', '新增', '补充', '机制', '能力', '支持']);
const CJK_PARTICLES = /[的了和与或及在是把让给时中前后当从对为被将可能要就都也还再更很最不没个件条]/g;

function tokenizeArchiveText(text) {
  const normalized = String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const tokens = new Set();
  if (!normalized) return tokens;
  for (const word of normalized.match(/[a-z0-9]{2,}/g) || []) tokens.add(word);
  for (const chunk of normalized.replace(CJK_PARTICLES, ' ').match(/[\u4e00-\u9fff]{2,}/g) || []) {
    for (let i = 0; i < chunk.length - 1; i++) {
      const gram = chunk.slice(i, i + 2);
      if (!TOKEN_STOPWORDS.has(gram)) tokens.add(gram);
    }
  }
  return tokens;
}

function tokenMatchStats(setA, setB) {
  if (!setA.size || !setB.size) return {shared: 0, ratio: 0};
  let shared = 0;
  for (const token of setA) if (setB.has(token)) shared++;
  return {shared, ratio: shared ? shared / Math.min(setA.size, setB.size) : 0};
}

function hydrateArchive(row) {
  if (!row) return null;
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    title: row.title,
    summary: row.summary,
    content: row.content,
    category: row.category,
    pinned: Boolean(row.pinned),
    version: row.version ?? 1,
    source_turn_id: row.source_turn_id ?? null,
    last_suggestion_id: row.last_suggestion_id ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

export class ChatArchiveStore {
  constructor(store) {
    if (!store?.db) throw Error('Store with SQLite db is required');
    this.store = store;
    this.db = store.db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chat_archives(
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL DEFAULT 'default' REFERENCES conversations(id) ON DELETE CASCADE,
        title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 80),
        summary TEXT NOT NULL CHECK(length(trim(summary)) BETWEEN 1 AND 240),
        content TEXT NOT NULL CHECK(length(trim(content)) BETWEEN 1 AND 6000),
        category TEXT NOT NULL DEFAULT 'idea' CHECK(category IN ('idea','plan','insight','decision','note')),
        pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
        version INTEGER NOT NULL DEFAULT 1,
        source_turn_id TEXT REFERENCES turns(id) ON DELETE SET NULL,
        last_suggestion_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chat_archives_conv_order
        ON chat_archives(conversation_id, pinned DESC, updated_at DESC, id DESC);
      CREATE TABLE IF NOT EXISTS chat_archive_receipts(
        suggestion_id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        archive_id TEXT NOT NULL REFERENCES chat_archives(id) ON DELETE CASCADE,
        mode TEXT NOT NULL CHECK(mode IN ('create','update')),
        applied_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chat_archive_receipts_conv
        ON chat_archive_receipts(conversation_id, applied_at DESC);
    `);
  }

  _validateSourceTurn(sourceTurnId, conversationId) {
    if (sourceTurnId === undefined || sourceTurnId === null || sourceTurnId === '') return null;
    if (typeof sourceTurnId !== 'string' || sourceTurnId.length > 80) throw Error('Invalid source_turn_id');
    const row = this.db.prepare('SELECT conversation_id FROM turns WHERE id=?').get(sourceTurnId);
    if (!row || row.conversation_id !== conversationId) throw Error('Invalid source_turn_id');
    return sourceTurnId;
  }

  _validateSuggestionId(suggestionId) {
    if (suggestionId === undefined || suggestionId === null || suggestionId === '') return null;
    if (typeof suggestionId !== 'string') throw Error('Invalid suggestion_id');
    const trimmed = suggestionId.trim();
    if (!trimmed || trimmed.length > 80) throw Error('Invalid suggestion_id');
    return trimmed;
  }

  list(conversationId = 'default', {category = null, query = null, limit = 100} = {}) {
    this.store.requireConversation(conversationId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw Error('Invalid archive limit');
    const clauses = ['conversation_id=?'];
    const args = [conversationId];
    if (category !== null && category !== undefined && category !== '' && category !== 'all') {
      if (typeof category !== 'string' || !CATEGORY_KEYS.includes(category)) throw Error('Invalid archive category');
      clauses.push('category=?');
      args.push(category);
    }
    if (query !== null && query !== undefined && String(query).trim()) {
      const q = String(query).trim();
      if (q.length > 120) throw Error('Invalid archive search query');
      clauses.push('(instr(lower(title),lower(?))>0 OR instr(lower(summary),lower(?))>0 OR instr(lower(content),lower(?))>0)');
      args.push(q, q, q);
    }
    args.push(limit);
    return this.db
      .prepare(`SELECT * FROM chat_archives WHERE ${clauses.join(' AND ')} ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT ?`)
      .all(...args)
      .map(hydrateArchive);
  }

  listAll() {
    return this.db
      .prepare('SELECT * FROM chat_archives ORDER BY conversation_id ASC, pinned DESC, updated_at DESC, id DESC')
      .all()
      .map(hydrateArchive);
  }

  get(id, conversationId = null) {
    if (typeof id !== 'string' || !id.trim() || id.length > 80) return null;
    const row = conversationId
      ? this.db.prepare('SELECT * FROM chat_archives WHERE id=? AND conversation_id=?').get(id.trim(), conversationId)
      : this.db.prepare('SELECT * FROM chat_archives WHERE id=?').get(id.trim());
    return hydrateArchive(row);
  }

  receipts(conversationId = 'default') {
    this.store.requireConversation(conversationId);
    const rows = this.db
      .prepare('SELECT suggestion_id, archive_id, mode, applied_at FROM chat_archive_receipts WHERE conversation_id=?')
      .all(conversationId);
    const map = {};
    for (const row of rows) {
      map[row.suggestion_id] = {
        archive_id: row.archive_id,
        mode: row.mode,
        applied_at: row.applied_at
      };
    }
    return map;
  }

  create(input, conversationId = 'default') {
    this.store.requireConversation(conversationId);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Invalid archive payload');
    if (Object.keys(input).some(key => !ALLOWED_FIELDS.has(key))) throw Error('Unexpected archive field');
    const title = cleanString(input.title, {name: 'title', min: 1, max: 80});
    const summary = cleanString(input.summary, {name: 'summary', min: 1, max: 240});
    const content = cleanString(input.content, {name: 'content', min: 1, max: 6000});
    const category = normalizeCategory(input.category, 'idea');
    const pinned = input.pinned === undefined ? 0 : (typeof input.pinned === 'boolean' ? (input.pinned ? 1 : 0) : (() => { throw Error('Invalid pinned flag'); })());
    const sourceTurnId = this._validateSourceTurn(input.source_turn_id, conversationId);
    const suggestionId = this._validateSuggestionId(input.suggestion_id);

    return this.store.transaction(() => {
      if (suggestionId) {
        const existing = this.db
          .prepare('SELECT conversation_id, archive_id FROM chat_archive_receipts WHERE suggestion_id=?')
          .get(suggestionId);
        if (existing) {
          if (existing.conversation_id !== conversationId) throw Error('Suggestion belongs to another conversation');
          const archive = this.get(existing.archive_id, conversationId);
          if (archive) return {archive, already_applied: true};
        }
      }
      const now = new Date().toISOString();
      const id = randomUUID();
      this.db.prepare(`
        INSERT INTO chat_archives(id, conversation_id, title, summary, content, category, pinned, version, source_turn_id, last_suggestion_id, created_at, updated_at)
        VALUES(?,?,?,?,?,?,?,1,?,?,?,?)
      `).run(id, conversationId, title, summary, content, category, pinned, sourceTurnId, suggestionId, now, now);
      if (suggestionId) {
        this.db.prepare(`
          INSERT INTO chat_archive_receipts(suggestion_id, conversation_id, archive_id, mode, applied_at)
          VALUES(?,?,?,?,?)
        `).run(suggestionId, conversationId, id, 'create', now);
      }
      return {archive: this.get(id, conversationId), already_applied: false};
    });
  }

  update(id, input, conversationId = 'default') {
    this.store.requireConversation(conversationId);
    if (typeof id !== 'string' || !id.trim() || id.length > 80) throw Error('Invalid archive ID');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Invalid archive update');
    const keys = Object.keys(input);
    if (!keys.length || keys.some(key => !ALLOWED_FIELDS.has(key))) throw Error('Unexpected archive field');

    const suggestionId = Object.hasOwn(input, 'suggestion_id') ? this._validateSuggestionId(input.suggestion_id) : null;

    return this.store.transaction(() => {
      const before = this.get(id, conversationId);
      if (!before) throw Error('Archive card not found');

      if (suggestionId) {
        const existing = this.db
          .prepare('SELECT conversation_id, archive_id FROM chat_archive_receipts WHERE suggestion_id=?')
          .get(suggestionId);
        if (existing) {
          if (existing.conversation_id !== conversationId || existing.archive_id !== before.id) {
            throw Error('Suggestion already applied to another card');
          }
          return {archive: before, already_applied: true};
        }
      }

      const title = Object.hasOwn(input, 'title') ? cleanString(input.title, {name: 'title', min: 1, max: 80}) : before.title;
      const summary = Object.hasOwn(input, 'summary') ? cleanString(input.summary, {name: 'summary', min: 1, max: 240}) : before.summary;
      const content = Object.hasOwn(input, 'content') ? cleanString(input.content, {name: 'content', min: 1, max: 6000}) : before.content;
      const category = Object.hasOwn(input, 'category') ? normalizeCategory(input.category, before.category) : before.category;
      let pinned = before.pinned ? 1 : 0;
      if (Object.hasOwn(input, 'pinned')) {
        if (typeof input.pinned !== 'boolean') throw Error('Invalid pinned flag');
        pinned = input.pinned ? 1 : 0;
      }
      const sourceTurnId = Object.hasOwn(input, 'source_turn_id')
        ? this._validateSourceTurn(input.source_turn_id, conversationId)
        : before.source_turn_id;

      const substantiveChange = title !== before.title || summary !== before.summary || content !== before.content || category !== before.category;
      const nextVersion = substantiveChange ? before.version + 1 : before.version;
      const now = new Date().toISOString();
      const nextUpdatedAt = substantiveChange ? now : before.updated_at;
      const nextSuggestionId = suggestionId ?? before.last_suggestion_id;

      this.db.prepare(`
        UPDATE chat_archives
        SET title=?, summary=?, content=?, category=?, pinned=?, version=?, source_turn_id=?, last_suggestion_id=?, updated_at=?
        WHERE id=? AND conversation_id=?
      `).run(title, summary, content, category, pinned, nextVersion, sourceTurnId, nextSuggestionId, nextUpdatedAt, before.id, conversationId);

      if (suggestionId) {
        this.db.prepare(`
          INSERT INTO chat_archive_receipts(suggestion_id, conversation_id, archive_id, mode, applied_at)
          VALUES(?,?,?,?,?)
        `).run(suggestionId, conversationId, before.id, 'update', now);
      }

      return {archive: this.get(before.id, conversationId), already_applied: false};
    });
  }

  delete(id, conversationId = 'default') {
    this.store.requireConversation(conversationId);
    if (typeof id !== 'string' || !id.trim() || id.length > 80) return false;
    return this.db.prepare('DELETE FROM chat_archives WHERE id=? AND conversation_id=?').run(id.trim(), conversationId).changes > 0;
  }

  findRelatedCards(conversationId = 'default', {title = '', summary = '', category = null, excludeId = null, limit = 3} = {}) {
    this.store.requireConversation(conversationId);
    const cards = this.list(conversationId, {limit: 50});
    if (!cards.length) return [];
    const titleTokens = tokenizeArchiveText(title);
    const bodyTokens = tokenizeArchiveText(`${title} ${summary}`);
    if (!titleTokens.size && !bodyTokens.size) return [];
    const scored = [];
    for (const card of cards) {
      if (excludeId && card.id === excludeId) continue;
      const cardTitleTokens = tokenizeArchiveText(card.title);
      const cardBodyTokens = tokenizeArchiveText(`${card.title} ${card.summary}`);
      const titleMatch = tokenMatchStats(titleTokens, cardTitleTokens);
      const bodyMatch = tokenMatchStats(bodyTokens, cardBodyTokens);
      const catBonus = category && card.category === category ? 0.06 : 0;
      const score = titleMatch.ratio * 0.6 + bodyMatch.ratio * 0.4 + catBonus;
      if (titleMatch.shared >= 2 || bodyMatch.shared >= 3 || titleMatch.ratio >= 0.3 || bodyMatch.ratio >= 0.25 || score >= 0.28) {
        scored.push({card, score: score + bodyMatch.shared * 0.03});
      }
    }
    scored.sort((a, b) => b.score - a.score || String(b.card.updated_at).localeCompare(String(a.card.updated_at)));
    return scored.slice(0, limit).map(({card}) => ({
      id: card.id,
      title: card.title,
      category: card.category,
      summary: card.summary,
      version: card.version
    }));
  }

  recentPendingSuggestions(conversationId = 'default', limit = 4) {
    this.store.requireConversation(conversationId);
    const applied = new Set(
      this.db
        .prepare('SELECT suggestion_id FROM chat_archive_receipts WHERE conversation_id=?')
        .all(conversationId)
        .map(row => row.suggestion_id)
    );
    const rows = this.db
      .prepare('SELECT assistant_blocks FROM turns WHERE conversation_id=? ORDER BY rowid DESC LIMIT 2')
      .all(conversationId);
    const pending = [];
    const seenTitles = new Set();
    for (const row of rows) {
      let blocks = [];
      try { blocks = JSON.parse(row.assistant_blocks || '[]'); } catch {}
      if (!Array.isArray(blocks)) continue;
      for (const block of blocks) {
        if (!block || block.type !== 'archive_suggestion' || !block.title) continue;
        if (block.suggestion_id && applied.has(block.suggestion_id)) continue;
        const key = `${block.mode || 'create'}:${block.target_id || block.title}`;
        if (seenTitles.has(key)) continue;
        seenTitles.add(key);
        pending.push(block);
        if (pending.length >= limit) return pending;
      }
    }
    return pending;
  }

  contextIndex(conversationId = 'default', limit = 24) {
    const cards = this.list(conversationId, {limit});
    const total = this.db.prepare('SELECT COUNT(*) AS count FROM chat_archives WHERE conversation_id=?').get(conversationId)?.count ?? cards.length;
    const pending = this.recentPendingSuggestions(conversationId, 4);
    const sections = [];
    if (cards.length) {
      const lines = cards.map(card => {
        const cat = ARCHIVE_CATEGORIES[card.category] || card.category;
        const pinMark = card.pinned ? '★' : '';
        return `- [id=${card.id}] ${pinMark}「${card.title}」（${cat}，v${card.version}）：${card.summary}`;
      });
      const overflow = total > cards.length ? `（展示最近 ${cards.length}/${total} 张，更早可先用 discover_capabilities 查 list_archive_cards）` : '';
      sections.push(
        `【已有归档卡片（${total} 张）】${overflow}（延伸/修订已有主题请用 mode="update" 并先 get_archive_card；全新独立主题才用 mode="create"）：\n` +
        lines.join('\n')
      );
    }
    if (pending.length) {
      const lines = pending.map(block => {
        const cat = ARCHIVE_CATEGORIES[block.category] || block.category || '想法';
        const modeHint = block.mode === 'update' && block.target_title ? `待合并至「${block.target_title}」` : '待归档';
        return `- 「${block.title}」（${cat}，${modeHint}）：${block.summary || ''}`;
      });
      sections.push(
        '【最近待用户确认的归档建议（仅供参考，尚未保存，不可作为 mode="update" 的 target_id；切勿在无关话题的回复中重复推送旧建议，只有本轮用户主动深化该主题并产生实质新内容时才整合提出）】\n' +
        lines.join('\n')
      );
    }
    return sections.join('\n\n');
  }

  buildSuggestion(args, conversationId = 'default') {
    const title = cleanString(args.title, {name: 'title', min: 1, max: 80});
    const summary = cleanString(args.summary, {name: 'summary', min: 1, max: 240});
    const content = cleanString(args.content, {name: 'content', min: 1, max: 6000});
    const category = normalizeCategory(args.category, 'idea');
    const changeNote = args.change_note ? cleanString(args.change_note, {name: 'change_note', min: 0, max: 160, optional: true}) : '';

    let target = null;
    if (args.mode === 'update') {
      if (typeof args.target_id !== 'string' || !args.target_id.trim()) {
        throw Error('target_id is required when mode is update');
      }
      target = this.get(args.target_id.trim(), conversationId);
      if (!target) throw Error('Target archive card not found in this conversation. Unsaved pending suggestions are not saved cards yet; use mode="create" and omit target_id instead.');
    } else if (args.mode === 'create') {
      if (args.target_id !== undefined && args.target_id !== null && String(args.target_id).trim() !== '') {
        throw Error('target_id must not be provided when mode is create');
      }
    } else {
      throw Error('Invalid archive suggestion mode');
    }

    const related = args.mode === 'create'
      ? this.findRelatedCards(conversationId, {title, summary, category, limit: 3})
      : [];

    const suggestionId = randomUUID();
    const block = {
      type: 'archive_suggestion',
      suggestion_id: suggestionId,
      mode: args.mode,
      target_id: target ? target.id : null,
      target_title: target ? target.title : null,
      category,
      title,
      summary,
      content,
      change_note: changeNote,
      ...(related.length ? {related_cards: related.map(({id, title: t, category: c}) => ({id, title: t, category: c}))} : {})
    };

    const relatedHint = related.length
      ? ` Related existing cards detected: ${related.map(c => `[id=${c.id}] "${c.title}"`).join(', ')}. If this is actually an addition/modification to one of them, prefer reading it with get_archive_card and proposing mode="update" instead.`
      : '';

    return {
      status: 'suggested',
      suggestion_id: suggestionId,
      mode: args.mode,
      target_id: block.target_id,
      target_title: block.target_title,
      category,
      title,
      summary,
      change_note: changeNote,
      ...(related.length ? {related_existing_cards: related} : {}),
      note: 'Archive suggestion chip attached below reply. It is NOT saved until the user clicks to preview and confirm; do not claim it is already saved.' + relatedHint,
      blocks: [block]
    };
  }

  registerCapabilities(registry) {
    if (!registry) throw Error('Capability registry is required');

    registry.register({
      name: 'propose_archive_card',
      description: 'Propose 1 archive preview chip (user confirms before saving). REQUIRED: mode ("create" or "update"). Use mode="update" ONLY for an already-saved card ID from 【已有归档卡片】 (read via get_archive_card first); use mode="create" (omit target_id) for a new topic or when revising an unsaved pending suggestion.',
      category: 'archive',
      keywords: ['归档', '卡片', '成果', '总结', '想法', '留存', '更新卡片', '合并', 'archive', 'card', 'outcome', 'summary'],
      alwaysAvailable: true,
      parameters: {
        type: 'object',
        properties: {
          mode: {type: 'string', enum: ['create', 'update']},
          target_id: {type: 'string', nullable: true, minLength: 0, maxLength: 80},
          title: {type: 'string', minLength: 1, maxLength: 80},
          summary: {type: 'string', minLength: 1, maxLength: 240},
          content: {type: 'string', minLength: 1, maxLength: 6000},
          category: {type: 'string', enum: CATEGORY_KEYS},
          change_note: {type: 'string', maxLength: 160}
        },
        required: ['mode', 'title', 'summary', 'content', 'category'],
        additionalProperties: false
      },
      handler: (args, {conversationId = 'default'} = {}) => this.buildSuggestion(args, conversationId)
    });

    registry.register({
      name: 'get_archive_card',
      description: 'Read full Markdown of an existing archived card before updating or referencing it.',
      category: 'archive',
      parallelSafe: true,
      keywords: ['查看卡片', '归档详情', '读取成果', 'archive', 'card', 'read'],
      alwaysAvailable: true,
      parameters: {
        type: 'object',
        properties: {
          archive_id: {type: 'string', minLength: 1, maxLength: 80}
        },
        required: ['archive_id'],
        additionalProperties: false
      },
      handler: ({archive_id}, {conversationId = 'default'} = {}) => {
        const archive = this.get(archive_id, conversationId);
        if (!archive) throw Error('Archive card not found');
        return {archive};
      }
    });

    registry.register({
      name: 'list_archive_cards',
      description: 'List archived cards in the current conversation, optionally filtered by category or keyword.',
      category: 'archive',
      parallelSafe: true,
      keywords: ['归档列表', '成果卡片', '左侧卡片', '所有想法', 'list archive', 'cards'],
      alwaysAvailable: false,
      parameters: {
        type: 'object',
        properties: {
          category: {type: 'string', enum: [...CATEGORY_KEYS, 'all']},
          query: {type: 'string', maxLength: 120},
          limit: {type: 'integer', minimum: 1, maximum: 30}
        },
        additionalProperties: false
      },
      handler: (args, {conversationId = 'default'} = {}) => {
        const archives = this.list(conversationId, {
          category: args.category ?? null,
          query: args.query ?? null,
          limit: args.limit ?? 20
        }).map(({id, title, summary, category, pinned, version, updated_at}) => ({
          id,
          title,
          summary,
          category,
          pinned,
          version,
          updated_at
        }));
        return {count: archives.length, archives};
      }
    });

    return registry;
  }
}

const ADVISOR_EXPLICIT_CUE = /保存|归档|记下来|收进|存一下|补充|加上|改成|更新|合并|整理成|卡片/i;
const CONTROL_REPLY_PREFIX = /^(?:尚未保存。请核对以下变更：|已保存变更：)/;

function parseAdvisorJson(raw) {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) text = fenced[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function clampField(value, max) {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim().replace(/\r\n/g, '\n');
  return cleaned.length > max ? cleaned.slice(0, max).trim() : cleaned;
}

const ARCHIVE_ADVISOR_SYSTEM = `你是 Becoming 对话成果归档判断器。你负责在每轮对话回复完成后，主动判断这一轮是否沉淀出了值得用户一键保存到左侧成果栏的想法、方案、洞察、结论、笔记，或对已有卡片的实质补充/修订。用户不应该需要手动说“帮我保存一下”——只要内容有价值，就主动生成 1 枚精炼的归档预览建议（由用户点击确认后才真正保存）。

【何时应返回 should_archive: true】
1. 产生了值得记住的新想法、产品方向、创意构想或功能愿景（哪怕还是初步成型、很有启发性的方向）→ category: "idea"
2. 梳理出了结构化方案、步骤、设计框架、方法论或行动清单 → category: "plan"
3. 提炼出了深刻洞察、核心判断、思维模型或关键认知突破 → category: "insight"
4. 达成了明确结论、优先级取舍或决策 → category: "decision"
5. 总结了可复查的知识要点、对比分析或参考笔记 → category: "note"
6. 对已有归档卡片做出了实质补充、细节细化、条件修正或阶段迭代 → mode: "update"，必填精确 target_id，并在 content 中保留原卡片有效要点、有机融合新内容

【何时应返回 should_archive: false】
- 普通打招呼、寒暄、简短附和（如“好的”“早安”“晚安”）
- 纯情绪陪伴/倾诉，没有沉淀出可回看的想法、洞察或行动框架
- 一次性琐碎查询（如查天气、简单算术、单句事实查询、查看当前本地项目/目录状态），没有长期留存价值
- 助手本轮主要在反问澄清或提示缺少权限，尚未给出具体想法、洞察或方案
- 内容与已有归档卡片高度重复，没有实质新增或修订
- 【极重要】本轮已切换到其他话题，与【最近待确认的归档建议】无关——用户没点击保存就说明暂时不想保存，绝不要把旧的待确认建议在新的无关对话下面再推一遍！

【新建 vs 合并更新原则】
- 必须先对照【已有归档卡片】：属于某张已有卡片的附加细节、子步骤、边界修正或迭代升级，必须用 mode: "update" 合并进对应卡片，避免零散碎片化。
- 若本轮提出了一个独立的新方向、新概念或新主题（哪怕同属一个大项目，例如在现有工具型首版方案之外提出全新的愿景级创意方向），应使用 mode: "create" 独立成卡，不要生硬塞进不匹配的旧卡片。
- 只有当【本轮对话】确实在延续深化【最近待确认的归档建议】并新增了实质信息时，才整合为 1 份更完整的建议；若本轮未讨论该主题，严禁重复建议旧主题。

【输出要求】
严格只输出一个 JSON 对象，不要附加任何解释或 Markdown 代码块：
- 不需要归档时：{"should_archive":false,"reason":"简短原因"}
- 需要归档时：
{"should_archive":true,"mode":"create或update","target_id":"update时填已有卡片精确id，create时填null","category":"idea|plan|insight|decision|note","title":"精炼有记忆点的标题（建议8-26字，不加前缀）","summary":"一句话核心总结（20-90字）","content":"完整、独立、结构清晰的Markdown正文（提炼核心价值，而非机械粘贴聊天废话）","change_note":"简短说明值得留存的原因或本次补充修改了什么（不超过60字）"}`;

export function isStaleOrUnrelatedSuggestion({title = '', summary = '', content = '', userText = '', assistantText = '', pending = []} = {}) {
  const titleNorm = String(title || '').trim().toLowerCase().replace(/\s+/g, '');
  const turnTokens = tokenizeArchiveText(`${userText || ''} ${assistantText || ''}`);
  const titleTokens = tokenizeArchiveText(title);
  const summaryTokens = tokenizeArchiveText(summary);

  // Check if this suggestion duplicates or recycles an unconfirmed pending suggestion
  if (Array.isArray(pending) && pending.length) {
    for (const prev of pending) {
      if (!prev || !prev.title) continue;
      const prevNorm = String(prev.title).trim().toLowerCase().replace(/\s+/g, '');
      const prevTitleTokens = tokenizeArchiveText(prev.title);
      const titleSim = tokenMatchStats(titleTokens, prevTitleTokens);
      const isSamePendingTopic = (titleNorm && titleNorm === prevNorm) || titleSim.ratio >= 0.55;
      if (!isSamePendingTopic) continue;

      // Reject if the current turn didn't even discuss this pending topic
      const topicInTurn = tokenMatchStats(titleTokens, turnTokens);
      if (titleTokens.size >= 2 && topicInTurn.ratio < 0.25) {
        return 'unrelated_pending_recycle';
      }
      // Reject if the content has no meaningful new material over the previous pending suggestion
      const prevContentTokens = tokenizeArchiveText(`${prev.summary || ''} ${prev.content || ''}`);
      const nextContentTokens = tokenizeArchiveText(`${summary || ''} ${content || ''}`);
      const contentSim = tokenMatchStats(nextContentTokens, prevContentTokens);
      if (contentSim.ratio >= 0.85 && String(content || '').trim().length <= String(prev.content || '').trim().length + 40) {
        return 'duplicate_pending_suggestion';
      }
    }
  }

  // Reject hallucinated/recycled suggestions whose title + summary have zero grounding in the current turn
  if (turnTokens.size >= 4 && titleTokens.size >= 2) {
    const titleInTurn = tokenMatchStats(titleTokens, turnTokens);
    const bodyInTurn = tokenMatchStats(summaryTokens, turnTokens);
    if (titleInTurn.shared === 0 && bodyInTurn.ratio < 0.15) {
      return 'unrelated_to_current_turn';
    }
  }
  return null;
}

const TRIVIAL_USER_RE = /^(?:好的|好呀|好哒|谢谢|多谢|感谢|明白了|懂了|收到|早安|晚安|午安|你好|嗨|哈喽|哈哈+|嗯+|ok|okay|thanks|thx|hi|hello|bye)[！!。.~～\s]*$/i;

export class ChatArchiveAdvisor {
  constructor(archiveStore, model, {minReplyChars = 55, timeoutMs = 12000, utilityModel = null} = {}) {
    if (!archiveStore || !archiveStore.store) throw Error('ChatArchiveAdvisor requires archiveStore');
    if (!model || typeof model.complete !== 'function') throw Error('ChatArchiveAdvisor requires model with complete()');
    this.archiveStore = archiveStore;
    this.store = archiveStore.store;
    this.model = model;
    this.minReplyChars = minReplyChars;
    this.timeoutMs = timeoutMs;
    this.utilityModel = utilityModel;
  }

  shouldSkipFast({conversationId = 'default', userText = '', assistantText = ''} = {}) {
    const reply = String(assistantText || '').trim();
    const user = String(userText || '').trim();
    if (reply.length < 25) return 'too_short';
    if (CONTROL_REPLY_PREFIX.test(reply)) return 'control_turn';
    if (TRIVIAL_USER_RE.test(user) && reply.length < 180) return 'trivial_turn';
    if (reply.length < this.minReplyChars) {
      const explicitCue = ADVISOR_EXPLICIT_CUE.test(user);
      const hasCards = this.archiveStore.list(conversationId, {limit: 1}).length > 0;
      if (!explicitCue && !(hasCards && user.length >= 12)) return 'too_short';
    }
    return null;
  }

  async evaluate({conversationId = 'default', userText = '', assistantText = '', recentHistory = [], modelName = null, signal = null} = {}) {
    try {
      const skipReason = this.shouldSkipFast({conversationId, userText, assistantText});
      if (skipReason) return {suggested: false, reason: skipReason};

      const cards = this.archiveStore.list(conversationId, {limit: 24});
      const pending = this.archiveStore.recentPendingSuggestions(conversationId, 3);

      let detailedCards = [];
      if (cards.length <= 4) {
        detailedCards = cards;
      } else {
        const related = this.archiveStore.findRelatedCards(conversationId, {
          title: String(userText || '').slice(0, 120),
          summary: String(assistantText || '').slice(0, 400),
          limit: 3
        });
        detailedCards = related.map(item => this.archiveStore.get(item.id, conversationId)).filter(Boolean);
      }
      const detailedIds = new Set(detailedCards.map(c => c.id));

      const sections = [];
      if (cards.length) {
        const indexLines = cards.map(card => {
          const cat = ARCHIVE_CATEGORIES[card.category] || card.category;
          return `- [id=${card.id}] 「${card.title}」（${cat}，v${card.version}）：${card.summary}`;
        });
        sections.push(`【已有归档卡片索引（共 ${cards.length} 张）】\n${indexLines.join('\n')}`);
      } else {
        sections.push('【已有归档卡片索引】暂无');
      }

      if (detailedCards.length) {
        const detailBlocks = detailedCards.map(card => {
          const cat = ARCHIVE_CATEGORIES[card.category] || card.category;
          const body = card.content.length > 1600 ? card.content.slice(0, 1600) + '\n…' : card.content;
          return `### [id=${card.id}] 「${card.title}」（${cat}，v${card.version}）\n${body}`;
        });
        sections.push(`【候选相关卡片全文（供判断是否合并更新）】\n${detailBlocks.join('\n\n')}`);
      } else if (cards.length && detailedIds.size === 0) {
        // Already covered by index
      }

      if (pending.length) {
        const pendingLines = pending.map(block => {
          const cat = ARCHIVE_CATEGORIES[block.category] || block.category || '想法';
          return `- 「${block.title}」（${cat}，尚未保存）：${block.summary || ''}`;
        });
        sections.push(`【最近待确认的归档建议（尚未保存）】\n${pendingLines.join('\n')}`);
      }

      const priorTurns = Array.isArray(recentHistory) ? recentHistory.slice(-2) : [];
      if (priorTurns.length) {
        const historyLines = priorTurns.map(turn => {
          const u = String(turn.user || '').trim().slice(0, 260);
          const a = String(turn.assistant || '').trim().slice(0, 360);
          return `用户：${u}\n助手：${a}`;
        });
        sections.push(`【近期对话上文】\n${historyLines.join('\n---\n')}`);
      }

      const currentUser = String(userText || '').trim().slice(0, 2000);
      const currentAssistant = String(assistantText || '').trim().slice(0, 4500);
      sections.push(`【本轮对话】\n用户：${currentUser}\n\n助手：${currentAssistant}`);

      const timeout = AbortSignal.timeout(this.timeoutMs);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const resolvedModel = this.utilityModel || modelName || null;
      const raw = await this.model.complete(
        [
          {role: 'system', content: ARCHIVE_ADVISOR_SYSTEM},
          {role: 'user', content: sections.join('\n\n')}
        ],
        {
          signal: combined,
          reasoningEffort: 'low',
          ...(resolvedModel ? {model: resolvedModel} : {})
        }
      );

      const parsed = parseAdvisorJson(raw);
      if (!parsed) return {suggested: false, reason: 'invalid_json'};
      if (parsed.should_archive !== true) {
        return {
          suggested: false,
          reason: typeof parsed.reason === 'string' && parsed.reason.trim() ? parsed.reason.trim().slice(0, 120) : 'not_worth_archiving'
        };
      }

      const mode = parsed.mode === 'update' ? 'update' : 'create';
      const rawTargetId = typeof parsed.target_id === 'string' ? parsed.target_id.trim() : '';
      const category = CATEGORY_KEYS.includes(parsed.category) ? parsed.category : 'idea';
      const title = clampField(parsed.title, 80);
      const summary = clampField(parsed.summary, 240);
      const content = clampField(parsed.content, 6000);
      const changeNote = clampField(parsed.change_note || '', 160);

      if (!title || !summary || !content) return {suggested: false, reason: 'incomplete_fields'};
      if (mode === 'update' && (!rawTargetId || !this.archiveStore.get(rawTargetId, conversationId))) {
        return {suggested: false, reason: 'invalid_target'};
      }
      const staleReason = isStaleOrUnrelatedSuggestion({
        title,
        summary,
        content,
        userText: currentUser,
        assistantText: currentAssistant,
        pending
      });
      if (staleReason) {
        return {suggested: false, reason: staleReason};
      }

      const suggestion = this.archiveStore.buildSuggestion(
        {
          mode,
          ...(mode === 'update' ? {target_id: rawTargetId} : {}),
          title,
          summary,
          content,
          category,
          ...(changeNote ? {change_note: changeNote} : {})
        },
        conversationId
      );

      return {
        suggested: true,
        reason: 'archived_by_advisor',
        block: suggestion.blocks[0],
        suggestion
      };
    } catch (error) {
      return {
        suggested: false,
        reason: error?.name === 'AbortError' || error?.name === 'TimeoutError' ? 'aborted_or_timeout' : 'advisor_error'
      };
    }
  }
}
