import path from 'node:path';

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
  static readonly RefactorRewrite = new CodeActionKind('refactor.rewrite');
  constructor(public readonly value: string) {}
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
export const appliedWorkspaceEdits: WorkspaceEdit[] = [];
export const mockConfigValues = new Map<string, unknown>();
export const defaultTypeCalls: Array<{ text: string }> = [];

export const workspace = {
  getConfiguration: () => ({
    get: <T>(key: string, defaultValue: T): T =>
      (mockConfigValues.has(key) ? mockConfigValues.get(key) : defaultValue) as T,
  }),
  onDidChangeTextDocument: (listener: (event: unknown) => unknown) => {
    changeListeners.add(listener);
    return {
      dispose: () => {
        changeListeners.delete(listener);
      },
    };
  },
  onDidCloseTextDocument: () => ({ dispose: () => {} }),
  onDidChangeConfiguration: () => ({ dispose: () => {} }),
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

export const languages = {
  registerCompletionItemProvider: () => ({ dispose: () => {} }),
  registerCodeActionsProvider: () => ({ dispose: () => {} }),
};

const registeredCommands = new Map<string, (...args: unknown[]) => unknown>();

export const window = {
  activeTextEditor: undefined as unknown,
  visibleTextEditors: [],
  onDidChangeVisibleTextEditors: () => ({ dispose: () => {} }),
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

export const Uri = {
  file: (fsPath: string) => ({ fsPath, toString: () => `file://${fsPath}` }),
  joinPath: (base: { fsPath: string }, ...segments: string[]) => ({
    fsPath: path.join(base.fsPath, ...segments),
  }),
};

let nextMockDocId = 1;

export function createMockDocument(sourceText: string, uri?: string, version = 1) {
  const resolvedUri = uri ?? `file:///test-${nextMockDocId++}.py`;
  const lines = sourceText.split('\n');
  return {
    uri: { toString: () => resolvedUri, fsPath: '/test.py' },
    languageId: 'python',
    version,
    eol: EndOfLine.LF,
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
