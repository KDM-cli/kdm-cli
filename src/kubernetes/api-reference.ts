import http from 'node:http';
import https from 'node:https';
import type { AnalyzerContext, AnalyzerResult } from '../analyzers/types';
import type { DiagnosticEvidence, DiagnosticFinding } from '../analysis/contracts';
import { clean } from '../analysis/evidence';
import { getKubeConfig } from './client';
import { transportSignal } from './deadline';

interface Schema {
  description?: string;
  $ref?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  'x-kubernetes-group-version-kind'?: { group: string; version: string; kind: string }[];
}
type Definitions = Record<string, Schema>;

export function describeSchema(definitions: Definitions, key: string, path: readonly string[] = []) {
  let node: Schema | undefined = definitions[key];
  let index = 0;
  const seen = new Set<Schema>();
  while (node && !seen.has(node) && seen.size < 64) {
    seen.add(node);
    if (node.$ref) {
      if (!node.$ref.startsWith('#/definitions/')) return;
      node = definitions[node.$ref.slice('#/definitions/'.length)];
    } else if (index === path.length) {
      return typeof node.description === 'string' ? clean(node.description).slice(0, 1024) : undefined;
    } else if (node.items) node = node.items;
    else node = node.properties?.[path[index++]];
  }
}

async function loadDefinitions(context: AnalyzerContext, signal: AbortSignal): Promise<Definitions> {
  const config = getKubeConfig(context);
  const url = new URL(config.getCurrentCluster()!.server.replace(/\/$/, '') + '/openapi/v2');
  const options: https.RequestOptions = { headers: { Accept: 'application/json' } };
  await config.applyToHTTPSOptions(options);
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).get(url, { ...options, signal }, async response => {
      try {
        if (response.statusCode !== 200) throw new Error('Schema unavailable');
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of response) {
          size += chunk.length;
          if (size > 16 * 1024 * 1024) throw new Error('Schema exceeds limit');
          chunks.push(chunk);
        }
        const { definitions } = JSON.parse(Buffer.concat(chunks).toString());
        if (!definitions || typeof definitions !== 'object') throw new Error('Invalid schema');
        resolve(definitions);
      } catch (error) {
        response.destroy();
        reject(error);
      }
    });
    request.on('error', reject);
  });
}

export async function attachReferences(context: AnalyzerContext, rows: AnalyzerResult[], byId: Map<string, DiagnosticFinding>, signal: AbortSignal, observations: DiagnosticEvidence[]) {
  try {
    const definitions = await context.reads!.issue(() => loadDefinitions(context, transportSignal.getStore() ?? signal));
    const kinds = new Map<string, string>();
    for (const [key, schema] of Object.entries(definitions)) {
      for (const gvk of schema['x-kubernetes-group-version-kind'] ?? []) {
        kinds.set(JSON.stringify([gvk.group, gvk.version, gvk.kind]), key);
      }
    }
    const evidence = new Map(observations.map(item => [item.id, item]));
    let found = 0;
    let missing = 0;
    for (const row of rows) for (const error of row.errors) {
      const subject = byId.get(error.findingId!)!.subject;
      const key = subject.runtime === 'kubernetes' && kinds.get(JSON.stringify([subject.apiGroup, subject.apiVersion, subject.kind]));
      const fields = (error.evidenceIds ?? []).flatMap(id => {
        const item = evidence.get(id);
        return item?.subject.kind === subject.kind ? Object.keys(item.value ?? {}) : [];
      });
      const field = key && fields.find(path => describeSchema(definitions, key, path.split('.')));
      const description = key && describeSchema(definitions, key, field ? field.split('.') : []);
      if (description) {
        error.kubernetesDoc = key + (field ? '.' + field : '') + ' — ' + description;
        found++;
      } else missing++;
    }
    return found ? missing ? 'partial' : 'available' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}
