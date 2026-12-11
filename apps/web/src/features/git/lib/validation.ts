export const COMMIT_MESSAGE_MAX = 10_000;
export const COMMIT_SUBJECT_SOFT_MAX = 72;

export const MESSAGE_ERROR = { EMPTY: 'empty', TOO_LONG: 'tooLong' } as const;
export type MessageError = (typeof MESSAGE_ERROR)[keyof typeof MESSAGE_ERROR];

export interface MessageValidation {
  valid: boolean;
  /** The message to send (trimmed). */
  message: string;
  error: MessageError | null;
  /** Soft warning: the first line is longer than 72 characters. */
  subjectTooLong: boolean;
  subjectLength: number;
}

export function validateCommitMessage(raw: string): MessageValidation {
  const message = raw.trim();
  const subject = message.split(/\r?\n/, 1)[0] ?? '';
  const error = message.length === 0 ? MESSAGE_ERROR.EMPTY : message.length > COMMIT_MESSAGE_MAX ? MESSAGE_ERROR.TOO_LONG : null;
  return {
    valid: error === null,
    message,
    error,
    subjectTooLong: subject.length > COMMIT_SUBJECT_SOFT_MAX,
    subjectLength: subject.length,
  };
}

export const IDENTITY_ERROR = { REQUIRED: 'required', INVALID_CHARS: 'invalidChars', INVALID_EMAIL: 'invalidEmail' } as const;
export type IdentityError = (typeof IDENTITY_ERROR)[keyof typeof IDENTITY_ERROR];

export interface IdentityInput {
  name: string;
  email: string;
}

export interface IdentityValidation {
  valid: boolean;
  /** Trimmed values to send. */
  identity: IdentityInput;
  nameError: IdentityError | null;
  emailError: IdentityError | null;
}

const HAS_ANGLE_OR_BREAK = /[<>\r\n]/;
const EMAIL_SHAPE = /^[^\s@<>]+@[^\s@<>]+$/;

export function validateIdentity(input: IdentityInput): IdentityValidation {
  const name = input.name.trim();
  const email = input.email.trim();
  const nameError = name.length === 0 ? IDENTITY_ERROR.REQUIRED : HAS_ANGLE_OR_BREAK.test(name) ? IDENTITY_ERROR.INVALID_CHARS : null;
  const emailError =
    email.length === 0
      ? IDENTITY_ERROR.REQUIRED
      : HAS_ANGLE_OR_BREAK.test(email)
        ? IDENTITY_ERROR.INVALID_CHARS
        : !EMAIL_SHAPE.test(email)
          ? IDENTITY_ERROR.INVALID_EMAIL
          : null;
  return { valid: nameError === null && emailError === null, identity: { name, email }, nameError, emailError };
}
