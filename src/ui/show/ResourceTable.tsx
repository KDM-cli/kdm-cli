import React from 'react';
import { listStart } from '../list-window';
import { Box, Text, useWindowSize } from 'ink';
import { ResourceRow, Column, TabType } from './types';

interface ResourceTableProps {
  columns: Column[];
  rows: ResourceRow[];
  selectedIndex: number;
  onSelect: (index: number) => void;
}

const statusColor = (status: string): string => {
  const lower = status.toLowerCase();
  if (lower === 'running') return 'green';
  if (lower === 'crashloopbackoff' || lower === 'error' || lower === 'failed') return 'red';
  if (lower === 'pending' || lower === 'waiting') return 'yellow';
  return 'white';
};

interface CellValue { text: string; color?: string }

const formatRowCells = (row: ResourceRow): CellValue[] => {
  switch (row.type) {
    case TabType.Pods:
      return [
        { text: row.name },
        { text: row.namespace },
        { text: row.status, color: statusColor(row.status) },
        { text: String(row.restarts), color: row.restarts > 0 ? 'red' : 'green' },
        { text: row.node },
      ];
    case TabType.Containers:
      return [
        { text: row.id },
        { text: row.name },
        { text: row.image.length > 25 ? row.image.slice(0, 22) + '...' : row.image },
        { text: row.status, color: statusColor(row.state) },
        { text: row.state, color: statusColor(row.state) },
      ];
    case TabType.Nodes:
      return [
        { text: row.name },
        { text: row.status },
        { text: row.role },
        { text: row.internalIp },
        { text: row.cpu },
        { text: row.memory },
      ];
    case TabType.Runners:
      return [
        { text: row.kind, color: row.kind === 'Pod' ? 'blue' : 'cyan' },
        { text: row.primaryId },
        { text: row.secondaryId },
        { text: row.status, color: statusColor(row.status) },
        { text: row.extra },
      ];
    case TabType.Minikube:
      return [
        { text: row.name },
        { text: row.host, color: statusColor(row.host) },
        { text: row.kubelet, color: statusColor(row.kubelet) },
        { text: row.apiServer, color: statusColor(row.apiServer) },
        { text: row.message.length > 30 ? row.message.slice(0, 27) + '...' : row.message },
      ];
  }
};

export const ResourceTable: React.FC<ResourceTableProps> = ({ columns, rows, selectedIndex }) => {
  const { columns: width, rows: height } = useWindowSize();
  if (rows.length === 0) {
    return (
      <Box paddingX={1}>
        <Text dimColor>  No resources found.</Text>
      </Box>
    );
  }

  const pageSize = Math.max(1, height - (width >= 80 ? 9 : 11));
  const start = listStart(selectedIndex, rows.length, pageSize);
  const available = Math.max(1, width - 4);
  const compact = columns.reduce((sum, col) => sum + col.minWidth, 0) > available;
  const visible = columns.map((col, index) => ({ index, width: col.minWidth }));
  if (compact) {
    const name = columns.findIndex(col => /^name/i.test(col.header));
    const status = columns.findIndex(col => /^(status|host)$/i.test(col.header));
    const context = columns.findIndex(col => /^(namespace|type|image|role)$/i.test(col.header));
    const statusWidth = status < 0 ? 0 : Math.min(20, Math.floor(available * 0.4));
    const contextWidth = context < 0 || available < 60 ? 0 : 18;
    visible.length = 0;
    visible.push({ index: Math.max(0, name), width: available - statusWidth - contextWidth });
    if (contextWidth) visible.push({ index: context, width: contextWidth });
    if (statusWidth) visible.push({ index: status, width: statusWidth });
  }
  const visibleRows = rows.slice(start, start + pageSize);

  return (
    <Box flexDirection="column">
      <Box paddingLeft={2}>
        {visible.map(({ index, width }) => (
          <Box key={index} width={width} paddingRight={1}>
            <Text bold dimColor wrap="truncate-end">{columns[index].header}</Text>
          </Box>
        ))}
      </Box>
      {visibleRows.map((row, offset) => {
        const selected = start + offset === selectedIndex;
        const cells = formatRowCells(row);
        return (
          <Box key={start + offset}>
            <Text color="cyan">{selected ? '> ' : '  '}</Text>
            {visible.map(({ index, width }) => (
              <Box key={index} width={width} paddingRight={1}>
                <Text bold={selected} color={selected ? 'cyan' : cells[index].color} wrap="truncate-end">
                  {cells[index].text}
                </Text>
              </Box>
            ))}
          </Box>
        );
      })}
      {rows.length > pageSize && (
        <Box paddingX={1}>
          <Text dimColor>Showing {start + 1}-{Math.min(start + pageSize, rows.length)} of {rows.length}</Text>
        </Box>
      )}
    </Box>
  );
};
