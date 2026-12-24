const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  csv: 'text/csv',
};

const LONGEST_SIDE = 2400;
/** Phone photos are larger than anyone needs to read a page, so they are made smaller here first. */
const shrinkPhoto = async (file: File): Promise<File> => {
  if (!file.type.startsWith('image/') || file.size < 1_500_000) return file;
  try {
    const picture = await createImageBitmap(file);
    const scale = Math.min(1, LONGEST_SIDE / Math.max(picture.width, picture.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(picture.width * scale);
    canvas.height = Math.round(picture.height * scale);
    canvas.getContext('2d')?.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.85));
    return blob
      ? new File([blob], file.name.replace(/\.\w+$/, '.jpg'), { type: 'image/jpeg' })
      : file;
  } catch {
    return file;
  }
};

/** Reads a chosen file into the shape the document reader expects. */
export const readUpload = async (
  chosen: File,
): Promise<{ name: string; mediaType: string; base64: string }> => {
  const file = await shrinkPhoto(chosen);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const lower = file.name.toLowerCase();
  return {
    name: file.name,
    mediaType: TYPES[/\.(\w+)$/.exec(lower)?.[1] ?? ''] ?? 'text/plain',
    base64: btoa(binary),
  };
};
