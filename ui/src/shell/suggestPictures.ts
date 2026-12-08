// Help > Suggest a feature: a picture the user chose is shrunk in the browser before it is shown and sent. The longest side is
// at most 1920 px; the result is a JPEG (quality about 0.85, lower only when the picture is still over 1 MB), or the PNG as it
// is when that is already under 1 MB. The output is always PNG or JPEG: the report Worker takes nothing else, and a D1 value
// holds at most 2 MB (base64 adds a third). The checks that need no canvas are in reportSend.ts.
import { SUGGEST_LIMITS, fitSize, jpegName, type Picture } from './reportSend';
import { trf } from '@/i18n/tr';

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function blobOf(c: HTMLCanvasElement, type: string, q: number): Promise<Blob | null> {
  return new Promise(res => c.toBlob(res, type, q));
}

/**
 * 在浏览器内读取并压缩用户选择的图片，生成可发送的 base64 图片。
 *
 * 背景：最长边先缩至 SUGGEST_LIMITS.pictureSide；已是小尺寸的 PNG 原样保留，否则尝试不同
 * JPEG 质量和尺寸，直到低于 Worker 单图上限。函数不发起网络请求，也不修改原 File。
 *
 * @param file 用户通过文件选择器添加的 PNG、JPEG 或 WebP 图片；调用前应先通过 checkPictureFile。
 * @returns 异步返回 Picture，包含 MIME 类型、base64 数据、像素宽高和可能改为 .jpg 的文件名。
 * @throws 无法解码图片时抛出含文件名的本地化 Error；多轮压缩仍过大、无法降到限制以下时也抛出 Error。
 * @example
 * const picture = await shrinkPicture(file); // { type: 'image/jpeg', data: '...', width: 1920, height: 1080, ... }
 */
export async function shrinkPicture(file: File): Promise<Picture> {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file); } catch { throw new Error(trf('{name} could not be read as a picture.', { name: file.name })); }
  try {
    const fits = Math.max(bmp.width, bmp.height) <= SUGGEST_LIMITS.pictureSide;
    if (file.type === 'image/png' && fits && file.size < SUGGEST_LIMITS.pictureShrunk) {
      return { type: 'image/png', data: toBase64(new Uint8Array(await file.arrayBuffer())), width: bmp.width, height: bmp.height, name: file.name };
    }
    let { width, height } = fitSize(bmp.width, bmp.height);
    for (let round = 0; round < 6; round++) {
      const c = document.createElement('canvas');
      c.width = width; c.height = height;
      const g = c.getContext('2d')!;
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, width, height); // JPEG has no transparency
      g.drawImage(bmp, 0, 0, width, height);
      for (const q of [0.85, 0.7, 0.55, 0.4]) {
        const b = await blobOf(c, 'image/jpeg', q);
        if (b && b.size < SUGGEST_LIMITS.pictureShrunk) {
          return { type: 'image/jpeg', data: toBase64(new Uint8Array(await b.arrayBuffer())), width, height, name: jpegName(file.name) };
        }
      }
      width = Math.max(1, Math.round(width * 0.75)); height = Math.max(1, Math.round(height * 0.75));
    }
    throw new Error(trf('{name} is too detailed to shrink below 1 MB. Choose a smaller picture.', { name: file.name }));
  } finally { bmp.close(); }
}
