/**
 * Client-side pre-validation of workspace-relative paths (TRD §3). The API
 * is the authority; this only gives early feedback.
 */
// Unicode default-ignorable code points (zero-width, bidi controls, BOM, variation selectors, ...).
// The API rejects them too: they can disguise reserved names such as `.git`.
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;

export function isValidRelativePath(path: string): boolean {
  const value = path.trim();
  if (!value || value.length > 1024) return false;
  if (value.startsWith('/') || value.includes('\\') || value.includes('\0') || /^[a-zA-Z]:/.test(value)) return false;
  if (IGNORABLE.test(value)) return false;
  return value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..' && !part.startsWith('.'));
}

export function parentPath(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index);
}

export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}
