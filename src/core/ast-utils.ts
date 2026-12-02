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
  readonly baseClasses: readonly string[];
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

function extractDecorators(definitionOrDecoratedNode: Node): string[] {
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
    const superclassesNode = classNode.childForFieldName('superclasses');
    const baseClasses: string[] = [];
    if (superclassesNode) {
      for (const arg of superclassesNode.namedChildren) {
        if (arg && arg.type !== 'keyword_argument') {
          const tail = arg.text.split('.').at(-1)?.trim();
          if (tail) baseClasses.push(tail);
        }
      }
    }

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
      baseClasses,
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

export function collectInheritedMethods(
  rootNode: Node,
  baseClasses: readonly string[],
  alreadyDefined: ReadonlySet<string>,
): InheritedMethodSignature[] {
  if (baseClasses.length === 0) {
    return [];
  }

  const classMap = new Map<string, Node>();
  for (const node of rootNode.descendantsOfType('class_definition')) {
    const name = node?.childForFieldName('name')?.text;
    if (node && name) {
      classMap.set(name, node);
    }
  }

  const visitedClasses = new Set<string>();
  const seenMethods = new Set<string>(alreadyDefined);
  const queue = [...baseClasses];
  const results: InheritedMethodSignature[] = [];

  while (queue.length > 0) {
    const baseName = queue.shift()!;
    if (visitedClasses.has(baseName)) continue;
    visitedClasses.add(baseName);

    const baseNode = classMap.get(baseName);
    if (!baseNode) continue;

    // Enqueue transitive parents
    const parentSupers = baseNode.childForFieldName('superclasses');
    if (parentSupers) {
      for (const sup of parentSupers.namedChildren) {
        const supName = sup?.text.split('.').at(-1)?.trim();
        if (supName && !visitedClasses.has(supName)) {
          queue.push(supName);
        }
      }
    }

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

export function collectLocalDictKeys(rootNode: Node, dictName: string): string[] {
  const keys = new Set<string>();

  // 1. Inspect `dictName = {"a": 1, "b": 2}` and `dictName = dict(a=1, b=2)`
  for (const assign of rootNode.descendantsOfType('assignment')) {
    const left = assign?.childForFieldName('left');
    const right = assign?.childForFieldName('right');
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

    // 2. Inspect subscript mutations `dictName["new_key"] = ...`
    if (left?.type === 'subscript') {
      const val = left.childForFieldName('value');
      const sub = left.childForFieldName('subscript');
      if (val?.text === dictName && sub) {
        const keyVal = unquoteStringNode(sub);
        if (keyVal) keys.add(keyVal);
      }
    }
  }

  return [...keys];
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
