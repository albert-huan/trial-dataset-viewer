export type SasFileType = 'sas7bdat' | 'xpt' | 'v8xpt' | 'dataset-json' | 'dataset-ndjson' | 'rds';

export type HeaderDisplayMode =
  | 'name-label-format'
  | 'name-label'
  | 'name-only'
  | 'label-only';

export type SidebarVisibilityMode = 'auto' | 'expanded' | 'collapsed';

export type ValueDisplayMode = 'formatted' | 'raw' | 'code-and-label';

export interface SasVariableMetadata {
  index: number;
  name: string;
  label: string;
  type: 'string' | 'number' | 'date' | 'datetime' | 'time';
  rawType: 'character' | 'numeric';
  sasFormat: string;
  storageWidth: number;
  itemOID?: string;
  dataType?: string;
  targetDataType?: string;
  length?: number;
  displayFormat?: string;
  keySequence?: number;
}

export interface FormatRange {
  start: string;
  end: string;
  flags: string;
  excludeStart: boolean;
  excludeEnd: boolean;
  fuzz?: number;
  label: string;
}
/** Null marks a known format whose rules the viewer cannot evaluate. */
export type FormatCatalogMap = Record<string, Record<string, string> | FormatRange[] | null>;

export interface SasDatasetMetadata {
  browseOnly?: boolean;
  missingValueDisplay?: string;
  datasetJsonMetadata?: Record<string, unknown>;
  filePath: string;
  fileName: string;
  fileType: SasFileType;
  datasetName: string;
  datasetLabel: string;
  rowCount: number;
  columnCount: number;
  encoding: string;
  compression: string;
  createdAt?: string;
  modifiedAt?: string;
  fileSizeBytes: number;
  loadTimeMs?: number;
  engineName: string;
  detectedCatalogPath?: string;
  catalogFormats?: FormatCatalogMap;
  catalogWarnings?: string[];
  variables: SasVariableMetadata[];
}

export interface SortSpec {
  column: string;
  direction: 'ASC' | 'DESC';
}

export interface DataQueryRequest {
  requestId: string;
  offset: number;
  limit: number;
  columns?: string[];
  whereExpr?: string;
  orderBy?: SortSpec[];
}

export interface DataQueryResult {
  requestId: string;
  offset: number;
  rows: Record<string, unknown>[];
  rawRows?: Record<string, unknown>[];
  /** 特殊缺失值标记: `${rowIndexInSlice}:${colName}` -> 'A'..'Z' | '_' */
  specialMissing?: Record<string, string>;
  totalFilteredRows: number;
  transpiledSqlWhere?: string;
  executionTimeMs: number;
}

export interface DistinctValueItem {
  value: string | number | null;
  missingTag?: string;
  count: number;
}

export interface ColumnDistinctResult {
  columnName: string;
  items: DistinctValueItem[];
  hasMore: boolean;
  totalDistinct: number;
}

export interface ColumnProfileResult {
  columnName: string;
  totalCount: number;
  missingCount: number;
  specialMissingBreakdown?: Record<string, number>;
  missingGroups?: Record<string, number> | null;
  distinctCount: number;
  numericStats?: {
    n: number;
    min: number | null;
    q25: number | null;
    median: number | null;
    mean: number | null;
    stdDev: number | null;
    q75: number | null;
    max: number | null;
    histogram: Array<{ binStart: number; binEnd: number; count: number }>;
  };
  topFrequencies: Array<{
    value: string | number | null;
    missingTag?: string;
    count: number;
    percentage: number;
  }>;
}

export const viewerThemes = ['auto', 'light', 'dark', 'sepia'] as const;
export type ViewerTheme = typeof viewerThemes[number];

export function isViewerTheme(value: unknown): value is ViewerTheme {
  return viewerThemes.some(theme => theme === value);
}

export interface ViewerInitialConfig {
  canvasProbe?: boolean;
  headerDisplayMode: HeaderDisplayMode;
  defaultColumnsSidebarMode: SidebarVisibilityMode;
  autoPinKeyColumns: string[];
  sasSortNullsFirst: boolean;
  pageSize: number;
}

/** SAS Viya 风格可视化条件构建器节点 */
export interface FilterRuleItem {
  id: string;
  kind: 'rule';
  column: string;
  operator:
    | '='
    | '^='
    | '>'
    | '>='
    | '<'
    | '<='
    | 'in'
    | 'not in'
    | 'contains'
    | 'starts_with'
    | 'between'
    | 'missing'
    | 'not_missing';
  value: string;
  value2?: string;
}

export interface FilterRuleGroup {
  id: string;
  kind: 'group';
  conjunction: 'AND' | 'OR';
  children: Array<FilterRuleItem | FilterRuleGroup>;
}

export type WebviewToExtMessage =
  | { type: 'READY' }
  | { type: 'SET_THEME'; payload: { theme: ViewerTheme } }
  | { type: 'CANVAS_PROBE'; payload: Record<string, string | number> }
  | { type: 'FETCH_ROWS'; payload: DataQueryRequest }
  | {
      type: 'FETCH_DISTINCT';
      payload: { requestId: number; columnName: string; search?: string; whereExpr?: string };
    }
  | {
      type: 'PROFILE_COLUMN';
      payload: { requestId: number; columnName: string; whereExpr?: string };
    }
  | { type: 'CHANGE_ENCODING'; payload: { encoding: string } }
  | { type: 'ATTACH_CATALOG'; payload: { catalogPath?: string } }
  | {
      type: 'EXPORT_DATA';
      payload: {
        format: 'csv' | 'parquet' | 'xlsx';
        columns?: string[];
        whereExpr?: string;
        orderBy?: SortSpec[];
      };
    }
  | { type: 'COPY_SNIPPET'; payload: { lang: 'r' | 'python' } }
  | { type: 'COPY_TEXT'; payload: { text: string; label?: string } }
  | { type: 'RELOAD_DATASET' }
  | { type: 'CANCEL_PENDING'; payload: { queryVersion: number } };

export type ExtToWebviewMessage =
  | { type: 'THEME_CHANGED'; payload: { theme: ViewerTheme } }
  | {
      type: 'INIT_METADATA';
      payload: {
        metadata: SasDatasetMetadata;
        config: ViewerInitialConfig;
      };
    }
  | { type: 'DATASET_RELOADED'; payload: { metadata: SasDatasetMetadata } }
  | { type: 'INIT_ERROR'; payload: { message: string; cancelled?: boolean } }
  | { type: 'ROWS_RESULT'; payload: DataQueryResult }
  | {
      type: 'QUERY_ERROR';
      payload: { requestId?: string; message: string; transpiledSql?: string };
    }
  | { type: 'DISTINCT_RESULT'; requestId: number; payload: ColumnDistinctResult }
  | { type: 'COLUMN_PROFILE_RESULT'; requestId: number; payload: ColumnProfileResult }
  | {
      type: 'CATALOG_ATTACHED';
      payload: { catalogPath: string; catalogFormats: FormatCatalogMap; catalogWarnings?: string[] };
    }
  | { type: 'STATUS_TOAST'; payload: { message: string; level?: 'info' | 'warn' | 'error' } };
