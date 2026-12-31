import path from 'node:path';
import * as vscode from 'vscode';
import { findComplexityIssues } from '../core/complexity.js';
import type { PythonAstEngine } from '../core/parser.js';
import { adviceFor } from '../core/quality-advice.js';
import { runFormatter, runQualityTool } from '../core/quality-runner.js';
import type { QualityEnvironment } from '../core/quality-runner.js';
import { QUALITY_TOOL_IDS, QUALITY_TOOLS, ruffFormatArgs } from '../core/quality-tools.js';
import type { QualityIssue, QualitySource, QualityToolId } from '../core/quality-tools.js';
import { minimalTextEdit } from '../core/text-utils.js';

const SECTION = 'pycharmLite.quality';
const ALL_SOURCES = [...QUALITY_TOOL_IDS, 'complexity'] as const satisfies readonly QualitySource[];

const DEFAULT_ARGS = {
  ruff: ['--select', 'E,W,F,I,B,UP,SIM,C90,N', '--ignore', 'E731', '--line-length', '120', '--no-cache'],
  flake8: ['--max-cognitive-complexity=2', '--max-line-length=120', '--max-complexity=5'],
  pylint: ['--load-plugins=pylint.extensions.mccabe', '--max-complexity=5', '--max-branches=10', '--max-statements=30', '--max-args=5'],
  mypy: ['--strict'],
} as const satisfies Record<QualityToolId, readonly string[]>;
const DEFAULT_FORMAT_ARGS = ['--line-length', '120', '--no-cache'] as const;
// Notebook cells have no trailing newline by design.
const CELL_IGNORED_CODES: ReadonlySet<string> = new Set(['W292', 'C0304']);

const SEVERITY = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information,
} as const;

interface QualityTarget {
  readonly editor: vscode.TextEditor;
  readonly document: vscode.TextDocument;
  readonly version: number;
  readonly root: string;
  readonly filename: string;
}

function settings() {
  return vscode.workspace.getConfiguration(SECTION);
}

function targetEditor(): QualityTarget | undefined {
  const editor = vscode.window.activeTextEditor;
  if (editor?.document.languageId !== 'python') {
    void vscode.window.showInformationMessage('PyCharm Lite: open a Python file or notebook cell first.');
    return undefined;
  }
  const { document } = editor;
  const onDisk = document.uri.scheme === 'file';
  const root = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath
    ?? (onDisk ? path.dirname(document.uri.fsPath) : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd());
  return { editor, document, version: document.version, root, filename: onDisk ? document.uri.fsPath : 'untitled.py' };
}

function withProgress<T>(title: string, run: (signal: AbortSignal) => Promise<T>): Thenable<T> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: true },
    (_progress, token) => {
      const controller = new AbortController();
      const subscription = token.onCancellationRequested(() => controller.abort());
      return run(controller.signal).finally(() => subscription.dispose());
    },
  );
}

function toDiagnostic(document: vscode.TextDocument, issue: QualityIssue): vscode.Diagnostic {
  const line = Math.min(issue.line, document.lineCount - 1);
  const lineEnd = document.lineAt(line).range.end.character;
  const endLine = Math.min(issue.endLine ?? line, document.lineCount - 1);
  const startColumn = Math.min(issue.column, lineEnd);
  let endColumn = issue.endColumn ?? lineEnd;
  if (endLine === line && endColumn <= startColumn) endColumn = lineEnd;
  const advice = adviceFor(issue.code);
  const diagnostic = new vscode.Diagnostic(
    new vscode.Range(line, startColumn, endLine, endColumn),
    advice ? `${issue.message}\n\nRecommended: ${advice}` : issue.message,
    SEVERITY[issue.severity],
  );
  diagnostic.source = `PyCharm Lite (${issue.source})`;
  diagnostic.code = issue.docUrl ? { value: issue.code, target: vscode.Uri.parse(issue.docUrl) } : issue.code;
  return diagnostic;
}

export function registerQualityChecks(engine: PythonAstEngine): vscode.Disposable[] {
  const collection = vscode.languages.createDiagnosticCollection('pycharm-lite');
  const bySource = new Map<string, Map<QualitySource, vscode.Diagnostic[]>>();

  const publish = (document: vscode.TextDocument, source: QualitySource, found: readonly QualityIssue[]): void => {
    const issues = document.uri.scheme === 'vscode-notebook-cell'
      ? found.filter(({ code }) => !CELL_IGNORED_CODES.has(code.split(' ')[0]!))
      : found;
    const key = document.uri.toString();
    const sources = bySource.get(key) ?? new Map<QualitySource, vscode.Diagnostic[]>();
    sources.set(source, issues.map((issue) => toDiagnostic(document, issue)));
    bySource.set(key, sources);
    collection.set(document.uri, [...sources.values()].flat());
  };

  const forget = (uri: vscode.Uri): void => {
    bySource.delete(uri.toString());
    collection.delete(uri);
  };

  const complexityThresholds = () => {
    const config = settings();
    return {
      cognitive: config.get('maxCognitiveComplexity', 15),
      cyclomatic: config.get('maxCyclomaticComplexity', 10),
      parameters: config.get('maxParameters', 5),
      statements: config.get('maxStatements', 30),
    };
  };

  const analyse = async (target: QualityTarget, source: QualitySource, signal: AbortSignal): Promise<string | undefined> => {
    const { document, version } = target;
    let issues: readonly QualityIssue[];
    if (source === 'complexity') {
      const thresholds = complexityThresholds();
      const found = await engine.readDocument(document.uri.toString(), version, document.getText(), (tree) =>
        findComplexityIssues(tree.rootNode, thresholds),
      );
      if (!found) return 'complexity: could not parse the document.';
      issues = found;
    } else {
      const spec = QUALITY_TOOLS[source];
      const config = settings();
      const result = await runQualityTool({
        spec,
        environment: config.get<QualityEnvironment>('environment', '.venv'),
        workspaceRoot: target.root,
        filename: target.filename,
        useTempFile: document.isDirty || document.uri.scheme !== 'file',
        userArgs: config.get<string[]>(`${source}Args`, [...DEFAULT_ARGS[source]]),
        text: document.getText(),
        signal,
      });
      if (!result.ok) return result.error;
      issues = result.issues;
    }
    if (document.version !== version) return `${source}: the document changed while running; run it again.`;
    publish(document, source, issues);
    return undefined;
  };

  const runChecks = async (sources: readonly QualitySource[]): Promise<void> => {
    const target = targetEditor();
    if (!target) return;
    const title = sources.length === 1 ? `PyCharm Lite: running ${sources[0]}…` : 'PyCharm Lite: running quality checks…';
    const errors = await withProgress(title, (signal) =>
      Promise.all(sources.map((source) => analyse(target, source, signal).catch((error: unknown) =>
        `${source}: ${error instanceof Error ? error.message : String(error)}`,
      ))),
    );
    const failures = errors.filter((error): error is string => error !== undefined);
    const count = collection.get(target.document.uri)?.length ?? 0;
    if (failures.length > 0) void vscode.window.showErrorMessage(`PyCharm Lite: ${failures.join(' | ')}`);
    else vscode.window.setStatusBarMessage(`PyCharm Lite: ${count} issue${count === 1 ? '' : 's'} found.`, 5000);
  };

  const format = async (selectionOnly: boolean): Promise<void> => {
    const target = targetEditor();
    if (!target) return;
    const { editor, document, version } = target;
    const { selection } = editor;
    if (selectionOnly && selection.isEmpty) {
      void vscode.window.showInformationMessage('PyCharm Lite: select the code to format first.');
      return;
    }
    const before = document.getText();
    const config = settings();
    const result = await withProgress('PyCharm Lite: running ruff format…', (signal) => runFormatter({
      environment: config.get<QualityEnvironment>('environment', '.venv'),
      workspaceRoot: target.root,
      args: ruffFormatArgs(
        config.get<string[]>('ruffFormatArgs', [...DEFAULT_FORMAT_ARGS]),
        target.filename,
        selectionOnly
          ? {
            startLine: selection.start.line,
            startColumn: selection.start.character,
            endLine: selection.end.line,
            endColumn: selection.end.character,
          }
          : undefined,
      ),
      text: before,
      installHint: QUALITY_TOOLS.ruff.installHint,
      signal,
    }));
    if (!result.ok) {
      void vscode.window.showErrorMessage(`PyCharm Lite: ${result.error}`);
      return;
    }
    if (document.version !== version) {
      void vscode.window.showWarningMessage('PyCharm Lite: the document changed while formatting; run it again.');
      return;
    }
    const change = minimalTextEdit(before, result.text);
    if (change) {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(document.positionAt(change.start), document.positionAt(change.end)), change.text);
      if (!(await vscode.workspace.applyEdit(edit))) {
        void vscode.window.showErrorMessage('PyCharm Lite: could not apply the Ruff formatting edit.');
        return;
      }
    }
    vscode.window.setStatusBarMessage(change ? 'PyCharm Lite: formatted.' : 'PyCharm Lite: already formatted.', 5000);
  };

  const enabledSources = (): QualitySource[] => {
    const configured = new Set(settings().get<readonly string[]>('tools', ALL_SOURCES));
    return ALL_SOURCES.filter((source) => configured.has(source));
  };

  return [
    vscode.commands.registerCommand('pycharmLite.quality.ruffCheck', () => runChecks(['ruff'])),
    vscode.commands.registerCommand('pycharmLite.quality.flake8', () => runChecks(['flake8'])),
    vscode.commands.registerCommand('pycharmLite.quality.pylint', () => runChecks(['pylint'])),
    vscode.commands.registerCommand('pycharmLite.quality.mypy', () => runChecks(['mypy'])),
    vscode.commands.registerCommand('pycharmLite.quality.complexity', () => runChecks(['complexity'])),
    vscode.commands.registerCommand('pycharmLite.quality.runAll', () => runChecks(enabledSources())),
    vscode.commands.registerCommand('pycharmLite.quality.formatFile', () => format(false)),
    vscode.commands.registerCommand('pycharmLite.quality.formatSelection', () => format(true)),
    vscode.commands.registerCommand('pycharmLite.quality.clear', () => {
      bySource.clear();
      collection.clear();
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      // Stale results would point at the wrong lines, so drop them as soon as the text changes.
      if (event.contentChanges.length > 0 && bySource.has(event.document.uri.toString())) forget(event.document.uri);
    }),
    vscode.workspace.onDidCloseTextDocument((document) => forget(document.uri)),
    collection,
  ];
}
