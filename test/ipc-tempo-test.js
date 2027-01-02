/**
 * IPC 全链路语速测试（Electron）
 * 覆盖：Fish 免费档不发 prosody.speed 且落盘音频本地变速；付费档保持服务端变速；
 *      服务端拒绝 prosody.speed 时本地兜底；ElevenLabs v4 本地变速、Multilingual v2 服务端变速
 * 运行：env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/ipc-tempo-test.js
 */
const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('[PASS]', name); }
  else { failed++; console.log('[FAIL]', name, detail === undefined ? '' : JSON.stringify(detail)); }
}

function makeMp3(seconds) {
  const code = fs.readFileSync(require.resolve('lamejs/lame.all.js'), 'utf8');
  const ctx = { console, Math, Uint8Array, Int16Array, Float32Array, ArrayBuffer };
  vm.createContext(ctx); vm.runInContext(code, ctx);
  const sr = 44100, n = sr * seconds;
  const enc = new ctx.lamejs.Mp3Encoder(1, sr, 128);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) pcm[i] = Math.round(16000 * Math.sin(2 * Math.PI * 440 * i / sr));
  const chunks = [];
  for (let i = 0; i < n; i += 1152) {
    const c = enc.encodeBuffer(pcm.subarray(i, i + 1152));
    if (c.length) chunks.push(Buffer.from(c));
  }
  const tail = enc.flush();
  if (tail.length) chunks.push(Buffer.from(tail));
  return Buffer.concat(chunks);
}

function mp3Duration(buf) {
  const br = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
  const sr = [44100, 48000, 32000, 0];
  let i = 0, frames = 0, hz = 44100;
  while (i < buf.length - 4) {
    if (buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0) {
      const ver = (buf[i + 1] >> 3) & 3, layer = (buf[i + 1] >> 1) & 3;
      const bi = (buf[i + 2] >> 4) & 0xf, si = (buf[i + 2] >> 2) & 3, pad = (buf[i + 2] >> 1) & 1;
      if (ver === 3 && layer === 1 && bi > 0 && bi < 15 && si < 3) {
        const len = Math.floor(144 * br[bi] * 1000 / sr[si]) + pad;
        if (len > 0) { hz = sr[si]; frames++; i += len; continue; }
      }
    }
    i++;
  }
  return frames * 1152 / hz;
}

app.whenReady().then(async () => {
  const tmpDir = path.join(app.getPath('temp'), 'ipc-tempo-' + Date.now());
  fs.mkdirSync(tmpDir, { recursive: true });
  const baseMp3 = makeMp3(2);
  const baseDur = mp3Duration(baseMp3);

  let lastParams = null;
  let fallbackMode = false;
  const svc = {
    synthesize: async (params) => {
      lastParams = params;
      const buf = Buffer.from(baseMp3);
      if (fallbackMode) buf._prosodyFallback = true;
      return buf;
    }
  };
  let platform = 'fish';
  const store = {
    getConfig: () => ({ platform, model: 's3-pro-free', saveDir: tmpDir, apiKey: 'k' }),
    ensureSaveDir: () => tmpDir,
    addHistory: () => {}
  };
  let synthesizeHandler = null;
  const origHandle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => {
    if (channel === 'synthesize') synthesizeHandler = fn;
    return origHandle(channel, fn);
  };
  require('../src/ipc-handlers').registerIpcHandlers({ store, platformService: svc, getWindow: () => null });
  ipcMain.handle = origHandle;
  const call = (p) => synthesizeHandler({}, p);

  // 1. 免费模型 + 1.4×
  let res = await call({ text: '测试', model: 's3-pro-free', speed: 1.4, format: 'mp3' });
  check('免费档合成成功', res && res.success === true, res);
  check('免费档不向服务层传 speed（不发 prosody.speed）', lastParams.speed === 1.0, lastParams);
  let outDur = mp3Duration(fs.readFileSync(res.filePath));
  check('免费档落盘音频时长 ≈ 原时长 / 1.4', Math.abs(outDur - baseDur / 1.4) < 0.12, [outDur, baseDur / 1.4]);

  // 2. 付费模型 + 1.4×：服务端原生变速，不做二次变速
  res = await call({ text: '测试', model: 's3-pro', speed: 1.4, format: 'mp3' });
  check('付费档向服务层透传 speed=1.4', lastParams.speed === 1.4, lastParams);
  outDur = mp3Duration(fs.readFileSync(res.filePath));
  check('付费档不做二次变速', Math.abs(outDur - baseDur) < 0.1, [outDur, baseDur]);

  // 3. 付费档但服务端拒绝 prosody.speed：本地兜底变速
  fallbackMode = true;
  res = await call({ text: '测试', model: 's3-pro', speed: 1.4, format: 'mp3' });
  outDur = mp3Duration(fs.readFileSync(res.filePath));
  check('服务端拒绝 prosody.speed 时本地兜底变速', Math.abs(outDur - baseDur / 1.4) < 0.12, [outDur, baseDur / 1.4]);
  fallbackMode = false;

  // 4. ElevenLabs v4 + 1.4×：官方不支持服务端语速，本地保音调变速
  platform = 'elevenlabs';
  res = await call({ text: '测试', model: 'eleven_v4', speed: 1.4, format: 'mp3' });
  check('ElevenLabs v4 不向服务层传 speed', lastParams.speed === 1.0, lastParams);
  outDur = mp3Duration(fs.readFileSync(res.filePath));
  check('ElevenLabs v4 落盘音频本地变速 ≈ 原时长 / 1.4', Math.abs(outDur - baseDur / 1.4) < 0.12, [outDur, baseDur / 1.4]);

  // 5. ElevenLabs Multilingual v2 + 1.2×：服务端原生变速，不做二次变速
  res = await call({ text: '测试', model: 'eleven_multilingual_v2', speed: 1.2, format: 'mp3' });
  check('ElevenLabs Multilingual v2 透传 speed=1.2', lastParams.speed === 1.2, lastParams);
  outDur = mp3Duration(fs.readFileSync(res.filePath));
  check('ElevenLabs Multilingual v2 不做二次变速', Math.abs(outDur - baseDur) < 0.1, [outDur, baseDur]);

  // 6. MOSS 全系列不支持服务端语速：本地保音调变速
  platform = 'moss';
  res = await call({ text: '测试', model: 'moss-tts-2.0-flash-preview', speed: 1.4, format: 'mp3' });
  check('MOSS 不向服务层传 speed', lastParams.speed === 1.0, lastParams);
  outDur = mp3Duration(fs.readFileSync(res.filePath));
  check('MOSS 落盘音频本地变速 ≈ 原时长 / 1.4', Math.abs(outDur - baseDur / 1.4) < 0.12, [outDur, baseDur / 1.4]);

  console.log(`[IPC TEMPO TEST] ${passed} passed, ${failed} failed`);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  app.exit(failed === 0 ? 0 : 1);
}).catch(e => { console.error('[IPC TEMPO TEST ERROR]', e); app.exit(1); });
