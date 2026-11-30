import type { DB } from '../knex.ts';

export interface ConversationRow {
  id: number;
  title: string;
  filter_category_id: number | null;
  filter_tag_ids: number[];
  created_at: string;
  updated_at: string;
}

export interface MessageRow {
  id: number;
  conversation_id: number;
  role: 'user' | 'assistant';
  content: string;
  citations: any[] | null;
  agent_trace: any[] | null;
  created_at: string;
}

export async function listConversations(db: DB): Promise<ConversationRow[]> {
  const rows = await db('conversations').orderBy('updated_at', 'desc').orderBy('id', 'desc');
  return rows.map((r: any) => ({
    id: r.id,
    title: r.title,
    filter_category_id: r.filter_category_id,
    filter_tag_ids: r.filter_tag_ids_json ? JSON.parse(r.filter_tag_ids_json) : [],
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));
}

export async function createConversation(
  db: DB,
  opts: { title?: string; filterCategoryId?: number | null; filterTagIds?: number[] } = {},
): Promise<ConversationRow> {
  const title = (opts.title || 'New Research Session').trim().slice(0, 120);
  const [id] = await db('conversations').insert({
    title,
    filter_category_id: opts.filterCategoryId ?? null,
    filter_tag_ids_json: JSON.stringify(opts.filterTagIds ?? []),
  });
  const row = await db('conversations').where({ id }).first();
  return {
    id: row.id,
    title: row.title,
    filter_category_id: row.filter_category_id,
    filter_tag_ids: row.filter_tag_ids_json ? JSON.parse(row.filter_tag_ids_json) : [],
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getConversationWithMessages(
  db: DB,
  conversationId: number,
): Promise<{ conversation: ConversationRow; messages: MessageRow[] } | null> {
  const row = await db('conversations').where({ id: conversationId }).first();
  if (!row) return null;

  const msgs = await db('messages')
    .where({ conversation_id: conversationId })
    .orderBy('id', 'asc');

  return {
    conversation: {
      id: row.id,
      title: row.title,
      filter_category_id: row.filter_category_id,
      filter_tag_ids: row.filter_tag_ids_json ? JSON.parse(row.filter_tag_ids_json) : [],
      created_at: row.created_at,
      updated_at: row.updated_at,
    },
    messages: msgs.map((m: any) => ({
      id: m.id,
      conversation_id: m.conversation_id,
      role: m.role,
      content: m.content,
      citations: m.citations_json ? JSON.parse(m.citations_json) : null,
      agent_trace: m.agent_trace_json ? JSON.parse(m.agent_trace_json) : null,
      created_at: m.created_at,
    })),
  };
}

export async function addMessage(
  db: DB,
  opts: {
    conversationId: number;
    role: 'user' | 'assistant';
    content: string;
    citations?: any[] | null;
    agentTrace?: any[] | null;
  },
): Promise<MessageRow> {
  const [id] = await db('messages').insert({
    conversation_id: opts.conversationId,
    role: opts.role,
    content: opts.content,
    citations_json: opts.citations ? JSON.stringify(opts.citations) : null,
    agent_trace_json: opts.agentTrace ? JSON.stringify(opts.agentTrace) : null,
  });

  await db('conversations').where({ id: opts.conversationId }).update({ updated_at: db.fn.now() });

  const m = await db('messages').where({ id }).first();
  return {
    id: m.id,
    conversation_id: m.conversation_id,
    role: m.role,
    content: m.content,
    citations: m.citations_json ? JSON.parse(m.citations_json) : null,
    agent_trace: m.agent_trace_json ? JSON.parse(m.agent_trace_json) : null,
    created_at: m.created_at,
  };
}

export async function deleteConversation(db: DB, id: number): Promise<void> {
  await db('conversations').where({ id }).delete();
}
