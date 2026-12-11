/**
 * 现场照片压缩（7B）：浏览器端把照片压到安全体积再上传/送显，
 * 避免原图（数 MB）直塞请求与存证载荷。位图 API 不可用时回落原图 dataURL。
 */
export async function downscalePhotoToDataUrl(
  file: File,
  opts: { maxSide?: number; quality?: number } = {},
): Promise<string | null> {
  const maxSide = opts.maxSide ?? 1024;
  const quality = opts.quality ?? 0.8;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", quality);
  } catch {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }
}
