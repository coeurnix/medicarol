// Photos are re-encoded in the browser before sending: downscaled to at most 1600 px and saved as JPEG.
// Re-encoding through a canvas drops EXIF metadata (GPS location, camera details).

const MAX_SIDE = 1600;

export async function preparePhoto(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('not an image');
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  for (const q of [0.85, 0.72, 0.6]) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (url.length < 2_000_000) return url;
  }
  throw new Error('too large');
}
