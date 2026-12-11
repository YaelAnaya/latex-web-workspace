/**
 * Escaping for BibTeX field values (FR-11). Pure, relative imports only: the compile
 * verification script imports it through `tsx`.
 */

/** True when `{` and `}` pair up and the depth never goes negative. */
export function bracesBalanced(text: string): boolean {
  let depth = 0;
  for (const ch of text) {
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/**
 * Escapes plain user text so it is safe inside a `{…}` BibTeX value:
 * `% & # _ $` get a backslash, `\ ~ ^` become their text commands, whitespace runs collapse
 * to one space. Balanced braces are kept (they protect capitalisation, as in `{LaTeX}`);
 * unbalanced ones become `\textbraceleft{}`/`\textbraceright{}`, because BibTeX counts even
 * a backslash-escaped brace and the entry would otherwise break.
 */
export function escapeBibtexText(input: string): string {
  const text = input.replace(/\s+/g, ' ').trim();
  const balanced = bracesBalanced(text);
  let out = '';
  for (const ch of text) {
    switch (ch) {
      case '%':
      case '&':
      case '#':
      case '_':
      case '$':
        out += `\\${ch}`;
        break;
      case '\\':
        out += '\\textbackslash{}';
        break;
      case '~':
        out += '\\textasciitilde{}';
        break;
      case '^':
        out += '\\textasciicircum{}';
        break;
      case '{':
        out += balanced ? ch : '\\textbraceleft{}';
        break;
      case '}':
        out += balanced ? ch : '\\textbraceright{}';
        break;
      default:
        out += ch;
    }
  }
  return out;
}
