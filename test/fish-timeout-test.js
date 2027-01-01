/**
 * Fish 自适应超时测试（Node，使用 mock fetch 加速触发 abort）
 * 覆盖：免费档/付费档超时基线、按文本字节数增长、5 分钟上限、超时提示文案
 * 运行：node test/fish-timeout-test.js
 */
const { FishService } = require('../src/fish-service');

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('[PASS]', name); }
  else { failed++; console.log('[FAIL]', name, detail === undefined ? '' : JSON.stringify(detail)); }
}

async function main() {
  const origFetch = global.fetch;
  const origSetTimeout = global.setTimeout;
  const delays = [];
  global.setTimeout = (fn, ms, ...args) => {
    if (ms >= 100000) {
      delays.push(ms);
      return origSetTimeout(fn, 1, ...args); // 加速触发，真实值已记录
    }
    return origSetTimeout(fn, ms, ...args);
  };
  global.fetch = async (_url, opt) => new Promise((_resolve, reject) => {
    opt.signal.addEventListener('abort', () => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      reject(e);
    });
  });

  const svc = new FishService('sk-fish-test');
  const cases = [
    ['免费档短文本', 's3-pro-free', '你好', 180000 + 6 * 80, 'Fish 免费档当前排队较慢'],
    ['付费档短文本', 's3-pro', '你好', 120000 + 6 * 80, 's3-pro 付费模型'],
    ['免费档长文本', 's3-pro-free', '你'.repeat(100), 180000 + 300 * 80, 'Fish 免费档当前排队较慢'],
    ['免费档超长文本封顶', 's3-pro-free', '你'.repeat(1000), 300000, 'Fish 免费档当前排队较慢']
  ];

  for (const [name, model, text, expectedDelay, hint] of cases) {
    let msg = '';
    try {
      await svc.synthesize({ text, model, speed: 1, format: 'mp3' });
    } catch (err) {
      msg = err.message;
    }
    const delay = delays.shift();
    check(name + ' 超时阈值', delay === expectedDelay, { delay, expectedDelay });
    check(name + ' 提示含等待秒数与建议', msg.includes(`已等待 ${Math.round(expectedDelay / 1000)} 秒`) && msg.includes(hint), msg);
  }

  global.fetch = origFetch;
  global.setTimeout = origSetTimeout;
  console.log(`[FISH TIMEOUT TEST] ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(e => { console.error('[FISH TIMEOUT TEST ERROR]', e); process.exit(1); });
