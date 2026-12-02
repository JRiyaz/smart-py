import type { Node } from 'web-tree-sitter';
import type { OffsetEdit } from './refactor-utils.js';

const SIMPLE_STRING = /^(['"])(?!\1\1)([^\\\r\n]*)\1$/;
const SCALAR_LITERALS = new Set(['string', 'integer', 'float', 'true', 'false', 'none']);

export function planConvertFString(root: Node, source: string, offset: number): OffsetEdit | null {
  let node: Node | null = root.descendantForIndex(offset);
  for (; node; node = node.parent) {
    if ((node.type !== 'call' && node.type !== 'binary_operator') || node.hasError) continue;
    const converted = convert(node, source);
    if (converted) return converted;
  }
  return null;
}

function convert(node: Node, source: string): OffsetEdit | null {
  let literal: Node | null;
  let value: Node | null;
  const percent = node.type === 'binary_operator';
  if (percent) {
    if (node.childForFieldName('operator')?.type !== '%') return null;
    literal = node.childForFieldName('left');
    value = node.childForFieldName('right');
    if (value?.type === 'tuple' && value.namedChildCount === 1) {
      value = value.firstNamedChild;
      if (value?.type === 'list_splat') return null;
    } else if (!value || !SCALAR_LITERALS.has(value.type)) {
      // An unknown RHS might be the tuple of formatting arguments, not a scalar.
      return null;
    }
  } else {
    const callee = node.childForFieldName('function');
    if (callee?.type !== 'attribute' || callee.childForFieldName('attribute')?.text !== 'format') return null;
    literal = callee.childForFieldName('object');
    const args = node.childForFieldName('arguments');
    if (args?.type !== 'argument_list' || args.namedChildCount !== 1) return null;
    value = args.firstNamedChild;
  }
  if (literal?.type !== 'string' || !value || node.startPosition.row !== node.endPosition.row ||
    ['comment', 'keyword_argument', 'list_splat', 'dictionary_splat'].includes(value.type)) return null;
  const match = SIMPLE_STRING.exec(literal.text);
  if (!match) return null;
  const [, originalQuote = '', body = ''] = match;
  const expression = source.slice(value.startIndex, value.endIndex);
  const quote = expression.includes(originalQuote) ? (originalQuote === '"' ? "'" : '"') : originalQuote;
  if (!expression || expression.includes(quote) || /[\\#\r\n]/.test(expression)) return null;
  const field = expression.startsWith('{') || value.type === 'lambda' || value.type === 'yield'
    ? `(${expression})` : expression;

  let fields = 0;
  const tokens = percent ? /%./g : /{{|}}|{0?}|[{}]/g;
  let invalid = false;
  const escapedBody = quote === originalQuote ? body : body.replaceAll(quote, `\\${quote}`);
  const rewritten = (percent ? escapedBody.replaceAll('{', '{{').replaceAll('}', '}}') : escapedBody)
    .replaceAll(tokens, (token) => {
      if (token === '%s' || token === '{}' || token === '{0}') {
        fields++;
        return `{${field}${percent ? '!s' : ''}}`;
      }
      if (token === '%%') return '%';
      if (!percent && (token === '{{' || token === '}}')) return token;
      invalid = true;
      return token;
    });
  if (invalid || fields !== 1 || (percent && /(?:^|[^%])(?:%%)*%$/.test(body))) return null;
  return { start: node.startIndex, end: node.endIndex, text: `f${quote}${rewritten}${quote}` };
}
