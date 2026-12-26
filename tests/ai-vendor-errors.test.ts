import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errors, explainAiError, type ErrorCode } from '../lib/ai-errors';
import type { Provider } from '../lib/ai-scenes';
import { HttpError } from '../lib/auth';
import { requestBody, prepareContext, responseText, type VendorBody } from '../services/ai/transport';

// Pure decoding of synthetic responses. No connection tests, provider keys or database calls.
const privateText = 'customer@example.test sk-private-fixture-only';
function rejected(status: number, body: VendorBody, code: ErrorCode, provider: Provider = 'openai') {
  assert.throws(() => responseText(provider, body, status), (error: unknown) => {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, code === 'RATE_LIMIT' ? 429 : 502);
    assert.deepEqual(error.details, { code });
    assert.equal(error.message, errors[code]);
    assert.ok(!JSON.stringify([error, error.message, error.stack]).includes(privateText));
    return true;
  });
}

test('模型服务将 JSON 输入约束、普通输入、参数和模型访问失败分开记录', () => {
  const message = "Response input messages must contain the word 'json' to use 'json_object'. " + privateText;
  rejected(400, { error: { type: 'invalid_request_error', param: 'input', message } }, 'JSON_INPUT');
  rejected(400, { error: { message } }, 'JSON_INPUT');
  rejected(400, { error: { param: 'input', message: 'Invalid JSON ' + privateText } }, 'INVALID_INPUT');
  rejected(400, { error: { code: 'unsupported_value', param: 'reasoning.effort' } }, 'INVALID_PARAMETER');
  rejected(422, { error: { code: 'unsupported_parameter' } }, 'INVALID_PARAMETER', 'deepseek');
  rejected(400, { error: { message: privateText } }, 'INVALID_REQUEST');
  rejected(404, { error: { code: 'model_not_found', message: privateText } }, 'MODEL_NOT_FOUND');
  rejected(404, { error: { param: 'model' } }, 'MODEL_NOT_FOUND');
  rejected(404, {}, 'PROVIDER');
});

test('供应商认证、权限、计费、限速及服务端异常使用白名单代码', () => {
  rejected(401, { error: { message: privateText } }, 'AUTH');
  rejected(403, { error: { message: privateText } }, 'PERMISSION');
  rejected(402, {}, 'BILLING', 'deepseek');
  rejected(429, { error: { code: 'credit_balance_exhausted' } }, 'BILLING');
  rejected(429, { error: { code: 'insufficient_quota', type: 'rate_limit_error' } }, 'BILLING');
  rejected(429, { error: { type: 'billing_hard_limit_reached' } }, 'BILLING');
  rejected(429, { error: { code: 'rate_limit_exceeded' } }, 'RATE_LIMIT');
  rejected(429, {}, 'RATE_LIMIT', 'deepseek');
  rejected(500, { error: { code: privateText } }, 'PROVIDER_SERVER');
  rejected(503, {}, 'PROVIDER_SERVER', 'deepseek');
});

test('HTTP 200 内部失败不读输出，未知或恶意错误不回显', () => {
  const output = [{ type: 'message', content: [{ type: 'output_text', text: '{"ok":true}' }] }];
  rejected(200, { status: 'failed', output }, 'PROVIDER_FAILED');
  rejected(200, { status: 'failed', error: { code: 'server_error' } }, 'PROVIDER_SERVER');
  rejected(200, { status: 'failed', error: { code: 'model_not_found' } }, 'MODEL_NOT_FOUND');
  rejected(200, { status: 'failed', error: { code: privateText, type: privateText, param: privateText, message: privateText } }, 'PROVIDER_FAILED');
  rejected(200, { status: 'completed', output, error: privateText }, 'PROVIDER_FAILED');
  rejected(200, { error: { code: 'invalid_api_key' } }, 'AUTH', 'deepseek');
  rejected(200, { output }, 'PROVIDER_RESPONSE');
  rejected(200, { status: 'incomplete', output }, 'TRUNCATED');
  assert.equal(responseText('openai', { status: 'completed', output, error: null }), '{"ok":true}');
  assert.equal(responseText('deepseek', { choices: [{ finish_reason: 'stop', message: { content: '{}' } }] }), '{}');
});

test('前端说明不读取原型、任意错误或原文，短码兼容现有日志和翻译缓存', () => {
  for (const code of Object.keys(errors)) {
    assert.match(code, /^[A-Z_]{1,48}$/);
    assert.equal(explainAiError(code), errors[code as ErrorCode]);
  }
  for (const raw of [null, undefined, ['AUTH'], { code: 'AUTH' }, '__proto__', 'toString', 'constructor', privateText]) {
    assert.equal(explainAiError(raw), undefined);
  }
});

test('OpenAI 连通性测试与入站翻译均把 JSON 要求送入开发者消息，业务原文不进入指令', () => {
  for (const effort of ['none', 'high'] as const) {
    const sample = effort === 'none';
    const scene = sample ? 'reply_draft' : 'translate_in';
    const context = sample ? { sample: '2+2=4' } : { message: 'Send the quote to buyer@example.test' };
    const { text, restore } = prepareContext(scene, context);
    const route = { provider:'openai', model:'gpt-6-luna', enabled:true, timeoutMs:20000, maxOutputTokens:sample ? 256 : 1800, scene, effort } as const;
    const body = requestBody(route, sample ? 'Return the check result' : 'Translate to simplified Chinese', text);
    assert.ok(body.input);
    assert.equal(body.text.format.type, 'json_object');
    assert.equal(body.reasoning.effort, effort);
    assert.equal(body.store, false);
    assert.deepEqual(body.input.map(m => m.role), ['developer','user']);
    assert.match(body.input[0].content, /Return only one JSON object/);
    assert.ok(!body.input[0].content.includes(text));
    assert.equal(body.input[1].content, text);
    assert.ok(!JSON.stringify(body).includes('buyer@example.test'));
    assert.deepEqual(JSON.parse(restore(body.input[1].content)), context);
  }
});
