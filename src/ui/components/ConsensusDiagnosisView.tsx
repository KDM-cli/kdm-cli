import React from 'react';
import { Box, Text } from 'ink';
import type { DiagnosticStep } from '../../analysis/finding-commands';
import type { ConsensusDiagnosis } from '../../agent/types';

export interface ConsensusDiagnosisViewProps {
  consensus?: ConsensusDiagnosis | null;
  details?: string | null;
  observation?: string;
  commands?: DiagnosticStep[];
  compact?: boolean;
}

const sections = ['Finding', 'Evidence', 'Likely cause', 'Uncertainty', 'Next steps'] as const;
type Section = typeof sections[number];

const aliases: Record<Section, string[]> = {
  Finding: ['finding', 'summary', 'error', 'error analysis'],
  Evidence: ['evidence', 'evidence id', 'evidence ids', 'supplied evidence ids', 'evidence citations', 'specialist agent findings'],
  'Likely cause': ['likely cause', 'root cause', 'possible cause'],
  Uncertainty: ['uncertainty', 'unknowns'],
  'Next steps': ['next steps', 'actionable steps', 'solution', 'recommended fix', 'recommended remediation'],
};

function parseExplanation(details: string): Record<Section, string[]> {
  const body: Record<Section, string[]> = { Finding: [], Evidence: [], 'Likely cause': [], Uncertainty: [], 'Next steps': [] };
  let current: Section = 'Finding';
  let fence = '';
  for (const line of details.split(/\r?\n/)) {
    const trimmed = line.trim();
    const marker = trimmed.match(/^(`{3,}|~{3,})/)?.[1];
    if (marker && !fence) {
      fence = marker;
      body[current].push(line);
      continue;
    }
    if (fence) {
      if (trimmed.startsWith(fence) && !trimmed.slice(fence.length).trim()) fence = '';
      body[current].push(line);
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) continue;
    // Match complete labels only. Preserve everything after the colon, including commands.
    const heading = trimmed.replace(/^#{1,6}\s+/, '').replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, '');
    const colon = heading.indexOf(':');
    const label = (colon < 0 ? heading : heading.slice(0, colon)).replace(/\*\*/g, '').trim();
    const parts = /^([^()]+?)(?:\s*\(([^()]+)\))?$/.exec(label);
    const section = parts && sections.find(key => aliases[key].includes(parts[1].trim().toLowerCase()));
    if (!section) {
      body[current].push(line);
      continue;
    }
    current = section;
    if (parts[2]) body[current].push(parts[2]);
    if (colon >= 0) {
      const value = heading.slice(colon + 1).replace(/^\*\*/, '').trimStart();
      if (value) body[current].push(value);
    }
  }
  return body;
}

function councilSections(consensus: ConsensusDiagnosis, observation?: string): Record<Section, string[]> {
  const solution = consensus.bestSolution;
  return {
    Finding: observation ? [`Observed: ${observation}`] : [],
    Evidence: [
      ...consensus.findings.flatMap(f => [`${f.agentName || f.role}: ${f.summary || f.statusText}`, ...(f.evidence ?? [])]),
      ...(consensus.evidenceCitations ?? []),
    ],
    'Likely cause': [consensus.rootCause, `Confidence: ${consensus.confidence}`],
    Uncertainty: [],
    'Next steps': [
      `Goal: ${solution.actionTitle}`,
      `Risk: ${solution.riskLevel}`,
      ...solution.steps.map((step, i) => `${i + 1}. ${step}`),
      ...(solution.commandToRun ? [`Command: ${solution.commandToRun}`] : []),
    ],
  };
}

function inlineText(line: string) {
  return line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (i % 2 === 0) return part;
    return part.startsWith('`')
      ? <Text key={i} color="cyan">{part.slice(1, -1)}</Text>
      : <Text key={i} bold>{part.slice(2, -2)}</Text>;
  });
}

const fieldLabel = /^(Observed|Impact|Hypothesis|Basis|Confidence|Unknown|Check|Goal|Command|Verify|Risk):\s*(.*)$/i;

function renderContent(section: Section, content: string) {
  let fence = '';
  let step = 0;
  return content.split('\n').map((line, index) => {
    const trimmed = line.trim();
    const marker = trimmed.match(/^(`{3,}|~{3,})/)?.[1];
    if (!fence && marker) {
      fence = marker;
      return null;
    }
    if (fence && trimmed.startsWith(fence) && !trimmed.slice(fence.length).trim()) {
      fence = '';
      return null;
    }
    if (fence) return <Box key={index} paddingLeft={2}><Text color="cyan">{line || ' '}</Text></Box>;
    if (!trimmed || trimmed === 'Not provided.') return <Text key={index} dimColor>{trimmed || ' '}</Text>;

    const list = /^(?:([-*•])|(\d+)[.)])\s+(.*)$/.exec(trimmed);
    const value = list ? list[3] : trimmed;
    const field = fieldLabel.exec(value.replace(/^\*\*([^*:]+):\*\*/, '$1:').replace(/^\*\*([^*:]+)\*\*:/, '$1:'));
    let prefix = '';
    const stepDetail = section === 'Next steps' && field && /^(command|verify)$/i.test(field[1]);
    if (section === 'Next steps' && list && !stepDetail) {
      step = list[2] ? Number(list[2]) : step + 1;
      prefix = `${step}. `;
    } else if (!stepDetail && (list || (section === 'Evidence' && !/^\s/.test(line)))) {
      prefix = list?.[2] ? `${list[2]}. ` : '• ';
    }

    const underStep = section === 'Next steps' && step > 0 && !prefix;
    return (
      <Box key={index} paddingLeft={underStep ? 4 : 2}>
        {prefix && <Box flexShrink={0}><Text color="cyan">{prefix}</Text></Box>}
        <Box flexShrink={1} minWidth={0}>
          <Text>{field ? <>
            <Text bold>{field[1]}: </Text>
            {field[1].toLowerCase() === 'command' ? <Text color="cyan">{field[2]}</Text> : inlineText(field[2])}
          </> : inlineText(value)}</Text>
        </Box>
      </Box>
    );
  });
}

export function NextCheck({ step }: { step: DiagnosticStep }) {
  return (
    <Box flexDirection="column">
      <Text><Text bold color="green">Next check  </Text>{step.action}</Text>
      <Text>{step.command}</Text>
    </Box>
  );
}

export function ConsensusDiagnosisView({ consensus, details, observation, commands, compact }: ConsensusDiagnosisViewProps) {
  if (!consensus && !details) return null;
  const body = consensus ? councilSections(consensus, observation) : parseExplanation(details!);
  if (compact) {
    const cause = body['Likely cause'].find(line => line.trim() && !/^confidence:/i.test(line));
    const summary = cause?.replace(/^Hypothesis:\s*/i, '') || body.Finding.find(line => line.trim() && line.trim() !== observation);
    const next = body['Next steps'].find(line => line.trim());
    return (
      <Box flexDirection="column">
        {summary && <Text><Text bold>{cause ? 'Likely cause' : 'Summary'}  </Text>{inlineText(summary)}</Text>}
        {commands?.[0] ? <NextCheck step={commands[0]} /> : next && <Text><Text bold color="green">Next check  </Text>{inlineText(next)}</Text>}
      </Box>
    );
  }
  if (commands?.length) {
    // Keep explanatory advice while presenting only locally scoped kubectl commands.
    const advice = body['Next steps'].filter(line => !/\bkubectl\b|^\s*(?:[-*]\s+)?(?:\*\*)?Command:/i.test(line));
    body['Next steps'] = commands.flatMap(({ action, command, verify }, i) => [
      `${i + 1}. ${action}`, `Command: ${command}`, `Verify: ${verify}`,
    ]);
    if (advice.some(line => line.trim())) body['Next steps'].push('', '**AI guidance**', ...advice);
  }
  return (
    <Box flexDirection="column">
      {sections.map(section => {
        const content = body[section].join('\n').trim() || (section === 'Finding' ? observation : undefined);
        return (
          <Box key={section} flexDirection="column" marginTop={1}>
            <Text color={section === 'Next steps' ? 'green' : 'cyan'} bold>{section}</Text>
            {content ? renderContent(section, content) : <Text dimColor>Not provided.</Text>}
          </Box>
        );
      })}
    </Box>
  );
}
