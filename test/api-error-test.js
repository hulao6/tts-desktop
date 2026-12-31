/**
 * API 错误处理测试（使用无效 Key，验证错误分类是否正确，不消耗真实额度）
 * 运行：env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/api-error-test.js
 */
const { FishService } = require('../src/fish-service');

async function main() {
  console.log('[API TEST] 开始验证错误处理链路（使用无效 Key）');
  const service = new FishService('invalid-key-for-testing');

  // 1. 校验 Key：应返回 401 并给出友好提示
  try {
    await service.getAccount();
    console.log('[WARN] 无效 Key 竟然通过了校验？');
  } catch (err) {
    console.log('[OK] 无效 Key 校验失败，错误信息:', err.message);
    if (err.message.includes('401') || err.message.includes('API Key')) {
      console.log('[OK] 401 错误提示符合预期');
    } else {
      console.log('[WARN] 错误提示可能不够友好:', err.message);
    }
  }

  // 2. TTS 合成：应返回 401
  try {
    await service.synthesize({ text: '测试', model: 's3-pro-free' });
    console.log('[WARN] 无效 Key 竟然合成成功？');
  } catch (err) {
    console.log('[OK] 无效 Key 合成失败，错误信息:', err.message);
  }

  // 3. 空文本校验（本地校验，不应发出网络请求）
  const service2 = new FishService('some-key');
  try {
    await service2.synthesize({ text: '', model: 's3-pro-free' });
    console.log('[FAIL] 空文本未拦截');
  } catch (err) {
    console.log('[OK] 空文本本地拦截:', err.message);
  }

  // 4. 模型列表应在无有效 Key 时仍返回兜底列表
  const models = await service.getModels();
  console.log('[OK] 模型列表兜底返回', models.length, '个模型:', models.map(m => m.id).join(', '));

  console.log('[API TEST] 测试完成');
  process.exit(0);
}

main().catch(err => {
  console.error('[API TEST FAIL]', err);
  process.exit(1);
});
