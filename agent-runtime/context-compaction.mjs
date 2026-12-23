const COMPACT_SYSTEM_PROMPT = `你是对话脉络整理器。请把较早的对话记录与已有摘要合并成一份精炼、高密度的中文结构化背景摘要，供后续对话保持连贯性。
严格遵守：
1. 只保留真实出现过的内容，绝不编造事实或推断未说过的细节。
2. 重点提炼四类信息：
   - 核心议题与目标
   - 已确定的结论、方案要点与关键约束条件
   - 用户明确修正、否决或排除的方向
   - 仍在推进或待续的问题
3. 控制在 800 字以内，使用简洁条目，去掉寒暄和重复废话。`;

function truncateHeadTail(text, headChars, tailChars) {
  const s = String(text || '');
  if (s.length <= headChars + tailChars + 12) return s;
  return s.slice(0, headChars).trimEnd() + '\n…（中间省略）…\n' + s.slice(-tailChars).trimStart();
}

function summarizeBlocksForContext(blocksJson) {
  if (!blocksJson) return '';
  let blocks;
  try {
    blocks = typeof blocksJson === 'string' ? JSON.parse(blocksJson) : blocksJson;
  } catch {
    return '';
  }
  if (!Array.isArray(blocks) || !blocks.length) return '';
  const parts = [];
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'concept_diagram') {
      const items = (b.layers || b.steps || b.points || []).map(x => x?.label).filter(Boolean).slice(0, 6).join('、');
      parts.push(`概念图「${b.title || b.diagram_type}」(${items})`);
    } else if (b.type === 'card_grid') {
      const items = (b.cards || []).map(c => c?.title).filter(Boolean).slice(0, 6).join('、');
      parts.push(`卡片组(${items})`);
    } else if (b.type === 'action_card') {
      parts.push(`行动卡「${b.title || ''}」`);
    } else if (b.type === 'chart') {
      parts.push(`图表「${b.title || b.chartType}」`);
    } else if (b.type === 'diagram') {
      parts.push(`关系图「${b.title || ''}」`);
    } else if (b.type === 'archive_suggestion') {
      parts.push(`归档建议「${b.title || ''}」`);
    }
  }
  return parts.length ? '\n[附带视觉块：' + parts.join('；').slice(0, 260) + ']' : '';
}

export class ConversationCompactor {
  constructor(store, model, {keepRecent = 16, minBatch = 4, maxBatch = 24, utilityModel = null} = {}) {
    if (!store?.db) throw Error('Store with SQLite db is required');
    if (!model || typeof model.complete !== 'function') throw Error('Model with complete() is required');
    this.store = store;
    this.db = store.db;
    this.model = model;
    this.keepRecent = keepRecent;
    this.minBatch = minBatch;
    this.maxBatch = maxBatch;
    this.utilityModel = utilityModel;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_summaries(
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        summary TEXT NOT NULL CHECK(length(trim(summary)) BETWEEN 1 AND 4000),
        covered_turns INTEGER NOT NULL DEFAULT 0,
        last_turn_rowid INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
    `);
  }

  getSummary(conversationId = 'default') {
    this.store.requireConversation(conversationId);
    return this.db
      .prepare('SELECT conversation_id, summary, covered_turns, last_turn_rowid, updated_at FROM conversation_summaries WHERE conversation_id=?')
      .get(conversationId) || null;
  }

  _uncompactedOlderTurns(conversationId, keepRecent = this.keepRecent) {
    this.store.requireConversation(conversationId);
    const keep = Math.max(0, keepRecent);
    const existing = this.getSummary(conversationId);
    const afterRowid = existing?.last_turn_rowid ?? 0;
    const recentRows = keep > 0
      ? this.db.prepare('SELECT rowid FROM turns WHERE conversation_id=? ORDER BY rowid DESC LIMIT ?').all(conversationId, keep)
      : [];
    const cutoffRowid = recentRows.length === keep && recentRows.length > 0
      ? recentRows[recentRows.length - 1].rowid
      : (keep === 0 ? Number.MAX_SAFE_INTEGER : 0);
    if (cutoffRowid <= afterRowid) return {existing, turns: []};
    const rows = this.db
      .prepare('SELECT rowid, id, user, assistant, assistant_blocks, created_at FROM turns WHERE conversation_id=? AND rowid>? AND rowid<? ORDER BY rowid ASC LIMIT ?')
      .all(conversationId, afterRowid, cutoffRowid, this.maxBatch);
    return {existing, turns: rows};
  }

  needsCompaction(conversationId = 'default', keepRecent = this.keepRecent) {
    const {turns} = this._uncompactedOlderTurns(conversationId, keepRecent);
    return turns.length >= this.minBatch;
  }

  async compact(conversationId = 'default', {keepRecent = this.keepRecent, force = false, signal = null} = {}) {
    const {existing, turns} = this._uncompactedOlderTurns(conversationId, keepRecent);
    if (!turns.length) return {status: 'noop', summary: existing};
    if (!force && turns.length < this.minBatch) return {status: 'deferred', pending: turns.length, summary: existing};

    const instructionSourceIds = new Set(this.store.instructionSourceIds?.(conversationId) || []);
    const transcript = turns.map((turn, idx) => {
      const userText = instructionSourceIds.has(turn.id) ? '（已设为本会话系统指令）' : truncateHeadTail(turn.user, 800, 400);
      const assistantText = truncateHeadTail(turn.assistant, 1000, 600) + summarizeBlocksForContext(turn.assistant_blocks);
      return `[第 ${idx + 1} 轮]\n用户：${userText}\n助手：${assistantText}`;
    }).join('\n\n');

    const userPrompt = existing?.summary
      ? `【已有早期摘要（已覆盖 ${existing.covered_turns} 轮）】\n${existing.summary}\n\n【需要新合并进来的较早对话（共 ${turns.length} 轮）】\n${transcript}\n\n请输出合并更新后的完整背景摘要：`
      : `【需要整理的较早对话（共 ${turns.length} 轮）】\n${transcript}\n\n请输出结构化背景摘要：`;

    const raw = await this.model.complete(
      [
        {role: 'system', content: COMPACT_SYSTEM_PROMPT},
        {role: 'user', content: userPrompt}
      ],
      {signal, reasoningEffort: 'low', ...(this.utilityModel ? {model: this.utilityModel} : {})}
    );
    const summary = String(raw || '').trim().slice(0, 3800);
    if (!summary) throw Error('Compaction model returned empty summary');

    const lastTurn = turns[turns.length - 1];
    const lastRowid = lastTurn.rowid;
    const coveredTurns = (existing?.covered_turns ?? 0) + turns.length;
    const now = new Date().toISOString();

    const committed = this.store.transaction(() => {
      // Guard against stale summary write if the conversation was cleared while awaiting the LLM.
      const stillPresent = this.db.prepare('SELECT 1 FROM turns WHERE id=? AND conversation_id=?').get(lastTurn.id, conversationId);
      if (!stillPresent) return false;
      this.db.prepare(`
        INSERT INTO conversation_summaries(conversation_id, summary, covered_turns, last_turn_rowid, updated_at)
        VALUES(?,?,?,?,?)
        ON CONFLICT(conversation_id) DO UPDATE SET
          summary=excluded.summary,
          covered_turns=excluded.covered_turns,
          last_turn_rowid=excluded.last_turn_rowid,
          updated_at=excluded.updated_at
      `).run(conversationId, summary, coveredTurns, lastRowid, now);
      return true;
    });
    if (!committed) return {status: 'stale', summary: null};

    return {status: 'compacted', added_turns: turns.length, summary: this.getSummary(conversationId)};
  }

  clear(conversationId = 'default') {
    this.store.requireConversation(conversationId);
    return this.db.prepare('DELETE FROM conversation_summaries WHERE conversation_id=?').run(conversationId).changes > 0;
  }

  contextBlock(conversationId = 'default') {
    const row = this.getSummary(conversationId);
    if (!row?.summary) return '';
    return `【较早对话脉络摘要（已覆盖更早的 ${row.covered_turns} 轮，供保持连贯，不要机械复述）】\n${row.summary}`;
  }
}
