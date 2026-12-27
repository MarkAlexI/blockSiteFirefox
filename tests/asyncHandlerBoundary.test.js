import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  ASYNC_HANDLER_OPERATIONS,
  createAsyncHandlerBoundary
} from '../telemetry/asyncHandlerBoundary.js';

test('async handler boundary exposes only the approved coarse operations', () => {
  assert.deepEqual(Object.values(ASYNC_HANDLER_OPERATIONS).sort(), [
    'add',
    'browser_update',
    'chrome_update',
    'close_current_tab',
    'daily_limit_alarm',
    'dnr_reload_message',
    'install',
    'permission_added',
    'permission_removed',
    'pro_status_transition',
    'record_block',
    'record_redirect',
    'scheduled_alarm',
    'service_worker',
    'shared_module_update',
    'startup',
    'tab_created',
    'tab_updated',
    'update',
    'window_focus_changed'
  ]);
});

test('async handler boundary preserves successful results without telemetry', async () => {
  const recorded = [];
  const run = createAsyncHandlerBoundary({
    recordError: async error => recorded.push(error)
  });

  const result = await run(ASYNC_HANDLER_OPERATIONS.TAB_UPDATED, async () => 'completed');

  assert.equal(result, 'completed');
  assert.deepEqual(recorded, []);
});

test('async handler boundary converts a rejection into a fixed safe fingerprint input', async () => {
  const recorded = [];
  const logged = [];
  const run = createAsyncHandlerBoundary({
    recordError: async error => recorded.push(error),
    logger: {
      error(...args) { logged.push(args); },
      info(...args) { logged.push(args); }
    }
  });

  const privateError = new TypeError('Failed at https://private.example/ for secret@example.com');
  const result = await run(ASYNC_HANDLER_OPERATIONS.TAB_CREATED, async () => {
    throw privateError;
  });

  assert.equal(result, undefined);
  assert.deepEqual(recorded, [{
    source: 'worker',
    code: 'async_handler_failed',
    operation: 'tab_created',
    errorName: 'TypeError'
  }]);
  assert.equal(JSON.stringify(recorded).includes('private.example'), false);
  assert.equal(JSON.stringify(recorded).includes('secret@example.com'), false);
  assert.equal(logged.length, 1);
});

test('telemetry persistence failure cannot reject the protected browser handler', async () => {
  const run = createAsyncHandlerBoundary({
    recordError: async () => { throw new Error('storage unavailable'); },
    logger: { error() {}, info() {} }
  });

  await assert.doesNotReject(() => run(
    ASYNC_HANDLER_OPERATIONS.STARTUP,
    async () => { throw new Error('startup failed'); }
  ));
});

test('async handler boundary rejects operation names outside its fixed allowlist', async () => {
  const run = createAsyncHandlerBoundary({ recordError: async () => {} });

  await assert.rejects(
    () => run('visited_private_example', async () => {}),
    /Unsupported async handler operation/
  );
});

test('service worker event listeners do not expose rejected async handlers', async () => {
  const source = await readFile(new URL('../scripts/service_worker.js', import.meta.url), 'utf8');

  assert.doesNotMatch(source, /\.addListener\(\s*async\b/);
  assert.match(source, /browser\.runtime\.onInstalled\.addListener\(details =>\s*runInstalledEvent\(details\?\.reason/);
  for (const operation of [
    'CONTEXT_MENU_ADD',
    'PERMISSION_REMOVED',
    'PERMISSION_ADDED',
    'SCHEDULED_ALARM'
  ]) {
    assert.match(source, new RegExp(`ASYNC_HANDLER_OPERATIONS\\.${operation}`));
  }
});


test('tab update diagnostics use only fixed phases and retain the existing operation', async () => {
  const recorded = [];
  const run = createAsyncHandlerBoundary({ recordError: error => recorded.push(error),
    logger: { error() {}, info() {} } });
  for (const phase of ['daily_limit', 'redirect_completion', 'focus_whitelist', 'spa', 'blocked_page']) {
    await run('tab_updated', setPhase => {
      setPhase(phase);
      throw new TypeError('https://private.invalid/ secret@example.invalid');
    });
  }
  assert.deepEqual(recorded.map(e => [e.code,e.operation,e.errorName]),
    ['daily_limit','redirect_completion','focus_whitelist','spa','blocked_page']
      .map(phase => ['tab_updated_' + phase + '_failed', 'tab_updated','TypeError']));
  assert.doesNotMatch(JSON.stringify(recorded), /private|secret/);
  await run('tab_updated', setPhase => { setPhase('secret_website'); throw new Error('failure'); });
  await run('startup', setPhase => { setPhase('spa'); throw new Error('failure'); });
  assert.deepEqual(recorded.slice(-2).map(e => e.code), ['async_handler_failed','async_handler_failed']);
});
