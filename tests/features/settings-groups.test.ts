import { expect, it, vi } from 'vitest';
import { registerSettingsGroups } from '../../src/features/settings-groups.js';
import { createMockExtensionContext, mockConfigValues, workspace } from '../__mocks__/vscode.js';

const root = () => workspace.getConfiguration('');

it('applies a group on enable and restores the previous values on disable', async () => {
  const { globalState } = createMockExtensionContext();
  const config = workspace.getConfiguration('pycharmLite');
  await root().update('git.defaultBranchName', 'master');
  const registration = registerSettingsGroups(globalState);
  try {
    await config.update('settings.git', true);
    await vi.waitFor(() => expect(root().inspect('git.defaultBranchName').globalValue).toBe('main'));
    expect(root().inspect('git.autofetch').globalValue).toBe(false);
    expect(root().inspect('editor.tabSize').globalValue).toBeUndefined();

    await config.update('settings.git', false);
    await vi.waitFor(() => expect(root().inspect('git.defaultBranchName').globalValue).toBe('master'));
    expect(root().inspect('git.autofetch').globalValue).toBeUndefined();
    expect(globalState.get('settingsGroupBackup.git')).toBeUndefined();
  } finally {
    registration.dispose();
    mockConfigValues.clear();
  }
});

it('keeps values the user edited after enabling, and logs failures', async () => {
  const { globalState } = createMockExtensionContext();
  const config = workspace.getConfiguration('pycharmLite');
  const registration = registerSettingsGroups(globalState);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await config.update('settings.window', true);
    await vi.waitFor(() => expect(root().inspect('update.mode').globalValue).toBe('manual'));
    await root().update('update.mode', 'start');
    await config.update('settings.window', false);
    await vi.waitFor(() => expect(globalState.get('settingsGroupBackup.window')).toBeUndefined());
    expect(root().inspect('update.mode').globalValue).toBe('start');
    expect(root().inspect('window.restoreWindows').globalValue).toBeUndefined();

    vi.spyOn(globalState, 'update').mockRejectedValueOnce(new Error('storage unavailable'));
    await config.update('settings.chat', true);
    await vi.waitFor(() => expect(log).toHaveBeenCalledOnce());
  } finally {
    registration.dispose();
    mockConfigValues.clear();
    log.mockRestore();
  }
});

it('does nothing after disposal', async () => {
  const { globalState } = createMockExtensionContext();
  await workspace.getConfiguration('pycharmLite').update('settings.telemetry', true);
  registerSettingsGroups(globalState).dispose();
  await Promise.resolve();
  expect(globalState.get('settingsGroupBackup.telemetry')).toBeUndefined();
  mockConfigValues.clear();
});
