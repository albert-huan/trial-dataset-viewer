// test/unit/hotreload.test.ts
// Unit-tests the hot-reload retry helper extracted from SasEditorProvider.
// We test the helper in isolation, so we don't need a VS Code host.

import { retryHotReload } from '../../src/editor/hotReloadHelper';

describe('retryHotReload', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('calls reload once on immediate success', async () => {
    const reload = jest.fn().mockResolvedValue({ ok: true });
    const toast = jest.fn();
    const p = retryHotReload(reload, toast);
    await jest.runAllTimersAsync();
    await p;
    expect(reload).toHaveBeenCalledTimes(1);
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining('失败'));
  });

  it('retries up to 3 times then shows warn toast', async () => {
    const err = new Error('file locked');
    const reload = jest.fn().mockRejectedValue(err);
    const toast = jest.fn();
    const p = retryHotReload(reload, toast);
    await jest.runAllTimersAsync();
    await p;
    expect(reload).toHaveBeenCalledTimes(3);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('热重载失败'), 'warn');
  });

  it('succeeds on second attempt, no warn toast', async () => {
    const err = new Error('still writing');
    const reload = jest.fn()
      .mockRejectedValueOnce(err)
      .mockResolvedValue({ ok: true });
    const toast = jest.fn();
    const p = retryHotReload(reload, toast);
    await jest.runAllTimersAsync();
    await p;
    expect(reload).toHaveBeenCalledTimes(2);
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining('失败'), 'warn');
  });
});
