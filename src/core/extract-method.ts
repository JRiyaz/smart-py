import type { Node } from 'web-tree-sitter';
import { collectKnownIdentifiers } from './ast-utils.js';
import { hasMultilineString, lineEnd, type OffsetEdit } from './refactor-utils.js';
import { escapeSnippetPlaceholder } from './text-utils.js';

interface NameEvent {
  readonly name: string;
  readonly kind: 'load' | 'store';
  readonly index: number;
  // A store made unconditionally by a top-level assignment in the selection.
  readonly top: boolean;
}

const COMPREHENSIONS = new Set(['list_comprehension', 'set_comprehension', 'dictionary_comprehension', 'generator_expression']);
const DEFINITIONS = new Set(['function_definition', 'class_definition', 'decorated_definition']);
const UNSUPPORTED = new Set([
  'return_statement', 'yield', 'await', 'global_statement', 'nonlocal_statement', 'delete_statement',
  'match_statement', 'wildcard_import',
]);
const PATTERNS = new Set([
  'pattern_list', 'tuple_pattern', 'list_pattern', 'list_splat_pattern', 'parenthesized_pattern',
  'as_pattern_target', 'tuple', 'list', 'list_splat', 'parenthesized_expression',
]);
const LOOPS = new Set(['for_statement', 'while_statement']);

function parameterName(parameter: Node): string | null {
  switch (parameter.type) {
    case 'identifier': return parameter.text;
    case 'default_parameter':
    case 'typed_default_parameter': return parameter.childForFieldName('name')?.text ?? null;
    case 'typed_parameter':
    case 'list_splat_pattern':
    case 'dictionary_splat_pattern': {
      const inner = parameter.namedChild(0);
      return inner ? parameterName(inner) : null;
    }
    default: return null;
  }
}

function patternNames(node: Node, names: Set<string>): void {
  if (node.type === 'identifier') names.add(node.text);
  else if (PATTERNS.has(node.type)) node.namedChildren.forEach((child) => child && patternNames(child, names));
}

// Records identifier loads and stores in evaluation order. Strict mode flags constructs that can't move into a new function.
class NameScanner {
  readonly events: NameEvent[] = [];
  unsafe = false;

  constructor(private readonly strict: boolean) {}

  #emit(node: Node, kind: 'load' | 'store', top = false, name = node.text): void {
    this.events.push({ name, kind, index: node.startIndex, top });
  }

  #loose(node: Node): void {
    const parent = node.parent;
    if (node.type === 'identifier' && !(parent?.type === 'attribute' && parent.childForFieldName('attribute')?.id === node.id)) {
      this.#emit(node, 'load');
    }
    node.namedChildren.forEach((child) => child && this.#loose(child));
  }

  #target(node: Node, shadow: ReadonlySet<string>, loop: boolean, top: boolean): void {
    if (node.type === 'identifier') this.#emit(node, 'store', top);
    else if (PATTERNS.has(node.type)) node.namedChildren.forEach((child) => child && this.#target(child, shadow, loop, top));
    else this.scan(node, shadow, loop);
  }

  scan(node: Node, shadow: ReadonlySet<string>, loop: boolean, top = false): void {
    const field = (name: string) => node.childForFieldName(name);
    const children = () => node.namedChildren.forEach((child) => child && this.scan(child, shadow, loop));
    const isAsync = node.child(0)?.type === 'async';

    if (this.strict && (UNSUPPORTED.has(node.type) || DEFINITIONS.has(node.type) ||
      ((node.type === 'for_statement' || node.type === 'with_statement') && isAsync) ||
      ((node.type === 'break_statement' || node.type === 'continue_statement') && !loop))) {
      this.unsafe = true;
      return;
    }
    switch (node.type) {
      case 'identifier':
        if (!shadow.has(node.text)) this.#emit(node, 'load');
        return;
      case 'attribute':
        this.scan(field('object')!, shadow, loop);
        return;
      case 'keyword_argument':
        this.scan(field('value')!, shadow, loop);
        return;
      case 'expression_statement':
        node.namedChildren.forEach((child) => child && this.scan(child, shadow, loop, top));
        return;
      case 'assignment': {
        const right = field('right');
        const type = field('type');
        if (right) this.scan(right, shadow, loop, top && right.type === 'assignment');
        if (type) this.scan(type, shadow, loop);
        if (right) this.#target(field('left')!, shadow, loop, top);
        return;
      }
      case 'augmented_assignment': {
        const left = field('left')!;
        if (left.type === 'identifier') this.#emit(left, 'load');
        else this.scan(left, shadow, loop);
        this.scan(field('right')!, shadow, loop);
        if (left.type === 'identifier') this.#emit(left, 'store', top);
        return;
      }
      case 'named_expression':
        this.scan(field('value')!, shadow, loop);
        this.#emit(field('name')!, 'store');
        return;
      case 'for_statement':
        this.scan(field('right')!, shadow, loop);
        this.#target(field('left')!, shadow, loop, false);
        this.scan(field('body')!, shadow, true);
        node.childrenForFieldName('alternative').forEach((child) => child && this.scan(child, shadow, loop));
        return;
      case 'while_statement':
        this.scan(field('condition')!, shadow, loop);
        this.scan(field('body')!, shadow, true);
        node.childrenForFieldName('alternative').forEach((child) => child && this.scan(child, shadow, loop));
        return;
      case 'as_pattern': {
        const alias = field('alias');
        this.scan(node.namedChild(0)!, shadow, loop);
        if (alias) this.#target(alias, shadow, loop, false);
        return;
      }
      case 'import_statement':
      case 'import_from_statement':
        if (this.strict && node.namedChildren.some((child) => child?.type === 'wildcard_import')) this.unsafe = true;
        for (const imported of node.childrenForFieldName('name')) {
          const bound = imported?.type === 'aliased_import' ? imported.childForFieldName('alias') : imported?.namedChild(0);
          if (bound) this.#emit(bound, 'store', top);
        }
        return;
      case 'lambda': {
        const inner = new Set(shadow);
        for (const parameter of field('parameters')?.namedChildren ?? []) {
          const name = parameter && parameterName(parameter);
          if (name) inner.add(name);
          if (parameter?.type === 'default_parameter') this.scan(parameter.childForFieldName('value')!, shadow, loop);
        }
        this.scan(field('body')!, inner, loop);
        return;
      }
    }
    if (COMPREHENSIONS.has(node.type)) {
      const clauses = node.namedChildren.filter((child): child is Node => child?.type === 'for_in_clause');
      const inner = new Set(shadow);
      clauses.forEach((clause) => patternNames(clause.childForFieldName('left')!, inner));
      for (const child of node.namedChildren) {
        if (child?.type === 'for_in_clause') {
          this.scan(child.childForFieldName('right')!, child.id === clauses[0]?.id ? shadow : inner, loop);
        } else if (child) {
          this.scan(child, inner, loop);
        }
      }
      return;
    }
    if (!this.strict && DEFINITIONS.has(node.type)) {
      const definition = node.type === 'decorated_definition' ? field('definition') : node;
      const name = definition?.childForFieldName('name');
      if (name) this.#emit(name, 'store');
      this.#loose(node);
      return;
    }
    children();
  }
}

function enclosingFunction(block: Node): Node | null {
  for (let node = block.parent; node; node = node.parent) {
    if (node.type === 'function_definition') return node;
    if (node.type === 'class_definition') return null;
  }
  return null;
}

export function planExtractMethod(
  root: Node, source: string, start: number, end: number, indentUnit: string, eol: string,
): (OffsetEdit & { readonly title: string }) | null {
  const selection = source.slice(start, end);
  const firstText = selection.search(/\S/);
  if (firstText < 0) return null;
  const first = start + firstText;
  const last = start + selection.trimEnd().length;

  let node: Node | null = root.descendantForIndex(first);
  while (node?.parent && node.parent.type !== 'block' && node.parent.type !== 'module') node = node.parent;
  const block = node?.parent;
  if (!node || block?.type !== 'block' || node.startIndex !== first || node.type === 'comment') return null;
  const target = enclosingFunction(block);
  if (!target) return null;

  const statements: Node[] = [];
  for (let statement: Node | null = node; statement && statement.startIndex < last; statement = statement.nextNamedSibling) {
    if (statement.endIndex > last || statement.hasError || hasMultilineString(statement)) return null;
    statements.push(statement);
    if (statement.endIndex === last) break;
  }
  if (statements.at(-1)?.endIndex !== last) return null;
  if (node.type === 'expression_statement' && node.firstNamedChild?.type === 'string' &&
    target.childForFieldName('body')?.namedChild(0)?.id === node.id) return null;

  const lineStart = first - node.startPosition.column;
  const indent = source.slice(lineStart, first);
  const selectionEnd = lineEnd(source, last);
  if (!/^[ \t]*$/.test(indent) || !/^[ \t]*$/.test(source.slice(last, selectionEnd))) return null;
  const lines = source.slice(lineStart, selectionEnd).split(/\r?\n/);
  if (lines.some((line) => line.trim() && !line.startsWith(indent))) return null;

  const selected = new NameScanner(true);
  statements.forEach((statement) => selected.scan(statement, new Set(), false, true));
  if (selected.unsafe) return null;
  const whole = new NameScanner(false);
  whole.scan(target.childForFieldName('body')!, new Set(), false);
  const used = new Set(selected.events.map((event) => event.name));
  if (target.descendantsOfType(['global_statement', 'nonlocal_statement'])
    .some((declaration) => declaration?.namedChildren.some((name) => name && used.has(name.text)))) return null;

  const outer = target.parent?.type === 'decorated_definition' ? target.parent : target;
  const decorators = outer === target ? [] : outer.namedChildren.filter((child) => child?.type === 'decorator').map((child) => child!.text);
  const inClass = outer.parent?.type === 'block' && outer.parent.parent?.type === 'class_definition';
  if (inClass && decorators.some((decorator) => /^@\s*(?:staticmethod|classmethod)\b/.test(decorator))) return null;
  const parameters = (target.childForFieldName('parameters')?.namedChildren ?? [])
    .map((parameter) => parameter && parameterName(parameter)).filter((name): name is string => !!name);
  const receiver = inClass ? parameters[0] : undefined;
  if (inClass && !receiver) return null;
  if (receiver && selected.events.some((event) => event.kind === 'store' && event.name === receiver)) return null;
  const usesReceiver = !!receiver && (used.has(receiver) || used.has('super'));

  const outsideEvents = whole.events.filter((event) => event.index < first || event.index >= last);
  const bound = new Set([...parameters, ...outsideEvents.filter((event) => event.kind === 'store').map((event) => event.name)]);
  let inLoop = false;
  for (let ancestor: Node | null = node.parent; ancestor && ancestor.id !== target.id; ancestor = ancestor.parent) {
    inLoop ||= LOOPS.has(ancestor.type);
  }
  const firstEvents = new Map<string, NameEvent>();
  selected.events.forEach((event) => firstEvents.has(event.name) || firstEvents.set(event.name, event));
  const inputs = [...new Set(selected.events.filter((event) => event.kind === 'load').map((event) => event.name))]
    .filter((name) => name !== receiver && bound.has(name) && !(firstEvents.get(name)!.kind === 'store' && firstEvents.get(name)!.top && !inLoop));
  const stored = [...new Set(selected.events.filter((event) => event.kind === 'store').map((event) => event.name))];
  const outputs = stored.filter((name) => outsideEvents.some((event) => event.kind === 'load' && event.name === name &&
    (inLoop || event.index >= last)));
  if (outputs.some((name) => !inputs.includes(name) && !selected.events.some((event) => event.name === name && event.top))) return null;

  const known = collectKnownIdentifiers(root);
  const base = receiver ? 'extracted_method' : 'extracted_function';
  let name = base;
  for (let suffix = 2; known.has(name); suffix++) name = `${base}_${suffix}`;

  const outerLine = outer.startIndex - outer.startPosition.column;
  const outerIndent = source.slice(outerLine, outer.startIndex);
  const bodyIndent = outerIndent + indentUnit;
  const body = lines.map((line) => line.trim() ? bodyIndent + line.slice(indent.length) : line).join(eol);
  const result = outputs.length ? `${eol}${bodyIndent}return ${outputs.join(', ')}` : '';
  const parameterList = [...(usesReceiver ? [receiver!] : []), ...inputs].join(', ');
  const callee = receiver ? `${receiver}.` : '';
  const assignment = outputs.length ? `${outputs.join(', ')} = ` : '';
  const definitionEnd = lineEnd(source, outer.endIndex);
  const decorator = receiver && !usesReceiver ? `${outerIndent}@staticmethod${eol}` : '';
  const gap = eol.repeat(outerIndent ? 2 : 3);
  const escape = escapeSnippetPlaceholder;

  return {
    title: receiver ? 'Extract method' : 'Extract function',
    start: lineStart,
    end: definitionEnd,
    text: `${indent}${escape(`${assignment}${callee}`)}\${1:${name}}${escape(`(${inputs.join(', ')})`)}` +
      escape(source.slice(selectionEnd, definitionEnd) + gap + decorator + outerIndent) +
      `def $1${escape(`(${parameterList}):${eol}${body}${result}`)}$0`,
  };
}
