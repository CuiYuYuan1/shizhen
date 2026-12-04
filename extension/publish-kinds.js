export const publishingEnabled = false;

export function publishKind(filename) {
  if (typeof filename !== 'string') return null;
  if (/\.(?:jpe?g|png|webp)$/i.test(filename)) return 'image';
  if (/\.(?:mp4|m4v|mov|webm)$/i.test(filename)) return 'video';
  return null;
}
