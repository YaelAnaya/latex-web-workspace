/** Labels are restricted to a safe alphabet so output stays deterministic and valid. */
const LABEL_PATTERN = /^[A-Za-z0-9:_.-]+$/;

export function isValidLabel(label: string): boolean {
  return LABEL_PATTERN.test(label);
}
