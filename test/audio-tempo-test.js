/**
 * 本地保音调变速测试（纯 Node）
 * 覆盖：MP3/WAV 变速时长、音高保持、1.0 原样返回、非法输入兜底
 * 运行：node test/audio-tempo-test.js
 */
const fs = require('fs');
const vm = require('vm');
let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log('[PASS]', name); pass++; }
  else { console.log('[FAIL]', name, detail === undefined ? '' : detail); fail++; }
}

function loadLame() {
  const code = fs.readFileSync(require.resolve('lamejs/lame.all.js'), 'utf8');
  const ctx = { console, Math, Uint8Array, Int16Array, Float32Array, ArrayBuffer };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return ctx.lamejs;
}

function makeWav(samples, sampleRate) {
  const dataSize = samples.length * 2;
  const out = Buffer.alloc(44 + dataSize);
  out.write('RIFF', 0); out.writeUInt32LE(36 + dataSize, 4); out.write('WAVE', 8);
  out.write('fmt ', 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22); out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28); out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) {
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  }
  return out;
}

function makeMp3(samples, sampleRate) {
  const lame = loadLame();
  const enc = new lame.Mp3Encoder(1, sampleRate, 128);
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
  const chunks = [];
  for (let i = 0; i < pcm.length; i += 1152) {
    const c = enc.encodeBuffer(pcm.subarray(i, i + 1152));
    if (c.length) chunks.push(Buffer.from(c));
  }
  const tail = enc.flush();
  if (tail.length) chunks.push(Buffer.from(tail));
  return Buffer.concat(chunks);
}

function duration(buf) {
  if (buf.toString('ascii', 0, 4) === 'RIFF') {
    const size = buf.readUInt32LE(40);
    return size / (44100 * 2); // 单声道 16-bit 44100Hz
  }
  const br = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
  const sr = [44100, 48000, 32000, 0];
  let i = 0, frames = 0, hz = 44100;
  if (buf.toString('ascii', 0, 3) === 'ID3') {
    const sz = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    i = 10 + sz;
  }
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

/** 用自相关估计主频，验证变速不改变音高（比过零率更抗拼接瞬态） */
function estimateHz(buf) {
  return (async () => {
    const { MPEGDecoder } = await import('mpg123-decoder');
    let ch;
    if (buf.toString('ascii', 0, 4) === 'RIFF') {
      const n = Math.floor(buf.readUInt32LE(40) / 2);
      ch = new Float32Array(n);
      for (let i = 0; i < n; i++) ch[i] = buf.readInt16LE(44 + i * 2) / 32768;
    } else {
      const dec = new MPEGDecoder(); await dec.ready;
      const d = dec.decode(buf); ch = d.channelData[0];
    }
    const start = Math.floor(ch.length / 2 - 2000);
    const len = 4000;
    let bestLag = 0, best = -Infinity;
    for (let lag = 60; lag <= 160; lag++) {
      let sum = 0;
      for (let i = start; i < start + len; i++) sum += ch[i] * ch[i + lag];
      sum /= len;
      if (sum > best) { best = sum; bestLag = lag; }
    }
    return 44100 / bestLag;
  })();
}

async function main() {
  const { applyTempo } = require('../src/audio-tempo');
  const sr = 44100;
  const baseSec = 3;
  const n = sr * baseSec;
  const sine = new Float32Array(n);
  for (let i = 0; i < n; i++) sine[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr);
  const mp3 = makeMp3(sine, sr);
  const wav = makeWav(sine, sr);
  const mp3Dur = duration(mp3);
  const wavDur = duration(wav);
  check('构造的 MP3 / WAV 时长均约 3 秒', Math.abs(mp3Dur - 3) < 0.1 && Math.abs(wavDur - 3) < 0.01, [mp3Dur, wavDur]);

  const fast = await applyTempo(mp3, 1.4);
  const fastDur = duration(fast);
  check('MP3 1.4× 时长约为原时长 / 1.4', Math.abs(fastDur - mp3Dur / 1.4) < 0.15, [fastDur, mp3Dur / 1.4]);
  check('MP3 1.4× 输出仍是有效 MP3', fast.toString('ascii', 0, 3) !== 'ID3' && fast[0] === 0xff && (fast[1] & 0xe0) === 0xe0);
  const hzFast = await estimateHz(fast);
  check('MP3 1.4× 音高保持约 440Hz（不随语速升调）', Math.abs(hzFast - 440) < 40, hzFast);

  const slow = await applyTempo(mp3, 0.8);
  const slowDur = duration(slow);
  check('MP3 0.8× 时长约为原时长 / 0.8', Math.abs(slowDur - mp3Dur / 0.8) < 0.2, [slowDur, mp3Dur / 0.8]);
  const hzSlow = await estimateHz(slow);
  check('MP3 0.8× 音高保持约 440Hz', Math.abs(hzSlow - 440) < 40, hzSlow);

  const wavFast = await applyTempo(wav, 1.4);
  check('WAV 1.4× 仍为有效 WAV', wavFast.toString('ascii', 0, 4) === 'RIFF' && wavFast.toString('ascii', 8, 12) === 'WAVE');
  check('WAV 1.4× 时长约为原时长 / 1.4', Math.abs(duration(wavFast) - wavDur / 1.4) < 0.15, duration(wavFast));

  const same = await applyTempo(mp3, 1.0);
  check('语速 1.0 原样返回', same === mp3);
  const clamped = await applyTempo(mp3, 3.0);
  check('超出上限的语速被钳制到 2.0×', Math.abs(duration(clamped) - mp3Dur / 2.0) < 0.2, duration(clamped));
  const bad = await applyTempo(Buffer.from('not-audio'), 1.4);
  check('非法音频原样返回不抛错', bad.toString() === 'not-audio');

  console.log(`\n[AUDIO TEMPO TEST] 通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail === 0 ? 0 : 1);
}
main().catch(e => { console.error('[AUDIO TEMPO TEST FAIL]', e); process.exit(1); });
