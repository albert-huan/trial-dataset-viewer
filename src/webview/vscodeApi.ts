import { WebviewToExtMessage } from '../protocol/messages';

interface VsCodeWebviewApi<TState = any> {
  postMessage(message: WebviewToExtMessage): void;
  getState(): TState | undefined;
  setState(newState: TState): TState;
}

declare function acquireVsCodeApi<TState = any>(): VsCodeWebviewApi<TState>;

export interface PersistedViewportState {
  selectedColumns?: string[];
  pinnedColumns?: string[];
  sidebarOpen?: boolean;
  sidebarWidth?: number;
  whereInput?: string;
  appliedWhere?: string;
  orderBy?: Array<{ column: string; direction: 'ASC' | 'DESC' }>;
  headerMode?: 'name-label-format' | 'name-label' | 'name-only' | 'label-only';
  valueMode?: 'formatted' | 'raw' | 'code-and-label';
  selectedEncoding?: string;
  activeTab?: 'table' | 'variables';
  scrollTop?: number;
}

export const vscode = acquireVsCodeApi<PersistedViewportState>();
