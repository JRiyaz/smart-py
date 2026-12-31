import type { Node } from 'web-tree-sitter';
import { hasMultilineString, lineEnd, type OffsetEdit } from './refactor-utils.js';

export interface ConstructEdit extends OffsetEdit {
  readonly title: string;
}

interface Context {
  readonly root: Node;
  readonly source: string;
  readonly offset: number;
  readonly eol: string;
  readonly indentUnit: string;
}

type Planner = (context: Context) => ConstructEdit | null;

const UNSAFE_EXPRESSIONS = ['yield', 'await', 'named_expression', 'comment'];
const NEEDS_PARENTHESES = new Set(['conditional_expression', 'lambda', 'expression_list', 'named_expression']);
const LITERALS = new Set(['integer', 'float', 'string']);
const IDENTITY_LITERALS = new Set(['none', 'true', 'false']);

function named(node: Node): Node[] {
  return node.namedChildren.filter((child): child is Node => child !== null);
}

function lineStart(source: string, offset: number): number {
  return source.lastIndexOf('\n', offset - 1) + 1;
}

// The statement of the given type whose first token starts the cursor's line.
function statementOnLine(context: Context, type: string): Node | null {
  const { root, source, offset } = context;
  let first = lineStart(source, offset);
  const end = lineEnd(source, offset);
  while (first < end && /[ \t]/.test(source[first]!)) first++;
  for (let node = root.descendantForIndex(first); node; node = node.parent) {
    if (node.type === type && node.startIndex === first) return node;
  }
  return null;
}

function indentOf(source: string, node: Node): string {
  return source.slice(lineStart(source, node.startIndex), node.startIndex);
}

function ownsLines(source: string, node: Node): boolean {
  return /^[ \t]*$/.test(indentOf(source, node)) &&
    /^[ \t]*(#.*)?$/.test(source.slice(node.endIndex, lineEnd(source, node.endIndex)));
}

function isSingleLine(...nodes: Node[]): boolean {
  return nodes.every((node) => node.startPosition.row === node.endPosition.row);
}

function isSafe(node: Node): boolean {
  return node.descendantsOfType(UNSAFE_EXPRESSIONS).length === 0;
}

function text(source: string, node: Node): string {
  return source.slice(node.startIndex, node.endIndex);
}

function parenthesized(source: string, node: Node): string {
  return NEEDS_PARENTHESES.has(node.type) ? `(${text(source, node)})` : text(source, node);
}

function hasIdentifier(node: Node, name: string): boolean {
  return node.descendantsOfType('identifier').some((id) => id?.text === name);
}

interface NameAssignment {
  readonly statement: Node;
  readonly name: string;
  readonly value: Node;
}

function nameAssignment(statement: Node): NameAssignment | null {
  const assignment = statement.namedChildren.length === 1 ? statement.namedChild(0) : null;
  const left = assignment?.type === 'assignment' ? assignment.childForFieldName('left') : null;
  const value = assignment?.childForFieldName('right');
  const annotated = assignment?.childForFieldName('type');
  return left?.type === 'identifier' && value && !annotated ? { statement, name: left.text, value } : null;
}

function lambdaToDef(context: Context): ConstructEdit | null {
  const { source, eol, indentUnit } = context;
  const statement = statementOnLine(context, 'expression_statement');
  const assignment = statement && nameAssignment(statement);
  if (!assignment || assignment.value.type !== 'lambda' || !isSingleLine(statement) || !ownsLines(source, statement)) {
    return null;
  }

  const lambda = assignment.value;
  const parameters = lambda.childForFieldName('parameters');
  const body = lambda.childForFieldName('body')!;
  if (!isSafe(lambda)) return null;
  const indent = indentOf(source, statement);
  return {
    title: 'Convert lambda to def',
    start: statement.startIndex,
    end: statement.endIndex,
    text: `def ${assignment.name}(${parameters ? text(source, parameters) : ''}):${eol}${indent}${indentUnit}return ${text(source, body)}`,
  };
}

function defToLambda(context: Context): ConstructEdit | null {
  const { source } = context;
  const definition = statementOnLine(context, 'function_definition');
  if (!definition || definition.parent?.type === 'decorated_definition' || definition.child(0)?.type === 'async' ||
    !ownsLines(source, definition) || definition.childForFieldName('return_type') ||
    definition.childForFieldName('type_parameters')) return null;

  const parameters = definition.childForFieldName('parameters')!;
  const body = definition.childForFieldName('body')!;
  const statements = named(body);
  const returned = statements.length === 1 && statements[0]!.type === 'return_statement' ? statements[0]!.namedChild(0) : null;
  const plainParameters = named(parameters).every((parameter) =>
    parameter.type !== 'typed_parameter' && parameter.type !== 'typed_default_parameter');
  if (!returned || !plainParameters || !isSingleLine(parameters, returned) || !isSafe(definition)) return null;

  const inner = source.slice(parameters.startIndex + 1, parameters.endIndex - 1).trim();
  const name = definition.childForFieldName('name')!.text;
  return {
    title: 'Convert def to lambda',
    start: definition.startIndex,
    end: definition.endIndex,
    text: `${name} = lambda${inner ? ` ${inner}` : ''}: ${parenthesized(source, returned)}`,
  };
}

function enclosingScope(node: Node): Node {
  let scope = node.parent!;
  while (scope.parent && scope.type !== 'function_definition') scope = scope.parent;
  return scope;
}

function appendedValue(statement: Node, list: string): Node | null {
  const call = statement.type === 'expression_statement' && statement.namedChildCount === 1 ? statement.namedChild(0) : null;
  const callee = call?.type === 'call' ? call.childForFieldName('function') : null;
  const object = callee?.type === 'attribute' ? callee.childForFieldName('object') : null;
  const args = call?.childForFieldName('arguments');
  const argument = args?.type === 'argument_list' && args.namedChildCount === 1 ? args.namedChild(0) : null;
  const plain = argument && !['generator_expression', 'keyword_argument', 'list_splat', 'dictionary_splat'].includes(argument.type);
  return object?.type === 'identifier' && object.text === list && callee!.childForFieldName('attribute')!.text === 'append' && plain
    ? argument : null;
}

function forToComprehension(context: Context): ConstructEdit | null {
  const { source } = context;
  const loop = statementOnLine(context, 'for_statement');
  const previous = loop?.previousNamedSibling;
  const init = loop && previous?.type === 'expression_statement' ? nameAssignment(previous) : null;
  if (!loop || !init || loop.child(0)?.type !== 'for' || loop.childForFieldName('alternative') ||
    init.value.type !== 'list' || init.value.namedChildCount > 0 || loop.parent?.parent?.type === 'class_definition' ||
    !ownsLines(source, loop) || !ownsLines(source, previous!)) return null;

  const conditions: Node[] = [];
  let body = loop.childForFieldName('body')!;
  let statements = named(body);
  while (statements.length === 1 && statements[0]!.type === 'if_statement' && !statements[0]!.childForFieldName('alternative')) {
    conditions.push(statements[0]!.childForFieldName('condition')!);
    body = statements[0]!.childForFieldName('consequence')!;
    statements = named(body);
  }
  const element = statements.length === 1 ? appendedValue(statements[0]!, init.name) : null;
  const target = loop.childForFieldName('left')!;
  const iterable = loop.childForFieldName('right')!;
  const parts = [element!, target, iterable, ...conditions];
  if (!element || !isSingleLine(...parts) || !isSafe(loop) || parts.some((part) => hasIdentifier(part, init.name))) return null;

  const loopNames = new Set(target.descendantsOfType('identifier').map((id) => id!.text));
  const reused = enclosingScope(loop).descendantsOfType('identifier')
    .some((id) => id!.startIndex >= loop.endIndex && loopNames.has(id!.text));
  if (reused) return null;

  const filters = conditions.map((condition) => ` if ${parenthesized(source, condition)}`).join('');
  return {
    title: 'Convert for loop to list comprehension',
    start: previous!.startIndex,
    end: loop.endIndex,
    text: `${init.name} = [${text(source, element)} for ${text(source, target)} in ${parenthesized(source, iterable)}${filters}]`,
  };
}

function comprehensionToFor(context: Context): ConstructEdit | null {
  const { source, eol, indentUnit } = context;
  const statement = statementOnLine(context, 'expression_statement');
  const assignment = statement && nameAssignment(statement);
  const comprehension = assignment?.value;
  if (!assignment || comprehension?.type !== 'list_comprehension' || !isSingleLine(statement) || !isSafe(statement) ||
    !ownsLines(source, statement) || hasIdentifier(comprehension, assignment.name)) return null;

  const clauses = named(comprehension).slice(1);
  if (clauses.some((clause) => clause.child(0)?.type === 'async')) return null;
  const indent = indentOf(source, statement);
  const lines = [`${indent}${assignment.name} = []`];
  let depth = 0;
  for (const clause of clauses) {
    const prefix = indent + indentUnit.repeat(depth);
    if (clause.type === 'for_in_clause') {
      lines.push(`${prefix}for ${text(source, clause.childForFieldName('left')!)} in ${text(source, clause.childForFieldName('right')!)}:`);
    } else {
      lines.push(`${prefix}if ${text(source, clause.namedChild(0)!)}:`);
    }
    depth++;
  }
  lines.push(`${indent}${indentUnit.repeat(depth)}${assignment.name}.append(${text(source, comprehension.childForFieldName('body')!)})`);
  return {
    title: 'Convert list comprehension to for loop',
    start: statement.startIndex - indent.length,
    end: statement.endIndex,
    text: lines.join(eol),
  };
}

interface Comparison {
  readonly subject: string;
  readonly patterns: string[];
}

function isPlainLiteral(node: Node): boolean {
  if (node.type === 'unary_operator') {
    const operand = node.childForFieldName('argument');
    return node.childForFieldName('operator')?.type === '-' && (operand?.type === 'integer' || operand?.type === 'float');
  }
  return LITERALS.has(node.type) && (node.type !== 'string' || node.children.every((child) =>
    child?.type !== 'interpolation' && !(child?.type === 'string_start' && /f/i.test(child.text))));
}

function isStableSubject(node: Node): boolean {
  return node.type === 'identifier' ||
    (node.type === 'attribute' && isStableSubject(node.childForFieldName('object')!));
}

function comparisons(condition: Node, source: string): Comparison | null {
  if (condition.type === 'boolean_operator') {
    const left = comparisons(condition.childForFieldName('left')!, source);
    const right = comparisons(condition.childForFieldName('right')!, source);
    return condition.childForFieldName('operator')!.type === 'or' && left && right && left.subject === right.subject
      ? { subject: left.subject, patterns: [...left.patterns, ...right.patterns] } : null;
  }
  const operands = condition.type === 'comparison_operator' ? named(condition) : [];
  const operators = condition.children.filter((child): child is Node => child !== null && !child.isNamed);
  const [subject, other] = operands;
  if (operands.length !== 2 || operators.length !== 1 || !isStableSubject(subject!) || !isSingleLine(other!)) return null;

  const patterns = comparisonPatterns(operators[0]!.type, other!, source);
  return patterns ? { subject: text(source, subject!), patterns } : null;
}

// `==` and `in` compare by equality, so only plain literals are safe; `is` compares identity, which `case None` also does.
function comparisonPatterns(operator: string, operand: Node, source: string): string[] | null {
  if (operator === '==') return isPlainLiteral(operand) ? [text(source, operand)] : null;
  if (operator === 'is') return IDENTITY_LITERALS.has(operand.type) ? [text(source, operand)] : null;
  const elements = operator === 'in' && (operand.type === 'tuple' || operand.type === 'list') ? named(operand) : [];
  return elements.length > 0 && elements.every(isPlainLiteral) ? elements.map((element) => text(source, element)) : null;
}

function indented(source: string, block: Node, indentUnit: string, eol: string): string {
  return source.slice(lineStart(source, block.startIndex), block.endIndex).split(/\r?\n/)
    .map((line) => (line.length > 0 ? indentUnit + line : line)).join(eol);
}

function ifChainToMatch(context: Context): ConstructEdit | null {
  const { source, eol, indentUnit } = context;
  const statement = statementOnLine(context, 'if_statement');
  if (!statement || !ownsLines(source, statement) || statement.hasError || hasMultilineString(statement) ||
    statement.descendantsOfType('comment').length > 0) return null;

  const branches = [statement, ...statement.childrenForFieldName('alternative').filter((child): child is Node => child !== null)];
  const fallback = branches.at(-1)!.type === 'else_clause' ? branches.pop()! : null;
  if (branches.length < 2) return null;

  const cases: string[] = [];
  let subject: string | undefined;
  const indent = indentOf(source, statement);
  for (const branch of branches) {
    const condition = branch.childForFieldName('condition')!;
    const body = branch.childForFieldName('consequence')!;
    const comparison = comparisons(condition, source);
    if (!comparison || (subject ??= comparison.subject) !== comparison.subject ||
      !/^\s*:\s*$/.test(source.slice(condition.endIndex, body.startIndex)) || body.startPosition.row === condition.endPosition.row) {
      return null;
    }
    cases.push(`${indent}${indentUnit}case ${comparison.patterns.join(' | ')}:${eol}${indented(source, body, indentUnit, eol)}`);
  }
  if (fallback) {
    const body = fallback.childForFieldName('body')!;
    if (!/^else\s*:\s*$/.test(source.slice(fallback.startIndex, body.startIndex)) ||
      body.startPosition.row === fallback.startPosition.row) return null;
    cases.push(`${indent}${indentUnit}case _:${eol}${indented(source, body, indentUnit, eol)}`);
  }
  return {
    title: 'Convert if/elif chain to match',
    start: statement.startIndex,
    end: statement.endIndex,
    text: `match ${subject}:${eol}${cases.join(eol)}`,
  };
}

const KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif',
  'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or',
  'pass', 'raise', 'return', 'try', 'while', 'with', 'yield',
]);

function innermost(context: Context, type: string, accept: (node: Node) => boolean): Node | null {
  for (let node = context.root.descendantForIndex(context.offset); node; node = node.parent) {
    if (node.type === type && accept(node)) return node;
  }
  return null;
}

function dictCallToLiteral(context: Context): ConstructEdit | null {
  const { source } = context;
  const call = innermost(context, 'call', (node) => node.childForFieldName('function')?.text === 'dict');
  const args = call?.childForFieldName('arguments');
  const items = args?.type === 'argument_list' ? named(args) : [];
  if (!call || !isSingleLine(call) || !isSafe(call) || items.some((item) => item.type !== 'keyword_argument')) return null;

  const pairs = items.map((item) => `"${item.childForFieldName('name')!.text}": ${text(source, item.childForFieldName('value')!)}`);
  return { title: 'Convert dict() call to literal', start: call.startIndex, end: call.endIndex, text: `{${pairs.join(', ')}}` };
}

function plainKey(node: Node | null): string | null {
  const parts = node?.type === 'string' ? node.children : [];
  const [open, content, close] = parts;
  const valid = parts.length === 3 && open!.type === 'string_start' && /^["']$/.test(open!.text) &&
    content!.type === 'string_content' && close!.type === 'string_end';
  return valid && /^[A-Za-z_]\w*$/.test(content!.text) && !KEYWORDS.has(content!.text) ? content!.text : null;
}

function dictLiteralToCall(context: Context): ConstructEdit | null {
  const { source } = context;
  const literal = innermost(context, 'dictionary', () => true);
  if (!literal || !isSingleLine(literal) || !isSafe(literal)) return null;

  const items = named(literal);
  const keys = items.map((item) => (item.type === 'pair' ? plainKey(item.childForFieldName('key')) : null));
  if (keys.some((key) => key === null) || new Set(keys).size !== keys.length) return null;
  const arguments_ = items.map((item, index) => `${keys[index]}=${text(source, item.childForFieldName('value')!)}`);
  return { title: 'Convert dict literal to dict() call', start: literal.startIndex, end: literal.endIndex, text: `dict(${arguments_.join(', ')})` };
}

const PLANNERS: readonly Planner[] = [
  lambdaToDef, defToLambda, forToComprehension, comprehensionToFor, ifChainToMatch, dictCallToLiteral, dictLiteralToCall,
];

// Cursor-based rewrites between equivalent constructs; each planner returns null when equivalence can't be guaranteed.
export function planConvertConstructs(
  root: Node,
  source: string,
  offset: number,
  eol: string,
  indentUnit: string,
): ConstructEdit[] {
  const context: Context = { root, source, offset, eol, indentUnit };
  return PLANNERS.flatMap((planner) => planner(context) ?? []);
}
