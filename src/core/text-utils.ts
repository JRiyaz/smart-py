const CAMEL_BOUNDARY_RE = /([A-Z]+)([A-Z][a-z])|([a-z\d])([A-Z])/g;
const NON_IDENT_SPLIT_RE = /[^A-Za-z0-9]+/;
const VERB_PREFIX_RE = /^(?:get|fetch|find|load|read|create|build|make|compute|calculate|parse|resolve)_(.+)$/;
const LEADING_WS_RE = /^[\t ]*/;
const PYTHON_IDENT_RE = /^[A-Za-z_]\w*$/;

const PYTHON_KEYWORDS = new Set<string>([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await',
  'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except',
  'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is',
  'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try',
  'while', 'with', 'yield', 'match', 'case',
]);

const IRREGULAR_SINGULARS = new Map<string, string>([
  ['children', 'child'],
  ['people', 'person'],
  ['men', 'man'],
  ['women', 'woman'],
  ['mice', 'mouse'],
  ['indices', 'index'],
  ['vertices', 'vertex'],
  ['matrices', 'matrix'],
  ['analyses', 'analysis'],
  ['aliases', 'alias'],
  ['buses', 'bus'],
  ['gases', 'gas'],
  ['quizzes', 'quiz'],
  ['statuses', 'status'],
  ['criteria', 'criterion'],
  ['data', 'item'],
  ['series', 'item'],
  ['species', 'item'],
]);

export function isValidPythonIdentifier(candidate: string): boolean {
  return PYTHON_IDENT_RE.test(candidate) && !PYTHON_KEYWORDS.has(candidate);
}

export function toSnakeCase(input: string): string {
  const cleaned = input.trim().replace(/^_+/, '').replace(/_+$/, '');
  if (!cleaned) {
    return 'value';
  }

  const normalized = cleaned
    .replace(CAMEL_BOUNDARY_RE, '$1$3_$2$4')
    .split(NON_IDENT_SPLIT_RE)
    .filter(Boolean)
    .join('_')
    .toLowerCase();

  if (!normalized) {
    return 'value';
  }

  const safe = /^\d/.test(normalized) ? `_${normalized}` : normalized;
  return PYTHON_KEYWORDS.has(safe) ? `${safe}_value` : safe;
}

export function singularize(word: string): string {
  const lower = word.toLowerCase();
  const irregular = IRREGULAR_SINGULARS.get(lower);
  if (irregular) {
    return irregular;
  }

  if (lower.length <= 2 || lower.endsWith('ss') || lower.endsWith('us') || lower.endsWith('is')) {
    return lower === word ? `${word}_item` : toSnakeCase(word);
  }

  if (lower.endsWith('ies') && lower.length > 4) {
    return `${lower.slice(0, -3)}y`;
  }

  if (
    // Keep the stem's trailing e in words like databases and sizes.
    (lower.endsWith('sses') ||
      lower.endsWith('xes') ||
      lower.endsWith('zzes') ||
      lower.endsWith('ches') ||
      lower.endsWith('shes')) &&
    lower.length > 4
  ) {
    return lower.slice(0, -2);
  }

  if (lower.endsWith('s') && lower.length > 1) {
    return lower.slice(0, -1);
  }

  return `${lower}_item`;
}

export function inferVariableName(expressionText: string): string {
  const trimmed = expressionText.trim().replace(/^await\s+/, '');
  if (!trimmed) {
    return 'value';
  }

  // Handle dict/subscript string key: config["timeout"] -> timeout
  const subscriptKeyMatch = /\[\s*['"]([A-Za-z_]\w*)['"]\s*\]$/.exec(trimmed);
  if (subscriptKeyMatch?.[1]) {
    return toSnakeCase(subscriptKeyMatch[1]);
  }

  // Handle numeric/slice indexing: users[0] -> user
  const indexTargetMatch = /([A-Za-z_]\w*)\s*\[[^\]]+\]$/.exec(trimmed);
  if (indexTargetMatch?.[1]) {
    const candidate = singularize(toSnakeCase(indexTargetMatch[1]));
    return isValidPythonIdentifier(candidate) ? candidate : 'item';
  }

  // Handle constructor or function/method call: svc.get_active_users(...) / UserService(...)
  const callMatch = /([A-Za-z_]\w*)\s*\([^()]*\)$/.exec(trimmed) ?? /([A-Za-z_]\w*)\s*\([\s\S]*\)$/.exec(trimmed);
  if (callMatch?.[1]) {
    const snake = toSnakeCase(callMatch[1]);
    const strippedVerb = VERB_PREFIX_RE.exec(snake)?.[1] ?? snake;
    return isValidPythonIdentifier(strippedVerb) ? strippedVerb : 'result';
  }

  // Handle attribute access or plain identifier: request.current_user -> current_user
  const tailIdentMatch = /([A-Za-z_]\w*)$/.exec(trimmed);
  if (tailIdentMatch?.[1]) {
    const snake = toSnakeCase(tailIdentMatch[1]);
    return snake === trimmed ? `${snake}_copy` : snake;
  }

  if (trimmed.startsWith('[')) return 'items';
  if (trimmed.startsWith('{')) return 'mapping';
  if (trimmed.startsWith('(')) return 'result';
  if (/^['"]/.test(trimmed) || /^[fFrRbBuU]+['"]/.test(trimmed)) return 'text';

  return 'value';
}

export function inferLoopVariableName(iterableText: string): string {
  const trimmed = iterableText.trim().replace(/^await\s+/, '');
  const callOrIdent =
    /([A-Za-z_]\w*)\s*\([^()]*\)$/.exec(trimmed)?.[1] ??
    /([A-Za-z_]\w*)$/.exec(trimmed)?.[1];

  if (!callOrIdent) {
    return 'item';
  }

  const snake = toSnakeCase(callOrIdent);
  const stripped = VERB_PREFIX_RE.exec(snake)?.[1] ?? snake;
  const lastSegment = stripped.split('_').at(-1) ?? stripped;
  const candidate = singularize(lastSegment);

  if (!isValidPythonIdentifier(candidate) || candidate === trimmed) {
    return candidate === 'item' ? 'element' : 'item';
  }
  return candidate;
}

export function getLineIndentation(lineText: string): string {
  return LEADING_WS_RE.exec(lineText)?.[0] ?? '';
}

export function detectIndentUnit(sourceText: string, fallback = '    '): string {
  for (const line of sourceText.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) {
      continue;
    }
    const ws = getLineIndentation(line);
    if (ws.startsWith('\t')) {
      return '\t';
    }
    if (ws.length >= 2 && ws.length <= 8) {
      return ws;
    }
  }
  return fallback;
}

export function escapeSnippetPlaceholder(raw: string): string {
  return raw.replaceAll('\\', '\\\\').replaceAll('$', '\\$').replaceAll('}', '\\}');
}

/** The smallest single replacement that turns `before` into `after`, or null when they are equal. */
export function minimalTextEdit(before: string, after: string): { start: number; end: number; text: string } | null {
  if (before === after) return null;
  let start = 0;
  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (start < beforeEnd && start < afterEnd && before[start] === after[start]) start++;
  while (beforeEnd > start && afterEnd > start && before[beforeEnd - 1] === after[afterEnd - 1]) {
    beforeEnd--;
    afterEnd--;
  }
  return { start, end: beforeEnd, text: after.slice(start, afterEnd) };
}

/**
 * Cycles Python string delimiters: 'text' -> "text" -> """text""" -> 'text'
 * while preserving prefixes (f, r, b, u) and escaping inner quotes safely.
 */
export function cyclePythonQuotes(literalText: string): string | null {
  let prefix = '';
  let quote = '';
  let body = '';

  const tripleMatch = /^([rRuUbBfF]{0,2})('''|""")([\s\S]*)\2$/.exec(literalText);
  if (tripleMatch) {
    [, prefix = '', quote = '', body = ''] = tripleMatch;
  } else {
    const singleMatch = /^([rRuUbBfF]{0,2})(['"])([\s\S]*)\2$/.exec(literalText);
    if (!singleMatch) {
      return null;
    }
    [, prefix = '', quote = '', body = ''] = singleMatch;
  }

  const nextQuote = quote === "'" ? '"' : quote === '"' ? '"""' :
    /[\r\n]/.test(body) ? (quote === '"""' ? "'''" : '"""') : "'";
  const isRaw = /r/i.test(prefix);
  const unescaped = isRaw ? body : body.replaceAll(/\\([\s\S])/g, (pair, ch: string) =>
    ch === quote[0] ? ch : pair,
  );
  const delimiter = nextQuote[0]!;
  let converted = '';
  let quoteRun = 0;
  for (let i = 0; i < unescaped.length; i++) {
    const ch = unescaped[i]!;
    if (ch === '\\') {
      converted += unescaped.slice(i, i + 2);
      i++;
      quoteRun = 0;
      continue;
    }

    quoteRun = ch === delimiter ? quoteRun + 1 : 0;
    if (quoteRun === nextQuote.length || (quoteRun > 0 && i === unescaped.length - 1)) {
      if (isRaw) return null;
      converted += '\\';
      quoteRun = 0;
    }
    converted += ch;
  }

  // Don't rewrite escapes inside an f-string's expressions.
  if (/f/i.test(prefix) && body.includes('{') && converted !== body) return null;
  return `${prefix}${nextQuote}${converted}${nextQuote}`;
}
