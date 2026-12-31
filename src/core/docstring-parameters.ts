import type { Node } from 'web-tree-sitter';
import { extractDecorators } from './ast-utils.js';
import { ancestor, type OffsetEdit } from './refactor-utils.js';
import { detectIndentUnit, getLineIndentation } from './text-utils.js';

interface Parameter {
  readonly start: number;
  readonly end: number;
  readonly name: string;
  readonly label: string;
  readonly type?: string;
}

interface DocumentedParameter {
  readonly type?: string;
  readonly typeRange?: { readonly start: number; readonly end: number };
}

interface Docstring {
  readonly start: number;
  readonly end: number;
  readonly quote: string;
  readonly lines: readonly string[];
  readonly entries: ReadonlyMap<string, DocumentedParameter>;
  readonly insertAt: number;
  readonly argsIndent?: string;
}

interface FunctionDoc {
  readonly parameters: readonly Parameter[];
  readonly docstring: Docstring | null;
  readonly insert: { readonly start: number; readonly end: number; readonly prefix: string };
  readonly indent: string;
  readonly unit: string;
}

export interface DocstringHint {
  readonly start: number;
  readonly end: number;
  readonly message: string;
}

export interface DocstringFix extends OffsetEdit {
  readonly title: string;
}

const ARGS_SECTION = /^(?:Args|Arguments|Keyword Args|Keyword Arguments):$/;
const GOOGLE_SECTION = /^(?:Args|Arguments|Keyword Args|Keyword Arguments|Returns|Yields|Raises|Examples?|Notes?|Attributes|See Also|Warnings|References|Todo):$/;
const OTHER_STYLE = /^(?:[ \t]*:(?:param|type|return|rtype|raises|keyword|kwtype)\b|[ \t]*-{3,}[ \t]*$)/m;
const ARG_ENTRY = /^([ \t]+)\*{0,2}([\p{ID_Start}_][\p{ID_Continue}]*)(?:[ \t]+\(((?:[^()'"\\]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')+)\))?:/du;
const STARS = { list_splat_pattern: '*', dictionary_splat_pattern: '**' } as const;

function typeText(raw: string): string {
  return /^(['"])([^'"\\]+)\1$/.exec(raw)?.[2] ?? raw;
}

function typeTokens(raw: string): string {
  return typeText(raw).match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[\p{ID_Continue}]+|[^\s]/gu)?.join('\0') ?? '';
}

function readParameters(fn: Node): Parameter[] {
  const member = (fn.parent?.type === 'decorated_definition' ? fn.parent.parent : fn.parent)?.parent;
  const isMethod = member?.type === 'class_definition';
  const isStatic = isMethod && extractDecorators(fn).some((decorator) => /^(?:builtins\.)?staticmethod\b/.test(decorator));
  const parameters = fn.childForFieldName('parameters')?.namedChildren ?? [];
  const receiver = isMethod && !isStatic ? parameters.findIndex((child) => child && child.type !== 'comment') : -1;
  const result: Parameter[] = [];
  for (const [index, node] of parameters.entries()) {
    if (!node || node.type === 'comment') continue;
    const target = node.type === 'typed_parameter' ? node.firstNamedChild : node.childForFieldName('name') ?? node;
    const stars = target?.type === 'list_splat_pattern' || target?.type === 'dictionary_splat_pattern'
      ? STARS[target.type] : '';
    const name = stars ? target?.firstNamedChild : target;
    if (name?.type !== 'identifier') continue;
    if (index === receiver && !stars) continue;
    const annotation = node.childForFieldName('type')?.text.trim();
    const type = annotation && !/[\r\n\\]/.test(annotation) ? typeText(annotation) : undefined;
    result.push({ start: name.startIndex, end: name.endIndex, name: name.text, label: stars + name.text, type });
  }
  return result;
}

function readDocstring(literal: Node, indent: string, unit: string, eol: string): Docstring | null {
  if (literal.type !== 'string') return null;
  const start = literal.firstChild;
  const end = literal.lastChild;
  if (start?.type !== 'string_start' || end?.type !== 'string_end' || !/^(['"])(?:\1\1)?$/.test(start.text)) return null;
  const content = literal.text.slice(start.endIndex - literal.startIndex, end.startIndex - literal.startIndex);
  if (OTHER_STYLE.test(content)) return null;
  const lines = content.split(eol);
  // The closing delimiter's indentation is not part of the last content line.
  if (lines.length > 1 && !lines.at(-1)?.trim()) lines.pop();
  const entries = new Map<string, DocumentedParameter>();
  const sections: number[] = [];
  const args: number[] = [];
  for (const [index, line] of lines.entries()) {
    if ((index === 0 || getLineIndentation(line) === indent) && GOOGLE_SECTION.test(line.trim())) {
      sections.push(index);
      if (ARGS_SECTION.test(line.trim())) args.push(index);
    } else if (ARGS_SECTION.test(line.trim())) {
      return null;
    }
  }

  let argsIndent: string | undefined;
  let insertAt = sections[0] ?? lines.length;
  for (const section of args) {
    const limit = sections.find((index) => index > section) ?? lines.length;
    let entryIndent: string | undefined;
    let offset = start.endIndex + lines.slice(0, section + 1).join(eol).length + eol.length;
    for (let index = section + 1; index < limit; index++) {
      const line = lines[index]!;
      const whitespace = getLineIndentation(line);
      if (line.trim() && (entryIndent === undefined || whitespace.length <= entryIndent.length)) {
        const match = ARG_ENTRY.exec(line);
        const name = match?.[2];
        if (!name || !whitespace.startsWith(indent) || whitespace === indent || entries.has(name)) return null;
        entryIndent = whitespace;
        const span = match.indices?.[3];
        const rawType = match[3];
        const type = rawType?.replace(/,\s*optional\s*$/, '').trim();
        const typeStart = span && rawType !== undefined ? offset + span[0] + getLineIndentation(rawType).length : undefined;
        entries.set(name, {
          type, typeRange: type && typeStart !== undefined ? { start: typeStart, end: typeStart + type.length } : undefined,
        });
      }
      offset += line.length + eol.length;
    }
    if (argsIndent === undefined) {
      argsIndent = entryIndent ?? indent + unit;
      insertAt = limit;
    }
  }
  while (insertAt > 0 && !lines[insertAt - 1]?.trim()) insertAt--;
  return { start: literal.startIndex, end: literal.endIndex, quote: start.text, lines, entries, insertAt, argsIndent };
}

function readFunction(fn: Node, source: string, unit: string, eol: string): FunctionDoc | null {
  if (fn.hasError) return null;
  const parameters = readParameters(fn);
  if (!parameters.length) return null;
  let statement = fn.childForFieldName('body')?.firstNamedChild;
  while (statement?.type === 'comment') statement = statement.nextNamedSibling;
  if (!statement) return null;

  let expression = statement.type === 'expression_statement' ? statement.firstNamedChild : null;
  while (expression?.type === 'parenthesized_expression') expression = expression.firstNamedChild;
  const literal = expression && (expression.type === 'string' || expression.type === 'concatenated_string') ? expression : null;
  const indent = source.slice(statement.startIndex - statement.startPosition.column, statement.startIndex);
  if (/^[ \t]*$/.test(indent)) {
    const docstring = literal && readDocstring(literal, indent, unit, eol);
    if (literal && !docstring) return null;
    return { parameters, docstring, indent, unit, insert: { start: statement.startIndex, end: statement.startIndex, prefix: '' } };
  }

  const colon = fn.children.find((child) => child?.type === ':');
  if (literal || !colon || !/^[ \t]*$/.test(source.slice(colon.endIndex, statement.startIndex))) return null;
  const bodyIndent = source.slice(fn.startIndex - fn.startPosition.column, fn.startIndex) + unit;
  return {
    parameters, docstring: null, indent: bodyIndent, unit,
    insert: { start: colon.endIndex, end: statement.startIndex, prefix: eol + bodyIndent },
  };
}

function entryState(docstring: Docstring | null, parameter: Parameter) {
  const entry = docstring?.entries.get(parameter.name);
  return {
    entry,
    mismatch: Boolean(parameter.type && entry?.type && typeTokens(parameter.type) !== typeTokens(entry.type)),
  };
}

export function collectDocstringHints(root: Node, source: string, eol: string): DocstringHint[] {
  const hints: DocstringHint[] = [];
  const unit = detectIndentUnit(source);
  for (const fn of root.descendantsOfType('function_definition')) {
    const doc = fn && readFunction(fn, source, unit, eol);
    if (!doc) continue;
    for (const parameter of doc.parameters) {
      const { entry, mismatch } = entryState(doc.docstring, parameter);
      if (entry && !mismatch) continue;
      const message = !doc.docstring ? 'Create a docstring with all parameters.'
        : !entry ? `Add '${parameter.label}' to the docstring.`
          : `Docstring type '${entry.type}' for '${parameter.label}' differs from the signature type '${parameter.type}'. Update the docstring type.`;
      hints.push({ start: parameter.start, end: parameter.end, message });
    }
  }
  return hints;
}

function safeType(type: string | undefined, quote: string): string | undefined {
  return type?.includes(quote) ? undefined : type;
}

function writeMissing(doc: FunctionDoc, parameters: readonly Parameter[], eol: string): OffsetEdit {
  const { docstring, indent, unit, insert } = doc;
  const quote = docstring?.quote.at(0)?.repeat(3) ?? '"""';
  const lines = docstring ? [...docstring.lines] : ['Describe this function.'];
  const insertAt = docstring?.insertAt ?? lines.length;
  const entryIndent = docstring?.argsIndent ?? indent + unit;
  const entries = parameters.map(({ label, type }) => {
    const annotation = safeType(type, quote);
    return `${entryIndent}${label}${annotation ? ` (${annotation})` : ''}: Describe ${label}.`;
  });
  if (docstring?.argsIndent) {
    lines.splice(insertAt, 0, ...entries);
  } else {
    const before = insertAt > 0 ? [''] : [];
    const after = lines[insertAt]?.trim() ? [''] : [];
    lines.splice(insertAt, 0, ...before, `${insertAt === 0 ? '' : indent}Args:`, ...entries, ...after);
  }
  const text = `${quote}${lines.join(eol)}${eol}${indent}${quote}`;
  if (docstring) return { start: docstring.start, end: docstring.end, text };
  return { start: insert.start, end: insert.end, text: insert.prefix + text + eol + indent };
}

export function planDocstringFixes(
  root: Node, source: string, start: number, end: number, eol: string, indentUnit: string,
): DocstringFix[] {
  const fn = ancestor(root.descendantForIndex(start), 'function_definition');
  const doc = fn && readFunction(fn, source, detectIndentUnit(source, indentUnit), eol);
  const parameter = doc?.parameters.find((param) => start <= param.end && end >= param.start);
  if (!doc || !parameter) return [];
  if (!doc.docstring) return [{ title: 'Create docstring with all parameters', ...writeMissing(doc, doc.parameters, eol) }];

  const { entry, mismatch } = entryState(doc.docstring, parameter);
  if (entry) {
    const type = safeType(parameter.type, doc.docstring.quote);
    return mismatch && entry.typeRange && type
      ? [{ title: `Update docstring type for '${parameter.label}'`, ...entry.typeRange, text: type }]
      : [];
  }
  const fixes = [{ title: `Add '${parameter.label}' to docstring`, ...writeMissing(doc, [parameter], eol) }];
  const missing = doc.parameters.filter((param) => !doc.docstring?.entries.has(param.name));
  if (missing.length > 1) fixes.push({ title: 'Add all missing parameters to docstring', ...writeMissing(doc, missing, eol) });
  return fixes;
}
