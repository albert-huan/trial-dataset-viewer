/**
 * @jest-environment jsdom
 */
// test/unit/virtualblocks.test.ts

const posted: unknown[] = [];
jest.mock('../../src/webview/vscodeApi', () => ({
  vscode: { postMessage: (m: unknown) => { posted.push(m); } },
}));

import { renderHook, act } from '@testing-library/react';
import { useVirtualBlocks } from '../../src/webview/useVirtualBlocks';

describe('useVirtualBlocks resetBlocks', () => {
  beforeEach(() => { posted.length = 0; });

  it('posts CANCEL_PENDING with the new version after reset', () => {
    const { result } = renderHook(() => useVirtualBlocks());
    act(() => { result.current.resetBlocks(); });
    const cancel = posted.find((m: any) => m.type === 'CANCEL_PENDING') as any;
    expect(cancel).toBeDefined();
    expect(cancel.payload.queryVersion).toBe(2);
  });

  it('increments version on each reset', () => {
    const { result } = renderHook(() => useVirtualBlocks());
    act(() => { result.current.resetBlocks(); });
    act(() => { result.current.resetBlocks(); });
    const cancels = posted.filter((m: any) => m.type === 'CANCEL_PENDING') as any[];
    expect(cancels.map((c: any) => c.payload.queryVersion)).toEqual([2, 3]);
  });
});
