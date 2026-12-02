import React, { useEffect, useMemo, useState } from 'react';
import {
  ColumnDistinctResult,
  SasVariableMetadata,
} from '../../protocol/messages';

type QuickOperator =
  | 'contains'
  | 'starts_with'
  | 'equals'
  | 'not_equals'
  | 'missing'
  | 'not_missing';

interface QuickFilterBarProps {
  variables: SasVariableMetadata[];
  disabled?: boolean;
  distinctData: ColumnDistinctResult | null;
  onRequestDistinct: (columnName: string) => void;
  onApply: (expr: string) => void;
}

function quoteString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function formatSasTemporal(variable: SasVariableMetadata, value: string): string | null {
  const trimmed = value.trim().replace(/^['"]|['"]$/g, '');
  if (variable.type === 'date') {
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (iso) return `"${iso[3]}${MONTHS[Number(iso[2]) - 1]}${iso[1]}"d`;
    if (/^\d{1,2}[A-Za-z]{3}\d{2,4}$/.test(trimmed)) return `"${trimmed}"d`;
  }
  if (variable.type === 'datetime') {
    const iso = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(trimmed);
    if (iso) return `"${iso[3]}${MONTHS[Number(iso[2]) - 1]}${iso[1]}:${iso[4]}:${iso[5]}:${iso[6] || '00'}"dt`;
  }
  if (variable.type === 'time') {
    const time = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
    if (time) return `"${time[1]}:${time[2]}:${time[3] || '00'}"t`;
  }
  return null;
}

function formatValue(variable: SasVariableMetadata, value: string): string {
  const trimmed = value.trim();
  const temporal = formatSasTemporal(variable, trimmed);
  if (temporal) return temporal;
  if (variable.rawType === 'numeric') {
    if (/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) {
      return trimmed;
    }
    if (/^\.(?:_|[A-Z])?$/i.test(trimmed)) {
      return trimmed.toUpperCase();
    }
  }
  return quoteString(trimmed);
}

export const QuickFilterBar: React.FC<QuickFilterBarProps> = ({
  variables,
  disabled = false,
  distinctData,
  onRequestDistinct,
  onApply,
}) => {
  const [columnName, setColumnName] = useState(variables[0]?.name || '');
  const [operator, setOperator] = useState<QuickOperator>('contains');
  const [value, setValue] = useState('');

  const variable = useMemo(
    () => variables.find((item) => item.name === columnName) || variables[0],
    [columnName, variables]
  );
  const isCharacter = variable?.rawType === 'character' || variable?.type === 'string';
  const items =
    distinctData?.columnName === variable?.name
      ? distinctData.items.filter((item) => item.value !== null && item.value !== '')
      : [];

  useEffect(() => {
    if (!variable) return;
    if (!isCharacter && (operator === 'contains' || operator === 'starts_with')) {
      setOperator('equals');
    }
    onRequestDistinct(variable.name);
  }, [variable?.name, isCharacter, operator, onRequestDistinct]);

  useEffect(() => {
    if (variables.some((item) => item.name === columnName)) return;
    setColumnName(variables[0]?.name || '');
  }, [variables, columnName]);

  const apply = () => {
    if (!variable) return;
    if (operator === 'missing' || operator === 'not_missing') {
      onApply(`${operator === 'not_missing' ? '^' : ''}missing(${variable.name})`);
      return;
    }
    if (!value.trim()) return;
    const scalar = formatValue(variable, value);
    const expr =
      operator === 'contains'
        ? `${variable.name} contains ${quoteString(value.trim())}`
        : operator === 'starts_with'
          ? `${variable.name} like ${quoteString(`${value.trim()}%`)}`
          : `${variable.name} ${operator === 'not_equals' ? '^=' : '='} ${scalar}`;
    onApply(expr);
    setValue('');
  };

  return (
    <div className="sas-quick-filter" aria-label="快速筛选">
      <span className="sas-filter-prefix">快速筛选</span>
      <select
        className="sas-select"
        value={variable?.name || ''}
        disabled={disabled || variables.length === 0}
        onChange={(event) => {
          setColumnName(event.target.value);
          setValue('');
        }}
        title="选择筛选列"
      >
        {variables.map((item) => (
          <option key={item.name} value={item.name}>
            {item.name}{item.label ? ` — ${item.label}` : ''}
          </option>
        ))}
      </select>
      <select
        className="sas-select"
        value={operator}
        disabled={disabled || !variable}
        onChange={(event) => setOperator(event.target.value as QuickOperator)}
        title="选择筛选方式"
      >
        {isCharacter && <option value="contains">包含文本</option>}
        {isCharacter && <option value="starts_with">开头是</option>}
        <option value="equals">等于</option>
        <option value="not_equals">不等于</option>
        <option value="missing">为空/缺失</option>
        <option value="not_missing">非空/非缺失</option>
      </select>
      {operator !== 'missing' && operator !== 'not_missing' && (
        <>
          <input
            className="sas-input-sm sas-quick-filter-value"
            list="sas-quick-filter-values"
            value={value}
            disabled={disabled || !variable}
            placeholder={isCharacter ? '输入或选择值' : '输入数值'}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') apply();
            }}
          />
          <datalist id="sas-quick-filter-values">
            {items.map((item) => (
              <option key={`${item.value}`} value={`${item.value}`} />
            ))}
          </datalist>
        </>
      )}
      <button
        className="sas-btn sas-btn-primary"
        disabled={disabled || !variable || (operator !== 'missing' && operator !== 'not_missing' && !value.trim())}
        onClick={apply}
        title="追加快速筛选条件"
      >
        应用
      </button>
    </div>
  );
};
