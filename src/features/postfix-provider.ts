import * as vscode from 'vscode';
import { extractPostfixTarget, type PostfixTargetContext } from '../core/ast-utils.js';
import { sharedAstEngine, type PythonAstEngine } from '../core/parser.js';
import {
  escapeSnippetPlaceholder,
  inferLoopVariableName,
  inferVariableName,
} from '../core/text-utils.js';

export interface PostfixTemplateSpec {
  readonly trigger: string;
  readonly aliases?: readonly string[];
  readonly detail: string;
  readonly description: string;
  readonly standaloneOnly: boolean;
  readonly buildSnippet: (ctx: PostfixTargetContext) => string;
}

const NEEDS_PARENS_FOR_NOT = new Set<string>([
  'binary_operator',
  'boolean_operator',
  'comparison_operator',
  'conditional_expression',
  'lambda',
  'await',
]);

function escapedExpr(ctx: PostfixTargetContext): string {
  return escapeSnippetPlaceholder(ctx.exprText);
}

function wrapIfCompound(ctx: PostfixTargetContext): string {
  const escaped = escapedExpr(ctx);
  return NEEDS_PARENS_FOR_NOT.has(ctx.exprNodeType) ? `(${escaped})` : escaped;
}

export const POSTFIX_TEMPLATES = [
  {
    trigger: 'print',
    detail: 'print(expr)',
    description: 'Wrap expression in a print() call',
    standaloneOnly: true,
    buildSnippet: (ctx) => `print(${escapedExpr(ctx)})$0`,
  },
  {
    // Typing `ret` already matches `return`; a second item would duplicate the snippet.
    trigger: 'return',
    detail: 'return expr',
    description: 'Return expression from current function',
    standaloneOnly: true,
    buildSnippet: (ctx) => `return ${escapedExpr(ctx)}$0`,
  },
  {
    trigger: 'if',
    detail: 'if expr:',
    description: 'Check truthiness of expression in an if-statement',
    standaloneOnly: true,
    buildSnippet: (ctx) => `if ${escapedExpr(ctx)}:\n\t\${0:pass}`,
  },
  {
    trigger: 'nn',
    aliases: ['notnull'],
    detail: 'if expr is not None:',
    description: 'Guard that expression is not None',
    standaloneOnly: true,
    buildSnippet: (ctx) => `if ${escapedExpr(ctx)} is not None:\n\t\${0:pass}`,
  },
  {
    trigger: 'none',
    aliases: ['null'],
    detail: 'if expr is None:',
    description: 'Check whether expression is None',
    standaloneOnly: true,
    buildSnippet: (ctx) => `if ${escapedExpr(ctx)} is None:\n\t\${0:pass}`,
  },
  {
    trigger: 'not',
    detail: 'not expr',
    description: 'Negate boolean expression',
    standaloneOnly: false,
    buildSnippet: (ctx) => `not ${wrapIfCompound(ctx)}$0`,
  },
  {
    trigger: 'len',
    detail: 'len(expr)',
    description: 'Wrap expression in len()',
    standaloneOnly: false,
    buildSnippet: (ctx) => `len(${escapedExpr(ctx)})$0`,
  },
  {
    trigger: 'for',
    detail: 'for item in expr:',
    description: 'Iterate over iterable with smart loop variable name',
    standaloneOnly: true,
    buildSnippet: (ctx) => {
      const loopVar = escapeSnippetPlaceholder(inferLoopVariableName(ctx.exprText));
      return `for \${1:${loopVar}} in ${escapedExpr(ctx)}:\n\t\${0:pass}`;
    },
  },
  {
    trigger: 'enum',
    aliases: ['enumerate'],
    detail: 'for i, item in enumerate(expr):',
    description: 'Iterate with index and element via enumerate()',
    standaloneOnly: true,
    buildSnippet: (ctx) => {
      const loopVar = escapeSnippetPlaceholder(inferLoopVariableName(ctx.exprText));
      return `for \${1:i}, \${2:${loopVar}} in enumerate(${escapedExpr(ctx)}):\n\t\${0:pass}`;
    },
  },
  {
    trigger: 'var',
    aliases: ['let'],
    detail: 'name = expr',
    description: 'Assign expression to an inferred local variable',
    standaloneOnly: true,
    buildSnippet: (ctx) => {
      const varName = escapeSnippetPlaceholder(inferVariableName(ctx.exprText));
      return `\${1:${varName}} = ${escapedExpr(ctx)}$0`;
    },
  },
  {
    trigger: 'try',
    detail: 'try: expr except Exception:',
    description: 'Wrap statement in a try / except block',
    standaloneOnly: true,
    buildSnippet: (ctx) =>
      `try:\n\t${escapedExpr(ctx)}\nexcept \${1:Exception} as \${2:err}:\n\t\${0:raise}`,
  },
  {
    trigger: 'await',
    detail: 'await expr',
    description: 'Await an awaitable expression',
    standaloneOnly: false,
    buildSnippet: (ctx) => `await ${wrapIfCompound(ctx)}$0`,
  },
  {
    trigger: 'isinst',
    aliases: ['isinstance'],
    detail: 'isinstance(expr, Type)',
    description: 'Check runtime type with isinstance()',
    standaloneOnly: false,
    buildSnippet: (ctx) => `isinstance(${escapedExpr(ctx)}, \${1:object})$0`,
  },
] as const satisfies readonly PostfixTemplateSpec[];

export interface PlannedPostfixItem {
  readonly key: string;
  readonly detail: string;
  readonly description: string;
  readonly snippet: string;
}

const POSTFIX_KEYS = (POSTFIX_TEMPLATES as readonly PostfixTemplateSpec[])
  .flatMap((spec) => [spec.trigger, ...(spec.aliases ?? [])]);

export function planPostfixTemplates(ctx: PostfixTargetContext): PlannedPostfixItem[] {
  const lowerPrefix = ctx.typedPrefix.toLowerCase();
  const matches: PlannedPostfixItem[] = [];

  for (const spec of POSTFIX_TEMPLATES as readonly PostfixTemplateSpec[]) {
    if (spec.standaloneOnly && !ctx.isStandaloneStatement) {
      continue;
    }

    const keys = [spec.trigger, ...(spec.aliases ?? [])];
    for (const key of keys) {
      if (key.startsWith(lowerPrefix)) {
        matches.push({
          key,
          detail: spec.detail,
          description: spec.description,
          snippet: spec.buildSnippet(ctx),
        });
      }
    }
  }

  return matches;
}

export class PostfixCompletionProvider implements vscode.CompletionItemProvider {
  readonly #engine: PythonAstEngine;

  constructor(engine: PythonAstEngine = sharedAstEngine) {
    this.#engine = engine;
  }

  async provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.CompletionList | undefined> {
    const config = vscode.workspace.getConfiguration('pycharmLite', document.uri);
    if (!config.get<boolean>('enablePostfix', true)) {
      return undefined;
    }

    const prefix = /\.([a-z_]*)$/i.exec(document.lineAt(position.line).text.slice(0, position.character));
    if (!prefix || !POSTFIX_KEYS.some((key) => key.startsWith(prefix[1]!.toLowerCase()))) {
      return undefined;
    }

    const version = document.version;
    const target = await extractPostfixTarget(
      this.#engine,
      document.getText(),
      position.line,
      position.character,
      { uri: document.uri.toString(), version },
    );
    if (!target || document.version !== version) {
      return undefined;
    }

    const planned = planPostfixTemplates(target);
    if (planned.length === 0) {
      return undefined;
    }

    const afterDotColumn = position.character - target.typedPrefix.length;
    const suffixRange = new vscode.Range(
      new vscode.Position(position.line, afterDotColumn),
      position,
    );
    const exprAndDotDeleteRange = new vscode.Range(
      new vscode.Position(target.startPosition.row, target.startPosition.column),
      new vscode.Position(position.line, afterDotColumn),
    );

    const items = planned.map((entry, idx) => {
      const item = new vscode.CompletionItem(
        {
          label: entry.key,
          description: entry.detail,
        },
        vscode.CompletionItemKind.Snippet,
      );
      item.detail = `PyCharm Lite Postfix: ${entry.detail}`;
      item.documentation = new vscode.MarkdownString(entry.description);
      item.insertText = new vscode.SnippetString(entry.snippet);
      item.range = suffixRange;
      item.filterText = entry.key;
      // Sort after Pyright / BasedPyright object attributes & methods ('00..'–'11..', 'a..'–'z..')
      item.sortText = `~_postfix_${String(idx).padStart(2, '0')}`;
      item.additionalTextEdits = [vscode.TextEdit.delete(exprAndDotDeleteRange)];
      return item;
    });

    return new vscode.CompletionList(items, false);
  }
}
