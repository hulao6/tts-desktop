/**
 * 多 Key 存储测试：双平台、多 Key CRUD、加密、切换、额度缓存、旧配置迁移
 * 运行：env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/multi-key-store-test.js
 */
const { app } = require('electron');
const path = require('path');
const fs = require('fs');

const { ConfigStore } = require('../src/config-store');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log('[PASS]', name); pass++; }
  else { console.log('[FAIL]', name, detail === undefined ? '' : detail); fail++; }
}

app.whenReady().then(() => {
  const testDir = path.join(app.getPath('temp'), 'fish-tts-multikey-' + Date.now());
  const store = new ConfigStore(testDir);

  // 1. 初始结构
  let cfg = store.getConfig();
  check('默认平台为 fish', cfg.platform === 'fish');
  check('默认两平台账户齐全', !!cfg.accounts.fish && !!cfg.accounts.elevenlabs);
  check('默认无 Key', cfg.accounts.fish.keys.length === 0);

  // 2. Fish 添加两个 Key
  let r = store.addKey({ platform: 'fish', alias: '主账号', key: 'fish_key_1' });
  check('Fish 添加 Key 成功', r.success === true);
  r = store.addKey({ platform: 'fish', alias: '备用', key: 'fish_key_2' });
  check('Fish 添加第二个 Key 成功', r.success === true);
  cfg = store.getConfig();
  check('Fish 有两个 Key', cfg.accounts.fish.keys.length === 2, cfg.accounts.fish.keys.length);
  check('第一个 Key 自动为当前', cfg.accounts.fish.activeKeyId === cfg.accounts.fish.keys[0].id);
  check('顶层 apiKey 镜像当前 Key', cfg.apiKey === 'fish_key_1', cfg.apiKey);

  // 3. ElevenLabs 添加一个 Key
  r = store.addKey({ platform: 'elevenlabs', alias: 'EL 主账号', key: 'xi_key_1' });
  check('ElevenLabs 添加 Key 成功', r.success === true);
  cfg = store.getConfig();
  check('ElevenLabs 有 1 个 Key', cfg.accounts.elevenlabs.keys.length === 1);
  check('平台间 Key 隔离', cfg.accounts.fish.keys.length === 2 && cfg.accounts.elevenlabs.keys.length === 1);

  // 4. 切换平台
  r = store.setPlatform('elevenlabs');
  check('切换平台成功', r.success === true);
  cfg = store.getConfig();
  check('当前平台为 elevenlabs', cfg.platform === 'elevenlabs');
  check('切换后顶层 apiKey 为 EL Key', cfg.apiKey === 'xi_key_1', cfg.apiKey);

  // 5. 切换当前 Key
  const secondFishId = cfg.accounts.fish.keys[1].id;
  r = store.setActiveKey({ platform: 'fish', id: secondFishId });
  check('切换当前 Key 成功', r.success === true);
  cfg = store.getConfig();
  check('Fish 当前 Key 已切换', cfg.accounts.fish.activeKeyId === secondFishId);
  store.setPlatform('fish');
  cfg = store.getConfig();
  check('切回 Fish 后 apiKey 为第二个', cfg.apiKey === 'fish_key_2', cfg.apiKey);

  // 6. 更新 Key（别名 / 启用）
  r = store.updateKey({ platform: 'fish', id: secondFishId, alias: '备用改名', enabled: false });
  check('更新 Key 成功', r.success === true);
  cfg = store.getConfig();
  const updated = cfg.accounts.fish.keys.find(k => k.id === secondFishId);
  check('别名已更新', updated.alias === '备用改名');
  check('启用状态已更新', updated.enabled === false);
  check('停用后顶层 apiKey 回退到启用 Key', cfg.apiKey === 'fish_key_1', cfg.apiKey);

  // 7. 额度缓存
  r = store.setQuota('fish', { used: 100, limit: 1000, remaining: 900, unit: 'characters' });
  check('额度缓存成功', r.success === true);
  cfg = store.getConfig();
  check('额度已持久化', cfg.accounts.fish.quota && cfg.accounts.fish.quota.remaining === 900);

  // 8. 加密验证
  const configText = fs.readFileSync(path.join(testDir, 'config.json'), 'utf-8');
  check('config.json 不含明文 Key', !configText.includes('fish_key_1') && !configText.includes('xi_key_1'));
  check('keys.enc 存在', fs.existsSync(path.join(testDir, 'keys.enc')));

  // 9. 删除 Key
  r = store.removeKey({ platform: 'fish', id: secondFishId });
  check('删除 Key 成功', r.success === true);
  cfg = store.getConfig();
  check('删除后 Fish 只剩 1 个 Key', cfg.accounts.fish.keys.length === 1);

  // 10. 旧配置迁移
  const oldDir = path.join(app.getPath('temp'), 'fish-tts-oldcfg-' + Date.now());
  fs.mkdirSync(oldDir, { recursive: true });
  const oldStore = new ConfigStore(oldDir);
  oldStore.saveConfig({ apiKey: 'legacy_key', model: 's3-pro' });
  const migrated = new ConfigStore(oldDir);
  const mcfg = migrated.getConfig();
  check('旧配置迁移为 Fish Key', mcfg.accounts.fish.keys.length === 1 && mcfg.accounts.fish.keys[0].key === 'legacy_key', JSON.stringify(mcfg.accounts.fish.keys));
  check('迁移后 apiKey 可用', mcfg.apiKey === 'legacy_key', mcfg.apiKey);

  // 11. 空「默认 Key」占当前位时，添加新 Key 应自动生效
  const emptyDir = path.join(app.getPath('temp'), 'fish-tts-emptykey-' + Date.now());
  const emptyStore = new ConfigStore(emptyDir);
  const withEmpty = emptyStore.getConfig();
  withEmpty.accounts.fish.keys = [{ id: 'default', alias: '默认 Key', key: '', enabled: true }];
  withEmpty.accounts.fish.activeKeyId = 'default';
  delete withEmpty.apiKey;
  emptyStore.saveConfig(withEmpty);
  const addR = emptyStore.addKey({ platform: 'fish', alias: 'pc', key: 'pc_real_key' });
  const afterAdd = emptyStore.getConfig();
  check('空默认 Key 时添加新 Key 成功', addR.success === true);
  check('新 Key 自动设为当前', afterAdd.accounts.fish.activeKeyId !== 'default');
  check('顶层 apiKey 指向新 Key', afterAdd.apiKey === 'pc_real_key', afterAdd.apiKey);

  fs.rmSync(testDir, { recursive: true, force: true });
  fs.rmSync(oldDir, { recursive: true, force: true });
  fs.rmSync(emptyDir, { recursive: true, force: true });

  console.log('\n[MULTI-KEY STORE] 通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  app.exit(fail === 0 ? 0 : 1);
}).catch(err => {
  console.error('[MULTI-KEY STORE FAIL]', err);
  app.exit(1);
});
