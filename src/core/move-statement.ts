import type { Node } from 'web-tree-sitter';

export interface MoveStatementPlan {
  readonly start: number;
  readonly end: number;
  readonly newText: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

interface Unit {
  start: number;
  end: number;
  startRow: number;
  endRow: number;
  readonly statement: Node;
}

const CONTAINERS = new Set(['block', 'module']);
const BODY_OWNERS = new Set(['function_definition', 'class_definition']);

// Groups each statement with its directly attached leading comments and same-line trailing comment.
function buildUnits(container: Node): Unit[] {
  const units: Unit[] = [];
  const comments: Node[] = [];
  for (const child of container.namedChildren.filter((node): node is Node => node !== null)) {
    if (child.type === 'comment') {
      const last = units.at(-1);
      if (last && child.startPosition.row === last.endRow) {
        last.end = child.endIndex;
      } else {
        comments.push(child);
      }
      continue;
    }
    let first: Node = child;
    for (const comment of comments.reverse()) {
      if (comment.endPosition.row !== first.startPosition.row - 1 ||
        comment.startPosition.column !== child.startPosition.column) break;
      first = comment;
    }
    comments.length = 0;
    units.push({
      start: first.startIndex, end: child.endIndex,
      startRow: first.startPosition.row, endRow: child.endPosition.row, statement: child,
    });
  }
  return units;
}

function isDocstring(container: Node, unit: Unit, index: number): boolean {
  if (index !== 0 || unit.statement.type !== 'expression_statement') return false;
  if (container.type !== 'module' && !BODY_OWNERS.has(container.parent?.type ?? '')) return false;
  return unit.statement.namedChildCount === 1 && unit.statement.namedChild(0)?.type === 'string';
}

export function planMoveStatement(
  root: Node, text: string, start: number, end: number, direction: 'up' | 'down',
): MoveStatementPlan | null {
  if (start === end) {
    while (text[start] === ' ' || text[start] === '\t') start++;
    end = start;
  } else {
    while (start < end && /\s/.test(text[start]!)) start++;
    while (end > start && /\s/.test(text[end - 1]!)) end--;
    if (start >= end) return null;
  }

  let node: Node | null = root.descendantForIndex(start, Math.max(start, end - 1));
  for (; node; node = node.parent) {
    if (!CONTAINERS.has(node.type)) continue;
    const units = buildUnits(node);
    const index = units.findIndex((unit) => unit.start <= start && end <= unit.end);
    if (index < 0) continue;
    const other = index + (direction === 'up' ? -1 : 1);
    const selected = units[index]!;
    const neighbor = units[other];
    if (!neighbor) return null;
    const [upper, lower] = direction === 'up' ? [neighbor, selected] : [selected, neighbor];
    if (selected.statement.hasError || neighbor.statement.hasError || lower.startRow <= upper.endRow || isDocstring(node, selected, index) || isDocstring(node, neighbor, other)) {
      return null;
    }
    const upperText = text.slice(upper.start, upper.end);
    const lowerText = text.slice(lower.start, lower.end);
    const gap = text.slice(upper.end, lower.start);
    const unitStart = direction === 'up' ? upper.start : upper.start + lowerText.length + gap.length;
    return {
      start: upper.start,
      end: lower.end,
      newText: lowerText + gap + upperText,
      selectionStart: unitStart + start - selected.start,
      selectionEnd: unitStart + end - selected.start,
    };
  }
  return null;
}
