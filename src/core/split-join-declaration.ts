import type { Node } from 'web-tree-sitter';
import { lineEnd, lineStart, nodeStartingLine, type OffsetEdit } from './refactor-utils.js';

export interface DeclarationEdit extends OffsetEdit {
  readonly title: string;
}

interface Assignment {
  readonly statement: Node;
  readonly targets: Node[];
  readonly value: Node;
}

const UNSAFE = ['yield', 'await', 'named_expression', 'comment'];

function named(node: Node): Node[] {
  return node.namedChildren.filter((child): child is Node => child !== null);
}

function parseAssignment(statement: Node | null): Assignment | null {
  if (statement?.type !== 'expression_statement' || statement.namedChildCount !== 1) return null;
  const targets: Node[] = [];
  let node = statement.namedChild(0)!;
  while (node.type === 'assignment') {
    const right = node.childForFieldName('right');
    if (node.childForFieldName('type') || !right) return null;
    targets.push(node.childForFieldName('left')!);
    node = right;
  }
  const single = statement.startPosition.row === statement.endPosition.row;
  return targets.length > 0 && single && node.descendantsOfType(UNSAFE).length === 0 ? { statement, targets, value: node } : null;
}

function mentions(node: Node, names: ReadonlySet<string>): boolean {
  return node.descendantsOfType('identifier').some((id) => id !== null && names.has(id.text)) ||
    (node.type === 'identifier' && names.has(node.text));
}

function allDistinctIdentifiers(nodes: readonly Node[]): boolean {
  return nodes.every((node) => node.type === 'identifier') && new Set(nodes.map((node) => node.text)).size === nodes.length;
}

// Evaluating `values` one by one must match evaluating them all first, so no value may read an earlier target.
function independent(values: readonly Node[], targets: readonly Node[]): boolean {
  return values.every((value, index) => !mentions(value, new Set(targets.slice(0, index).map((target) => target.text))));
}

function indentOf(source: string, node: Node): string {
  return source.slice(lineStart(source, node.startIndex), node.startIndex);
}

function text(source: string, node: Node): string {
  return source.slice(node.startIndex, node.endIndex);
}

function splitChain(source: string, current: Assignment, indent: string, eol: string): DeclarationEdit | null {
  const { statement, targets, value } = current;
  if (targets.length < 2 || !allDistinctIdentifiers(targets) || mentions(value, new Set(targets.map((target) => target.text)))) return null;

  const [first, ...rest] = targets;
  const lines = [`${first!.text} = ${text(source, value)}`, ...rest.map((target) => `${target.text} = ${first!.text}`)];
  return { title: 'Split chained assignment', start: statement.startIndex, end: statement.endIndex, text: lines.join(eol + indent) };
}

function splitTuple(source: string, current: Assignment, indent: string, eol: string): DeclarationEdit | null {
  const { statement, targets, value } = current;
  const left = targets[0]!;
  const names = targets.length === 1 && ['pattern_list', 'tuple_pattern'].includes(left.type) ? named(left) : [];
  const values = value.type === 'expression_list' || value.type === 'tuple' ? named(value) : [];
  if (names.length < 2 || names.length !== values.length || !allDistinctIdentifiers(names) || !independent(values, names) ||
    values.some((item) => item.type === 'list_splat')) return null;

  const lines = names.map((name, index) => `${name.text} = ${text(source, values[index]!)}`);
  return { title: 'Split tuple assignment', start: statement.startIndex, end: statement.endIndex, text: lines.join(eol + indent) };
}

// Consecutive single-target assignments on adjacent lines with the same indentation, starting at `first`.
function adjacentRun(source: string, first: Assignment): Assignment[] {
  const run = [first];
  const indent = indentOf(source, first.statement);
  for (let next = parseAssignment(first.statement.nextNamedSibling); next; next = parseAssignment(next.statement.nextNamedSibling)) {
    const previous = run.at(-1)!.statement;
    const gap = source.slice(previous.endIndex, next.statement.startIndex);
    if (gap !== `${gap.startsWith('\r\n') ? '\r\n' : '\n'}${indent}` || indentOf(source, next.statement) !== indent) break;
    run.push(next);
  }
  return run;
}

function joinChain(source: string, run: Assignment[]): DeclarationEdit | null {
  const [first, ...rest] = run;
  if (first!.targets.length !== 1 || first!.value.type === 'assignment') return null;

  const names = [first!.targets[0]!.text];
  const chained: Assignment[] = [];
  for (const next of rest) {
    const [target] = next.targets;
    const alias = target!.type === 'identifier' && next.targets.length === 1 && next.value.type === 'identifier';
    if (!alias || !names.includes(next.value.text) || names.includes(target!.text)) break;
    names.push(target!.text);
    chained.push(next);
  }
  if (chained.length === 0) return null;
  return {
    title: 'Join assignments into chained assignment',
    start: first!.statement.startIndex,
    end: chained.at(-1)!.statement.endIndex,
    text: `${names.join(' = ')} = ${text(source, first!.value)}`,
  };
}

function joinTuple(source: string, run: Assignment[]): DeclarationEdit | null {
  const members: Assignment[] = [];
  for (const candidate of run) {
    const trial = [...members, candidate];
    const targets = trial.map((item) => item.targets[0]!);
    if (candidate.targets.length !== 1 || !allDistinctIdentifiers(targets) || !independent(trial.map((item) => item.value), targets)) break;
    members.push(candidate);
  }
  if (members.length < 2) return null;

  const values = members.map((item) => (item.value.type === 'expression_list' ? `(${text(source, item.value)})` : text(source, item.value)));
  return {
    title: 'Join assignments into tuple assignment',
    start: members[0]!.statement.startIndex,
    end: members.at(-1)!.statement.endIndex,
    text: `${members.map((item) => item.targets[0]!.text).join(', ')} = ${values.join(', ')}`,
  };
}

// Splits `a = b = v` / `a, b = 1, 2` and joins adjacent simple assignments back, when evaluation order is unchanged.
export function planSplitJoinDeclaration(root: Node, source: string, offset: number, eol: string): DeclarationEdit[] {
  const statement = nodeStartingLine(root, source, offset, 'expression_statement');
  const current = parseAssignment(statement);
  if (!current || !/^[ \t]*(#.*)?$/.test(source.slice(statement!.endIndex, lineEnd(source, statement!.endIndex)))) return [];

  const indent = indentOf(source, statement!);
  if (!/^[ \t]*$/.test(indent)) return [];
  const run = adjacentRun(source, current);
  return [
    splitChain(source, current, indent, eol),
    splitTuple(source, current, indent, eol),
    joinChain(source, run),
    joinTuple(source, run),
  ].filter((edit): edit is DeclarationEdit => edit !== null);
}
