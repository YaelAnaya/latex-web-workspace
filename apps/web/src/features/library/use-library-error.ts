import { isApiError } from '@latexws/api-client';
import { useTranslation } from 'react-i18next';
import { useErrorMessage } from '@/lib/use-error-message';

/** API error codes of the library routes (ADR-0007 §3). */
export const LIBRARY_ERRORS = {
  CITEKEY_TAKEN: 'REFERENCE_CITEKEY_TAKEN',
  BIBTEX_INVALID: 'REFERENCE_BIBTEX_INVALID',
  INVALID: 'REFERENCE_INVALID',
  NOT_FOUND: 'REFERENCE_NOT_FOUND',
  IMPORT_TOO_LARGE: 'LIBRARY_IMPORT_TOO_LARGE',
  FILE_NOT_FOUND: 'LIBRARY_FILE_NOT_FOUND',
  FILE_UNREADABLE: 'LIBRARY_FILE_UNREADABLE',
  PROJECT_TRASHED: 'PROJECT_TRASHED',
  ALREADY_REGISTERED: 'REFERENCE_ALREADY_REGISTERED',
  PROPOSAL_DECIDED: 'REFERENCE_PROPOSAL_DECIDED',
  PROPOSAL_DUPLICATE: 'REFERENCE_PROPOSAL_DUPLICATE',
  MATCH_CHANGED: 'REFERENCE_MATCH_CHANGED',
  PDF_INVALID: 'REFERENCE_FILE_NOT_PDF',
  PDF_TOO_LARGE: 'REFERENCE_FILE_TOO_LARGE',
  COLLECTION_EXISTS: 'COLLECTION_EXISTS',
  COLLECTION_NOT_FOUND: 'COLLECTION_NOT_FOUND',
  COLLECTION_CYCLE: 'COLLECTION_CYCLE',
  TAG_EXISTS: 'TAG_EXISTS',
  TAG_NOT_FOUND: 'TAG_NOT_FOUND',
} as const;

const MESSAGE_KEY = {
  [LIBRARY_ERRORS.CITEKEY_TAKEN]: 'views.library.errors.citekeyTaken',
  [LIBRARY_ERRORS.BIBTEX_INVALID]: 'views.library.errors.bibtexInvalid',
  [LIBRARY_ERRORS.INVALID]: 'views.library.errors.invalid',
  [LIBRARY_ERRORS.NOT_FOUND]: 'views.library.errors.notFound',
  [LIBRARY_ERRORS.IMPORT_TOO_LARGE]: 'views.library.errors.tooLarge',
  [LIBRARY_ERRORS.FILE_NOT_FOUND]: 'views.library.errors.fileNotFound',
  [LIBRARY_ERRORS.FILE_UNREADABLE]: 'views.library.errors.fileUnreadable',
  [LIBRARY_ERRORS.PROJECT_TRASHED]: 'views.library.errors.projectTrashed',
  [LIBRARY_ERRORS.ALREADY_REGISTERED]: 'views.library.errors.alreadyRegistered',
  [LIBRARY_ERRORS.PROPOSAL_DECIDED]: 'views.library.errors.proposalDecided',
  [LIBRARY_ERRORS.PROPOSAL_DUPLICATE]: 'views.library.errors.proposalDuplicate',
  [LIBRARY_ERRORS.MATCH_CHANGED]: 'views.library.errors.matchChanged',
  [LIBRARY_ERRORS.PDF_INVALID]: 'views.library.errors.pdfInvalid',
  [LIBRARY_ERRORS.PDF_TOO_LARGE]: 'views.library.errors.pdfTooLarge',
  [LIBRARY_ERRORS.COLLECTION_EXISTS]: 'views.library.errors.collectionExists',
  [LIBRARY_ERRORS.COLLECTION_NOT_FOUND]: 'views.library.errors.collectionNotFound',
  [LIBRARY_ERRORS.COLLECTION_CYCLE]: 'views.library.errors.collectionCycle',
  [LIBRARY_ERRORS.TAG_EXISTS]: 'views.library.errors.tagExists',
  [LIBRARY_ERRORS.TAG_NOT_FOUND]: 'views.library.errors.tagNotFound',
} as const;

export const errorCode = (error: unknown): string | null => (isApiError(error) ? error.code : null);

/** Spanish message for a library error; the server's (English) detail only when the code is unknown. */
export function useLibraryErrorMessage() {
  const { t } = useTranslation();
  const generic = useErrorMessage();
  return (error: unknown): string => {
    const code = errorCode(error);
    const key = code ? MESSAGE_KEY[code as keyof typeof MESSAGE_KEY] : undefined;
    // A request over the size limit can also be rejected by the body validation (413 without our code).
    if (!key && isApiError(error) && error.status === 413) return t('views.library.errors.tooLarge');
    return key ? t(key) : generic(error);
  };
}
