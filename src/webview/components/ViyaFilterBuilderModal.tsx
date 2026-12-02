import React, { useMemo, useState } from 'react';
import {
  FilterRuleGroup,
  FilterRuleItem,
  SasVariableMetadata,
} from '../../protocol/messages';

interface ViyaFilterBuilderModalProps {
  variables: SasVariableMetadata[];
  initialGroup?: FilterRuleGroup;
  onApply: (sasExpression: string, tree: FilterRuleGroup) => void;
  onClose: () => void;
}

const OPERATORS: Array<{ value: FilterRuleItem['operator']; label: string }> = [
  { value: '=', label: '=  等于 (eq)' },
  { value: '^=', label: '^= 不等于 (ne)' },
  { value: '>', label: '>  大于 (gt)' },
  { value: '>=', label: '>= 大于等于 (ge)' },
  { value: '<', label: '<  小于 (lt)' },
  { value: '<=', label: '<= 小于等于 (le)' },
  { value: 'in', label: 'in 属于列表 (逗号或空格分隔)' },
  { value: 'not in', label: 'not in 不属于列表' },
  { value: 'contains', label: 'contains 包含文本' },
  { value: 'starts_with', label: 'starts with 开头是' },
  { value: 'between', label: 'between 介于区间' },
  { value: 'missing', label: 'missing 为空/缺失' },
  { value: 'not_missing', label: '^missing 非空/非缺失' },
];

function makeId(): string {
  return Math.random().toString(36).slice(2, 9);
}

export function createDefaultFilterGroup(firstCol: string): FilterRuleGroup {
  return {
    id: makeId(),
    kind: 'group',
    conjunction: 'AND',
    children: [
      {
        id: makeId(),
        kind: 'rule',
        column: firstCol,
        operator: '=',
        value: '',
      },
    ],
  };
}

function serializeRuleToSas(
  node: FilterRuleItem | FilterRuleGroup,
  varMap: Map<string, SasVariableMetadata>
): string {
  if (node.kind === 'group') {
    const parts = node.children
      .map((c) => serializeRuleToSas(c, varMap))
      .filter((s) => s.trim().length > 0);
    if (parts.length === 0) {
      return '';
    }
    if (parts.length === 1) {
      return parts[0];
    }
    return `(${parts.join(` ${node.conjunction.toLowerCase()} `)})`;
  }

  const col = node.column;
  const meta = varMap.get(col);
  const isChar = !meta || meta.rawType === 'character' || meta.type === 'string';
  const op = node.operator;

  if (op === 'missing') {
    return `missing(${col})`;
  }
  if (op === 'not_missing') {
    return `^missing(${col})`;
  }

  const rawVal = node.value.trim();
  if (!rawVal) {
    return '';
  }

  const formatScalar = (v: string) => {
    const trimmed = v.trim();
    if (!isChar && /^\.(?:_|[a-z])?$/i.test(trimmed)) return trimmed.toUpperCase();
    if (!isChar && /^-?\d+(\.\d+)?$/.test(trimmed)) {
      return trimmed;
    }
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      /^['"].*['"](d|dt|t)$/i.test(trimmed)
    ) {
      return trimmed;
    }
    return `"${trimmed.replace(/"/g, '""')}"`;
  };

  if (op === 'in' || op === 'not in') {
    const tokens = rawVal
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map(formatScalar);
    if (tokens.length === 0) {
      return '';
    }
    return `${col} ${op} (${tokens.join(', ')})`;
  }

  if (op === 'contains') {
    return `${col} contains ${formatScalar(rawVal)}`;
  }

  if (op === 'starts_with') {
    const clean = rawVal.replace(/^['"]|['"]$/g, '').replace(/'/g, "''");
    return `${col} like '${clean}%'`;
  }

  if (op === 'between') {
    const v2 = (node.value2 || '').trim();
    if (!v2) {
      return '';
    }
    return `(${col} between ${formatScalar(rawVal)} and ${formatScalar(v2)})`;
  }

  return `${col} ${op} ${formatScalar(rawVal)}`;
}

export const ViyaFilterBuilderModal: React.FC<ViyaFilterBuilderModalProps> = ({
  variables,
  initialGroup,
  onApply,
  onClose,
}) => {
  const firstCol = variables[0]?.name || '';
  const [rootGroup, setRootGroup] = useState<FilterRuleGroup>(
    () => initialGroup || createDefaultFilterGroup(firstCol)
  );

  const varMap = useMemo(() => new Map(variables.map((v) => [v.name, v])), [variables]);
  const previewExpr = useMemo(
    () => serializeRuleToSas(rootGroup, varMap).replace(/^\((.*)\)$/, '$1'),
    [rootGroup, varMap]
  );

  const updateGroupNode = (
    current: FilterRuleGroup,
    targetId: string,
    updater: (g: FilterRuleGroup) => FilterRuleGroup
  ): FilterRuleGroup => {
    if (current.id === targetId) {
      return updater(current);
    }
    return {
      ...current,
      children: current.children.map((c) =>
        c.kind === 'group' ? updateGroupNode(c, targetId, updater) : c
      ),
    };
  };

  const updateRuleNode = (
    current: FilterRuleGroup,
    ruleId: string,
    patch: Partial<FilterRuleItem>
  ): FilterRuleGroup => ({
    ...current,
    children: current.children.map((c) => {
      if (c.kind === 'rule' && c.id === ruleId) {
        return { ...c, ...patch };
      }
      if (c.kind === 'group') {
        return updateRuleNode(c, ruleId, patch);
      }
      return c;
    }),
  });

  const removeChildNode = (current: FilterRuleGroup, childId: string): FilterRuleGroup => ({
    ...current,
    children: current.children
      .filter((c) => c.id !== childId)
      .map((c) => (c.kind === 'group' ? removeChildNode(c, childId) : c)),
  });

  const renderGroup = (group: FilterRuleGroup, isRoot = false) => (
    <div key={group.id} className="sas-rule-group">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontWeight: 600 }}>逻辑关系:</span>
          <select
            className="sas-select"
            value={group.conjunction}
            onChange={(e) =>
              setRootGroup((prev) =>
                updateGroupNode(prev, group.id, (g) => ({
                  ...g,
                  conjunction: e.target.value as 'AND' | 'OR',
                }))
              )
            }
          >
            <option value="AND">AND — 满足以下全部条件</option>
            <option value="OR">OR — 满足以下任一条件</option>
          </select>
        </div>

        <div style={{ display: 'flex', gap: 6 }}>
          <button
            className="sas-btn"
            onClick={() =>
              setRootGroup((prev) =>
                updateGroupNode(prev, group.id, (g) => ({
                  ...g,
                  children: [
                    ...g.children,
                    { id: makeId(), kind: 'rule', column: firstCol, operator: '=', value: '' },
                  ],
                }))
              )
            }
          >
            + 添加条件
          </button>
          <button
            className="sas-btn"
            onClick={() =>
              setRootGroup((prev) =>
                updateGroupNode(prev, group.id, (g) => ({
                  ...g,
                  children: [...g.children, createDefaultFilterGroup(firstCol)],
                }))
              )
            }
          >
            + 嵌套条件组
          </button>
          {!isRoot && (
            <button
              className="sas-icon-close"
              onClick={() => setRootGroup((prev) => removeChildNode(prev, group.id))}
              title="删除此条件组"
            >
              ×
            </button>
          )}
        </div>
      </div>

      {group.children.map((child) => {
        if (child.kind === 'group') {
          return <div key={child.id} style={{ marginTop: 8 }}>{renderGroup(child, false)}</div>;
        }
        const needsValue = child.operator !== 'missing' && child.operator !== 'not_missing';
        return (
          <div key={child.id} className="sas-rule-row">
            <select
              className="sas-select"
              style={{ maxWidth: 230 }}
              value={child.column}
              onChange={(e) =>
                setRootGroup((prev) => updateRuleNode(prev, child.id, { column: e.target.value }))
              }
            >
              {variables.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name} {v.label ? `— ${v.label}` : ''}
                </option>
              ))}
            </select>

            <select
              className="sas-select"
              value={child.operator}
              onChange={(e) =>
                setRootGroup((prev) =>
                  updateRuleNode(prev, child.id, {
                    operator: e.target.value as FilterRuleItem['operator'],
                  })
                )
              }
            >
              {OPERATORS.map((op) => (
                <option key={op.value} value={op.value}>
                  {op.label}
                </option>
              ))}
            </select>

            {needsValue && (
              <input
                className="sas-input-sm"
                style={{ width: child.operator === 'between' ? 120 : 210 }}
                placeholder={
                  child.operator === 'in'
                    ? '例如: ALT AST 或 ALT, AST'
                    : '输入值 (日期可写 "01MAY2023"d)'
                }
                value={child.value}
                onChange={(e) =>
                  setRootGroup((prev) => updateRuleNode(prev, child.id, { value: e.target.value }))
                }
              />
            )}

            {child.operator === 'between' && (
              <>
                <span>至</span>
                <input
                  className="sas-input-sm"
                  style={{ width: 120 }}
                  placeholder="上限值"
                  value={child.value2 || ''}
                  onChange={(e) =>
                    setRootGroup((prev) =>
                      updateRuleNode(prev, child.id, { value2: e.target.value })
                    )
                  }
                />
              </>
            )}

            <button
              className="sas-icon-close"
              onClick={() => setRootGroup((prev) => removeChildNode(prev, child.id))}
              title="移除此行条件"
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="sas-modal-backdrop" onClick={onClose}>
      <div className="sas-modal" onClick={(e) => e.stopPropagation()}>
        <div className="sas-modal-header">
          <span style={{ fontWeight: 700, fontSize: 13 }}>
            🪄 SAS Viya 可视化条件筛选构建器 (Filter Expression Builder)
          </span>
          <button className="sas-icon-close" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="sas-modal-content">
          {renderGroup(rootGroup, true)}

          <div style={{ marginTop: 10 }}>
            <div style={{ fontSize: 11, opacity: 0.75, marginBottom: 4 }}>
              生成的 SAS WHERE 表达式预览（您也可以直接在主工具栏手写此类表达式）：
            </div>
            <pre
              style={{
                margin: 0,
                padding: '8px 10px',
                borderRadius: 4,
                background: 'rgba(128,128,128,0.14)',
                fontFamily: 'var(--vscode-editor-font-family, Consolas, monospace)',
                fontSize: 12,
                whiteSpace: 'pre-wrap',
                userSelect: 'text',
              }}
            >
              {previewExpr || '(尚未填写过滤值 — 将显示全部观测)'}
            </pre>
          </div>
        </div>

        <div className="sas-modal-footer">
          <button
            className="sas-btn"
            onClick={() => setRootGroup(createDefaultFilterGroup(firstCol))}
          >
            重置条件
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="sas-btn" onClick={onClose}>
              取消
            </button>
            <button
              className="sas-btn sas-btn-primary"
              onClick={() => onApply(previewExpr, rootGroup)}
            >
              应用筛选
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
