import React from 'react';
import { Box, Text, useWindowSize } from 'ink';
import { TabType, TabConfig } from './types';

interface TabBarProps {
  activeTab: TabType;
  tabs: TabConfig[];
  onTabChange: (tab: TabType) => void;
}

export const TabBar: React.FC<TabBarProps> = ({ activeTab, tabs }) => {
  const { columns } = useWindowSize();
  return (
    <Box flexWrap="wrap" marginBottom={1}>
      {tabs.map(tab => {
        const isActive = tab.key === activeTab;
        const count = tab.disconnected && !tab.count ? '–' : tab.count;
        const label = isActive || columns >= 82 ? `${tab.label} (${count})` : tab.label;
        return (
          <Box key={tab.key} marginRight={1}>
            <Text inverse={isActive} bold={isActive} color={isActive ? 'cyan' : undefined} dimColor={!isActive}>
              {` ${label} `}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
};
