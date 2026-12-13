import { beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/worker/index';
import type { Env } from '../src/worker/env';
import { createMemoryD1 } from './helpers/d1-sqlite';
import { generateRegexRuleWithWorkersAi } from '../src/worker/ai-classifier';
import { evaluateNotificationPipeline, ingestUniversalPayload } from '../src/worker/pipeline';
import {
  adaptInputSource,
  buildAiRuleGeneratorPrompt,
  compileBuilderPreviewRegex,
  compileTemplateToRegex,
  DEFAULT_UNIVERSAL_PARSER_CONFIG,
  parseAiGeneratedParserPayload,
  parseFlexibleAmount,
  parseFlexibleDateTime,
  runUniversalParserEngine,
  sanitizeUniversalParserRuleInput,
  UNIVERSAL_PARSER_PRESETS,
  validateSafeRegex,
} from '../src/shared/universal-parser';
import { parseBankEmail, extractOrderId } from '../src/worker/parser';
import type {
  InboundEventRecord,
  UniversalParserConfig,
  UniversalParserEngineResult,
  UniversalParserRule,
  UniversalParserSample,
} from '../src/shared/types';

describe('Universal Notification Parser Engine', () => {
  it('adapts Android MacroDroid, SMS, Telegram, Email, Webhook, and extensible custom sources', () => {
    const android = adaptInputSource({
      message:
        'APP: ACB ONE\nTITLE: Biến động số dư\nBIG: ACB: TK 10203040(VND) + 250,000 luc 09:15 03/12/2026. So du 15,250,000. GD: AUTO1A2B3C\nTEXT: [not_text]',
    });
    expect(android.source).toBe('android_notification');
    expect(android.sender).toBe('ACB ONE');
    expect(android.normalizedText).toContain('+ 250,000');

    const sms = adaptInputSource({
      sms_from: 'ACB',
      sms_body: 'ACB: TK 10203040(VND) + 250,000 luc 18:30 02/12/2026. So du 15,000,000. GD: DH100',
    });
    expect(sms.source).toBe('sms');
    expect(sms.sender).toBe('ACB');

    const telegram = adaptInputSource({
      update_id: 99123,
      message: {
        message_id: 42,
        date: 1796556420,
        chat: { id: -10012345, title: 'Payment Alerts' },
        from: { username: 'pay_forward_bot' },
        text: 'BANK IN + 450.50 USD TX: TG_889900 ND: ORD555',
      },
    });
    expect(telegram.source).toBe('telegram');
    expect(telegram.sender).toBe('pay_forward_bot');
    expect(telegram.externalEventId).toBe('tg:-10012345:42');
    expect(telegram.occurredAtHint).toBeTruthy();

    const email = adaptInputSource({
      from: 'mailalert@acb.com.vn',
      subject: 'Bien dong so du',
      html: '<p>Tai khoan <b>10203040</b> +50,000 VND</p>',
    });
    expect(email.source).toBe('email');
    expect(email.normalizedText).toContain('10203040 +50,000 VND');

    const custom = adaptInputSource({ source: 'zalo_oa', sender: 'ZaloOA', message: '+100,000VND' });
    expect(custom.source).toBe('zalo_oa');
  });

  it('rejects ReDoS nested quantifiers, backreferences, lookarounds, and excessive wildcards', () => {
    expect(validateSafeRegex('(.+)+').safe).toBe(false);
    expect(validateSafeRegex('([0-9]+)*').safe).toBe(false);
    expect(validateSafeRegex(String.raw`(\d+)\s+\1`).safe).toBe(false);
    expect(validateSafeRegex('(?<=TK\\s)\\d+').safe).toBe(false);
    expect(validateSafeRegex('(?=TK)\\d+').safe).toBe(false);
    expect(validateSafeRegex('.*a.*b.*c.*d.*e').safe).toBe(false);
    expect(validateSafeRegex('a'.repeat(1025)).safe).toBe(false);

    // Valid named groups (both JS (?<name>) and Python (?P<name>)) normalize cleanly
    const valid = validateSafeRegex(
      String.raw`ACB:\s*TK\s+(?P<account>\d+)\((?<currency>[A-Z]{3})\)\s*(?<amount>[+-]\s*[0-9.,]+)`,
    );
    expect(valid.safe).toBe(true);
    expect(valid.normalizedPattern).toContain('(?<account>');
  });

  it('compiles Template & Rule Builder rules and normalizes 10-field output across formats', () => {
    const templateCompiled = compileTemplateToRegex(
      'ACB: TK {account}({currency}) {amount} luc {occurredAt}. So du {balance}. GD: {description}',
    );
    expect(templateCompiled.ok).toBe(true);

    const ruleRes = sanitizeUniversalParserRuleInput(
      {
        name: 'ACB Template Rule',
        mode: 'template',
        template_pattern:
          'ACB: TK {account}({currency}) {amount} luc {occurredAt}. So du {balance}. GD: {description}',
        sources: ['sms', 'webhook'],
        priority: 300,
      },
      null,
      'owner_a',
      '2026-12-06T12:00:00Z',
    );
    expect(ruleRes.rule).toBeDefined();

    const cfg: UniversalParserConfig = {
      schema_version: 1,
      builtin_fallback_enabled: false,
      rules: [ruleRes.rule!],
      saved_samples: [],
    };

    const res1 = runUniversalParserEngine({
      payload: {
        message:
          'ACB: TK 10203040(VND) + 250,000 luc 09:15 03/12/2026. So du 15,250,000. GD: CONG TY CO PHAN CONG NGHE PHAN MEM MAU VIET CK, 990011223344-09001112223-AUTO1A2B3C',
      },
      source: 'sms',
      ownerId: 'owner_a',
      config: cfg,
      extractOrderFn: (t) => extractOrderId(t, ['DH', 'ORD', 'PAY', 'AUTO']),
    });
    expect(res1.matched).toBe(true);
    expect(res1.validation.valid).toBe(true);
    expect(res1.normalized).toEqual({
      amount: 250000,
      currency: 'VND',
      direction: 'IN',
      transactionId: null,
      account: '10203040',
      description: 'CONG TY CO PHAN CONG NGHE PHAN MEM MAU VIET CK, 990011223344-09001112223-AUTO1A2B3C',
      balance: 15250000,
      occurredAt: '2026-12-03T09:15:00+07:00',
      source: 'sms',
      rawMessage:
        'ACB: TK 10203040(VND) + 250,000 luc 09:15 03/12/2026. So du 15,250,000. GD: CONG TY CO PHAN CONG NGHE PHAN MEM MAU VIET CK, 990011223344-09001112223-AUTO1A2B3C',
    });
    expect(res1.order_id).toBe('AUTO1A2B3C');

    // Builder mode test
    const builderPreset = UNIVERSAL_PARSER_PRESETS.find((p) => p.mode === 'builder')!;
    expect(compileBuilderPreviewRegex(builderPreset.builder_fields)).toContain('(?<amount>');
    const builderRule = sanitizeUniversalParserRuleInput(builderPreset, null, 'owner_a').rule!;
    const builderRes = runUniversalParserEngine({
      payload: 'TK: 99887766\nSố tiền: -125.000 VND\nSố dư: 875.000 VND\nMã GD: FT26330099\nNội dung: Rut tien ATM',
      source: 'android_notification',
      ownerId: 'owner_a',
      config: { ...DEFAULT_UNIVERSAL_PARSER_CONFIG, rules: [builderRule], builtin_fallback_enabled: false },
    });
    expect(builderRes.matched).toBe(true);
    expect(builderRes.normalized.amount).toBe(125000);
    expect(builderRes.normalized.direction).toBe('OUT');
    expect(builderRes.normalized.transactionId).toBe('FT26330099');
    expect(builderRes.normalized.account).toBe('99887766');
    expect(builderRes.normalized.balance).toBe(875000);
  });

  it('enforces priority order, falls back when validation fails, isolates owners, and tracks versions', () => {
    const strictHigh = sanitizeUniversalParserRuleInput(
      {
        id: 'rule_high',
        name: 'High Priority Strict',
        mode: 'regex',
        regex_pattern: String.raw`PAY\s+(?<amount>[0-9.,]+)\s+(?<currency>[A-Z]{3})`,
        required_fields: ['amount', 'transactionId'],
        priority: 500,
      },
      null,
      'user1',
      '2026-12-06T01:00:00Z',
    ).rule!;

    const validLow = sanitizeUniversalParserRuleInput(
      {
        id: 'rule_low',
        name: 'Low Priority Fallback',
        mode: 'regex',
        regex_pattern: String.raw`PAY\s+([0-9.,]+)\s+([A-Z]{3})\s+ND:([^\r\n]+)`,
        field_mappings: { '1': 'amount', '2': 'currency', '3': 'description' },
        priority: 100,
      },
      null,
      'user1',
      '2026-12-06T01:00:00Z',
    ).rule!;

    const otherUserRule = sanitizeUniversalParserRuleInput(
      {
        id: 'rule_user2',
        name: 'User 2 Rule',
        mode: 'template',
        template_pattern: 'PAY {amount} {currency}',
        priority: 999,
      },
      null,
      'user2',
    ).rule!;

    const cfg: UniversalParserConfig = {
      schema_version: 1,
      builtin_fallback_enabled: true,
      rules: [strictHigh, validLow, otherUserRule],
      saved_samples: [],
    };

    const res = runUniversalParserEngine({
      payload: 'PAY 125.50 USD ND: Invoice 99',
      source: 'telegram',
      ownerId: 'user1',
      config: cfg,
      builtinFallback: (env) =>
        parseBankEmail({ from: env.sender, subject: env.subject, text: env.normalizedText, html: env.html }),
    });
    expect(res.matched).toBe(true);
    expect(res.matched_rule?.id).toBe('rule_low');
    expect(res.normalized.amount).toBe(125.5);
    expect(res.normalized.currency).toBe('USD');
    // rule_high matched regex but failed required_fields -> trace recorded + fell back to rule_low
    expect(res.rule_traces).toHaveLength(2);
    expect(res.rule_traces[0].matched).toBe(true);
    expect(res.rule_traces[0].valid).toBe(false);
    expect(res.rule_traces[0].validation_errors).toContain('Thiếu trường: transactionId');
    expect(res.rule_traces.some((t) => t.rule_id === 'rule_user2')).toBe(false);

    // Versioning snapshot
    const v2 = sanitizeUniversalParserRuleInput(
      { ...strictHigh, priority: 450, required_fields: ['amount'] },
      strictHigh,
      'user1',
      '2026-12-06T02:00:00Z',
    ).rule!;
    expect(v2.version).toBe(2);
    expect(v2.previous_versions).toHaveLength(1);
    expect(v2.previous_versions[0].version).toBe(1);
    expect(v2.previous_versions[0].priority).toBe(500);

    // Date & number normalizer sanity
    expect(parseFlexibleAmount('+ 1.500.000 đ').amount).toBe(1500000);
    expect(parseFlexibleDateTime('09:15 03/12/2026')).toBe('2026-12-03T09:15:00+07:00');
    expect(parseFlexibleDateTime('021226-18:30:45')).toBe('2026-12-02T18:30:45+07:00');
  });

  it('generates safe AI analysis prompts and parses markdown/JSON/regex replies from AI', () => {
    const prompt = buildAiRuleGeneratorPrompt({
      sampleText: 'ACB: TK 10203040(VND) + 250,000 luc 09:15 03/12/2026',
      source: 'android_notification',
      sender: 'ACB ONE',
    });
    expect(prompt).toContain('ACB ONE');
    expect(prompt).toContain('android_notification');
    expect(prompt).toContain('(?<amount>');
    expect(prompt).toContain('ReDoS');

    const proseWrappedJson = `Đây là cấu hình chuẩn cho thông báo của bạn:
\`\`\`json
{
  "rules": [
    {
      "name": "ACB Push Rule",
      "mode": "regex",
      "regex_pattern": "TK\\\\s*(?<account>\\\\d+)\\\\(VND\\\\)\\\\s*(?<amount>[+-]\\\\s*[\\\\d,]+)",
      "sources": ["android_notification"],
      "priority": 200,
      "required_fields": ["amount"]
    }
  ]
}
\`\`\`
Chúc bạn thành công!`;

    const parsedJson = parseAiGeneratedParserPayload(proseWrappedJson, 'default');
    expect(parsedJson.ok).toBe(true);
    expect(parsedJson.rules).toHaveLength(1);
    expect(parsedJson.rules[0].name).toBe('ACB Push Rule');

    const bareRegex = parseAiGeneratedParserPayload('TK (?<account>\\d+) (?<amount>[+-][\\d,]+)', 'default');
    expect(bareRegex.ok).toBe(true);
    expect(bareRegex.rules[0].mode).toBe('regex');

    const redosReply = parseAiGeneratedParserPayload(
      JSON.stringify({ name: 'Bad AI Rule', mode: 'regex', regex_pattern: '(a+)+$' }),
      'default',
    );
    expect(redosReply.ok).toBe(false);
    expect(redosReply.error).toBeTruthy();
  });
});

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(/pp_session=([^;]+)/);
  if (!match) throw new Error('Missing pp_session cookie in login response');
  return `pp_session=${match[1]}`;
}

describe('Universal Notification Parser HTTP API & Pipeline Integration', () => {
  let env: Env;
  let cookie: string;

  beforeEach(async () => {
    env = {
      DB: createMemoryD1(),
      ADMIN_PASSWORD: 'test-admin-password-2026',
      SESSION_SECRET: 'test-session-secret-2026',
      INGEST_SECRET: 'pp_live_test_ingest_key',
      ALLOW_LOCAL_WEBHOOKS: 'true',
      APP_TITLE: 'Pay Personal Test',
    };

    const loginRes = await worker.fetch(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'test-admin-password-2026' }),
      }),
      env,
    );
    expect(loginRes.status).toBe(200);
    cookie = extractSessionCookie(loginRes);
  });

  const adminReq = (path: string, method = 'GET', body?: unknown) =>
    worker.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          Cookie: cookie,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      env,
    );

  it('supports rule CRUD, ReDoS rejection, versioning/restore, live test, multi-source ingest, error logging, and owner isolation', async () => {
    // 1. Reject unsafe ReDoS & backreference regexes with 400
    const redosRes = await adminReq('/api/parser/rules', 'POST', {
      name: 'Evil ReDoS',
      mode: 'regex',
      regex_pattern: '(a+)+$',
      sources: ['sms'],
    });
    expect(redosRes.status).toBe(400);

    const backrefRes = await adminReq('/api/parser/rules', 'POST', {
      name: 'Backref',
      mode: 'regex',
      regex_pattern: '(?<amount>\\d+)\\1',
      sources: ['sms'],
    });
    expect(backrefRes.status).toBe(400);

    // 2. Create rule (v1) -> update (v2) -> toggle -> restore v1 (v3)
    const createRes = await adminReq('/api/parser/rules', 'POST', {
      name: 'Telegram Bot Alert v1',
      mode: 'template',
      template_pattern: 'TG PAY {amount} {currency} ID:{transactionId} ACC:{account} ND:{description}',
      sources: ['telegram', 'webhook'],
      priority: 200,
      direction_mode: 'in',
      required_fields: ['amount', 'transactionId'],
    });
    expect(createRes.status).toBe(200);
    const createdRule = ((await createRes.json()) as { data: UniversalParserRule }).data;
    expect(createdRule.version).toBe(1);

    const updateRes = await adminReq(`/api/parser/rules/${createdRule.id}`, 'PUT', {
      name: 'Telegram Bot Alert v2',
      priority: 300,
      template_pattern: 'BOT PAY {amount} {currency} ID:{transactionId} ND:{description}',
    });
    expect(updateRes.status).toBe(200);
    const updatedRule = ((await updateRes.json()) as { data: UniversalParserRule }).data;
    expect(updatedRule.version).toBe(2);
    expect(updatedRule.priority).toBe(300);
    expect(updatedRule.previous_versions).toHaveLength(1);

    const toggleRes = await adminReq(`/api/parser/rules/${createdRule.id}/toggle`, 'POST', {
      enabled: false,
    });
    expect(toggleRes.status).toBe(200);
    expect(((await toggleRes.json()) as { data: UniversalParserRule }).data.enabled).toBe(false);

    const restoreRes = await adminReq(
      `/api/parser/rules/${createdRule.id}/restore-version`,
      'POST',
      { version: 1 },
    );
    expect(restoreRes.status).toBe(200);
    const restoredRule = ((await restoreRes.json()) as { data: UniversalParserRule }).data;
    expect(restoredRule.version).toBe(3);
    expect(restoredRule.name).toBe('Telegram Bot Alert v1');
    expect(restoredRule.priority).toBe(200);

    // Re-enable rule
    await adminReq(`/api/parser/rules/${createdRule.id}/toggle`, 'POST', { enabled: true });

    // 3. Samples create & delete
    const sampleRes = await adminReq('/api/parser/samples', 'POST', {
      name: 'Mẫu Telegram',
      source: 'telegram',
      sender: 'BotPay',
      rawMessage: 'TG PAY 250,000 VND ID:TG9988 ACC:0123456 ND:DH777 thanh toan',
      expectedAmount: 250000,
    });
    expect(sampleRes.status).toBe(200);
    const savedSample = ((await sampleRes.json()) as { data: UniversalParserSample }).data;
    expect(savedSample.rawMessage).toContain('TG PAY');

    // 4. Dry-run /api/parser/test + standardized 10-field JSON check
    const dryRes = await adminReq('/api/parser/test', 'POST', {
      source: 'telegram',
      sender: 'BotPay',
      raw_message: savedSample.rawMessage,
    });
    expect(dryRes.status).toBe(200);
    const dryBody = (await dryRes.json()) as {
      data: { status: string; engine: UniversalParserEngineResult };
    };
    expect(dryBody.data.status).toBe('dry_run');
    expect(dryBody.data.engine.matched).toBe(true);
    expect(dryBody.data.engine.normalized).toMatchObject({
      amount: 250000,
      currency: 'VND',
      direction: 'IN',
      transactionId: 'TG9988',
      account: '0123456',
      description: 'DH777 thanh toan',
      source: 'telegram',
    });

    // 5. Commit via /api/parser/test?commit=true -> verify persisted transaction & duplicate check
    const commitRes = await adminReq('/api/parser/test', 'POST', {
      source: 'telegram',
      sender: 'BotPay',
      raw_message: savedSample.rawMessage,
      commit: true,
    });
    expect(commitRes.status).toBe(200);
    const commitBody = (await commitRes.json()) as {
      data: { status: string; transaction?: { amount: number; order_id: string | null } };
    };
    expect(commitBody.data.status).toBe('processed');
    expect(commitBody.data.transaction?.amount).toBe(250000);
    expect(commitBody.data.transaction?.order_id).toBe('DH777');

    // 6. Multi-source /api/ingest/universal (Android + SMS + ACB broken & working samples + dedupe)
    const acbBrokenMsg =
      'ACB: TK 10203040(VND) + 250,000 luc 09:15 03/12/2026. So du 15,250,000. GD: CONG TY CO PHAN CONG NGHE PHAN MEM MAU VIET CK, 990011223344-09001112223-AUTO1A2B3C';
    const acbBrokenIngest = await worker.fetch(
      new Request('http://localhost/api/ingest/universal?source=android_notification', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': 'pp_live_test_ingest_key',
        },
        body: JSON.stringify({
          appName: 'ACB ONE',
          title: 'Biến động số dư',
          text: acbBrokenMsg,
          postTime: '2026-12-03T02:15:00.000Z',
        }),
      }),
      env,
    );
    expect(acbBrokenIngest.status).toBe(200);
    const acbBrokenJson = (await acbBrokenIngest.json()) as {
      status: string;
      transaction?: { amount: number; balance_after: number | null; order_id: string | null };
      universal: UniversalParserEngineResult;
    };
    expect(acbBrokenJson.status).toBe('processed');
    expect(acbBrokenJson.transaction?.amount).toBe(250000);
    expect(acbBrokenJson.transaction?.balance_after).toBe(15250000);
    expect(acbBrokenJson.transaction?.order_id).toBe('AUTO1A2B3C');

    // Re-send same ACB payload -> dedupe!
    const dupIngest = await worker.fetch(
      new Request('http://localhost/api/ingest/universal?source=android_notification', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': 'pp_live_test_ingest_key',
        },
        body: JSON.stringify({
          appName: 'ACB ONE',
          title: 'Biến động số dư',
          text: acbBrokenMsg,
          postTime: '2026-12-03T02:15:00.000Z',
        }),
      }),
      env,
    );
    expect(dupIngest.status).toBe(200);
    expect(((await dupIngest.json()) as { duplicate: boolean }).duplicate).toBe(true);

    const acbGoodMsg =
      'ACB: TK 10203040(VND) + 250,000 luc 18:30 02/12/2026. So du 15,000,000. GD: AUTO9F8E7D6C5B GD 1122IBT9xYZ000AB 021226-18:30:45';
    const acbGoodIngest = await worker.fetch(
      new Request('http://localhost/api/ingest/universal', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': 'pp_live_test_ingest_key',
        },
        body: JSON.stringify({ sms_from: 'ACB', sms_body: acbGoodMsg }),
      }),
      env,
    );
    expect(acbGoodIngest.status).toBe(200);
    const acbGoodJson = (await acbGoodIngest.json()) as {
      status: string;
      transaction?: { amount: number; order_id: string | null; source: string };
    };
    expect(acbGoodJson.status).toBe('processed');
    expect(acbGoodJson.transaction?.amount).toBe(250000);
    expect(acbGoodJson.transaction?.order_id).toBe('AUTO9F8E7D6C5B');
    expect(acbGoodJson.transaction?.source).toBe('sms');

    // 7. Invalid data blocked & logged in /api/parser/logs when builtin fallback disabled
    await adminReq('/api/parser/config', 'PUT', { builtin_fallback_enabled: false });
    const invalidIngest = await worker.fetch(
      new Request('http://localhost/api/ingest/universal?source=telegram', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': 'pp_live_test_ingest_key',
        },
        body: JSON.stringify({ message: { chat: { username: 'bot' }, text: 'TG PAY invalid_amt VND ND: missing' } }),
      }),
      env,
    );
    expect(invalidIngest.status).toBe(200);
    expect(((await invalidIngest.json()) as { status: string }).status).toBe('skipped');

    const logsRes = await adminReq('/api/parser/logs?status=skipped&limit=20');
    expect(logsRes.status).toBe(200);
    const logs = ((await logsRes.json()) as { data: InboundEventRecord[] }).data;
    expect(logs.some((l) => l.channel === 'telegram' && Boolean(l.error_message))).toBe(true);

    // 8. Owner isolation (?owner=alice vs ?owner=bob)
    const aliceCreate = await adminReq('/api/parser/rules?owner=alice', 'POST', {
      name: 'Alice Only Rule',
      mode: 'regex',
      regex_pattern: 'ALICE (?<amount>\\d+)',
      sources: ['sms'],
    });
    expect(aliceCreate.status).toBe(200);
    const aliceCfg = ((await (await adminReq('/api/parser/config?owner=alice')).json()) as {
      data: UniversalParserConfig;
    }).data;
    const bobCfg = ((await (await adminReq('/api/parser/config?owner=bob')).json()) as {
      data: UniversalParserConfig;
    }).data;
    expect(aliceCfg.rules.some((r) => r.name === 'Alice Only Rule')).toBe(true);
    expect(bobCfg.rules.some((r) => r.name === 'Alice Only Rule')).toBe(false);

    // Bob cannot delete Alice's rule
    const aliceRuleId = aliceCfg.rules[0].id;
    const bobDelAlice = await adminReq(`/api/parser/rules/${aliceRuleId}?owner=bob`, 'DELETE');
    expect(bobDelAlice.status).toBe(404);

    // Cleanup default sample & rule
    expect((await adminReq(`/api/parser/samples/${savedSample.id}`, 'DELETE')).status).toBe(200);
    expect((await adminReq(`/api/parser/rules/${createdRule.id}`, 'DELETE')).status).toBe(200);

    // 9. Audit regressions (F-001 ReDoS, F-002 Webhook origin guard + admin masking, F-003/F-004 isolation + logs payload)
    expect(validateSafeRegex('^(?<amount>(a?)+)$').safe).toBe(false);
    expect(validateSafeRegex('^(?<description>([a-z0-9]?)*)$').safe).toBe(false);
    expect(validateSafeRegex('^(?<description>(a|aa)+)$').safe).toBe(false);
    expect(validateSafeRegex('^(?<amount>[0-9]{1,2000})$').safe).toBe(false);
    expect(validateSafeRegex('^(?<amount>[0-9]+)\\').safe).toBe(false);
    expect(
      compileTemplateToRegex(
        'ACB: TK {account}(VND) {amount} luc {occurredAt}. So du {balance}. GD: {description}',
      ).ok,
    ).toBe(true);

    // Non-default owner cannot flip global builtin_fallback_enabled or hijack colliding rule IDs
    await adminReq('/api/parser/config', 'PUT', {
      builtin_fallback_enabled: true,
      rules: [
        {
          id: 'upr_shared_probe',
          name: 'Default Owner Rule',
          mode: 'regex',
          regex_pattern: 'DEF (?<amount>\\d+)',
          sources: ['sms'],
        },
      ],
    });
    const bobConfigPut = await adminReq('/api/parser/config?owner=bob%40shop.vn', 'PUT', {
      builtin_fallback_enabled: false,
      rules: [
        {
          id: 'upr_shared_probe',
          name: 'Bob Rule',
          mode: 'regex',
          regex_pattern: 'BOB (?<amount>\\d+)',
          sources: ['sms'],
        },
      ],
    });
    expect(bobConfigPut.status).toBe(200);
    const bobPutJson = (await bobConfigPut.json()) as { data: UniversalParserConfig };
    expect(bobPutJson.data.rules[0].id).not.toBe('upr_shared_probe');

    const defaultCfgAfterBob = ((await (await adminReq('/api/parser/config')).json()) as {
      data: UniversalParserConfig;
    }).data;
    expect(defaultCfgAfterBob.builtin_fallback_enabled).toBe(true);
    expect(defaultCfgAfterBob.rules.some((r) => r.id === 'upr_shared_probe')).toBe(true);

    // GET /api/parser/logs minimizes payload_json unless include_payload=1
    const defaultLogsRes = await adminReq('/api/parser/logs?status=skipped&limit=5');
    expect(defaultLogsRes.status).toBe(200);
    const defaultLogs = ((await defaultLogsRes.json()) as { data: InboundEventRecord[] }).data;
    expect(defaultLogs.every((row) => row.payload_json === null)).toBe(true);
    const optInLogsRes = await adminReq('/api/parser/logs?status=skipped&limit=5&include_payload=1');
    const optInLogs = ((await optInLogsRes.json()) as { data: InboundEventRecord[] }).data;
    expect(optInLogs.some((row) => typeof row.payload_json === 'string' && row.payload_json.length > 0)).toBe(true);

    // Webhook secret redaction & cross-origin credential guard on PUT /api/webhooks/:id & MCP manage_webhook
    const whCreateRes = await adminReq('/api/webhooks', 'POST', {
      name: 'Audit Hook',
      url: 'https://shop.example/v1/hook',
      payload_format: 'sepay',
      auth_type: 'api_key',
      api_key: 'sp_live_audit_secret_777',
    });
    expect(whCreateRes.status).toBe(201);
    const whCreated = ((await whCreateRes.json()) as { data: { id: number; api_key: string | null } }).data;
    expect(whCreated.api_key).toContain('••••');
    expect(whCreated.api_key).not.toContain('sp_live_audit_secret_777');

    const whListJson = (await (await adminReq('/api/webhooks')).json()) as {
      data: Array<{ id: number; api_key: string | null }>;
    };
    const listedHook = whListJson.data.find((w) => w.id === whCreated.id);
    expect(listedHook?.api_key).toContain('••••');

    const crossOriginPut = await adminReq(`/api/webhooks/${whCreated.id}`, 'PUT', {
      url: 'https://attacker.example/steal',
      api_key: listedHook?.api_key,
    });
    expect(crossOriginPut.status).toBe(400);

    const sameOriginPut = await adminReq(`/api/webhooks/${whCreated.id}`, 'PUT', {
      url: 'https://shop.example/v2/hook',
    });
    expect(sameOriginPut.status).toBe(200);
  });

  it('ACB preset matches both with-dot and no-dot notifications after date and balance', () => {
    const acbPreset = UNIVERSAL_PARSER_PRESETS.find((p) => p.bank_code === 'ACB')!;
    const acbRule = sanitizeUniversalParserRuleInput(acbPreset, null, 'owner_acb').rule!;
    const cfg: UniversalParserConfig = {
      ...DEFAULT_UNIVERSAL_PARSER_CONFIG,
      rules: [acbRule],
      builtin_fallback_enabled: false,
    };

    for (const payload of [
      'ACB: TK 26420041 ( VND ) + 360,000 luc 20:57 08/12/2026. So du 43,914,325. GD: GHI NO AUTO8B3A8C4886',
      'ACB: TK 26420041(VND) + 360,000 luc 20:57 08/12/2026. So du 43,914,325. GD: 160925989257 0377733251 AUTO8B3A8C4886 GD 6342BIDVELQ4BYZI 081226-20:57:27',
      'ACB: TK 26420041(VND) + 360,000 luc 20:57 08/12/2026 So du 43,914,325. GD: 160925989257 0377733251 AUTO8B3A8C4886 GD 6342BIDVELQ4BYZI 081226-20:57:27',
      'ACB: TK 26420041(VND) + 360,000 luc 20:57 08/12/2026 So du 43,914,325 GD: 160925989257 0377733251 AUTO8B3A8C4886 GD 6342BIDVELQ4BYZI 081226-20:57:27',
    ]) {
      const res = runUniversalParserEngine({
        payload,
        source: 'android_notification',
        ownerId: 'owner_acb',
        config: cfg,
        extractOrderFn: (t) => extractOrderId(t),
      });
      expect(res.matched).toBe(true);
      expect(res.normalized.amount).toBe(360000);
      expect(res.normalized.balance).toBe(43914325);
      expect(res.normalized.direction).toBe('IN');
      expect(res.normalized.account).toBe('26420041');
      expect(res.order_id).toBe('AUTO8B3A8C4886');
    }
  });

  it('preprocesses iPhone/iOS Shortcut notifications, strips bidi/zero-width artifacts, and preserves wildcard * rules', () => {
    const iosShortcutEnv = adaptInputSource({
      title: 'Iphone',
      message: 'TPBank\u200b: 10/12/26;14:00TK: xxxx4567890PS:\u202f+150.000VNDSD: 2.150.000VNDND: DH2026\u2066 thanh toan\u2069SO GD: 667ITC1260000099',
    });
    expect(iosShortcutEnv.source).toBe('ios_shortcut');
    expect(iosShortcutEnv.sender).not.toBe('Iphone');
    expect(iosShortcutEnv.subject).toBe('');
    expect(iosShortcutEnv.normalizedText).not.toMatch(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u202f]/);
    expect(iosShortcutEnv.normalizedText).toContain('+150.000VND');

    const wildcardRule = sanitizeUniversalParserRuleInput(
      {
        name: 'Wildcard Rule',
        mode: 'regex',
        regex_pattern: String.raw`PS:\s*(?<amount>[+-]?\s*[\d.,]+)\s*(?<currency>VND)`,
        sources: ['*'],
        priority: 300,
      },
      null,
      'owner_ios',
    ).rule!;
    expect(wildcardRule.sources).toEqual(['*']);

    const iosParsed = runUniversalParserEngine({
      payload: {
        title: 'Iphone',
        message: 'TPBank\u200b: PS:\u202f+150.000VND ND: DH2026',
      },
      ownerId: 'owner_ios',
      config: {
        ...DEFAULT_UNIVERSAL_PARSER_CONFIG,
        builtin_fallback_enabled: false,
        rules: [wildcardRule],
      },
    });
    expect(iosParsed.matched).toBe(true);
    expect(iosParsed.normalized.source).toBe('ios_shortcut');
    expect(iosParsed.normalized.amount).toBe(150000);
    expect(iosParsed.normalized.direction).toBe('IN');
  });

  it('runs 5-stage pipeline with Workers AI fallback, exposes prompts & raw output, generates regex rules, and deduplicates by reference_code across channels', async () => {
    const env: Env = {
      DB: createMemoryD1(),
      ADMIN_PASSWORD: 'test-admin-password-2026',
      SESSION_SECRET: 'test-session-secret-2026',
      INGEST_SECRET: 'pp_live_test_ingest_key',
      ALLOW_LOCAL_WEBHOOKS: 'false',
    };

    const aiMock = vi.fn().mockImplementation(async (_model: string, input: { messages?: Array<{ content?: string }> }) => {
      const userText = String(input?.messages?.[1]?.content || '');
      if (userText.includes('ShopPay')) {
        return {
          response: JSON.stringify({
            is_transaction: true,
            transaction_type: 'credit',
            amount: 185000,
            bank_code: 'OTHER',
            bank_name: 'ShopPay',
            account_number: null,
            order_id: 'DH8899',
            reference_code: 'SP2026121099',
            sender_name: 'LE THI B',
            description: 'Khach LE THI B thanh toan DH8899',
            reason: 'Vi dien tu nhan tien hoan thanh giao dich',
          }),
        };
      }
      if (userText.includes('Hoàn tiền lên đến')) {
        return {
          response: JSON.stringify({
            is_transaction: false,
            transaction_type: 'credit',
            amount: 0,
            bank_code: null,
            bank_name: null,
            account_number: null,
            order_id: null,
            reference_code: null,
            sender_name: null,
            description: null,
            reason: 'Thong bao quang cao khuyen mai mo the, khong phai bien dong so du',
          }),
        };
      }
      return {
        response: [
          '```json',
          JSON.stringify({
            rules: [
              {
                name: 'ShopPay iOS Push',
                mode: 'regex',
                regex_pattern: String.raw`ShopPay\s+v[uừ]a\s+c[oộ]ng\s+(?<amount>[\d.,]+)\s*[đd].*?(?<orderId>DH\d+).*?tham\s+chi[eế]u\s+(?<transactionId>[A-Z0-9]+)`,
                sources: ['ios_shortcut'],
                direction_mode: 'in',
                currency: 'VND',
                priority: 220,
                required_fields: ['amount'],
              },
            ],
          }),
          '```',
        ].join('\n'),
      };
    });
    env.AI = { run: aiMock } as unknown as Env['AI'];

    // 1. Workers AI Fallback rescues novel iPhone push notification through /api/ingest/universal
    const rescueRes = await worker.fetch(
      new Request('http://localhost/api/ingest/universal?source=iphone', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': 'pp_live_test_ingest_key',
        },
        body: JSON.stringify({
          title: 'Iphone',
          message: 'Thông báo từ iPhone\u200b: Ví ShopPay vừa cộng 185.000đ từ khách LE THI B cho đơn DH8899 (Mã tham chiếu SP2026121099)',
        }),
      }),
      env,
    );
    expect(rescueRes.status).toBe(200);
    const rescueJson = (await rescueRes.json()) as {
      status: string;
      transaction?: { amount: number; order_id: string | null; reference_code: string | null; source: string };
    };
    expect(rescueJson.status).toBe('processed');
    expect(rescueJson.transaction?.amount).toBe(185000);
    expect(rescueJson.transaction?.order_id).toBe('DH8899');
    expect(rescueJson.transaction?.reference_code).toBe('SP2026121099');
    expect(rescueJson.transaction?.source).toBe('ios_shortcut');

    // 2. Cross-channel deduplication by reference_code (different source: email vs ios_shortcut, same bank/amount/ref)
    const dupPreview = await evaluateNotificationPipeline({
      db: env.DB,
      env,
      payload: {
        message: 'Ví ShopPay vừa cộng 185.000đ cho đơn DH8899 (Mã tham chiếu SP2026121099)',
      },
      source: 'email',
      sender: 'ShopPay',
      aiMode: 'force',
    });
    expect(dupPreview.stages.workers_ai.invoked).toBe(true);
    expect(dupPreview.stages.workers_ai.used_ai).toBe(true);
    expect(dupPreview.stages.workers_ai.prompt.system).toContain('Vietnamese banking');
    expect(dupPreview.stages.workers_ai.prompt.user).toContain('ShopPay');
    expect(dupPreview.stages.workers_ai.raw_output).toContain('SP2026121099');
    expect(dupPreview.stages.validation_and_dedupe.duplicate_check.would_be_duplicate).toBe(true);
    expect(dupPreview.stages.validation_and_dedupe.duplicate_check.reason).toBe('reference_code');

    const crossChannelDup = await worker.fetch(
      new Request('http://localhost/api/ingest/universal?source=email', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': 'pp_live_test_ingest_key',
        },
        body: JSON.stringify({
          sender: 'ShopPay',
          message: 'Ví ShopPay vừa cộng 185.000đ cho đơn DH8899 (Mã tham chiếu SP2026121099)',
        }),
      }),
      env,
    );
    expect(crossChannelDup.status).toBe(200);
    expect(((await crossChannelDup.json()) as { status: string; duplicate: boolean }).status).toBe('duplicate');

    // 3. Workers AI rejects bank promo/ad message
    const adEval = await evaluateNotificationPipeline({
      db: env.DB,
      env,
      payload: 'Hoàn tiền lên đến 500.000đ/tháng khi mở thẻ Visa Debit và chi tiêu từ 2.000.000đ. Khám phá ngay!',
      source: 'ios_shortcut',
      sender: 'VPBank',
      aiMode: 'force',
    });
    expect(adEval.finalParsed.is_transaction).toBe(false);
    expect(adEval.stages.validation_and_dedupe.valid).toBe(false);

    // 4. generateRegexRuleWithWorkersAi builds prompt, calls Workers AI, validates ReDoS, and dry-runs
    const gen = await generateRegexRuleWithWorkersAi({
      ai: env.AI,
      settings: {
        ai_provider: 'workers_ai',
        ai_model: '@cf/meta/llama-3.1-8b-instruct-fp8',
        ai_custom_base_url: '',
        ai_custom_api_key: '',
        ai_custom_text_model: '',
        ai_custom_vision_model: '',
        ai_workers_fallback: true,
      } as never,
      sampleText: 'Ví ZaloPay vừa cộng 185.000đ cho đơn DH8899 tham chiếu ZP2026121099',
      source: 'ios_shortcut',
      sender: 'ZaloPay',
    });
    expect(gen.prompt_used).toContain('ReDoS');
    expect(gen.ok).toBe(true);
    expect(gen.rules).toHaveLength(1);
    expect(gen.rules[0].sources).toEqual(['ios_shortcut']);
  });

  it('exposes ai_status on GET /api/parser/config, runs 5-stage AI trace & prompts on POST /api/parser/test, and generates/saves rules via POST /api/parser/ai-generate', async () => {
    const env: Env = {
      DB: createMemoryD1(),
      ADMIN_PASSWORD: 'test-admin-password-2026',
      SESSION_SECRET: 'test-session-secret-2026',
      INGEST_SECRET: 'pp_live_test_ingest_key',
      ALLOW_LOCAL_WEBHOOKS: 'false',
    };

    const aiMock = vi.fn().mockImplementation(async (_model: string, input: { messages?: Array<{ content?: string }> }) => {
      const userText = String(input?.messages?.[1]?.content || '');
      if (userText.includes('Ràng buộc kỹ thuật BẮT BUỘC')) {
        return {
          response: [
            '```json',
            JSON.stringify({
              rules: [
                {
                  name: 'AI Generated iPhone MomoPay',
                  mode: 'regex',
                  regex_pattern: String.raw`MomoPay\s+nhan\s+(?<amount>[\d.,]+)\s*[đd].*?(?<orderId>DH\d+).*?Ma:\s*(?<transactionId>[A-Z0-9]+)`,
                  sources: ['ios_shortcut'],
                  direction_mode: 'in',
                  currency: 'VND',
                  priority: 260,
                },
              ],
            }),
            '```',
          ].join('\n'),
        };
      }
      return {
        response: JSON.stringify({
          is_transaction: true,
          transaction_type: 'credit',
          amount: 320000,
          bank_code: 'MOMO',
          bank_name: 'MoMo',
          account_number: null,
          order_id: 'DH320',
          reference_code: 'MM32099',
          sender_name: 'NGUYEN THI D',
          description: 'MomoPay nhan 320.000d don DH320 Ma: MM32099',
          reason: 'Nhan tien qua MomoPay hoan tat',
        }),
      };
    });
    env.AI = { run: aiMock } as unknown as Env['AI'];

    const loginRes = await worker.fetch(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
      }),
      env,
    );
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

    const adminPost = (path: string, body: unknown) =>
      worker.fetch(
        new Request(`http://localhost${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify(body),
        }),
        env,
      );

    // 1. GET /api/parser/config includes ai_status
    const cfgRes = await worker.fetch(
      new Request('http://localhost/api/parser/config', { headers: { Cookie: cookie } }),
      env,
    );
    expect(cfgRes.status).toBe(200);
    const cfgJson = (await cfgRes.json()) as {
      ai_status?: { ai_bound: boolean; ai_runtime_available: boolean; ai_fallback_enabled: boolean };
    };
    expect(cfgJson.ai_status?.ai_bound).toBe(true);
    expect(cfgJson.ai_status?.ai_runtime_available).toBe(true);

    // 2. POST /api/parser/test with ai_mode='force' runs Workers AI and returns 5-stage trace + prompts
    const testRes = await adminPost('/api/parser/test', {
      raw_message: 'MomoPay\u200b nhan 320.000d don DH320 Ma: MM32099',
      source: 'ios_shortcut',
      sender: 'MoMo',
      ai_mode: 'force',
      commit: false,
    });
    expect(testRes.status).toBe(200);
    const testJson = (await testRes.json()) as {
      data: {
        status: string;
        normalized?: { amount: number | null; transactionId: string | null; source: string };
        stages?: {
          preprocessing: { stripped_ios_noise: boolean; source: string };
          workers_ai: { invoked: boolean; used_ai: boolean; raw_output?: string; prompt: { system: string; user: string } };
          validation_and_dedupe: { valid: boolean; duplicate_check: { would_be_duplicate: boolean } };
        };
        ai_prompts?: { classifier_system: string; classifier_user: string; rule_generator: string };
      };
    };
    expect(testJson.data.status).toBe('dry_run');
    expect(testJson.data.normalized?.amount).toBe(320000);
    expect(testJson.data.normalized?.transactionId).toBe('MM32099');
    expect(testJson.data.stages?.preprocessing.source).toBe('ios_shortcut');
    expect(testJson.data.stages?.preprocessing.stripped_ios_noise).toBe(true);
    expect(testJson.data.stages?.workers_ai.invoked).toBe(true);
    expect(testJson.data.stages?.workers_ai.used_ai).toBe(true);
    expect(testJson.data.stages?.workers_ai.raw_output).toContain('MM32099');
    expect(testJson.data.ai_prompts?.classifier_system).toContain('Vietnamese banking');
    expect(testJson.data.ai_prompts?.rule_generator).toContain('ReDoS');

    // 3. POST /api/parser/ai-generate creates & saves rule cleanly
    const genRes = await adminPost('/api/parser/ai-generate', {
      sample_text: 'MomoPay nhan 320.000d don DH320 Ma: MM32099',
      source: 'ios_shortcut',
      sender: 'MoMo',
      save: true,
    });
    expect(genRes.status).toBe(200);
    const genJson = (await genRes.json()) as {
      data: {
        ok: boolean;
        saved: boolean;
        rules: Array<{ name: string }>;
        dry_run: { matched: boolean; normalized: { amount: number } } | null;
        prompt_used: string;
      };
    };
    expect(genJson.data.ok).toBe(true);
    expect(genJson.data.saved).toBe(true);
    expect(genJson.data.rules[0].name).toBe('AI Generated iPhone MomoPay');
    expect(genJson.data.dry_run?.matched).toBe(true);
    expect(genJson.data.dry_run?.normalized.amount).toBe(320000);
    expect(genJson.data.prompt_used).toContain('ReDoS');
  });

  it('hardens validateSafeRegex against polynomial ReDoS and isolates reference_code dedupe across different accounts (F-001, F-004)', async () => {
    // 1. F-001: Polynomial ReDoS via broad classes, wide ranges, and consecutive variable quantifiers must be rejected
    expect(validateSafeRegex('(?<amount>[\\s\\S]+[\\s\\S]+[\\s\\S]+[\\s\\S]+[\\s\\S]+\\d+)').safe).toBe(false);
    expect(validateSafeRegex('(?<amount>[^a]+[^a]+[^a]+[^a]+[^a]+\\d+)').safe).toBe(false);
    expect(validateSafeRegex('(?<amount>.{0,400}.{0,400}.{0,400}.{0,400}.{0,400}\\d+)').safe).toBe(false);
    expect(validateSafeRegex('(?<amount>\\w+\\w+\\w+\\d+)').safe).toBe(false);

    // Legitimate presets and compiled templates remain allowed
    for (const preset of UNIVERSAL_PARSER_PRESETS) {
      if (preset.mode === 'regex') {
        expect(validateSafeRegex(preset.regex_pattern).safe).toBe(true);
      } else if (preset.mode === 'template') {
        const compiled = compileTemplateToRegex(preset.template_pattern);
        expect(compiled.ok).toBe(true);
        expect(validateSafeRegex(compiled.pattern).safe).toBe(true);
      }
    }

    // 2. F-004: Same bank + amount + reference_code across two DISTINCT owned accounts must NOT false-collide
    const db = createMemoryD1();
    const env: Env = {
      DB: db,
      ADMIN_PASSWORD: 'audit-f004-password',
      SESSION_SECRET: 'audit-f004-session-secret',
      INGEST_SECRET: 'audit-f004-ingest-secret',
      APP_TITLE: 'Pay Personal Audit',
      ALLOW_LOCAL_WEBHOOKS: 'true',
    };

    const acc1Res = await ingestUniversalPayload({
      db,
      env,
      source: 'ios_shortcut',
      sender: 'TPBank',
      rawBody: 'TPBank TK 69238681111 +150.000VND So du 1.000.000VND Ma GD: FT998877 ND: DH101',
      payload: 'TPBank TK 69238681111 +150.000VND So du 1.000.000VND Ma GD: FT998877 ND: DH101',
    });
    expect(acc1Res.status).toBe('processed');

    const acc2Res = await ingestUniversalPayload({
      db,
      env,
      source: 'ios_shortcut',
      sender: 'TPBank',
      rawBody: 'TPBank TK 69238682222 +150.000VND So du 2.500.000VND Ma GD: FT998877 ND: DH102',
      payload: 'TPBank TK 69238682222 +150.000VND So du 2.500.000VND Ma GD: FT998877 ND: DH102',
    });
    expect(acc2Res.status).toBe('processed');
    expect(acc2Res.duplicate).toBe(false);

    // The masked account must resolve uniquely, never just by comparing two suffixes.
    await db.prepare(`INSERT INTO bank_accounts (bank_code, bank_bin, bank_name, account_number, account_holder)
      VALUES ('TPB', '970423', 'TPBank', '69238681111', 'DEMO')`).run();
    // Same account (masked tail *1111) across another channel MUST still deduplicate cleanly
    const sameAccCrossChannel = await ingestUniversalPayload({
      db,
      env,
      source: 'email',
      sender: 'TPBank',
      rawBody: 'TPBank TK ****1111 +150.000VND So du 1.000.000VND Ma GD: FT998877 ND: DH101',
      payload: 'TPBank TK ****1111 +150.000VND So du 1.000.000VND Ma GD: FT998877 ND: DH101',
    });
    expect(sameAccCrossChannel.status).toBe('duplicate');
    expect(sameAccCrossChannel.duplicate).toBe(true);
  });
});
