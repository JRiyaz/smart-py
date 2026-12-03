import type { Node } from 'web-tree-sitter';
import type { QualityIssue } from './quality-tools.js';

export interface ComplexityThresholds {
  /** A limit of 0 disables that check. */
  readonly cognitive: number;
  readonly cyclomatic: number;
  readonly parameters: number;
  readonly statements: number;
}

export interface FunctionMetrics {
  readonly name: string;
  readonly nameStart: number;
  readonly nameEnd: number;
  readonly cognitive: number;
  readonly cyclomatic: number;
  readonly parameters: number;
  readonly statements: number;
}

const NESTING_STRUCTURES = new Set([
  'if_statement', 'for_statement', 'while_statement', 'except_clause', 'except_group_clause', 'match_statement',
  'conditional_expression',
]);
const CYCLOMATIC_BRANCHES = new Set([
  'if_statement', 'elif_clause', 'for_statement', 'while_statement', 'except_clause', 'except_group_clause',
  'conditional_expression', 'boolean_operator', 'for_in_clause', 'if_clause', 'assert_statement',
]);
const PARAMETER_TYPES = new Set([
  'identifier', 'typed_parameter', 'default_parameter', 'typed_default_parameter', 'list_splat_pattern',
  'dictionary_splat_pattern',
]);
const SEPARATE_SCOPES = new Set(['function_definition', 'class_definition']);
const WILDCARD_CASE = /^case\s+_\s*:/;

function namedChildren(node: Node | null): Node[] {
  return node?.namedChildren.filter((child): child is Node => child !== null) ?? [];
}

// Sonar-style cognitive complexity; nested defs and classes are measured as their own functions.
function cognitiveComplexity(body: Node): number {
  let total = 0;
  const visit = (node: Node, nesting: number): void => {
    if (SEPARATE_SCOPES.has(node.type)) return;
    switch (node.type) {
      case 'lambda':
        visitChildren(node, nesting + 1);
        return;
      case 'elif_clause':
        total += 1;
        break;
      case 'else_clause':
        if (node.parent && node.parent.type !== 'try_statement') total += 1;
        break;
      case 'boolean_operator': {
        const parent = node.parent;
        const operator = node.childForFieldName('operator')?.type;
        if (parent?.type !== 'boolean_operator' || parent.childForFieldName('operator')?.type !== operator) total += 1;
        break;
      }
      default:
        if (NESTING_STRUCTURES.has(node.type)) {
          total += 1 + nesting;
          const condition = node.childForFieldName('condition');
          for (const child of namedChildren(node)) visit(child, child.id === condition?.id ? nesting : nesting + 1);
          return;
        }
    }
    visitChildren(node, nesting);
  };
  const visitChildren = (node: Node, nesting: number): void => {
    for (const child of namedChildren(node)) visit(child, nesting);
  };
  visitChildren(body, 0);
  return total;
}

function cyclomaticComplexity(body: Node): number {
  let total = 1;
  const visit = (node: Node): void => {
    if (SEPARATE_SCOPES.has(node.type)) return;
    if (CYCLOMATIC_BRANCHES.has(node.type) || (node.type === 'case_clause' && !WILDCARD_CASE.test(node.text))) total++;
    for (const child of namedChildren(node)) visit(child);
  };
  visit(body);
  return total;
}

function statementCount(body: Node): number {
  let total = 0;
  const visit = (node: Node): void => {
    if (SEPARATE_SCOPES.has(node.type)) return;
    for (const child of namedChildren(node)) {
      if (node.type === 'block' && child.type !== 'comment') total++;
      visit(child);
    }
  };
  visit(body);
  return total;
}

function parameterCount(fn: Node): number {
  const parameters = namedChildren(fn.childForFieldName('parameters')).filter(({ type }) => PARAMETER_TYPES.has(type));
  const first = parameters[0];
  return parameters.length - (first?.type === 'identifier' && (first.text === 'self' || first.text === 'cls') ? 1 : 0);
}

export function collectFunctionMetrics(root: Node): FunctionMetrics[] {
  const metrics: FunctionMetrics[] = [];
  const visit = (node: Node): void => {
    if (node.type === 'function_definition') {
      const name = node.childForFieldName('name');
      const body = node.childForFieldName('body');
      if (name && body) {
        metrics.push({
          name: name.text,
          nameStart: name.startIndex,
          nameEnd: name.endIndex,
          cognitive: cognitiveComplexity(body),
          cyclomatic: cyclomaticComplexity(body),
          parameters: parameterCount(node),
          statements: statementCount(body),
        });
      }
    }
    for (const child of namedChildren(node)) visit(child);
  };
  visit(root);
  return metrics;
}

function lineColumn(text: string, offset: number): { line: number; column: number } {
  let line = 0;
  let lineStart = 0;
  for (let index = text.indexOf('\n'); index !== -1 && index < offset; index = text.indexOf('\n', index + 1)) {
    line++;
    lineStart = index + 1;
  }
  return { line, column: offset - lineStart };
}

export function findComplexityIssues(root: Node, thresholds: ComplexityThresholds): QualityIssue[] {
  const issues: QualityIssue[] = [];
  const text = root.text;
  for (const fn of collectFunctionMetrics(root)) {
    const checks = [
      ['PCL-COGNITIVE', 'Cognitive complexity', fn.cognitive, thresholds.cognitive],
      ['PCL-CYCLOMATIC', 'Cyclomatic complexity', fn.cyclomatic, thresholds.cyclomatic],
      ['PCL-PARAMETERS', 'Parameter count', fn.parameters, thresholds.parameters],
      ['PCL-STATEMENTS', 'Statement count', fn.statements, thresholds.statements],
    ] as const;
    for (const [code, label, value, limit] of checks) {
      if (limit <= 0 || value <= limit) continue;
      const start = lineColumn(text, fn.nameStart);
      issues.push({
        source: 'complexity',
        code,
        message: `${label} of "${fn.name}" is ${value} (allowed ${limit}).`,
        severity: 'warning',
        line: start.line,
        column: start.column,
        endLine: start.line,
        endColumn: start.column + (fn.nameEnd - fn.nameStart),
      });
    }
  }
  return issues;
}
