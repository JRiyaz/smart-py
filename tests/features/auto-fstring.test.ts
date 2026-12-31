import { afterAll, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { planAutoFStringUpgrade, registerAutoFStringListener } from '../../src/features/auto-fstring.js';
import { appliedWorkspaceEdits, createMockDocument, mockConfigValues, workspace } from '../__mocks__/vscode.js';
import { PythonAstEngine } from '../../src/core/parser.js';

const engine = new PythonAstEngine();
afterAll(() => engine.dispose());

describe('Auto f-String Upgrade', () => {
  it('reuses the existing AST for a qualifying notebook edit', async () => {
    const source = 'user = "Ada"\nmsg = "Hello {user}"';
    const document = createMockDocument(source, 'vscode-notebook-cell:///fstring-cache.ipynb#1');
    const uri = document.uri.toString();
    await engine.readDocument(uri, document.version, source, () => undefined);
    const parser = await engine.ensureParser();
    const parse = vi.spyOn(parser, 'parse');
    const disposable = registerAutoFStringListener(engine);
    const column = 'msg = "Hello {user}'.length;
    mockConfigValues.set('enableAutoFString', true);
    try {
      await workspace.emitDidChangeTextDocument({
        document, contentChanges: [{ range: new vscode.Range(1, column, 1, column), text: '"' }],
      });
      expect(appliedWorkspaceEdits.at(-1)?.edits.at(-1)?.text).toBe('f');
      expect(parse).not.toHaveBeenCalled();
    } finally {
      appliedWorkspaceEdits.length = 0;
      mockConfigValues.clear();
      disposable.dispose();
      parse.mockRestore();
      engine.evictDocument(uri);
    }
  });

  it('ignores non-Python edits and returns no upgrade when a parse is unavailable', async () => {
    const source = 'user = "Ada"\nmsg = "Hello {user}"';
    const parse = vi.spyOn(engine, 'parseTransient').mockResolvedValueOnce(null);
    const read = vi.spyOn(engine, 'readDocument');
    const disposable = registerAutoFStringListener(engine);
    try {
      expect(await planAutoFStringUpgrade(engine, source, source.indexOf('{user}'))).toBeNull();
      mockConfigValues.set('enableAutoFString', true);
      await workspace.emitDidChangeTextDocument({
        document: { ...createMockDocument(source), languageId: 'plaintext' },
        contentChanges: [{ range: new vscode.Range(1, 18, 1, 18), text: '"' }],
      });
      expect(parse).toHaveBeenCalledOnce();
      expect(read).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
      read.mockRestore();
      mockConfigValues.clear();
      disposable.dispose();
    }
  });

  it('upgrades plain string to f-string only when interpolated identifier exists in scope', async () => {
    const validSource = 'user_name = "Ada"\ngreeting = "Hello {user_name}!"\n';
    const offsetInsideString = validSource.indexOf('{user_name}') + 5;
    const edit = await planAutoFStringUpgrade(engine, validSource, offsetInsideString);
    expect(edit).toEqual({ row: 1, column: 11 });

    // Unknown symbol (e.g. JSON or placeholder template) should NOT trigger false-positive upgrade
    const unknownSource = 'payload = "{\\"unknown_key\\": 1}"\n';
    const noEdit = await planAutoFStringUpgrade(engine, unknownSource, 15);
    expect(noEdit).toBeNull();
  });

  it.each([
    'f"{user}"', 'b"{user}"', 'u"{user}"', '"{{user}}"', '"{unknown}"', 'user',
  ])('does not upgrade %s', async (expression) => {
    const source = `user = "Ada"\nmessage = ${expression}`;
    expect(await planAutoFStringUpgrade(engine, source, source.length - 2)).toBeNull();
  });

  it('ignores undo, redo, deletes, multi-cursor edits, and large pastes before parsing', async () => {
    const disposable = registerAutoFStringListener(engine);
    const parse = vi.spyOn(engine, 'readDocument');
    mockConfigValues.set('enableAutoFString', true);
    const document = createMockDocument('user = "Ada"\nmsg = "Hello {user}"');
    const change = { range: new vscode.Range(1, 18, 1, 18), text: '"' };
    try {
      const events = [
        { reason: vscode.TextDocumentChangeReason.Undo, contentChanges: [change] },
        { reason: vscode.TextDocumentChangeReason.Redo, contentChanges: [change] },
        { contentChanges: [{ ...change, text: '' }] },
        { contentChanges: [change, change] },
        { contentChanges: [{ ...change, text: 'a'.repeat(33) }] },
        { document: createMockDocument('pass'), contentChanges: [change] },
      ];
      const workspace = vscode.workspace as unknown as { emitDidChangeTextDocument(event: unknown): Promise<void> };
      for (const event of events) await workspace.emitDidChangeTextDocument({ document, ...event });
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
      mockConfigValues.clear();
      disposable.dispose();
    }
  });

  it('is disabled by default and upgrades when explicitly enabled in settings', async () => {
    appliedWorkspaceEdits.length = 0;
    mockConfigValues.clear();
    const disposable = registerAutoFStringListener(engine);
    try {
      const text = 'user = "Ada"\nmsg = "Hello {user}"';
      const doc = createMockDocument(text);
      const closingQuoteCol = 'msg = "Hello {user}'.length;
      const changeEvent = {
        document: doc,
        reason: undefined,
        contentChanges: [
          {
            range: new vscode.Range(1, closingQuoteCol, 1, closingQuoteCol),
            text: '"',
          },
        ],
      };

      // Default (false): should NOT mutate document
      await (vscode.workspace as unknown as {
        emitDidChangeTextDocument: (e: unknown) => Promise<void>;
      }).emitDidChangeTextDocument(changeEvent);
      expect(appliedWorkspaceEdits).toHaveLength(0);

      // Opt-in (true): upgrades cleanly
      mockConfigValues.set('enableAutoFString', true);
      await (vscode.workspace as unknown as {
        emitDidChangeTextDocument: (e: unknown) => Promise<void>;
      }).emitDidChangeTextDocument(changeEvent);

      expect(appliedWorkspaceEdits).toHaveLength(1);
      expect(appliedWorkspaceEdits[0]?.edits[0]?.position).toEqual(new vscode.Position(1, 6));
      expect(appliedWorkspaceEdits[0]?.edits[0]?.text).toBe('f');

      appliedWorkspaceEdits.length = 0;
      const stale = (vscode.workspace as unknown as {
        emitDidChangeTextDocument: (e: unknown) => Promise<void>;
      }).emitDidChangeTextDocument(changeEvent);
      doc.version++;
      await stale;
      expect(appliedWorkspaceEdits).toHaveLength(0);
    } finally {
      mockConfigValues.clear();
      disposable.dispose();
    }
  });
});
