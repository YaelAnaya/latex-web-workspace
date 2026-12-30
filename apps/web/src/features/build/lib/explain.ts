/**
 * Plain-language reading of common TeX / BibTeX / biber messages: a short title and a hint to fix it.
 * LaTeX's own message stays available as the secondary text. Unknown messages fall back to themselves.
 */

export const EXPLAIN_CODES = [
  'undefinedCommand',
  'missingDollar',
  'undefinedCitation',
  'undefinedReference',
  'undefinedReferences',
  'overfull',
  'underfull',
  'fileNotFound',
  'undefinedEnvironment',
  'mismatchedEnvironment',
  'missingBeginDocument',
  'extraBrace',
  'runawayArgument',
  'multiplyDefinedLabel',
  'missingTool',
  'unusedLabel',
  'unusedEntry',
  // Context-only (assigned by the editor from where the problem sits, never by message alone):
  'bibSyntax',
] as const;
export type ExplainCode = (typeof EXPLAIN_CODES)[number];

export interface Explanation {
  code: ExplainCode;
  /** Interpolation values for the title (e.g. the command or the citation key). */
  params: Record<string, string>;
}

const QUOTED = "[`'‘“\"]([^'’”\"]+)['’”\"]";

const RULES: { code: ExplainCode; test: RegExp; params?: (m: RegExpExecArray, raw: string) => Record<string, string> }[] = [
  { code: 'undefinedCommand', test: /^Undefined control sequence/i, params: (_, raw) => ({ command: commandFromRaw(raw) }) },
  { code: 'missingDollar', test: /^Missing \$ inserted/i },
  { code: 'undefinedCitation', test: new RegExp(`Citation ${QUOTED}.*undefined`, 'i'), params: (m) => ({ key: m[1]! }) },
  { code: 'undefinedReferences', test: /There were undefined (references|citations)/i },
  { code: 'undefinedReference', test: new RegExp(`Reference ${QUOTED}.*undefined`, 'i'), params: (m) => ({ key: m[1]! }) },
  // TexLab names no key: the editor fills it from the diagnostic's range.
  { code: 'undefinedReference', test: /^Undefined reference$/i, params: () => ({ key: '' }) },
  { code: 'overfull', test: /^Overfull \\[hv]box \(([\d.]+)pt too (wide|high)\)/i, params: (m) => ({ amount: m[1]! }) },
  { code: 'underfull', test: /^Underfull \\[hv]box/i },
  { code: 'fileNotFound', test: new RegExp(`File ${QUOTED} not found`, 'i'), params: (m) => ({ file: m[1]! }) },
  { code: 'undefinedEnvironment', test: /Environment (\S+) undefined/i, params: (m) => ({ name: m[1]! }) },
  { code: 'mismatchedEnvironment', test: /\\begin\{([^}]+)\}.*ended by \\end\{([^}]+)\}/i, params: (m) => ({ begin: m[1]!, end: m[2]! }) },
  { code: 'missingBeginDocument', test: /Missing \\begin\{document\}/i },
  { code: 'extraBrace', test: /^Too many \}'s|^Extra \}|^Unexpected "\}"/i },
  { code: 'runawayArgument', test: /^Runaway argument|File ended while scanning|^Expecting a curly bracket: "\}"/i },
  { code: 'multiplyDefinedLabel', test: new RegExp(`Label ${QUOTED} multiply defined`, 'i'), params: (m) => ({ key: m[1]! }) },
  { code: 'multiplyDefinedLabel', test: /^Duplicate label$/i, params: () => ({ key: '' }) },
  { code: 'unusedLabel', test: /^Unused label$/i, params: () => ({ key: '' }) },
  { code: 'unusedEntry', test: /^Unused entry$/i, params: () => ({ key: '' }) },
  { code: 'missingTool', test: /(\S+): (command )?not found/i, params: (m) => ({ tool: m[1]! }) },
];

/** The command TeX stopped at: the last control sequence on the `l.N …` context line. */
function commandFromRaw(raw: string): string {
  const context = raw.split('\n').find((line) => /^l\.\d+/.test(line)) ?? raw;
  const commands = context.match(/\\[A-Za-z@]+/g);
  return commands?.at(-1) ?? '';
}

export function explain(message: string, raw?: string | null): Explanation | null {
  for (const rule of RULES) {
    const m = rule.test.exec(message);
    if (m) return { code: rule.code, params: rule.params?.(m, raw ?? '') ?? {} };
  }
  return null;
}
