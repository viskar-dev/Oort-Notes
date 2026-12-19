import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { aiGetProvider, aiSetProvider, chatgptBeginLogin, chatgptCancelLogin, chatgptLogout, chatgptOpenLogin, chatgptOpenUsage, chatgptSelectAccount, chatgptStatus } from './chatgpt-ipc';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

beforeEach(() => { vi.mocked(invoke).mockReset(); vi.mocked(invoke).mockResolvedValue(undefined); });

describe('native ChatGPT sign-in IPC', () => {
  it('keeps provider settings free of credentials and adapter requirements', async () => {
    const config = { provider: 'chatgpt' as const, chatgpt_model: null };
    await aiGetProvider(); await aiSetProvider(config);
    expect(invoke).toHaveBeenNthCalledWith(1, 'get_ai_provider');
    expect(invoke).toHaveBeenNthCalledWith(2, 'set_ai_provider', { config });
  });

  it('starts fresh registration without a pasted token or client secret', async () => {
    await chatgptBeginLogin(null, false, true);
    expect(invoke).toHaveBeenCalledWith('chatgpt_begin_login', { accountId: null, enablePlan: false, newAccount: true });
  });

  it('reauthorizes a saved account with explicit plan-consent selection', async () => {
    await chatgptBeginLogin('oaiapp_saved', true);
    expect(invoke).toHaveBeenCalledWith('chatgpt_begin_login', { accountId: 'oaiapp_saved', enablePlan: true, newAccount: false });
  });

  it('opens and cancels only the pending attempt identified by native state', async () => {
    await chatgptOpenLogin('attempt-1'); await chatgptCancelLogin('attempt-1');
    expect(invoke).toHaveBeenNthCalledWith(1, 'chatgpt_open_login', { id: 'attempt-1' });
    expect(invoke).toHaveBeenNthCalledWith(2, 'chatgpt_cancel_login', { id: 'attempt-1' });
  });

  it('uses native account, logout, status, and usage actions', async () => {
    await chatgptSelectAccount('oaiapp_saved'); await chatgptLogout('oaiapp_saved'); await chatgptStatus(); await chatgptOpenUsage();
    expect(invoke).toHaveBeenNthCalledWith(1, 'chatgpt_select_account', { id: 'oaiapp_saved' });
    expect(invoke).toHaveBeenNthCalledWith(2, 'chatgpt_logout', { id: 'oaiapp_saved' });
    expect(invoke).toHaveBeenNthCalledWith(3, 'chatgpt_status');
    expect(invoke).toHaveBeenNthCalledWith(4, 'chatgpt_open_usage');
  });
});
