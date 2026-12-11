/** Accepts only same-app absolute paths (no protocol-relative or external URLs). */
export function safeRedirect(value: unknown, fallback = '/projects'): string {
  if (typeof value !== 'string') return fallback;
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return fallback;
  if (value.startsWith('/login')) return fallback;
  return value;
}
