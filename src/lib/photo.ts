/**
 * 现场照片压缩统一工具（批13 收编四处散落 canvas 实现）：
 * 发单原图 / 大厅缩略图 / Live 通话帧 / 摄像头定格帧全部走同一缩放与 quality 口径入口，
 * 各调用点只传自己的 maxSide/quality 参数。位图 API 不可用时回落原图 dataURL。
 */

/** 把任意带宽高源（ImageBitmap/HTMLImageElement/HTMLVideoElement）等比缩放进新 canvas（不放大）。 */
export function drawScaledToCanvas(
  source: CanvasImageSource & { width: number; height: number },
  maxSide: number,
): HTMLCanvasElement | null {
  const w = Math.max(1, source.width);
  const h = Math.max(1, source.height);
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function canvasToJpegDataUrl(canvas: HTMLCanvasElement, quality = 0.8): string {
  return canvas.toDataURL("image/jpeg", quality);
}

export async function downscalePhotoToDataUrl(
  file: File,
  opts: { maxSide?: number; quality?: number } = {},
): Promise<string | null> {
  const maxSide = opts.maxSide ?? 1024;
  const quality = opts.quality ?? 0.8;
  try {
    const bitmap = await createImageBitmap(file);
    const canvas = drawScaledToCanvas(bitmap, maxSide);
    return canvas ? canvasToJpegDataUrl(canvas, quality) : null;
  } catch {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }
}

/** dataURL 二次缩放（如发单缩略图 480px）：加载失败回 null（调用方决定是否退化为原图）。 */
export async function downscaleImageDataUrl(
  dataUrl: string,
  opts: { maxSide?: number; quality?: number } = {},
): Promise<string | null> {
  const maxSide = opts.maxSide ?? 480;
  const quality = opts.quality ?? 0.72;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error("img load failed"));
      im.src = dataUrl;
    });
    const canvas = drawScaledToCanvas(img, maxSide);
    return canvas ? canvasToJpegDataUrl(canvas, quality) : null;
  } catch {
    return null;
  }
}
