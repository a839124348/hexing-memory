/**
 * 缓存测试用的临时工具：返回一段很大的确定性文本。
 *
 * 不随插件加载，只在测试 profile 的 patch 里临时插入：
 *
 *   - insert:
 *       - id: jiandu-big-tool
 *         name: 'file:///绝对路径/test/fixtures/big-tool.js'
 */
export const inject = ['tools'];

export function apply(ctx) {
  ctx.tools.register({
    name: 'big_result',
    description: 'Return one large deterministic text block for cache and trimming tests.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute() {
      return 'BEGIN\n' + '简牍缓存测试X'.repeat(20000) + '\nEND';
    },
  });
}