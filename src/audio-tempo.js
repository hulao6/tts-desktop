/**
 * 本地保音调变速（WSOLA：Waveform Similarity Overlap-Add）
 * 用于服务端不接受 prosody.speed 的场景（如 Fish s3-pro-free），
 * 在合成后对 MP3 音频做时间伸缩：改变语速但保持音高不变。
 * 依赖：mpg123-decoder（MP3 解码）、lamejs（MP3 编码），均为纯 JS/WASM。
 */

const fs = require('fs');
const vm = require('vm');

let _lamejs = null;
function getLame() {
  if (_lamejs) return _lamejs;
  // lamejs 的入口文件依赖跨模块全局变量，在 Node 下会报 MPEGMode is not defined；
  // lame.all.js 是自包含的单文件构建，在独立 VM 上下文中加载即可正常使用。
  // 将内置质量档 3 调到 5（lamejs 支持的最快档），长音频本地变速耗时可降约 15%。
  const code = fs.readFileSync(require.resolve('lamejs/lame.all.js'), 'utf8')
    .replace('gfp.quality = 3;', 'gfp.quality = 5;');
  const ctx = { console, Math, Uint8Array, Int16Array, Float32Array, ArrayBuffer };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  _lamejs = ctx.lamejs;
  return _lamejs;
}

/**
 * 对单声道/多声道 Float32 PCM 执行 WSOLA 变速
 * @param {Float32Array[]} channels
 * @param {number} speed 语速倍率，0.5~2.0
 * @returns {Float32Array[]}
 */
function wsolaStretch(channels, speed) {
  const frame = 1024;             // ~23ms @44.1kHz
  const hopIn = frame / 2;        // 分析步长
  const hopOut = Math.max(1, Math.round(hopIn / speed));
  const delta = 256;              // 波形相似度搜索范围 ±5.8ms
  const n = channels[0].length;
  const win = new Float32Array(frame);
  for (let i = 0; i < frame; i++) {
    win[i] = Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * i / (frame - 1)));
  }

  const outLen = Math.ceil(n / speed) + frame;
  const out = channels.map(() => new Float32Array(outLen));
  const norm = new Float32Array(outLen);
  const overlap = Math.max(1, frame - hopOut);
  const mono = channels[0];
  let prevPos = 0;

  for (let k = 0, pos = 0; pos + frame <= n; k++, pos += hopOut) {
    const expected = Math.round(k * hopIn);
    let bestPos = expected;
    if (k > 0) {
      // 用上一帧中「与当前帧重叠区段」作为模板，在期望位置附近找波形最连续的拼接点
      const tplStart = Math.min(n - overlap, prevPos + hopOut);
      const tplLen = Math.min(overlap, 256);
      const lo = Math.max(0, expected - delta);
      const hi = Math.min(n - frame, expected + delta);
      let bestErr = Infinity;
      for (let cand = lo; cand <= hi; cand += 4) {
        let err = 0;
        for (let j = 0; j < tplLen; j += 2) {
          const d = mono[tplStart + j] - mono[cand + j];
          err += d * d;
        }
        if (err < bestErr) { bestErr = err; bestPos = cand; }
      }
    }
    prevPos = bestPos;
    for (let c = 0; c < channels.length; c++) {
      const src = channels[c];
      const dst = out[c];
      for (let i = 0; i < frame; i++) {
        const w = win[i];
        dst[pos + i] += src[bestPos + i] * w;
        if (c === 0) norm[pos + i] += w;
      }
    }
  }

  // 归一化重叠相加的窗权重，避免能量随变速倍率波动
  for (let c = 0; c < out.length; c++) {
    const arr = out[c];
    for (let i = 0; i < arr.length; i++) {
      arr[i] = norm[i] > 1e-6 ? arr[i] / norm[i] : 0;
    }
  }
  const finalLen = Math.max(1, Math.min(outLen, Math.ceil(n / speed)));
  return out.map((a) => a.subarray(0, finalLen));
}

function floatToInt16(f) {
  // lamejs 的 encodeBuffer 按「元素个数」计采样数，必须传 Int16Array 而非字节 Buffer
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i]));
    out[i] = Math.round(s * 32767);
  }
  return out;
}

function decodeWav(buf) {
  let pos = 12, fmt = null, data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14)
      };
    } else if (id === 'data') {
      data = buf.subarray(body, Math.min(buf.length, body + size));
      break;
    }
    pos = body + size + (size % 2);
  }
  if (!fmt || !data || fmt.audioFormat !== 1 || fmt.bitsPerSample !== 16 || !fmt.channels) return null;
  const frames = Math.floor(data.length / (fmt.channels * 2));
  if (frames < 1024) return null;
  const channelData = Array.from({ length: fmt.channels }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < fmt.channels; c++) {
      channelData[c][i] = data.readInt16LE((i * fmt.channels + c) * 2) / 32768;
    }
  }
  return { channelData, sampleRate: fmt.sampleRate };
}

function encodeWav(channels, sampleRate) {
  const count = channels.length;
  const frames = channels[0].length;
  const dataSize = frames * count * 2;
  const out = Buffer.alloc(44 + dataSize);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + dataSize, 4);
  out.write('WAVE', 8);
  out.write('fmt ', 12);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(count, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * count * 2, 28);
  out.writeUInt16LE(count * 2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      out.writeInt16LE(Math.round(s * 32767), 44 + (i * count + c) * 2);
    }
  }
  return out;
}

/**
 * 对 MP3 / WAV 音频做保音调变速
 * @param {Buffer} audioBuffer 原始音频
 * @param {number} speed 目标语速（0.5~2.0；接近 1.0 时原样返回）
 * @returns {Promise<Buffer>} 变速后的音频（保持原格式）
 */
async function applyTempo(audioBuffer, speed) {
  const rate = Number(speed);
  if (!isFinite(rate) || rate <= 0 || Math.abs(rate - 1) < 0.01) {
    return audioBuffer;
  }
  const clamped = Math.min(2.0, Math.max(0.5, rate));
  const isWav = audioBuffer.length > 44 && audioBuffer.toString('ascii', 0, 4) === 'RIFF'
    && audioBuffer.toString('ascii', 8, 12) === 'WAVE';

  let decoded;
  if (isWav) {
    decoded = decodeWav(audioBuffer);
  } else {
    // mpg123-decoder 是 ESM 包，Electron 30（Node 20）不支持 require(ESM)，必须动态 import
    const { MPEGDecoder } = await import('mpg123-decoder');
    const decoder = new MPEGDecoder();
    await decoder.ready;
    decoded = decoder.decode(audioBuffer);
  }
  if (!decoded || !decoded.channelData || decoded.channelData[0].length < 1024) {
    return audioBuffer;
  }

  const stretched = wsolaStretch(decoded.channelData, clamped);
  if (isWav) {
    return encodeWav(stretched, decoded.sampleRate);
  }

  // Fish 等 TTS 返回的立体声常为左右完全相同的双声道，去重为单声道编码可让耗时减半
  let count = stretched.length;
  let channels = stretched;
  if (count === 2) {
    let identical = true;
    const L = stretched[0], R = stretched[1];
    for (let i = 0; i < L.length; i += 8) {
      if (L[i] !== R[i]) { identical = false; break; }
    }
    if (identical) { count = 1; channels = [L]; }
  }
  const sampleRate = decoded.sampleRate;
  const encoder = new (getLame().Mp3Encoder)(count, sampleRate, 128);
  const chunks = [];
  const block = 1152;
  const pcm = channels.map(floatToInt16);
  const total = pcm[0].length;
  for (let i = 0; i < total; i += block) {
    const l = pcm[0].subarray(i, Math.min(total, i + block));
    const r = count > 1 ? pcm[1].subarray(i, Math.min(total, i + block)) : null;
    const out = r ? encoder.encodeBuffer(l, r) : encoder.encodeBuffer(l);
    if (out.length) chunks.push(Buffer.from(out));
  }
  const tail = encoder.flush();
  if (tail.length) chunks.push(Buffer.from(tail));
  return Buffer.concat(chunks);
}

module.exports = { applyTempo, wsolaStretch };
