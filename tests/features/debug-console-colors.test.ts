import { expect, it, vi } from 'vitest';
import { applyDebugConsoleColors, registerDebugConsoleColors, restoreDebugConsoleColors } from '../../src/features/debug-console-colors.js';
import { createMockExtensionContext, mockConfigValues, workspace } from '../__mocks__/vscode.js';

it('does not save a backup when the user already has every color or registration was disposed', async () => {
  const { globalState } = createMockExtensionContext();
  const update = vi.spyOn(globalState, 'update');
  const config = workspace.getConfiguration('pycharmLite');
  const workbench = workspace.getConfiguration('workbench');
  await config.update('enableDebugConsoleColors', true);
  const disposed = registerDebugConsoleColors(globalState);
  disposed.dispose();
  await Promise.resolve();
  expect(update).not.toHaveBeenCalled();

  const existing = applyDebugConsoleColors({}).next;
  await workbench.update('colorCustomizations', existing);
  const registration = registerDebugConsoleColors(globalState);
  try {
    await Promise.resolve();
    expect(update).not.toHaveBeenCalled();
    await config.update('enableDebugConsoleColors', false);
    await Promise.resolve();
    expect(workbench.inspect('colorCustomizations').globalValue).toEqual(existing);
  } finally {
    registration.dispose();
    mockConfigValues.clear();
  }
});

it('does not rewrite the palette if the user replaces every managed color before it is applied', async () => {
  const { globalState } = createMockExtensionContext();
  const update = globalState.update.bind(globalState);
  const config = workspace.getConfiguration('pycharmLite');
  const workbench = workspace.getConfiguration('workbench');
  const colors = Object.fromEntries(Object.keys(applyDebugConsoleColors({}).next).map((key) => [key, '#111111']));
  const key = 'debugConsoleColorBackup';
  const writes: unknown[] = [];
  vi.spyOn(globalState, 'update').mockImplementation(async (name, value) => {
    if (value) {
      writes.push(value);
      await workbench.update('colorCustomizations', colors);
    }
    await update(name, value);
  });
  await config.update('enableDebugConsoleColors', true);
  const registration = registerDebugConsoleColors(globalState);
  try {
    await vi.waitFor(() => expect(globalState.get(key)).toBeDefined());
    await config.update('enableDebugConsoleColors', false);
    await vi.waitFor(() => expect(globalState.get(key)).toBeUndefined());
    expect(workbench.inspect('colorCustomizations').globalValue).toEqual(colors);
    expect(writes).toHaveLength(1);
  } finally {
    registration.dispose();
    mockConfigValues.clear();
  }
});

it('applies and restores only the five Debug Console colors without altering theme overrides', () => {
  const theme = { 'debugConsole.errorForeground': '#000000', 'editor.background': '#123456' };
  const original = {
    '[Default Dark Modern]': theme,
    'editor.background': '#222222',
    'debugConsole.errorForeground': '#ff0000',
    'debugConsole.warningForeground': null,
    'debugConsole.infoForeground': '#9cdcfe',
    'debugConsole.sourceForeground': 42,
  };
  const { next, backup } = applyDebugConsoleColors(original);
  expect(next).toEqual({
    ...original,
    'debugConsole.errorForeground': '#bbbbbb',
    'debugConsole.warningForeground': '#bbbbbb',
    'debugConsole.infoForeground': '#9cdcfe',
    'debugConsole.sourceForeground': 42,
    'debugConsoleInputIcon.foreground': '#3399ff',
  });

  expect(next['[Default Dark Modern]']).toBe(theme);
  expect(restoreDebugConsoleColors(next, backup)).toEqual(original);
  const edited = { ...next, 'debugConsole.errorForeground': '#abcdef', 'activityBar.background': '#333333' };
  expect(restoreDebugConsoleColors(edited, backup)).toEqual({
    ...original, 'debugConsole.errorForeground': '#abcdef', 'activityBar.background': '#333333',
  });
});

it('restores a persisted palette backup after reactivation and removes the setting when it was originally absent', async () => {
  const { globalState } = createMockExtensionContext();
  const config = workspace.getConfiguration('pycharmLite');
  const current = () => workspace.getConfiguration('workbench').inspect('colorCustomizations').globalValue;
  const first = registerDebugConsoleColors(globalState);
  try {
    await config.update('enableDebugConsoleColors', true);
    await vi.waitFor(() => expect(current()).toMatchObject({ 'debugConsole.errorForeground': '#bbbbbb' }));
  } finally {
    first.dispose();
  }

  await config.update('enableDebugConsoleColors', false);
  const reopened = registerDebugConsoleColors(globalState);
  try {
    await vi.waitFor(() => expect(current()).toBeUndefined());
  } finally {
    reopened.dispose();
    mockConfigValues.clear();
  }
});

it('logs a failed backup write, then retries, without overwriting a concurrent user edit', async () => {
  const { globalState } = createMockExtensionContext();
  const config = workspace.getConfiguration('pycharmLite');
  const workbench = workspace.getConfiguration('workbench');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const update = globalState.update.bind(globalState);
  vi.spyOn(globalState, 'update')
    .mockRejectedValueOnce(new Error('storage unavailable'))
    .mockImplementationOnce(async (key, value) => {
      await workbench.update('colorCustomizations', { 'debugConsole.errorForeground': '#123456' });
      await update(key, value);
    });
  const current = () => workbench.inspect('colorCustomizations').globalValue;
  await config.update('enableDebugConsoleColors', true);
  const registration = registerDebugConsoleColors(globalState);
  try {
    await vi.waitFor(() => expect(log).toHaveBeenCalledOnce());
    expect(current()).toBeUndefined();
    await config.update('enableDebugConsoleColors', true);
    await vi.waitFor(() => expect(current()).toMatchObject({
      'debugConsole.errorForeground': '#123456',
      'debugConsole.warningForeground': '#bbbbbb',
    }));
    await config.update('enableDebugConsoleColors', false);
    await vi.waitFor(() => expect(current()).toEqual({ 'debugConsole.errorForeground': '#123456' }));
  } finally {
    registration.dispose();
    mockConfigValues.clear();
    log.mockRestore();
  }
});
