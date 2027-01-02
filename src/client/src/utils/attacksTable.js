import React from 'react';
import { Dropdown, Menu, Button } from 'antd';
import Papa from 'papaparse';

export const SCORE_COLUMN = 'malware_prob';

/** "87.3%" for a score in [0, 1] (empty if missing). */
export const formatScore = (value) => {
  const v = parseFloat(value);
  return Number.isNaN(v) ? '' : `${(v * 100).toFixed(1)}%`;
};

// Build malicious flows table data and an actions column menu
// onAction signature: (key, record) => void
// sortColumns: if true, sorts columns alphabetically by title
// testIds (optional): { actions, score } data-testid of the Actions buttons and of the score cells
export function buildAttackTable({ csvString, onAction, buildMenu, sortColumns = false, testIds = {} }) {
  // Parse CSV as arrays to manage duplicate headers ourselves
  const results = Papa.parse((csvString || '').trim(), {
    header: false,
    skipEmptyLines: true,
  });
  const matrix = Array.isArray(results.data) ? results.data : [];
  const headersRaw = matrix.length > 0 ? matrix[0] : [];
  const dataRowsRaw = matrix.length > 1 ? matrix.slice(1) : [];

  // Build unique keys for columns, preserving duplicates by suffixing _<n>
  const headerCounts = {};
  const uniqueKeys = headersRaw.map((h) => {
    const name = String(h ?? '').trim();
    const count = (headerCounts[name] || 0);
    headerCounts[name] = count + 1;
    return count === 0 ? name : `${name}_${count}`;
  });

  // Build row objects using unique keys
  const rows = dataRowsRaw.map((arr, index) => {
    const obj = { key: index + 1 };
    for (let j = 0; j < uniqueKeys.length; j++) {
      obj[uniqueKeys[j]] = arr[j];
    }
    return obj;
  });
  const keyList = uniqueKeys;

  const sanitizeHeader = (raw) => {
    if (!raw) return raw;
    let s = String(raw).trim();
    // Strip surrounding quotes
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      s = s.substring(1, s.length - 1);
    }
    // Remove Papa duplicate suffixes like "_1, _2" that might appear at the end OR
    // immediately after a numeric token within the header (e.g., "150.0_1").
    // We consider it a suffix when it is followed by a delimiter or end of string.
    s = s.replace(/(_\d+)(?=\s|,|]|\)|$)/g, '');
    // Fix numeric tokens written with underscores instead of dots, e.g., 150_0 -> 150.0, -0_001 -> -0.001
    // Do this after removing duplicate suffixes to avoid producing artifacts like ".1" in ranges.
    s = s.replace(/(\d+)_+(\d+)/g, '$1.$2');
    s = s.replace(/-(\d+)_+(\d+)/g, '-$1.$2');
    return s;
  };

  // Build columns with unique, user-friendly titles even when CSV headers contain duplicates
  const titleCounts = {};
  let flowColumns = keyList.map((key) => {
    const baseTitle = sanitizeHeader(key);
    const nextCount = (titleCounts[baseTitle] || 0) + 1;
    titleCounts[baseTitle] = nextCount;
    const finalTitle = nextCount > 1 ? `${baseTitle} (${nextCount})` : baseTitle;
    return {
      title: finalTitle,
      dataIndex: key,
      sorter: (a, b) => {
        const aVal = parseFloat(a[key]);
        const bVal = parseFloat(b[key]);
        if (!isNaN(aVal) && !isNaN(bVal)) return aVal - bVal;
        return String(a[key]).localeCompare(String(b[key]));
      },
    };
  });

  // Sort columns alphabetically by title if requested
  if (sortColumns) {
    flowColumns = [...flowColumns].sort((a, b) => 
      String(a.title || '').localeCompare(String(b.title || ''))
    );
  }

  // The model's score (predictions.csv `malware_prob`, calibrated: 50% is the alert threshold) comes
  // first, as a percentage, most suspicious flows on top
  const scoreIndex = flowColumns.findIndex((c) => c.dataIndex === SCORE_COLUMN);
  if (scoreIndex >= 0) {
    const score = {
      ...flowColumns[scoreIndex],
      title: 'Score',
      width: 90,
      defaultSortOrder: 'descend',
      render: testIds.score ? (v) => <span data-testid={testIds.score}>{formatScore(v)}</span> : formatScore,
    };
    flowColumns = [score, ...flowColumns.filter((_, i) => i !== scoreIndex)];
  }

  const actionsMenu = (record) => {
    if (typeof buildMenu === 'function') return buildMenu(record, onAction);
    return (
      <Menu onClick={({ key }) => onAction && onAction(key, record)}>
        <Menu.Item key="explain-shap">Explain (XAI SHAP)</Menu.Item>
        <Menu.Item key="explain-lime">Explain (XAI LIME)</Menu.Item>
      </Menu>
    );
  };

  const mitigationColumns = [
    {
      title: 'Actions',
      key: 'mitigation',
      width: 120,
      fixed: 'right',
      align: 'center',
      render: (_, record) => (
        <Dropdown
          overlay={actionsMenu(record)}
          trigger={["click"]}
          placement="bottomRight"
        >
          <Button size="small" data-testid={testIds.actions}>Actions</Button>
        </Dropdown>
      ),
    },
  ];

  return { rows, flowColumns, mitigationColumns };
}
