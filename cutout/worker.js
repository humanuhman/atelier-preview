// Finds the garments in a photo, inside the browser: the photo never leaves the
// device. Started only when the first photo needs it, because the model and
// its runtime are about 20 MB. Everything is served from this folder.
//
// A photo of somebody wearing them needs a second, larger model (44 MB), also
// fetched only when first needed.
//
// In:  {id, type: 'warm'} or {id, type: 'segment', photo: ArrayBuffer, maxSide}
//      or {id, type: 'clothes', rgba: ArrayBuffer, width, height}
// Out: for 'clothes' {id, top, lower}: 0 to 255 for every pixel.
//      {id, ok: true} / {id, width, height, rgba, mask, size, peak} / {id, error}
//      mask is size x size values from 0 to 1, stretched over the whole photo.
'use strict';

const SIZE = 320;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];
const here = new URL('.', self.location.href).href;

const SUBJECT = 'u2netp.onnx';
// ?v=: the service worker keeps files with a version, so this comes once.
const CLOTHES = '../clothes/clothes.onnx?v=1';
const sessions = {};

function load(file) {
  const session = sessions[file] ??= (async () => {
    if (!self.ort) importScripts(here + 'ort.wasm.min.js');
    ort.env.wasm.wasmPaths = here;
    ort.env.wasm.numThreads = 1; // more would need cross-origin isolation
    return ort.InferenceSession.create(here + file, { executionProviders: ['wasm'], logSeverityLevel: 3 });
  })();
  // A failed download may work next time.
  session.catch(() => { delete sessions[file]; });
  return session;
}

// The model scores each pixel as nothing, top, lower or full-length piece.
async function clothes({ rgba, width, height }) {
  const model = await load(CLOTHES);
  const px = new Uint8Array(rgba), n = width * height;
  const input = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) input[c * n + i] = px[i * 4 + c] / 127.5 - 1;
  const output = (await model.run({ input: new ort.Tensor('float32', input, [1, 3, height, width]) })).output;
  const s = output.data, top = new Uint8Array(n), lower = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const none = Math.exp(s[i]), up = Math.exp(s[n + i]), low = Math.exp(s[2 * n + i]), full = Math.exp(s[3 * n + i]);
    const k = 255 / (none + up + low + full);
    top[i] = (up + full) * k;
    lower[i] = low * k;
  }
  output.dispose?.();
  return { top: top.buffer, lower: lower.buffer };
}

function pixels(bitmap, width, height) {
  const canvas = new OffscreenCanvas(width, height);
  const c = canvas.getContext('2d', { willReadFrequently: true });
  c.imageSmoothingQuality = 'high';
  // Photos with transparency (a saved cut-out) read best on a plain mid tone.
  c.fillStyle = '#d3cec4';
  c.fillRect(0, 0, width, height);
  c.drawImage(bitmap, 0, 0, width, height);
  return c.getImageData(0, 0, width, height).data;
}

function toTensor(rgba) {
  let max = 1;
  for (let i = 0; i < rgba.length; i += 4) max = Math.max(max, rgba[i], rgba[i + 1], rgba[i + 2]);
  const n = SIZE * SIZE;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) out[c * n + i] = (rgba[i * 4 + c] / max - MEAN[c]) / STD[c];
  }
  return new ort.Tensor('float32', out, [1, 3, SIZE, SIZE]);
}

async function segment({ photo, maxSide }) {
  const model = await load(SUBJECT);
  const bitmap = await createImageBitmap(new Blob([photo]), { imageOrientation: 'from-image' });
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const input = toTensor(pixels(bitmap, SIZE, SIZE));
    const output = (await model.run({ [model.inputNames[0]]: input }))[model.outputNames[0]];
    const mask = new Float32Array(output.data); // a copy: the original lives in the runtime
    output.dispose?.();
    let min = Infinity, peak = -Infinity;
    for (const v of mask) {
      if (v < min) min = v;
      if (v > peak) peak = v;
    }
    const range = peak - min || 1;
    for (let i = 0; i < mask.length; i++) mask[i] = (mask[i] - min) / range;
    const rgba = pixels(bitmap, width, height);
    return { width, height, rgba: rgba.buffer, mask: mask.buffer, size: SIZE, peak };
  } finally {
    bitmap.close();
  }
}

// One at a time: phones have little memory to spare.
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      if (data.type === 'warm') {
        await load(SUBJECT);
        self.postMessage({ id: data.id, ok: true });
      } else if (data.type === 'clothes') {
        const r = await clothes(data);
        self.postMessage({ id: data.id, ...r }, [r.top, r.lower]);
      } else {
        const r = await segment(data);
        self.postMessage({ id: data.id, ...r }, [r.rgba, r.mask]);
      }
    } catch (e) {
      self.postMessage({ id: data.id, error: String((e && e.message) || e) });
    }
  });
};
