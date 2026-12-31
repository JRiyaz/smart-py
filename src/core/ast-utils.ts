import type { Node, Point } from 'web-tree-sitter';
import type { PythonAstEngine } from './parser.js';
import { detectIndentUnit, getLineIndentation } from './text-utils.js';

const POSTFIX_SENTINEL = '__pycharm_lite_attr__';
const POSTFIX_LINE_SUFFIX_RE = /(?<!\.)\.([A-Za-z_]\w*)?$/;
const FLOAT_DOT_RE = /\d\.([A-Za-z_]\w*)?$/;

export interface PostfixTargetContext {
  readonly exprText: string;
  readonly exprNodeType: string;
  readonly typedPrefix: string;
  readonly startPosition: Point;
  readonly endPosition: Point;
  readonly lineIndentation: string;
  readonly indentUnit: string;
  readonly isStandaloneStatement: boolean;
}

export interface FunctionParamInfo {
  readonly name: string;
  readonly rawText: string;
  readonly hasDefault: boolean;
  readonly isVariadic: boolean;
  readonly isPositionalOnly: boolean;
  readonly isKeywordOnly: boolean;
}

export interface EnclosingClassInfo {
  readonly name: string;
  readonly startIndex: number;
  readonly baseClasses: readonly string[] | null;
  readonly existingMethods: ReadonlySet<string>;
}

export interface EnclosingFunctionInfo {
  readonly name: string;
  readonly isAsync: boolean;
  readonly decorators: readonly string[];
  readonly params: readonly FunctionParamInfo[];
  readonly existingSelfAttrs: ReadonlySet<string>;
  readonly defLineRow: number;
  readonly bodyInsertRow: number;
  readonly bodyIndent: string;
}

export interface MethodScopeContext {
  readonly enclosingClass: EnclosingClassInfo | null;
  readonly enclosingFunction: EnclosingFunctionInfo | null;
  readonly receiverKind: 'self' | 'cls' | null;
  readonly activeDecorators: readonly string[];
}

export interface InheritedMethodSignature {
  readonly name: string;
  readonly baseClassName: string;
  readonly isAsync: boolean;
  readonly paramsText: string;
  readonly forwardedArgsText: string;
  readonly returnAnnotation: string | null;
}

export interface PythonStringInfo {
  readonly prefix: string;
  readonly quote: string;
  readonly fullText: string;
  readonly contentText: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly startPosition: Point;
  readonly endPosition: Point;
}

const STATEMENT_CONTAINERS = new Set<string>([
  'expression_statement',
  'module',
  'block',
]);

/**
 * Uses sanitized AST parsing to extract the exact Python expression preceding `.postfix`
 * (including multiline calls, subscripts, and reserved Python keywords such as `.return`, `.if`, `.for`).
 */
export async function extractPostfixTarget(
  engine: PythonAstEngine,
  sourceText: string,
  row: number,
  column: number,
  document?: { readonly uri: string; readonly version: number },
): Promise<PostfixTargetContext | null> {
  const lines = sourceText.split(/\r?\n/);
  const currentLine = lines[row];
  if (currentLine === undefined) {
    return null;
  }

  const linePrefix = currentLine.slice(0, column);
  if (FLOAT_DOT_RE.test(linePrefix)) {
    return null;
  }

  const match = POSTFIX_LINE_SUFFIX_RE.exec(linePrefix);
  if (!match) {
    return null;
  }

  const typedPrefix = match[1] ?? '';
  const dotColumn = column - typedPrefix.length - 1;
  if (dotColumn <= 0) {
    return null;
  }

  // Ignore bare imports `from .foo` or whitespace before dot unless multiline chain
  const beforeDotTrimmed = linePrefix.slice(0, dotColumn).trim();
  if (/^(?:from|import)\b/.test(beforeDotTrimmed)) {
    return null;
  }

  // Replace `.typedPrefix` with `.__pycharm_lite_attr__` so keywords like `.return` / `.if` parse cleanly
  const patchedLine = `${currentLine.slice(0, dotColumn)}.${POSTFIX_SENTINEL}${currentLine.slice(column)}`;
  const patchedLines = [...lines];
  patchedLines[row] = patchedLine;
  const lineEnding = sourceText.includes('\r\n') ? '\r\n' : '\n';
  const patchedSource = patchedLines.join(lineEnding);

  const read = (root: Node) =>
    readPostfixTarget(root, row, column, dotColumn, typedPrefix, currentLine, sourceText);
  if (document) {
    return engine.readDocument(
      document.uri, document.version, patchedSource, (tree) => read(tree.rootNode), 'postfix',
    );
  }
  const tree = await engine.parseTransient(patchedSource);
  if (!tree) {
    return null;
  }

  try {
    return read(tree.rootNode);
  } finally {
    tree.delete();
  }
}

function readPostfixTarget(
  root: Node,
  row: number,
  column: number,
  dotColumn: number,
  typedPrefix: string,
  currentLine: string,
  sourceText: string,
): PostfixTargetContext | null {
  const sentinelPoint: Point = { row, column: dotColumn + 1 };
  const leaf = root.descendantForPosition(sentinelPoint);
  if (!leaf || leaf.type === 'comment') {
    return null;
  }

  // Ensure cursor is not inside a string literal
  let cursorCheck: Node | null = leaf;
  while (cursorCheck) {
    if (cursorCheck.type === 'string_content' || cursorCheck.type === 'interpolation') {
      if (cursorCheck.startPosition.row < row || cursorCheck.startPosition.column <= dotColumn) {
        if (cursorCheck.endPosition.row > row || cursorCheck.endPosition.column > dotColumn) {
          return null;
        }
      }
    }
    cursorCheck = cursorCheck.parent;
  }

  let attrNode: Node | null = leaf;
  while (attrNode && attrNode.type !== 'attribute') {
    attrNode = attrNode.parent;
  }

  const objectNode = attrNode?.childForFieldName('object');
  const attrField = attrNode?.childForFieldName('attribute');
  if (!attrNode || !objectNode || attrField?.text !== POSTFIX_SENTINEL) {
    return null;
  }

  const exprText = objectNode.text.trim();
  if (!exprText) {
    return null;
  }

  const parentType = attrNode.parent?.type ?? '';
  const isStandaloneStatement = STATEMENT_CONTAINERS.has(parentType);

  return {
    exprText,
    exprNodeType: objectNode.type,
    typedPrefix,
    startPosition: objectNode.startPosition,
    endPosition: { row, column },
    lineIndentation: getLineIndentation(currentLine),
    indentUnit: detectIndentUnit(sourceText),
    isStandaloneStatement,
  };
}

export function extractDecorators(definitionOrDecoratedNode: Node): string[] {
  const parent = definitionOrDecoratedNode.parent;
  const target = parent?.type === 'decorated_definition' ? parent : definitionOrDecoratedNode;
  if (target.type !== 'decorated_definition') {
    return [];
  }

  const decorators: string[] = [];
  for (const child of target.namedChildren) {
    if (child?.type === 'decorator') {
      decorators.push(child.text.replace(/^@/, '').trim());
    }
  }
  return decorators;
}

function parseFunctionParams(paramsNode: Node | null): FunctionParamInfo[] {
  if (!paramsNode) {
    return [];
  }

  const children = paramsNode.namedChildren;
  const positionalSeparator = children.findIndex((child) => child?.type === 'positional_separator');
  const results: FunctionParamInfo[] = [];
  let keywordOnly = false;
  for (const [index, child] of children.entries()) {
    if (!child) continue;
    const flags = { isPositionalOnly: index < positionalSeparator, isKeywordOnly: keywordOnly };
    switch (child.type) {
      case 'keyword_separator':
        keywordOnly = true;
        break;
      case 'identifier':
        results.push({
          ...flags,
          name: child.text,
          rawText: child.text,
          hasDefault: false,
          isVariadic: false,
        });
        break;
      case 'typed_parameter': {
        const firstNamed = child.firstNamedChild;
        const isVariadic =
          firstNamed?.type === 'list_splat_pattern' || firstNamed?.type === 'dictionary_splat_pattern';
        const ident = isVariadic ? firstNamed?.firstNamedChild : firstNamed;
        if (ident) {
          results.push({
            ...flags,
            name: ident.text,
            rawText: child.text,
            hasDefault: false,
            isVariadic,
          });
        }
        keywordOnly ||= firstNamed?.type === 'list_splat_pattern';
        break;
      }
      case 'default_parameter':
      case 'typed_default_parameter': {
        const nameNode = child.childForFieldName('name');
        if (nameNode) {
          results.push({
            ...flags,
            name: nameNode.text,
            rawText: child.text,
            hasDefault: true,
            isVariadic: false,
          });
        }
        break;
      }
      case 'list_splat_pattern':
      case 'dictionary_splat_pattern': {
        const inner = child.firstNamedChild;
        if (inner) {
          results.push({
            ...flags,
            name: inner.text,
            rawText: child.text,
            hasDefault: false,
            isVariadic: true,
          });
        }
        keywordOnly ||= child.type === 'list_splat_pattern';
        break;
      }
    }
  }
  return results;
}

function isAsyncFunction(fnNode: Node): boolean {
  return fnNode.firstChild?.type === 'async';
}

/** Builds call-site arguments (`a, b=b, *args, **kwargs`) that forward the given parameters. */
export function buildForwardedArgs(params: readonly FunctionParamInfo[]): string {
  const hasPositionalSplat = params.some((p) => p.isVariadic && !p.rawText.startsWith('**'));
  return params
    .map((p) => {
      if (p.rawText.startsWith('**')) return `**${p.name}`;
      if (p.rawText.startsWith('*')) return `*${p.name}`;
      return p.isKeywordOnly || (p.hasDefault && !p.isPositionalOnly && !hasPositionalSplat)
        ? `${p.name}=${p.name}`
        : p.name;
    })
    .join(', ');
}

function collectAssignedSelfAttributes(funcBodyNode: Node | null, receiverName: string): Set<string> {
  const attrs = new Set<string>();
  if (!funcBodyNode) {
    return attrs;
  }

  const assignments = funcBodyNode.descendantsOfType('assignment');
  for (const assignNode of assignments) {
    const left = assignNode?.childForFieldName('left');
    if (left?.type === 'attribute') {
      const obj = left.childForFieldName('object');
      const attr = left.childForFieldName('attribute');
      if (obj?.text === receiverName && attr?.text) {
        attrs.add(attr.text);
      }
    }
  }
  return attrs;
}

function getLocalBaseNames(klass: Node): readonly string[] | null {
  const bases: string[] = [];
  for (const arg of klass.childForFieldName('superclasses')?.namedChildren ?? []) {
    if (!arg || arg.type === 'comment') continue;
    if (arg.type !== 'identifier') return null;
    bases.push(arg.text);
  }
  return new Set(bases).size === bases.length ? bases : null;
}

export function resolveMethodScopeContext(
  rootNode: Node,
  sourceText: string,
  row: number,
  column: number,
): MethodScopeContext {
  const lines = sourceText.split(/\r?\n/);
  const indentUnit = detectIndentUnit(sourceText);
  const probeCol = Math.max(0, column - 1);
  let current: Node | null = rootNode.descendantForPosition({ row, column: probeCol });

  let funcNode: Node | null = null;
  let classNode: Node | null = null;

  while (current) {
    if (!funcNode && current.type === 'function_definition') {
      funcNode = current;
    } else if (!classNode && current.type === 'class_definition') {
      classNode = current;
    }
    current = current.parent;
  }

  // Indentation-based fallback when typing an incomplete statement (e.g. `    def `) at block end
  const cursorIndentLen = getLineIndentation(lines[row] ?? '').length;
  if (cursorIndentLen > 0 && (!classNode || !funcNode)) {
    let maxAllowedIndent = cursorIndentLen;
    for (let scanRow = row - 1; scanRow >= 0; scanRow--) {
      const candidateLine = lines[scanRow] ?? '';
      const trimmed = candidateLine.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        continue;
      }
      const lineIndentLen = getLineIndentation(candidateLine).length;
      if (lineIndentLen < maxAllowedIndent) {
        maxAllowedIndent = lineIndentLen;
        let headerAnc: Node | null = rootNode.descendantForPosition({
          row: scanRow,
          column: lineIndentLen,
        });
        while (headerAnc) {
          if (!funcNode && headerAnc.type === 'function_definition' && headerAnc.startPosition.row === scanRow) {
            funcNode = headerAnc;
          } else if (!classNode && headerAnc.type === 'class_definition' && headerAnc.startPosition.row === scanRow) {
            classNode = headerAnc;
          }
          headerAnc = headerAnc.parent;
        }
        if (lineIndentLen === 0) {
          break;
        }
      }
    }
  }

  // Check decorators directly above the current line (e.g., user typed `@classmethod\n    def `)
  const activeDecorators: string[] = [];
  for (let scanRow = row - 1; scanRow >= 0; scanRow--) {
    const trimmed = lines[scanRow]?.trim() ?? '';
    if (!trimmed) continue;
    if (trimmed.startsWith('@')) {
      activeDecorators.unshift(trimmed.slice(1).trim());
    } else {
      break;
    }
  }

  let enclosingClass: EnclosingClassInfo | null = null;
  if (classNode) {
    const className = classNode.childForFieldName('name')?.text ?? '';

    const existingMethods = new Set<string>();
    const classBody = classNode.childForFieldName('body');
    if (classBody) {
      for (const stmt of classBody.namedChildren) {
        const fn =
          stmt?.type === 'function_definition'
            ? stmt
            : stmt?.type === 'decorated_definition'
              ? stmt.namedChildren.find((c) => c?.type === 'function_definition')
              : null;
        const fnName = fn?.childForFieldName('name')?.text;
        if (fnName) {
          existingMethods.add(fnName);
        }
      }
    }

    enclosingClass = {
      name: className,
      startIndex: classNode.startIndex,
      baseClasses: classNode.parent?.type === 'module' ? getLocalBaseNames(classNode) : null,
      existingMethods,
    };
  }

  let enclosingFunction: EnclosingFunctionInfo | null = null;
  if (funcNode) {
    const fnName = funcNode.childForFieldName('name')?.text ?? '';
    const isAsync = isAsyncFunction(funcNode);
    const decorators = extractDecorators(funcNode);
    const params = parseFunctionParams(funcNode.childForFieldName('parameters'));
    const receiverName = params[0]?.name ?? 'self';
    const bodyNode = funcNode.childForFieldName('body');
    const existingSelfAttrs = collectAssignedSelfAttributes(bodyNode, receiverName);

    const defLineRow = funcNode.startPosition.row;
    const defIndent = getLineIndentation(lines[defLineRow] ?? '');
    const firstStmt = bodyNode?.firstNamedChild;
    const bodyIndent = firstStmt
      ? getLineIndentation(lines[firstStmt.startPosition.row] ?? '')
      : `${defIndent}${indentUnit}`;

    // Skip docstring if first statement in body is a string expression_statement
    let bodyInsertRow = firstStmt ? firstStmt.startPosition.row : defLineRow + 1;
    if (firstStmt?.type === 'expression_statement' && firstStmt.firstNamedChild?.type === 'string') {
      bodyInsertRow = firstStmt.endPosition.row + 1;
    }

    enclosingFunction = {
      name: fnName,
      isAsync,
      decorators,
      params,
      existingSelfAttrs,
      defLineRow,
      bodyInsertRow,
      bodyIndent,
    };
  }

  const combinedDecorators = [...(enclosingFunction?.decorators ?? []), ...activeDecorators];
  let receiverKind: 'self' | 'cls' | null = null;
  if (enclosingClass) {
    if (combinedDecorators.some((d) => d === 'staticmethod' || d.startsWith('staticmethod('))) {
      receiverKind = null;
    } else if (combinedDecorators.some((d) => d === 'classmethod' || d.startsWith('classmethod('))) {
      receiverKind = 'cls';
    } else {
      receiverKind = 'self';
    }
  }

  return {
    enclosingClass,
    enclosingFunction,
    receiverKind,
    activeDecorators,
  };
}

function mergeMethodResolutionOrder(sequences: readonly (readonly Node[])[]): Node[] | null {
  const remaining = sequences.map((sequence) => [...sequence]);
  const order: Node[] = [];
  while (remaining.some((sequence) => sequence.length > 0)) {
    // C3 can take a head only when no other sequence requires a class to precede it.
    const next = remaining.map(([head]) => head).find((head) =>
      head && remaining.every((sequence) => !sequence.slice(1).some((node) => node.id === head.id)),
    );
    if (!next) return null;
    order.push(next);
    for (const sequence of remaining) {
      if (sequence[0]?.id === next.id) sequence.shift();
    }
  }
  return order;
}

export function collectInheritedMethods(
  rootNode: Node,
  baseClasses: readonly string[] | null,
  alreadyDefined: ReadonlySet<string>,
  before = rootNode.endIndex,
): InheritedMethodSignature[] {
  if (!baseClasses?.length) {
    return [];
  }

  const classMap = new Map<string, Node | null>();
  for (const statement of rootNode.namedChildren) {
    if (!statement || statement.startIndex >= before) continue;
    const klass = statement.type === 'decorated_definition' ? statement.childForFieldName('definition') : statement;
    if (klass?.type !== 'class_definition') continue;
    const name = klass.childForFieldName('name')?.text;
    if (name) classMap.set(name, classMap.has(name) || statement !== klass ? null : klass);
  }
  const memo = new Map<number, readonly Node[]>();
  function resolve(names: readonly string[], cutoff: number): Node[] | null {
    const bases: Node[] = [];
    const parents: (readonly Node[])[] = [];
    for (const name of names) {
      const base = classMap.get(name);
      if (!base || base.startIndex >= cutoff) return null;
      let order = memo.get(base.id);
      if (!order) {
        const ancestors = getLocalBaseNames(base);
        const inherited = ancestors && resolve(ancestors, base.startIndex);
        if (!inherited) return null;
        order = [base, ...inherited];
        memo.set(base.id, order);
      }
      bases.push(base);
      parents.push(order);
    }
    return mergeMethodResolutionOrder([...parents, bases]);
  }
  const order = resolve(baseClasses, before);
  if (!order) return [];
  const seenMethods = new Set<string>(alreadyDefined);
  const results: InheritedMethodSignature[] = [];

  for (const baseNode of order) {
    const baseName = baseNode.childForFieldName('name')!.text;
    const body = baseNode.childForFieldName('body');
    if (!body) continue;

    for (const stmt of body.namedChildren) {
      const fn =
        stmt?.type === 'function_definition'
          ? stmt
          : stmt?.type === 'decorated_definition'
            ? stmt.namedChildren.find((c) => c?.type === 'function_definition')
            : null;
      if (!fn) continue;

      const methodName = fn.childForFieldName('name')?.text;
      if (!methodName || seenMethods.has(methodName)) continue;
      seenMethods.add(methodName);

      const paramsNode = fn.childForFieldName('parameters');
      const rawParamsText = paramsNode?.text.slice(1, -1).trim() ?? 'self';
      const parsedParams = parseFunctionParams(paramsNode);
      const nonReceiverParams = parsedParams.filter(
        (p, idx) => !(idx === 0 && (p.name === 'self' || p.name === 'cls')),
      );

      const returnTypeNode = fn.childForFieldName('return_type');
      results.push({
        name: methodName,
        baseClassName: baseName,
        isAsync: isAsyncFunction(fn),
        paramsText: rawParamsText,
        forwardedArgsText: buildForwardedArgs(nonReceiverParams),
        returnAnnotation: returnTypeNode?.text ?? null,
      });
    }
  }

  return results;
}

function unquoteStringNode(strNode: Node): string | null {
  if (strNode.type !== 'string') return null;
  const contentNode = strNode.namedChildren.find((c) => c?.type === 'string_content');
  if (contentNode) {
    return contentNode.text;
  }
  const raw = strNode.text.replace(/^[rRuUbBfF]+/, '');
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    return raw.slice(1, -1);
  }
  return null;
}

const DICT_SCOPES = new Set([
  'module', 'function_definition', 'class_definition', 'lambda',
  'list_comprehension', 'set_comprehension', 'dictionary_comprehension', 'generator_expression',
]);

function dictScope(node: Node | null): Node | null {
  while (node && !DICT_SCOPES.has(node.type)) node = node.parent;
  return node;
}

export function collectLocalDictKeys(rootNode: Node, dictName: string, offset: number): string[] {
  const keys = new Set<string>();
  let scope: Node | null = dictScope(rootNode.descendantForIndex(offset)) ?? rootNode;
  while (scope && ['module', 'function_definition', 'class_definition'].includes(scope.type)) {
    const result = readDictScope(scope, dictName, offset);
    for (const key of result.keys) keys.add(key);
    if (result.bound || scope.type === 'module') break;
    scope = dictScope(scope.parent);
    // Class namespaces are not visible as unqualified names in nested scopes.
    while (scope?.type === 'class_definition') scope = dictScope(scope.parent);
  }
  return [...keys];
}

function readDictScope(scope: Node, dictName: string, offset: number): { keys: Set<string>; bound: boolean } {
  const keys = new Set<string>();
  let bound = parseFunctionParams(scope.childForFieldName('parameters')).some(({ name }) => name === dictName);
  for (const assign of scope.descendantsOfType(['assignment', 'augmented_assignment', 'global_statement', 'nonlocal_statement'])) {
    if (!assign || dictScope(assign)?.id !== scope.id) continue;
    if (assign.type === 'global_statement' || assign.type === 'nonlocal_statement') {
      if (assign.namedChildren.some((name) => name?.text === dictName)) return { keys: new Set(), bound: true };
      continue;
    }
    const left = assign.childForFieldName('left');
    const right = assign.childForFieldName('right');
    if (left?.text === dictName) bound = true;
    if (assign.startIndex >= offset || assign.type !== 'assignment') continue;
    if (left?.text === dictName && right) {
      if (right.type === 'dictionary') {
        for (const pair of right.namedChildren) {
          if (pair?.type === 'pair') {
            const keyNode = pair.childForFieldName('key');
            const keyVal = keyNode ? unquoteStringNode(keyNode) : null;
            if (keyVal) keys.add(keyVal);
          }
        }
      } else if (right.type === 'call' && right.childForFieldName('function')?.text === 'dict') {
        const args = right.childForFieldName('arguments');
        if (args) {
          for (const arg of args.namedChildren) {
            if (arg?.type === 'keyword_argument') {
              const keyIdent = arg.childForFieldName('name')?.text;
              if (keyIdent) keys.add(keyIdent);
            }
          }
        }
      }
    }

    if (left?.type === 'subscript') {
      const val = left.childForFieldName('value');
      const sub = left.childForFieldName('subscript');
      if (val?.text === dictName && sub) {
        const keyVal = unquoteStringNode(sub);
        if (keyVal) keys.add(keyVal);
      }
    }
  }

  return { keys, bound };
}

export function collectKnownIdentifiers(rootNode: Node, excludeRange?: { startIndex: number; endIndex: number }): Set<string> {
  const identifiers = new Set<string>();
  for (const ident of rootNode.descendantsOfType('identifier')) {
    if (!ident) continue;
    if (
      excludeRange &&
      ident.startIndex >= excludeRange.startIndex &&
      ident.endIndex <= excludeRange.endIndex
    ) {
      continue;
    }
    identifiers.add(ident.text);
  }
  return identifiers;
}

export function findStringNodeAtOffset(rootNode: Node, offset: number): PythonStringInfo | null {
  let current: Node | null = rootNode.descendantForIndex(offset);
  while (current && current.type !== 'string') {
    current = current.parent;
  }
  if (!current) {
    return null;
  }

  const startNode = current.children.find((c) => c?.type === 'string_start') ?? null;
  const endNode = current.children.find((c) => c?.type === 'string_end') ?? null;
  const fullStart = startNode?.text ?? '';
  const quoteMatch = /('''|"""|'|")$/.exec(fullStart);
  if (!quoteMatch?.[1] || !endNode) {
    return null;
  }

  const quote = quoteMatch[1];
  const prefix = fullStart.slice(0, fullStart.length - quote.length);
  const contentStart = startNode ? startNode.endIndex - current.startIndex : prefix.length + quote.length;
  const contentEnd = endNode.startIndex - current.startIndex;

  return {
    prefix,
    quote,
    fullText: current.text,
    contentText: current.text.slice(contentStart, contentEnd),
    startIndex: current.startIndex,
    endIndex: current.endIndex,
    startPosition: current.startPosition,
    endPosition: current.endPosition,
  };
}
