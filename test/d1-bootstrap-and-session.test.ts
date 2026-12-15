import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestJson, setOnUnauthorized, UnauthorizedError } from '../src/client/api';
import { clearRecentClientErrors, getRecentClientErrors } from '../src/client/error-tracker';
import { classifyDatabaseError, ensureSchema, formatErrorForLog } from '../src/worker/db';
import worker from '../src/worker/index';
import { PAYMENT_ALLOCATION_STATE_INIT_SQL } from '../src/worker/payment-allocation-schema';
import { createMemoryD1 } from './helpers/d1-sqlite';

describe('D1 bootstrap hardening & client session guard', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    clearRecentClientErrors();
    setOnUnauthorized(null);
  });

  afterEach(() => {
    setOnUnauthorized(null);
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('splits DDL into dedicated batches, initializes payment_allocation_state once when empty, and avoids DML on subsequent cold starts', async () => {
    const db = createMemoryD1();
    await db.prepare('DELETE FROM payment_allocation_state').run();
    const prepareSpy = vi.spyOn(db, 'prepare');
    const batchSpy = vi.spyOn(db, 'batch');

    await ensureSchema(db);

    const initInsertCalls = prepareSpy.mock.calls.filter(([sql]) => sql === PAYMENT_ALLOCATION_STATE_INIT_SQL);
    expect(initInsertCalls).toHaveLength(1);

    // At least 6 batches: core, payment_allocation, staff, iphone, fts, stats_read, stats_fts_write
    expect(batchSpy.mock.calls.length).toBeGreaterThanOrEqual(6);
    const batchSizes = batchSpy.mock.calls.map(([stmts]) => stmts.length);
    // Core DDL batch stays bounded to 57 statements instead of 77+ mixed DDL/DML
    expect(batchSizes[0]).toBe(57);

    // Simulate a new isolate cold start on the same underlying SQLite database
    const freshDbHandle: D1Database = {
      prepare: db.prepare.bind(db),
      batch: db.batch.bind(db),
      exec: db.exec.bind(db),
      dump: db.dump.bind(db),
      withSession: db.withSession?.bind(db),
    } as D1Database;

    const freshPrepareSpy = vi.spyOn(freshDbHandle, 'prepare');
    await ensureSchema(freshDbHandle);

    const coldStartInitInserts = freshPrepareSpy.mock.calls.filter(
      ([sql]) => sql === PAYMENT_ALLOCATION_STATE_INIT_SQL,
    );
    expect(coldStartInitInserts).toHaveLength(0);
  });

  it('logs stage, category, message and cause on bootstrap failure and preserves D1 error details in POST /api/auth/login 500 logs', async () => {
    const db = createMemoryD1();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const sqliteCause = new Error('SQLITE_ERROR: near ";": syntax error');
    const d1Error = new Error('D1_ERROR: Failed during schema batch', { cause: sqliteCause });

    const originalBatch = db.batch.bind(db);
    let batchCount = 0;
    vi.spyOn(db, 'batch').mockImplementation(async (stmts) => {
      batchCount += 1;
      if (batchCount === 2) {
        // 2nd batch is payment_allocation_schema
        throw d1Error;
      }
      return originalBatch(stmts);
    });

    const res = await worker.fetch(
      new Request('https://pay.test/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://pay.test',
        },
        body: JSON.stringify({ password: 'test-password' }),
      }),
      { DB: db, ADMIN_PASSWORD: 'test-password' },
    );

    expect(res.status).toBe(500);
    expect(errorSpy).toHaveBeenCalled();

    const bootstrapCall = errorSpy.mock.calls.find(
      ([arg]) => typeof arg === 'object' && arg !== null && (arg as { event?: string }).event === 'pay_personal.d1_bootstrap_failed',
    );
    expect(bootstrapCall).toBeDefined();
    expect(bootstrapCall![0]).toMatchObject({
      event: 'pay_personal.d1_bootstrap_failed',
      stage: 'payment_allocation_schema',
      category: 'd1_error',
      message: 'D1_ERROR: Failed during schema batch',
      cause: 'SQLITE_ERROR: near ";": syntax error',
    });

    const apiErrCall = errorSpy.mock.calls.find(
      ([arg]) => typeof arg === 'string' && arg.includes('[pay-personal] Unhandled API error:'),
    );
    expect(apiErrCall).toBeDefined();
    expect(apiErrCall![1]).toMatchObject({
      name: 'Error',
      stage: 'payment_allocation_schema',
      category: 'd1_error',
      message: 'D1_ERROR: Failed during schema batch',
      cause: 'SQLITE_ERROR: near ";": syntax error',
    });
  });

  it('classifies io_context and formats nested error chains cleanly', () => {
    const ioErr = new Error('Cannot perform I/O on behalf of a different request');
    expect(classifyDatabaseError(ioErr)).toBe('io_context');
    expect(formatErrorForLog(ioErr)).toMatchObject({
      name: 'Error',
      category: 'io_context',
      message: 'Cannot perform I/O on behalf of a different request',
    });
  });

  it('passes triggering path to setOnUnauthorized on HTTP 401 without polluting 5xx client error log', async () => {
    const unauthorizedPaths: string[] = [];
    setOnUnauthorized((path) => {
      unauthorizedPaths.push(path);
    });

    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 })) as typeof fetch;

    await expect(requestJson('/api/preferences')).rejects.toBeInstanceOf(UnauthorizedError);
    expect(unauthorizedPaths).toEqual(['/api/preferences']);
    expect(getRecentClientErrors()).toHaveLength(0);
  });
});
