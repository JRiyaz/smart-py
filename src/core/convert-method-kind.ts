import type { Node } from 'web-tree-sitter';
import { lineStart, nodeStartingLine, type OffsetEdit } from './refactor-utils.js';

export interface MethodKindEdit extends OffsetEdit {
  readonly title: string;
}

type MethodKind = 'instance' | 'static' | 'class';

interface Replacement {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const DECORATED_KINDS = new Map<string, MethodKind>([['staticmethod', 'static'], ['classmethod', 'class']]);
const RECEIVERS = { instance: 'self', class: 'cls' } as const;
const TITLES: Record<MethodKind, string> = {
  instance: 'Convert to instance method',
  static: 'Convert to static method',
  class: 'Convert to class method',
};
const DECORATORS = { static: '@staticmethod', class: '@classmethod' } as const;
const TARGETS: Record<MethodKind, readonly MethodKind[]> = {
  instance: ['static', 'class'],
  static: ['instance', 'class'],
  class: ['instance', 'static'],
};

function named(node: Node): Node[] {
  return node.namedChildren.filter((child): child is Node => child !== null);
}

function identifiers(node: Node): Node[] {
  return node.descendantsOfType('identifier').filter((id): id is Node => id !== null);
}

function enclosingClassMethod(definition: Node): boolean {
  const owner = definition.parent?.type === 'decorated_definition' ? definition.parent : definition;
  return owner.parent?.type === 'block' && owner.parent.parent?.type === 'class_definition';
}

function currentKind(definition: Node): { kind: MethodKind; decorator: Node | null } | null {
  if (definition.parent?.type !== 'decorated_definition') return { kind: 'instance', decorator: null };
  const decorators = definition.parent.namedChildren.filter((child) => child?.type === 'decorator');
  const decorator = decorators.length === 1 ? decorators[0]! : null;
  const expression = decorator?.namedChildren.length === 1 ? decorator.namedChild(0) : null;
  const kind = expression?.type === 'identifier' ? DECORATED_KINDS.get(expression.text) : undefined;
  return kind ? { kind, decorator } : null;
}

function assemble(source: string, replacements: Replacement[]): OffsetEdit {
  const ordered = replacements.toSorted((a, b) => a.start - b.start);
  const start = ordered[0]!.start;
  const end = Math.max(...ordered.map((item) => item.end));
  let text = '';
  let cursor = start;
  for (const item of ordered) {
    text += source.slice(cursor, item.start) + item.text;
    cursor = item.end;
  }
  return { start, end, text: text + source.slice(cursor, end) };
}

// Receiver params are removed with their comma; null when a comment or odd syntax sits in the way.
function removeReceiver(source: string, parameters: Node, receiver: Node): Replacement | null {
  const next = named(parameters).filter((param) => param.type !== 'comment')[1];
  const end = next?.startIndex ?? parameters.endIndex - 1;
  const gap = source.slice(receiver.endIndex, end);
  return (next ? /^\s*,\s*$/ : /^\s*,?\s*$/).test(gap)
    ? { start: receiver.startIndex, end, text: '' }
    : null;
}

function planConversion(
  source: string,
  definition: Node,
  from: { kind: MethodKind; decorator: Node | null },
  to: MethodKind,
  eol: string,
): MethodKindEdit | null {
  const parameters = definition.childForFieldName('parameters')!;
  const params = named(parameters);
  const first = params[0];
  const replacements: Replacement[] = [];

  if (from.kind !== 'static') {
    const receiver = first?.type === 'identifier' ? first : first?.type === 'typed_parameter' ? first.namedChild(0) : null;
    if (!receiver || receiver.type !== 'identifier') return null;
    const used = identifiers(definition).some((id) => id.startIndex !== receiver.startIndex && (id.text === receiver.text || id.text === 'super'));
    if (used) return null;

    if (to === 'static') {
      const removal = removeReceiver(source, parameters, first!);
      if (!removal) return null;
      replacements.push(removal);
    } else {
      const name = RECEIVERS[to];
      if (first!.type !== 'identifier' || identifiers(definition).some((id) => id.startIndex !== receiver.startIndex && id.text === name)) return null;
      if (receiver.text !== name) replacements.push({ start: receiver.startIndex, end: receiver.endIndex, text: name });
    }
  } else {
    const name = RECEIVERS[to as 'instance' | 'class'];
    if (identifiers(definition).some((id) => id.text === name)) return null;
    replacements.push({ start: first?.startIndex ?? parameters.startIndex + 1, end: first?.startIndex ?? parameters.startIndex + 1, text: first ? `${name}, ` : name });
  }

  const indent = source.slice(lineStart(source, definition.startIndex), definition.startIndex);
  if (!/^[ \t]*$/.test(indent)) return null;
  if (from.decorator) {
    if (!/^\s*$/.test(source.slice(from.decorator.endIndex, definition.startIndex))) return null;
    replacements.push({
      start: from.decorator.startIndex,
      end: to === 'instance' ? definition.startIndex : from.decorator.endIndex,
      text: to === 'instance' ? '' : DECORATORS[to],
    });
  } else if (to !== 'instance') {
    replacements.push({ start: definition.startIndex, end: definition.startIndex, text: `${DECORATORS[to]}${eol}${indent}` });
  }
  return { title: TITLES[to], ...assemble(source, replacements) };
}

// Switches a method between instance, static and class kinds when the receiver is provably unused.
export function planConvertMethodKind(root: Node, source: string, offset: number, eol: string): MethodKindEdit[] {
  const definition = nodeStartingLine(root, source, offset, 'function_definition') ??
    nodeStartingLine(root, source, offset, 'decorated_definition')?.childForFieldName('definition') ?? null;
  const name = definition?.childForFieldName('name')?.text ?? '';
  if (!definition || definition.hasError || !enclosingClassMethod(definition) || /^__.*__$/.test(name)) return [];

  const from = currentKind(definition);
  if (!from) return [];
  return TARGETS[from.kind].flatMap((to) => planConversion(source, definition, from, to, eol) ?? []);
}
