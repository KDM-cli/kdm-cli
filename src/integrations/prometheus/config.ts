// Checks adapted from K8sGPT pkg/integration/prometheus/config_analyzer.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { posix } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseDocument } from 'yaml';
import { inspect } from '../../analyzers/inspect';
import type { Analyzer, Failure } from '../../analyzers/types';
import { listPods } from '../../kubernetes/resources';
import { mountedKey } from '../mounted-key';
import { relabelChecks } from './relabel';

const limit = 256 * 1024;
export function validateConfig(data: string, encoded: boolean) {
  if (Buffer.byteLength(data) > limit * (encoded ? 1.34 : 1)) throw new Error('Prometheus configuration exceeds validation budget');
  let bytes: Buffer = Buffer.from(data, encoded ? 'base64' : 'utf8');
  if (bytes[0] === 31 && bytes[1] === 139) {
    try { bytes = gunzipSync(bytes, { maxOutputLength: limit }); }
    catch { throw new Error('Unable to validate bounded compressed Prometheus configuration'); }
  }
  if (bytes.length > limit) throw new Error('Prometheus configuration exceeds validation budget');
  const doc = parseDocument(bytes.toString('utf8'));
  if (doc.errors.length)
    return { errors: [{ code: 'invalid-yaml', text: 'Invalid Prometheus YAML' }], scrapeJobs: 0, relabelRules: 0, discoveryJobs: 0 };
  let config;
  try {
    config = doc.toJS({ maxAliasCount: 32 });
  } catch { throw new Error('Prometheus YAML exceeds supported validator capabilities'); }
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      config.scrape_configs !== undefined && !Array.isArray(config.scrape_configs))
    return { errors: [{ code: 'invalid-config', text: 'Expected a configuration mapping with a scrape_configs list when present' }], scrapeJobs: 0, relabelRules: 0, discoveryJobs: 0 };
  const errors: Failure[] = [];
  let relabelRules = 0, discoveryJobs = 0;
  if (!config.scrape_configs?.length && !config.scrape_config_files?.length)
    errors.push({ code: 'no-scrapes', severity: 'info', text: 'No scrape jobs or external scrape configuration files are configured' });
  const names = new Set<string>();
  for (const [i, job] of (config.scrape_configs ?? []).entries()) {
    if (!job || typeof job.job_name !== 'string' || !job.job_name || names.has(job.job_name))
      errors.push({ code: 'scrape-job', text: 'Missing or duplicate job_name at scrape_configs[' + i + ']' });
    if (Array.isArray(job?.relabel_configs)) relabelRules += job.relabel_configs.length;
    if (Array.isArray(job?.metric_relabel_configs)) relabelRules += job.metric_relabel_configs.length;
    if (Array.isArray(job?.kubernetes_sd_configs) && job.kubernetes_sd_configs.length) discoveryJobs++;
    if (job && typeof job === 'object') { names.add(job.job_name); relabelChecks(job, i, errors); }
  }
  return { errors, scrapeJobs: names.size, relabelRules, discoveryJobs };
}

export const prometheusConfig: Analyzer = {
  name: 'PrometheusConfig',
  descriptor: { name: 'PrometheusConfig', profiles: ['integrations'], aliases: [], dependencies: [],
    subject: { kind: 'Pod', apiVersion: 'v1', scope: 'namespaced' }, readTarget: c => listPods(c) },
  async analyze(context) {
    return inspect(context, 'Pod', await listPods(context), () => [], async (pod, c, errors) => {
      const containers = pod.spec?.containers ?? [];
      const prom = containers.find(v => v.name === 'prometheus');
      const labels = pod.metadata?.labels;
      if (!prom && labels?.app !== 'prometheus' && labels?.['app.kubernetes.io/name'] !== 'prometheus') return;
      const reloader = containers.find(v => v.name === 'config-reloader' && v.args?.some(arg => arg.startsWith('--config-file=')));
      const container = reloader ?? prom ?? containers.find(v => v.args?.some(arg => arg.startsWith('--config.file=')));
      if (!container) throw new Error('Cannot identify Prometheus configuration container');
      const arg = container.args?.find(v => v.startsWith('--config.file=') || v.startsWith('--config-file='));
      const file = arg?.slice(arg.indexOf('=') + 1) ?? '/etc/prometheus/prometheus.yml';
      const mount = container.volumeMounts?.filter(v => file === v.mountPath || file.startsWith(v.mountPath.replace(/\/$/, '') + '/'))
        .sort((a,b) => b.mountPath.length - a.mountPath.length)[0];
      const volume = pod.spec?.volumes?.find(v => v.name === mount?.name);
      if (!mount || !volume || mount.subPathExpr || (!volume.configMap && !volume.secret))
        throw new Error('Prometheus configuration source is outside the mounted ConfigMap/Secret validator');
      const kind = volume.configMap ? 'ConfigMap' : 'Secret';
      const source = volume.configMap ?? volume.secret!;
      const name = volume.configMap?.name ?? volume.secret?.secretName;
      if (!name) throw new Error('Missing mounted configuration source name');
      const relative = posix.join(mount.subPath ?? '', posix.relative(mount.mountPath, file));
      if (!file.startsWith('/') || relative.startsWith('../')) throw new Error('Cannot resolve Prometheus configuration path');
      const key = source.items?.length ? source.items.find(item => item.path === relative)?.key : relative;
      if (!key) { errors.push({ code: 'missing-path', text: 'Prometheus configuration path is absent from volume items' }); return; }
      const read = await mountedKey(c, kind, name, key, 'prometheus-config', validateConfig, summary => ({
        validator: 'yaml-and-scrape-structure/v1', scrapeJobs: summary.scrapeJobs, relabelRules: summary.relabelRules,
        kubernetesDiscoveryJobs: summary.discoveryJobs,
      }));
      if (!read.hasKey) errors.push({ code: 'missing-config', text: read.found ? 'Mounted configuration key is missing' : 'Mounted configuration object is missing' });
      else errors.push(...read.result?.errors ?? []);
    });
  },
};
