/** Reads a browser File/Blob as a base64 payload string (without data-URI prefix). */
export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

export interface CompressedImageResult {
  dataBase64: string;
  mimeType: string;
  filename: string;
  file: File;
}

function replaceExtension(filename: string, ext: string): string {
  const cleaned = filename.trim() || `image.${ext}`;
  const dot = cleaned.lastIndexOf('.');
  return dot > 0 ? `${cleaned.slice(0, dot)}.${ext}` : `${cleaned}.${ext}`;
}

function loadHtmlImage(file: File): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; cleanup: () => void }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        cleanup: () => URL.revokeObjectURL(url),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to decode image.'));
    };
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

/**
 * Resizes and compresses a static raster image (PNG/JPEG/WebP) client-side to WebP
 * using an HTML5 Canvas before upload. Animated GIFs are passed through untouched.
 */
export async function compressImageForUpload(
  file: File,
  opts: { maxWidth: number; maxHeight: number; quality?: number },
): Promise<CompressedImageResult> {
  const fallback = async (): Promise<CompressedImageResult> => ({
    dataBase64: await fileToBase64(file),
    mimeType: file.type || 'image/png',
    filename: file.name || `image-${Date.now()}.png`,
    file,
  });

  if (
    typeof document === 'undefined' ||
    file.type === 'image/gif' ||
    !file.type.startsWith('image/')
  ) {
    return fallback();
  }

  try {
    let width = 0;
    let height = 0;
    let draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
    let cleanup = () => {};

    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(file);
      width = bitmap.width;
      height = bitmap.height;
      draw = (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h);
      cleanup = () => bitmap.close();
    } else {
      const loaded = await loadHtmlImage(file);
      width = loaded.width;
      height = loaded.height;
      draw = loaded.draw;
      cleanup = loaded.cleanup;
    }

    try {
      if (width <= 0 || height <= 0) return fallback();

      const scale = Math.min(1, opts.maxWidth / width, opts.maxHeight / height);
      const targetW = Math.max(1, Math.round(width * scale));
      const targetH = Math.max(1, Math.round(height * scale));
      const wasResized = scale < 1;

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return fallback();

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      draw(ctx, targetW, targetH);

      const quality = opts.quality ?? 0.85;
      let blob = await canvasToBlob(canvas, 'image/webp', quality);
      let outMime = 'image/webp';
      let outExt = 'webp';

      if (!blob || blob.type !== 'image/webp') {
        blob = await canvasToBlob(canvas, 'image/jpeg', quality);
        outMime = 'image/jpeg';
        outExt = 'jpg';
      }

      if (!blob || (!wasResized && blob.size >= file.size)) {
        return fallback();
      }

      const outFilename = replaceExtension(file.name || `image-${Date.now()}`, outExt);
      const outFile = new File([blob], outFilename, { type: outMime, lastModified: Date.now() });
      const dataBase64 = await fileToBase64(blob);
      return { dataBase64, mimeType: outMime, filename: outFilename, file: outFile };
    } finally {
      cleanup();
    }
  } catch {
    return fallback();
  }
}

/**
 * Inspects a WebP file header to detect whether it contains animation frames.
 */
async function isAnimatedWebp(file: File): Promise<boolean> {
  if (file.type !== 'image/webp') return false;
  try {
    const headerBuf = await file.slice(0, 64).arrayBuffer();
    const bytes = new Uint8Array(headerBuf);
    if (bytes.length < 21) return false;
    const riff = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!);
    const webp = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!);
    if (riff !== 'RIFF' || webp !== 'WEBP') return false;
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    if (chunk === 'VP8X') {
      return (bytes[20]! & 0x02) !== 0;
    }
    const text = new TextDecoder('ascii').decode(bytes);
    return text.includes('ANIM');
  } catch {
    return false;
  }
}

/**
 * Prepares a custom emoji image for upload:
 * - Animated GIFs and animated WebPs are passed through untouched to preserve animation.
 * - Static PNG/WebP/JPEG images are resized client-side to fit within maxDimension x maxDimension
 *   (default 128x128) while preserving aspect ratio and alpha transparency.
 */
export async function prepareEmojiImageForUpload(
  file: File,
  maxDimension = 128,
): Promise<{ dataBase64: string; mimeType: string; sizeBytes: number; isAnimated: boolean }> {
  const isGif = file.type === 'image/gif';
  const isAnimWebp = await isAnimatedWebp(file);
  if (isGif || isAnimWebp || typeof document === 'undefined' || !file.type.startsWith('image/')) {
    const dataBase64 = await fileToBase64(file);
    return {
      dataBase64,
      mimeType: file.type || 'image/png',
      sizeBytes: file.size,
      isAnimated: isGif || isAnimWebp,
    };
  }

  try {
    let width = 0;
    let height = 0;
    let draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
    let cleanup = () => {};

    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(file);
      width = bitmap.width;
      height = bitmap.height;
      draw = (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h);
      cleanup = () => bitmap.close();
    } else {
      const loaded = await loadHtmlImage(file);
      width = loaded.width;
      height = loaded.height;
      draw = loaded.draw;
      cleanup = loaded.cleanup;
    }

    try {
      if (width <= 0 || height <= 0) {
        return {
          dataBase64: await fileToBase64(file),
          mimeType: file.type || 'image/png',
          sizeBytes: file.size,
          isAnimated: false,
        };
      }

      const scale = Math.min(1, maxDimension / width, maxDimension / height);
      const targetW = Math.max(1, Math.round(width * scale));
      const targetH = Math.max(1, Math.round(height * scale));
      const wasResized = scale < 1;

      if (!wasResized && file.size <= 128 * 1024 && (file.type === 'image/png' || file.type === 'image/webp')) {
        return {
          dataBase64: await fileToBase64(file),
          mimeType: file.type,
          sizeBytes: file.size,
          isAnimated: false,
        };
      }

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return {
          dataBase64: await fileToBase64(file),
          mimeType: file.type || 'image/png',
          sizeBytes: file.size,
          isAnimated: false,
        };
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      draw(ctx, targetW, targetH);

      let blob = await canvasToBlob(canvas, 'image/webp', 0.9);
      let outMime = 'image/webp';
      if (!blob || blob.type !== 'image/webp') {
        blob = await canvasToBlob(canvas, 'image/png', 1);
        outMime = 'image/png';
      }

      if (!blob || (!wasResized && blob.size >= file.size)) {
        return {
          dataBase64: await fileToBase64(file),
          mimeType: file.type || 'image/png',
          sizeBytes: file.size,
          isAnimated: false,
        };
      }

      return {
        dataBase64: await fileToBase64(blob),
        mimeType: outMime,
        sizeBytes: blob.size,
        isAnimated: false,
      };
    } finally {
      cleanup();
    }
  } catch {
    return {
      dataBase64: await fileToBase64(file),
      mimeType: file.type || 'image/png',
      sizeBytes: file.size,
      isAnimated: false,
    };
  }
}
