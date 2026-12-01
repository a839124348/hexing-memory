/**
 * 上下文缓存体检单测
 * 跑法：node test/unit-context-report.js
 */
const assert = require('assert');
const { buildContextReport, cacheVerdict } = require('../src/context-report.js');

let pass = 0;
let fail = 0;
function ok(label, fn) {
  try { fn(); pass++; console.log('PASS ' + label); }
  catch (e) { fail++; console.log('FAIL ' + label + ' —— ' + e.message); }
}

const meter = {
  estimateMessage(msg) {
    const text = typeof msg.content === 'string'
      ? msg.content
      : (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    return Math.ceil(text.length / 4);
  },
};

const messages = [
  { role: 'system', content: [{ type: 'text', text: 'system prompt' }] },
  { role: 'user', content: [{ type: 'text', text: '看看这个文件' }] },
  { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'read' }] },
  { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'x'.repeat(400) }] },
  { role: 'tool', toolCallId: 'c2', content: [{ type: 'text', text: 'Omitted 100 bytes. Full formatted result stored at: spill://x' }] },
];

ok('缓存命中判断：hit / partial / miss / unknown', () => {
  assert.equal(cacheVerdict({ uncachedInputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 0 }).status, 'hit');
  assert.equal(cacheVerdict({ uncachedInputTokens: 500, cacheReadTokens: 500, cacheWriteTokens: 0 }).status, 'partial');
  assert.equal(cacheVerdict({ uncachedInputTokens: 900, cacheReadTokens: 100, cacheWriteTokens: 0 }).status, 'miss');
  assert.equal(cacheVerdict({ uncachedInputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 }).status, 'unknown');
  assert.equal(cacheVerdict(null).status, 'unknown');
});

ok('统计角色、最大消息和 spill 标记', () => {
  const r = buildContextReport({ messages, meter, top: 2, previewChars: 0 });
  assert.equal(r.messages.count, 5);
  assert.equal(r.messages.toolResults.count, 2);
  assert.equal(r.messages.toolResults.spilled, 1);
  assert.equal(r.messages.largest.length, 2);
  assert.equal(r.messages.roles.find((x) => x.role === 'tool').count, 2);
});

ok('默认不返回内容预览', () => {
  const r = buildContextReport({ messages, meter, top: 1 });
  assert.equal(r.messages.largest[0].preview, undefined);
});

ok('缓存 miss 时给候选原因', () => {
  const events = [
    { type: 'request/header', time: 1000, data: { reason: 'initial', header: { config: { provider: 'p', model: 'm1' }, tools: [] } } },
    { type: 'request/header', time: 2000, data: { reason: 'change', header: { config: { provider: 'p', model: 'm2' }, tools: [] } } },
    { type: 'developer/message', time: 2100, data: { message: { content: [{ type: 'tool-addition', toolName: 'memory_chain' }] } } },
    { type: 'compaction/prune', time: 2200, data: {} },
  ];
  const r = buildContextReport({
    messages,
    meter,
    usage: { last: { buckets: { uncachedInputTokens: 900, cacheReadTokens: 50, cacheWriteTokens: 0, outputTokens: 10 } } },
    events,
  });
  assert.equal(r.cache.status, 'miss');
  assert.ok(r.cache.candidates.some((x) => x.includes('reason=change')));
  assert.ok(r.cache.candidates.some((x) => x.includes('compaction')));
  assert.ok(r.cache.candidates.some((x) => x.includes('memory_chain')));
  assert.equal(r.recent.toolAdds[0], 'memory_chain');
  assert.equal(r.recent.idleMs, 1000);
});

ok('缓存断崖：单步下跌 50 个点', () => {
  const events = [];
  const hits = [0.9, 0.9, 0.9, 0.9, 0.1];
  hits.forEach((hit, i) => {
    const prompt = 1000;
    events.push({
      type: 'assistant/message',
      time: 1000 + i * 100,
      data: {
        turn: 1,
        step: i + 1,
        usage: {
          inputTokens: Math.round(prompt * (1 - hit)),
          cacheReadTokens: Math.round(prompt * hit),
          cacheWriteTokens: 0,
          outputTokens: 10,
        },
      },
    });
  });
  const r = buildContextReport({ messages, meter, events });
  assert.equal(r.cache.samples.length, 5);
  assert.equal(r.cache.health.status, 'cliff');
  assert.equal(r.cache.health.cliffCount, 1);
  assert.ok(r.cache.candidates.some((x) => x.includes('断崖')));
});

ok('上下文占用与 warning', () => {
  const r = buildContextReport({
    messages,
    meter,
    pressure: { contextWindow: 1000, projectedTokens: 850 },
  });
  assert.equal(r.context.occupancy, 0.85);
  assert.ok(r.warnings.some((x) => x.includes('80%')));
});

console.log('\n结果：' + pass + '/' + (pass + fail) + ' 通过');
process.exit(fail ? 1 : 0);