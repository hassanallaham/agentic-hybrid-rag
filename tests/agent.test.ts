import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/src/app.ts';
import { createKnexInstance, type DB } from '../server/src/db/knex.ts';
import { ensureSchema } from '../server/src/db/schema.ts';
import { getSettings } from '../server/src/db/repositories/settingsRepo.ts';
import { createCategory } from '../server/src/db/repositories/taxonomyRepo.ts';
import { ingestPost } from '../server/src/ingestion/pipeline.ts';
import { runAgenticRag, type AgentSseEvent } from '../server/src/agent/rag.agent.ts';
import { setFakeOverrideHook } from '../server/src/providers/fake.provider.ts';
import { extractJsonObject } from '../server/src/providers/structured.ts';

describe('Agentic RAG State Machine, Auto-Classification & Tool APIs (Fake Providers)', () => {
  let db: DB;

  beforeEach(async () => {
    setFakeOverrideHook(null);
    db = createKnexInstance(':memory:');
    await ensureSchema(db);
  });

  afterEach(async () => {
    setFakeOverrideHook(null);
    await db.destroy();
  });

  it('executes rewrite -> search -> grade -> stream with exact line citations', async () => {
    const eng = await createCategory(db, 'Engineering', null);
    await ingestPost(db, {
      title: 'SQLite Tuning Notes',
      categoryId: eng.id,
      tagNames: ['sqlite', 'performance'],
      markdownContent: [
        '# SQLite Tuning Notes',
        '',
        'Setting `journal_mode = WAL` allows readers and writers to operate concurrently without blocking.',
        'Always set `foreign_keys = ON` inside the Knex pool afterCreate hook.',
      ].join('\n'),
    });

    const settings = await getSettings(db);
    const events: AgentSseEvent[] = [];

    await runAgenticRag({
      db,
      settings,
      question: 'How does WAL mode help SQLite concurrency?',
      filters: { categoryId: eng.id },
      emit: (e) => events.push(e),
    });

    const eventTypes = events.map((e) => e.event);
    expect(eventTypes).toContain('subqueries');
    expect(eventTypes).toContain('search_results');
    expect(eventTypes).toContain('grade');
    expect(eventTypes).toContain('citations');
    expect(eventTypes).toContain('token');
    expect(eventTypes).toContain('done');

    const citationsEvt = events.find((e) => e.event === 'citations') as Extract<
      AgentSseEvent,
      { event: 'citations' }
    >;
    expect(citationsEvt.data.citations.length).toBeGreaterThanOrEqual(1);
    expect(citationsEvt.data.citations[0].title).toBe('SQLite Tuning Notes');
    expect(citationsEvt.data.citations[0].startLine).toBeGreaterThanOrEqual(1);

    const streamedText = events
      .filter((e): e is Extract<AgentSseEvent, { event: 'token' }> => e.event === 'token')
      .map((e) => e.data.text)
      .join('');
    expect(streamedText).toContain('[SQLite Tuning Notes:');
  });

  it('retries search when grader deems initial results insufficient and respects maxIterations guardrail', async () => {
    await ingestPost(db, {
      title: 'Search Overview',
      markdownContent: 'RRF merges multiple search candidate lists into a unified ranking.',
    });

    // Seed enough competing RRF documents so iteration 1 top-K/candidatePool does not already pull the 2nd-hop doc
    for (let i = 1; i <= 42; i++) {
      await ingestPost(db, {
        title: `RRF Ranking Note ${i}`,
        markdownContent: `RRF candidate merging note number ${i} discussing ranking constant tuning.`,
      });
    }

    const targetDoc = await ingestPost(db, {
      title: 'Fusion Denominator Spec',
      markdownContent:
        'The reciprocal denominator parameter sixty-value dampens outlier rank spikes.',
    });
    const targetChunkId = targetDoc.chunks[0].id;

    let gradeCalls = 0;
    setFakeOverrideHook(({ promptText }) => {
      if (promptText.includes('TASK:GRADE_RESULTS')) {
        gradeCalls++;
        if (gradeCalls === 1) {
          return JSON.stringify({
            isSufficient: false,
            confidence: 0.2,
            relevantChunkIds: [],
            missingInformation: 'Need exact reciprocal denominator specification.',
            refinedSearchHint: 'reciprocal denominator parameter sixty-value dampen outlier',
          });
        }
        return JSON.stringify({
          isSufficient: true,
          confidence: 0.92,
          relevantChunkIds: [targetChunkId],
          missingInformation: null,
          refinedSearchHint: null,
        });
      }
      return null;
    });

    const settings = await getSettings(db);
    const events: AgentSseEvent[] = [];

    await runAgenticRag({
      db,
      settings,
      question: 'What constant does RRF use?',
      options: { maxIterations: 3 },
      emit: (e) => events.push(e),
    });

    const doneEvt = events.find((e) => e.event === 'done') as Extract<
      AgentSseEvent,
      { event: 'done' }
    >;
    expect(gradeCalls).toBe(2);
    expect(doneEvt.data.iterationsUsed).toBe(2);

    // Also verify maxIterations=1 stops after 1 iteration even when grader is insufficient
    let cappedGradeCalls = 0;
    setFakeOverrideHook(({ promptText }) => {
      if (promptText.includes('TASK:GRADE_RESULTS')) {
        cappedGradeCalls++;
        return JSON.stringify({
          isSufficient: false,
          confidence: 0.1,
          relevantChunkIds: [],
          missingInformation: 'Still missing info',
          refinedSearchHint: 'reciprocal denominator',
        });
      }
      return null;
    });

    const cappedEvents: AgentSseEvent[] = [];
    await runAgenticRag({
      db,
      settings,
      question: 'What constant does RRF use?',
      options: { maxIterations: 1 },
      emit: (e) => cappedEvents.push(e),
    });
    const cappedDone = cappedEvents.find((e) => e.event === 'done') as Extract<
      AgentSseEvent,
      { event: 'done' }
    >;
    expect(cappedGradeCalls).toBe(1);
    expect(cappedDone.data.iterationsUsed).toBe(1);
  });

  it('streams SSE over HTTP /api/chat, auto-classifies documents, and exposes Agent Tool endpoints', async () => {
    const dbCat = await createCategory(db, 'Database', null);
    const app = createApp({ db });

    // Create post via Agent Tool API
    const createToolResp = await request(app)
      .post('/api/agent/tools/execute')
      .send({
        tool: 'create_or_update_post',
        arguments: {
          title: 'Database Migration Checklist',
          markdownContent:
            '# Database Migration Checklist\nAlways run Knex migrations inside a transaction and verify database indexes.',
        },
      });
    expect(createToolResp.status).toBe(200);
    const createdDocId = createToolResp.body.result.id;

    // Auto-classify via Agent endpoint
    const classifyResp = await request(app)
      .post(`/api/agent/classify/${createdDocId}`)
      .send({ apply: true });
    expect(classifyResp.status).toBe(200);
    expect(classifyResp.body.applied).toBe(true);
    expect(classifyResp.body.categoryId).toBe(dbCat.id);
    expect(classifyResp.body.tags.length).toBeGreaterThan(0);

    // Execute search tool
    const searchToolResp = await request(app)
      .post('/api/agent/tools/execute')
      .send({
        tool: 'search_knowledge_base',
        arguments: { query: 'Knex migrations database', categoryId: dbCat.id },
      });
    expect(searchToolResp.status).toBe(200);
    expect(searchToolResp.body.result.length).toBeGreaterThanOrEqual(1);

    // Stream chat via /api/chat SSE endpoint
    const chatResp = await request(app)
      .post('/api/chat')
      .send({ message: 'What is in the Database Migration Checklist?' });
    expect(chatResp.status).toBe(200);
    expect(chatResp.headers['content-type']).toContain('text/event-stream');
    expect(chatResp.text).toContain('event: citations');
    expect(chatResp.text).toContain('event: token');
    expect(chatResp.text).toContain('event: done');
  });

  it('falls back cleanly when a provider rejects structured responseFormat with 400 Bad Request', async () => {
    await ingestPost(db, {
      title: 'Fallback Guide',
      markdownContent: 'Plain JSON text mode works even when response_format json_schema is unsupported.',
    });

    setFakeOverrideHook(({ options }) => {
      if (options.responseFormat?.type === 'json') {
        const err: any = new Error('Bad Request');
        err.statusCode = 400;
        throw err;
      }
      return null;
    });

    const settings = await getSettings(db);
    const events: AgentSseEvent[] = [];
    await runAgenticRag({
      db,
      settings,
      question: 'Does plain JSON mode work when json_schema is unsupported?',
      emit: (e) => events.push(e),
    });

    expect(events.some((e) => e.event === 'error')).toBe(false);
    expect(events.some((e) => e.event === 'done')).toBe(true);
  });

  it('streams reasoning, synthesis tool calls with responses, and splits <think> tags cleanly', async () => {
    await ingestPost(db, {
      title: 'Reasoner Verification Doc',
      markdownContent: [
        '# Reasoner Verification Doc',
        'Line 2 explains vector embeddings.',
        'Line 3 confirms exact line-number citations.',
      ].join('\n'),
    });

    const baseSettings = await getSettings(db);
    const reasonerSettings = {
      ...baseSettings,
      llm: { ...baseSettings.llm, model: 'fake-rag-reasoner-v1' },
    };

    const events: AgentSseEvent[] = [];
    await runAgenticRag({
      db,
      settings: reasonerSettings,
      question: 'What does Line 3 confirm?',
      emit: (e) => events.push(e),
    });

    const toolCalls = events.filter(
      (e): e is Extract<AgentSseEvent, { event: 'tool_call' }> => e.event === 'tool_call',
    );
    const toolResults = events.filter(
      (e): e is Extract<AgentSseEvent, { event: 'tool_result' }> => e.event === 'tool_result',
    );
    const reasoningEvents = events.filter(
      (e): e is Extract<AgentSseEvent, { event: 'reasoning' }> => e.event === 'reasoning',
    );

    expect(toolCalls.some((t) => t.data.toolName === 'rewrite_query')).toBe(true);
    expect(toolCalls.some((t) => t.data.toolName === 'hybrid_search')).toBe(true);
    expect(toolCalls.some((t) => t.data.toolName === 'grade_results')).toBe(true);
    expect(toolCalls.some((t) => t.data.toolName === 'read_document_lines')).toBe(true);
    expect(toolResults.some((t) => t.data.toolName === 'read_document_lines' && !t.data.isError)).toBe(true);
    expect(reasoningEvents.map((r) => r.data.text).join('')).toContain('read_document_lines');

    // Also test <think>...</think> splitting for local DeepSeek-R1/QwQ style models
    setFakeOverrideHook(({ promptText }) => {
      if (promptText.includes('RETRIEVED_SOURCES:') && !promptText.includes('TASK:GRADE_RESULTS')) {
        return '<think>Checking the lines carefully before answering.</think>\nThe document confirms exact line citations [Reasoner Verification Doc:1-3].';
      }
      return null;
    });

    const thinkEvents: AgentSseEvent[] = [];
    await runAgenticRag({
      db,
      settings: baseSettings,
      question: 'Verify think tag splitting',
      emit: (e) => thinkEvents.push(e),
    });

    const thinkReasoning = thinkEvents
      .filter((e): e is Extract<AgentSseEvent, { event: 'reasoning' }> => e.event === 'reasoning')
      .map((e) => e.data.text)
      .join('');
    const thinkAnswer = thinkEvents
      .filter((e): e is Extract<AgentSseEvent, { event: 'token' }> => e.event === 'token')
      .map((e) => e.data.text)
      .join('');

    expect(thinkReasoning).toBe('Checking the lines carefully before answering.');
    expect(thinkAnswer).not.toContain('<think>');
    expect(thinkAnswer).toContain('The document confirms exact line citations');
  });

  it('strips <think> blocks before JSON extraction and honors disableReasoning=true', async () => {
    const parsed = extractJsonObject(
      '<think>Evaluating {braces} inside reasoning before outputting JSON.</think>\n```json\n{"reasoning":"ok","subQueries":["hybrid search"]}\n```',
    ) as { reasoning: string; subQueries: string[] };
    expect(parsed.reasoning).toBe('ok');
    expect(parsed.subQueries).toEqual(['hybrid search']);

    await ingestPost(db, {
      title: 'Reasoning Control Note',
      markdownContent: 'Reasoning can be disabled per provider via settings.llm.disableReasoning.',
    });

    const baseSettings = await getSettings(db);
    let sawNoThinkDirective = false;
    setFakeOverrideHook(({ promptText }) => {
      if (promptText.includes('/no_think')) sawNoThinkDirective = true;
      return null;
    });

    const events: AgentSseEvent[] = [];
    await runAgenticRag({
      db,
      settings: {
        ...baseSettings,
        llm: { ...baseSettings.llm, model: 'fake-rag-reasoner-v1', disableReasoning: true },
      },
      question: 'How is reasoning disabled?',
      emit: (e) => events.push(e),
    });

    expect(sawNoThinkDirective).toBe(true);
    expect(events.some((e) => e.event === 'reasoning')).toBe(false);
    expect(events.some((e) => e.event === 'token')).toBe(true);
    expect(events.some((e) => e.event === 'done')).toBe(true);
  });
});
