import { describe, expect, it } from 'vitest';
import { COMMIT_MESSAGE_MAX, IDENTITY_ERROR, MESSAGE_ERROR, validateCommitMessage, validateIdentity } from './validation';

describe('validateCommitMessage', () => {
  it('rejects empty and whitespace-only messages', () => {
    expect(validateCommitMessage('')).toMatchObject({ valid: false, error: MESSAGE_ERROR.EMPTY });
    expect(validateCommitMessage('  \n\t ')).toMatchObject({ valid: false, error: MESSAGE_ERROR.EMPTY });
  });

  it('trims the message it returns', () => {
    expect(validateCommitMessage('  Fix typo \n\n').message).toBe('Fix typo');
  });

  it('allows exactly the maximum and rejects one more', () => {
    expect(validateCommitMessage('a'.repeat(COMMIT_MESSAGE_MAX)).valid).toBe(true);
    expect(validateCommitMessage('a'.repeat(COMMIT_MESSAGE_MAX + 1))).toMatchObject({ valid: false, error: MESSAGE_ERROR.TOO_LONG });
  });

  it('warns (without invalidating) when the first line exceeds 72 characters', () => {
    const long = validateCommitMessage('a'.repeat(73));
    expect(long).toMatchObject({ valid: true, subjectTooLong: true, subjectLength: 73 });
    expect(validateCommitMessage('a'.repeat(72)).subjectTooLong).toBe(false);
    expect(validateCommitMessage(`short\n${'b'.repeat(200)}`).subjectTooLong).toBe(false);
  });
});

describe('validateIdentity', () => {
  it('accepts a normal identity and trims it', () => {
    const result = validateIdentity({ name: '  Ada Lovelace ', email: ' ada@example.org ' });
    expect(result).toMatchObject({ valid: true, identity: { name: 'Ada Lovelace', email: 'ada@example.org' }, nameError: null, emailError: null });
  });

  it('requires both fields', () => {
    const result = validateIdentity({ name: ' ', email: '' });
    expect(result).toMatchObject({ valid: false, nameError: IDENTITY_ERROR.REQUIRED, emailError: IDENTITY_ERROR.REQUIRED });
  });

  it('rejects angle brackets and line breaks', () => {
    expect(validateIdentity({ name: 'Ada <ada>', email: 'a@b.c' }).nameError).toBe(IDENTITY_ERROR.INVALID_CHARS);
    expect(validateIdentity({ name: 'Ada\nLovelace', email: 'a@b.c' }).nameError).toBe(IDENTITY_ERROR.INVALID_CHARS);
    expect(validateIdentity({ name: 'Ada', email: '<a@b.c>' }).emailError).toBe(IDENTITY_ERROR.INVALID_CHARS);
  });

  it('requires an @ and no spaces in the email', () => {
    expect(validateIdentity({ name: 'Ada', email: 'ada.example.org' }).emailError).toBe(IDENTITY_ERROR.INVALID_EMAIL);
    expect(validateIdentity({ name: 'Ada', email: 'ada @example.org' }).emailError).toBe(IDENTITY_ERROR.INVALID_EMAIL);
    expect(validateIdentity({ name: 'Ada', email: '@example.org' }).emailError).toBe(IDENTITY_ERROR.INVALID_EMAIL);
    expect(validateIdentity({ name: 'Ada', email: 'ada@' }).emailError).toBe(IDENTITY_ERROR.INVALID_EMAIL);
  });
});
