import path from 'node:path';
import type { CodeActionProvider, CompletionItemProvider, DocumentSelector, ExtensionContext, TextDocument } from 'vscode';

export class Position {
  constructor(
    public readonly line: number,
    public readonly character: number,
  ) {}
}

export class Range {
  public readonly start: Position;
  public readonly end: Position;

  constructor(startLine: Position | number, startChar: Position | number, endLine?: number, endChar?: number) {
    if (startLine instanceof Position && startChar instanceof Position) {
      this.start = startLine;
      this.end = startChar;
    } else {
      this.start = new Position(startLine as number, startChar as number);
      this.end = new Position(endLine ?? (startLine as number), endChar ?? (startChar as number));
    }
  }

  isEqual(other: Range): boolean {
    return this.start.line === other.start.line && this.start.character === other.start.character &&
      this.end.line === other.end.line && this.end.character === other.end.character;
  }
}

export class Selection extends Range {
  public readonly anchor: Position;
  public readonly active: Position;
  public readonly isEmpty: boolean;

  constructor(anchor: Position, active: Position) {
    super(anchor, active);
    this.anchor = anchor;
    this.active = active;
    this.isEmpty = anchor.line === active.line && anchor.character === active.character;
  }
}

export class SnippetString {
  constructor(public readonly value: string) {}
}

export class MarkdownString {
  constructor(public readonly value: string) {}
}

export class TextEdit {
  constructor(
    public readonly range: Range,
    public readonly newText: string,
  ) {}

  static delete(range: Range): TextEdit {
    return new TextEdit(range, '');
  }

  static replace(range: Range, newText: string): TextEdit {
    return new TextEdit(range, newText);
  }
}

export class SnippetTextEdit {
  constructor(
    public readonly range: Range,
    public readonly snippet: SnippetString,
  ) {}

  static replace(range: Range, snippet: SnippetString): SnippetTextEdit {
    return new SnippetTextEdit(range, snippet);
  }
}

export class WorkspaceEdit {
  public readonly edits: Array<{ uri: unknown; range?: Range; position?: Position; text: string }> = [];

  insert(uri: unknown, position: Position, newText: string): void {
    this.edits.push({ uri, position, text: newText });
  }

  replace(uri: unknown, range: Range, newText: string): void {
    this.edits.push({ uri, range, text: newText });
  }

  public readonly createdFiles: unknown[] = [];

  createFile(uri: unknown): void {
    this.createdFiles.push(uri);
  }

  set(uri: unknown, edits: readonly SnippetTextEdit[]): void {
    for (const edit of edits) this.replace(uri, edit.range, edit.snippet.value);
  }
}

export const CompletionItemKind = {
  Method: 1,
  Function: 2,
  Constructor: 3,
  Variable: 5,
  Class: 6,
  Keyword: 13,
  Snippet: 14,
  Constant: 20,
} as const;

export class CompletionItem {
  public detail?: string;
  public documentation?: MarkdownString | string;
  public insertText?: SnippetString | string;
  public range?: Range;
  public filterText?: string;
  public sortText?: string;
  public additionalTextEdits?: TextEdit[];

  constructor(
    public readonly label: string | { label: string; description?: string },
    public readonly kind?: number,
  ) {}
}

export class CompletionList<T extends CompletionItem = CompletionItem> {
  constructor(
    public items: T[] = [],
    public isIncomplete = false,
  ) {}
}

export class CodeActionKind {
  static readonly QuickFix = new CodeActionKind('quickfix');
  static readonly RefactorExtract = new CodeActionKind('refactor.extract');
  static readonly RefactorRewrite = new CodeActionKind('refactor.rewrite');
  constructor(public readonly value: string) {}

  contains(other: CodeActionKind): boolean {
    return this.value === other.value || other.value.startsWith(`${this.value}.`);
  }
}

export class CodeAction {
  public edit?: WorkspaceEdit;
  public isPreferred?: boolean;

  constructor(
    public readonly title: string,
    public readonly kind?: CodeActionKind,
  ) {}
}

export const EndOfLine = {
  LF: 1,
  CRLF: 2,
} as const;

export const TextDocumentChangeReason = {
  Undo: 1,
  Redo: 2,
} as const;

export class Disposable {
  constructor(public readonly dispose: () => void) {}

  static from(...disposables: readonly { dispose(): void }[]): Disposable {
    return new Disposable(() => disposables.forEach((disposable) => disposable.dispose()));
  }
}

const changeListeners = new Set<(event: unknown) => unknown>();
const openListeners = new Set<(document: ReturnType<typeof createMockDocument>) => void>();
const closeListeners = new Set<(document: ReturnType<typeof createMockDocument>) => void>();
const configurationListeners = new Set<(event: { affectsConfiguration(key: string): boolean }) => void>();
export const appliedWorkspaceEdits: WorkspaceEdit[] = [];
export const mockWorkspaceFiles = new Map<string, ReturnType<typeof createMockDocument>>();
export const shownDocuments: unknown[] = [];
export const mockConfigValues = new Map<string, unknown>();
export const defaultTypeCalls: Array<{ text: string }> = [];

export const workspace = {
  textDocuments: [] as ReturnType<typeof createMockDocument>[],
  workspaceFolders: undefined as undefined | Array<{ uri: { fsPath: string } }>,
  getWorkspaceFolder: (): { uri: { fsPath: string } } | undefined => undefined,
  openTextDocument: async (uri: { fsPath: string }) => {
    const found = mockWorkspaceFiles.get(uri.fsPath);
    if (!found) throw new Error('File not found');
    return found;
  },
  getConfiguration: (section = 'pycharmLite') => ({
    get: <T>(key: string, defaultValue: T): T =>
      (mockConfigValues.has(key) ? mockConfigValues.get(key) : defaultValue) as T,
    inspect: <T>(key: string) => ({ globalValue: mockConfigValues.get(`${section}.${key}`) as T | undefined }),
    update: async (key: string, value: unknown) => {
      if (value === undefined) {
        mockConfigValues.delete(key);
        mockConfigValues.delete(`${section}.${key}`);
      } else {
        mockConfigValues.set(key, value);
        mockConfigValues.set(`${section}.${key}`, value);
      }
      for (const listener of configurationListeners) {
        listener({ affectsConfiguration: (setting) => setting === `${section}.${key}` });
      }
    },
  }),
  onDidChangeTextDocument: (listener: (event: unknown) => unknown) => {
    changeListeners.add(listener);
    return {
      dispose: () => {
        changeListeners.delete(listener);
      },
    };
  },
  onDidOpenTextDocument: (listener: (document: ReturnType<typeof createMockDocument>) => void) => {
    openListeners.add(listener);
    return new Disposable(() => openListeners.delete(listener));
  },
  emitDidOpenTextDocument: (document: ReturnType<typeof createMockDocument>) => {
    for (const listener of openListeners) listener(document);
  },
  onDidCloseTextDocument: (listener: (document: ReturnType<typeof createMockDocument>) => void) => {
    closeListeners.add(listener);
    return new Disposable(() => closeListeners.delete(listener));
  },
  emitDidCloseTextDocument: (document: ReturnType<typeof createMockDocument>) => {
    for (const listener of closeListeners) listener(document);
  },
  onDidChangeConfiguration: (listener: (event: { affectsConfiguration(key: string): boolean }) => void) => {
    configurationListeners.add(listener);
    return new Disposable(() => configurationListeners.delete(listener));
  },
  applyEdit: async (edit: WorkspaceEdit) => {
    appliedWorkspaceEdits.push(edit);
    return true;
  },
  emitDidChangeTextDocument: async (event: unknown) => {
    for (const listener of changeListeners) {
      await listener(event);
    }
  },
};

export const ConfigurationTarget = { Global: 1 } as const;
export const completionProviders = new Set<{ selector: DocumentSelector; provider: CompletionItemProvider; triggers: string[] }>();
export const codeActionProviders = new Set<{ selector: DocumentSelector; provider: CodeActionProvider }>();

export const languages = {
  match: (selector: DocumentSelector, document: TextDocument): number => {
    const filters = Array.isArray(selector) ? selector : [selector];
    return filters.some((filter) => typeof filter === 'string'
      ? filter === document.languageId
      : (!filter.language || filter.language === document.languageId) && (!filter.scheme || filter.scheme === document.uri.scheme))
      ? 10 : 0;
  },
  registerCompletionItemProvider: (selector: DocumentSelector, provider: CompletionItemProvider, ...triggers: string[]) => {
    const entry = { selector, provider, triggers };
    completionProviders.add(entry);
    return new Disposable(() => completionProviders.delete(entry));
  },
  registerCodeActionsProvider: (selector: DocumentSelector, provider: CodeActionProvider) => {
    const entry = { selector, provider };
    codeActionProviders.add(entry);
    return new Disposable(() => codeActionProviders.delete(entry));
  },
  createDiagnosticCollection: (name?: string) => {
    const collection = new MockDiagnosticCollection(name);
    diagnosticCollections.push(collection);
    return collection;
  },
};

const registeredCommands = new Map<string, (...args: unknown[]) => unknown>();
const visibleEditorListeners = new Set<(editors: readonly MockEditor[]) => void>();

export const mockDecorations = new Set<{ readonly options: object; dispose(): void }>();

export const window = {
  activeTextEditor: undefined as unknown,
  visibleTextEditors: [] as MockEditor[],
  showTextDocument: async (document: unknown) => void shownDocuments.push(document),
  showInformationMessage: async (text: string, ...items: string[]) => {
    shownMessages.push({ level: 'info', text });
    return items.length ? mockMessageChoices.shift() : undefined;
  },
  showWarningMessage: async (text: string) => void shownMessages.push({ level: 'warning', text }),
  showErrorMessage: async (text: string) => void shownMessages.push({ level: 'error', text }),
  setStatusBarMessage: (text: string) => {
    shownMessages.push({ level: 'status', text });
    return new Disposable(() => undefined);
  },
  withProgress: async <T>(_options: unknown, task: (progress: unknown, token: unknown) => Promise<T>): Promise<T> =>
    task({ report: () => undefined }, {
      onCancellationRequested: (listener: () => void) => {
        progressCancelListeners.add(listener);
        return new Disposable(() => progressCancelListeners.delete(listener));
      },
    }),
  onDidChangeVisibleTextEditors: (listener: (editors: readonly MockEditor[]) => void) => {
    visibleEditorListeners.add(listener);
    return new Disposable(() => visibleEditorListeners.delete(listener));
  },
  createTextEditorDecorationType: (options: object) => {
    const decoration = { options, dispose: () => {
      mockDecorations.delete(decoration);
      for (const editor of window.visibleTextEditors) editor.decorations.delete(decoration);
    } };
    mockDecorations.add(decoration);
    return decoration;
  },
};

export const startedDebugSessions: Array<{ folder: unknown; config: Record<string, unknown> }> = [];
export const debugConfigProviders: Array<{ type: string; provider: any; kind: unknown }> = [];
export const DebugConfigurationProviderTriggerKind = { Initial: 1, Dynamic: 2 } as const;
export const debug = {
  registerDebugConfigurationProvider: (type: string, provider: unknown, kind: unknown) => {
    debugConfigProviders.push({ type, provider, kind });
    return { dispose: () => {} };
  },
  startDebugging: async (folder: unknown, config: Record<string, unknown>) => {
    startedDebugSessions.push({ folder, config });
    return config.program !== 'fail';
  },
};

export const commands = {
  registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
    registeredCommands.set(id, handler);
    return {
      dispose: () => {
        registeredCommands.delete(id);
      },
    };
  },
  registerTextEditorCommand: () => ({ dispose: () => {} }),
  executeCommand: async (id: string, ...args: unknown[]) => {
    if (id === 'default:type') {
      defaultTypeCalls.push(args[0] as { text: string });
      return undefined;
    }
    const fn = registeredCommands.get(id);
    if (!fn) {
      throw new Error(`Command not registered: ${id}`);
    }
    return await fn(...args);
  },
};

export const mockMessageChoices: Array<string | undefined> = [];
export const mockInstalledExtensions = new Set<string>(['charliermarsh.ruff']);
export const extensions = {
  getExtension: (id: string) => (mockInstalledExtensions.has(id) ? { id } : undefined),
};

export const Uri = {
  file: (fsPath: string) => ({ fsPath, toString: () => `file://${fsPath}` }),
  parse: (value: string) => ({ fsPath: value, toString: () => value }),
  joinPath: (base: { fsPath: string }, ...segments: string[]) => {
    const fsPath = path.join(base.fsPath, ...segments);
    return { fsPath, scheme: 'file', toString: () => `file://${fsPath}` };
  },
};

export const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 } as const;
export const ProgressLocation = { Notification: 15 } as const;

export class Diagnostic {
  public source?: string;
  public code?: string | number | { value: string | number; target: unknown };

  constructor(
    public readonly range: Range,
    public readonly message: string,
    public readonly severity?: number,
  ) {}
}

export class MockDiagnosticCollection {
  readonly entries = new Map<string, Diagnostic[]>();

  constructor(public readonly name?: string) {}

  set(uri: { toString(): string }, diagnostics: Diagnostic[]): void {
    this.entries.set(uri.toString(), diagnostics);
  }

  get(uri: { toString(): string }): Diagnostic[] | undefined {
    return this.entries.get(uri.toString());
  }

  delete(uri: { toString(): string }): void {
    this.entries.delete(uri.toString());
  }

  clear(): void {
    this.entries.clear();
  }

  dispose(): void {
    this.entries.clear();
  }
}

export const diagnosticCollections: MockDiagnosticCollection[] = [];
const progressCancelListeners = new Set<() => void>();
export const cancelProgress = (): void => progressCancelListeners.forEach((listener) => listener());
export const shownMessages: Array<{ level: 'info' | 'warning' | 'error' | 'status'; text: string }> = [];

let nextMockDocId = 1;

export function createMockDocument(sourceText: string, uri?: string, version = 1) {
  const resolvedUri = uri ?? `file:///test-${nextMockDocId++}.py`;
  const lines = sourceText.split('\n');
  return {
    uri: { toString: () => resolvedUri, scheme: resolvedUri.split(':')[0], fsPath: path.join(path.sep, 'test.py') },
    languageId: 'python',
    version,
    isClosed: false,
    isDirty: false,
    lineCount: lines.length,
    eol: /\r\n/.test(sourceText) ? EndOfLine.CRLF : EndOfLine.LF,
    getText: () => sourceText,
    lineAt: (line: number) => {
      const text = lines[line] ?? '';
      return {
        text,
        range: new Range(new Position(line, 0), new Position(line, text.length)),
      };
    },
    offsetAt: (pos: Position) => {
      let offset = 0;
      for (let i = 0; i < pos.line; i++) {
        offset += (lines[i]?.length ?? 0) + 1;
      }
      return offset + pos.character;
    },
    positionAt: (offset: number) => {
      const before = sourceText.slice(0, offset).split('\n');
      return new Position(before.length - 1, before.at(-1)?.length ?? 0);
    },
  };
}

type MockDocument = ReturnType<typeof createMockDocument>;

export function createMockEditor(document: MockDocument, position = new Position(0, 0)) {
  const edits: TextEdit[] = [];
  return {
    document,
    decorations: new Map<object, readonly Range[]>(),
    edits,
    options: { insertSpaces: true, tabSize: 4 },
    selections: [new Selection(position, position)],
    get selection() { return this.selections[0]!; },
    set selection(selection: Selection) { this.selections = [selection]; },
    edit: async (run: (builder: { replace(range: Range, text: string): void }) => void) => {
      run({ replace: (range, text) => edits.push(TextEdit.replace(range, text)) });
      return true;
    },
    setDecorations(style: object, ranges: readonly Range[]) { this.decorations.set(style, ranges); },
  };
}

type MockEditor = ReturnType<typeof createMockEditor>;

export function showMockEditors(...editors: MockEditor[]): void {
  window.visibleTextEditors = editors;
  window.activeTextEditor = editors[0];
  for (const listener of visibleEditorListeners) listener(editors);
}

export function createMockExtensionContext(): ExtensionContext {
  const state = new Map<string, unknown>();
  return {
    subscriptions: [],
    extensionUri: Uri.file(process.cwd()),
    globalState: {
      get: (key: string) => state.get(key),
      update: async (key: string, value: unknown) => {
        if (value === undefined) state.delete(key);
        else state.set(key, value);
      },
    },
  } as unknown as ExtensionContext;
}
