import { QRCode, QRErrorCorrectLevel } from './vendor/qr-encoder.js';

export function renderQr(hostElement, text) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new TypeError('配对二维码需要完整的配对地址。');
  }

  // This encoder takes one byte per code unit. Encode UTF-8 before adding data.
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > 2331) {
    throw new RangeError('配对地址超过二维码容量。');
  }
  const qr = new QRCode(0, QRErrorCorrectLevel.M);
  qr.addData(String.fromCharCode(...bytes));
  qr.make();

  const modules = qr.getModuleCount();
  const border = 4;
  const scale = 8;
  const canvas = hostElement.ownerDocument.createElement('canvas');
  const size = (modules + 2 * border) * scale;
  canvas.width = canvas.height = size;
  canvas.style.display = 'block';
  canvas.style.width = 'min(100%, 15rem)';
  canvas.style.height = 'auto';
  canvas.style.imageRendering = 'pixelated';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '手机配对二维码');

  const paint = canvas.getContext('2d', { alpha: false });
  if (!paint) throw new Error('浏览器无法绘制配对二维码。');
  paint.fillStyle = '#ffffff';
  paint.fillRect(0, 0, size, size);
  paint.fillStyle = '#101b19';
  for (let row = 0; row < modules; row++) {
    for (let col = 0; col < modules; col++) {
      if (qr.isDark(row, col)) {
        paint.fillRect((col + border) * scale, (row + border) * scale, scale, scale);
      }
    }
  }

  hostElement.replaceChildren(canvas);
  return canvas;
}

