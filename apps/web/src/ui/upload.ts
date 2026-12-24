/** Reads a chosen file into the shape the document reader expects. */
export const readUpload = async (
  file: File,
): Promise<{ name: string; mediaType: string; base64: string }> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const lower = file.name.toLowerCase();
  return {
    name: file.name,
    mediaType: lower.endsWith('.pdf')
      ? 'application/pdf'
      : lower.endsWith('.csv')
        ? 'text/csv'
        : 'text/plain',
    base64: btoa(binary),
  };
};
