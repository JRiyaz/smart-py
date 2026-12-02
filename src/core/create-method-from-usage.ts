import type { Node } from 'web-tree-sitter';
import { ancestor, lineEnd, type OffsetEdit } from './refactor-utils.js';
import { isValidPythonIdentifier } from './text-utils.js';

const UNSUPPORTED_ARGUMENTS = new Set(['comment', 'dictionary_splat', 'list_splat', 'generator_expression']);

export function planCreateMethodFromUsage(
  root: Node, source: string, offset: number, indentUnit: string, eol: string,
): (OffsetEdit & { readonly name: string }) | null {
  const call = ancestor(root.descendantForIndex(offset), 'call');
  if (!call || call.hasError) return null;
  const callee = call.childForFieldName('function');
  const receiver = callee?.childForFieldName('object');
  const nameNode = callee?.childForFieldName('attribute');
  const name = nameNode?.text;
  if (callee?.type !== 'attribute' || receiver?.type !== 'identifier' || receiver.text !== 'self' ||
    !name || !isValidPythonIdentifier(name) || name.startsWith('__')) return null;

  const fn = ancestor(call.parent, 'function_definition');
  const classBody = fn?.parent;
  const klass = classBody?.parent;
  if (!fn || !classBody || klass?.type !== 'class_definition' || klass.hasError ||
    klass.parent?.type === 'decorated_definition' || klass.childForFieldName('superclasses') ||
    fn?.childForFieldName('parameters')?.firstNamedChild?.text !== 'self') return null;

  const classStatements = classBody.namedChildren;
  for (const statement of classStatements) {
    if (!statement) continue;
    const definition = statement.type === 'decorated_definition'
      ? statement.childForFieldName('definition') : statement;
    if (definition?.type === 'function_definition') {
      const methodName = definition.childForFieldName('name')?.text;
      if (methodName === name || methodName === '__getattr__' || methodName === '__getattribute__') return null;
      continue;
    }
    if (statement.type !== 'comment' && statement.type !== 'pass_statement' &&
      !(statement.type === 'expression_statement' && statement.firstNamedChild?.type === 'string')) return null;
  }
  // Avoid shadowing instance attributes assigned by any method in the local class.
  if (new RegExp(`\\.${name}\\s*(?::|[+*/%&|^-]?=(?!=))`).test(classBody.text)) return null;

  const args = call.childForFieldName('arguments');
  if (args?.type !== 'argument_list') return null;
  const positional: string[] = [];
  const keywords = new Set<string>();
  const reserved = new Set(['self']);
  const values = args.namedChildren;
  for (const argument of values) {
    if (!argument || UNSUPPORTED_ARGUMENTS.has(argument.type)) return null;
    if (argument.type !== 'keyword_argument') continue;
    const keyword = argument.childForFieldName('name')?.text;
    if (!keyword || !isValidPythonIdentifier(keyword) || reserved.has(keyword)) return null;
    reserved.add(keyword);
    keywords.add(keyword);
  }
  let next = 1;
  for (const value of values) {
    if (!value || value.type === 'keyword_argument') continue;
    const candidate = value.type === 'identifier' ? value.text : value.childForFieldName('attribute')?.text;
    let parameter = candidate && isValidPythonIdentifier(candidate) && !reserved.has(candidate) ? candidate : '';
    while (!parameter) {
      const fallback = `arg${next++}`;
      if (!reserved.has(fallback)) parameter = fallback;
    }
    reserved.add(parameter);
    positional.push(parameter);
  }
  const parameters = ['self', ...positional, ...(keywords.size ? ['*', ...keywords] : [])];
  const indent = source.slice(fn.startIndex - fn.startPosition.column, fn.startIndex);
  const fnBody = fn.childForFieldName('body');
  const bodyIndent = fnBody && fnBody.startPosition.row > fn.startPosition.row
    ? source.slice(fnBody.startIndex - fnBody.startPosition.column, fnBody.startIndex)
    : indent + indentUnit;
  const end = lineEnd(source, classBody.endIndex);
  const asyncPrefix = call.parent?.type === 'await' ? 'async ' : '';
  return {
    name, start: end, end,
    text: `${eol}${eol}${indent}${asyncPrefix}def ${name}(${parameters.join(', ')}):${eol}${bodyIndent}raise NotImplementedError`,
  };
}
