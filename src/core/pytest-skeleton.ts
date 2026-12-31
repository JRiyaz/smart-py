import type { Node } from 'web-tree-sitter';
import type { OffsetEdit } from './refactor-utils.js';

export interface PytestTest {
  readonly owner: string | null;
  readonly name: string;
}

export interface PytestPlan {
  readonly symbol: string;
  readonly tests: readonly PytestTest[];
}

const IMPORTS = new Set(['import_statement', 'import_from_statement', 'future_import_statement']);
const STUB_BODY = 'raise NotImplementedError';

function definitionOf(node: Node): Node | null {
  return node.type === 'decorated_definition' ? node.childForFieldName('definition') : node;
}

function nameOf(node: Node): string {
  return node.childForFieldName('name')!.text;
}

function testName(name: string): string {
  return `test_${name.replace(/^_+|_+$/g, '')}`;
}

function methodsOf(classNode: Node): Node[] {
  return (classNode.childForFieldName('body')?.namedChildren ?? [])
    .flatMap((child) => child ? [definitionOf(child)] : [])
    .filter((node): node is Node => node?.type === 'function_definition');
}

export function planPytestSkeleton(root: Node, offset: number): PytestPlan | null {
  const chain: Node[] = [];
  for (let node = root.descendantForIndex(offset); node; node = node.parent) {
    const definition = definitionOf(node);
    if (definition && (definition.type === 'function_definition' || definition.type === 'class_definition') &&
      chain.at(-1)?.id !== definition.id) chain.push(definition);
  }
  chain.reverse();
  const outer = chain[0];
  if (!outer) return null;
  const symbol = nameOf(outer);
  if (outer.type === 'function_definition') return { symbol, tests: [{ owner: null, name: testName(symbol) }] };

  const owner = `Test${symbol}`;
  const methods = methodsOf(outer);
  const selected = methods.find((method) => method.id === chain[1]?.id);
  const names = selected ? [nameOf(selected)] : methods.map(nameOf).filter((name) => !name.startsWith('_'));
  const tests = [...new Set(names.map(testName))].map((name) => ({ owner, name }));
  return { symbol, tests: tests.length ? tests : [{ owner, name: 'test_init' }] };
}

export function pytestTargetFor(relativePath: string): { readonly testPath: string; readonly module: string } | null {
  const segments = relativePath.split(/[\\/]/);
  const file = segments.pop() ?? '';
  const stem = file.slice(0, -'.py'.length);
  if (!file.endsWith('.py') || /^test_|_test$/.test(stem) || /^tests?$/.test(segments[0] ?? '')) return null;
  const parts = [...(segments[0] === 'src' ? segments.slice(1) : segments), ...(stem === '__init__' ? [] : [stem])];
  if (!parts.length || !parts.every((part) => /^[A-Za-z_]\w*$/.test(part))) return null;
  return { module: parts.join('.'), testPath: `tests/test_${parts.at(-1)}.py` };
}

function renderMethods(names: readonly string[], indent: string, unit: string, eol: string): string {
  return names
    .map((name) => `${indent}def ${name}(self):${eol}${indent}${unit}${STUB_BODY}`)
    .join(eol + eol);
}

function render(tests: readonly PytestTest[], eol: string): string {
  const blocks: string[] = [];
  for (const owner of new Set(tests.map((test) => test.owner))) {
    const names = tests.filter((test) => test.owner === owner).map((test) => test.name);
    blocks.push(...(owner
      ? [`class ${owner}:${eol}${renderMethods(names, '    ', '    ', eol)}`]
      : names.map((name) => `def ${name}():${eol}    ${STUB_BODY}`)));
  }
  return blocks.join(eol + eol + eol);
}

// Returns the edits for the test file, or null when an existing file can't be extended safely.
export function planPytestFile(
  plan: PytestPlan, importModule: string, eol: string, target: { readonly root: Node; readonly source: string } | null,
): OffsetEdit[] | null {
  const importLine = `from ${importModule} import ${plan.symbol}`;
  if (!target) return [{ start: 0, end: 0, text: `${importLine}${eol}${eol}${eol}${render(plan.tests, eol)}${eol}` }];

  const { root, source } = target;
  const children = root.namedChildren.filter((node): node is Node => node !== null);
  const definitions = children.flatMap((child) => definitionOf(child) ?? []);
  const functions = new Set(definitions.filter((node) => node.type === 'function_definition').map(nameOf));
  const classes = new Map(definitions.filter((node) => node.type === 'class_definition').map((node) => [nameOf(node), node]));

  const appended: PytestTest[] = [];
  const edits: OffsetEdit[] = [];
  for (const owner of new Set(plan.tests.map((test) => test.owner))) {
    const tests = plan.tests.filter((test) => test.owner === owner);
    const existing = owner ? classes.get(owner) : undefined;
    if (!owner) {
      appended.push(...tests.filter((test) => !functions.has(test.name)));
    } else if (!existing) {
      appended.push(...tests);
    } else {
      const present = new Set(methodsOf(existing).map(nameOf));
      const missing = tests.filter((test) => !present.has(test.name)).map((test) => test.name);
      if (!missing.length) continue;
      const first = existing.childForFieldName('body')!.namedChild(0)!;
      if (first.startPosition.row === existing.startPosition.row) return null;
      const indent = source.slice(first.startIndex - first.startPosition.column, first.startIndex);
      const unit = indent.includes('\t') ? '\t' : '    ';
      edits.push({ start: existing.endIndex, end: existing.endIndex, text: eol + eol + renderMethods(missing, indent, unit, eol) });
    }
  }
  if (appended.length) {
    const end = source.trimEnd().length;
    edits.push({ start: end, end: source.length, text: `${end ? eol + eol + eol : ''}${render(appended, eol)}${eol}` });
  }
  if (!edits.length) return [];

  const imported = children.some((child) => child.type === 'import_from_statement' &&
    child.childForFieldName('module_name')?.text === importModule && new RegExp(`\\b${plan.symbol}\\b`).test(child.text));
  if (!imported) {
    const lastImport = children.findLast((child) => IMPORTS.has(child.type));
    const docstring = children[0]?.type === 'expression_statement' && children[0].namedChild(0)?.type === 'string'
      ? children[0] : null;
    const anchor = lastImport ?? docstring;
    if (anchor) edits.unshift({ start: anchor.endIndex, end: anchor.endIndex, text: `${lastImport ? eol : eol + eol}${importLine}` });
    else edits.unshift({ start: 0, end: 0, text: `${importLine}${eol}${eol}${eol}` });
  }
  return edits;
}
