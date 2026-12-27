import { inflateSync } from 'node:zlib';
import model from './crash-cause-model.json';

/**
 * Names the likely cause of a crash from its last log lines. This is a small linear model that runs offline.
 * It is only a hint: nothing may be changed because of it. See ml/crash-classifier for the training code.
 */
export type CrashCause = { label: string; confidence: number; title: string; hint: string };

/** Labels without text here, such as "unknown", are never shown. */
const TEXT: Record<string, [title: string, hint: string]> = {
  app_bug: ['a bug in the app code', 'Fix the code and rebuild the image.'],
  auth_failed: ['a login or access check failed', 'Check the user, password or token, and its permissions.'],
  bad_command: ['the start command cannot run', 'Check the command, the entrypoint and the image platform.'],
  database_schema: ['the database is missing a table or column', 'Check that the migrations ran against the right database.'],
  dependency_unreachable: ['the app cannot reach another service', 'Check that it is running and that the host and port are correct.'],
  disk_full: ['the disk or volume is full', 'Free some space or use a larger volume.'],
  invalid_config: ['a setting or config file is invalid', 'Check the value or file named in the log.'],
  missing_env: ['a required setting is missing', 'Set the variable named in the log.'],
  missing_file: ['a file is missing', 'Check the path, the image contents and the volume mounts.'],
  missing_module: ['a package or library is missing', 'Install it in the image and rebuild.'],
  out_of_memory: ['the app ran out of memory', 'Check its memory use before raising the limit.'],
  permission_denied: ['a file or port permission was denied', 'Check the container user and the volume permissions.'],
  port_in_use: ['the port is already in use', 'Use another port or stop the other process.'],
  tls_error: ['a TLS certificate problem', 'Check the certificate, its expiry date and the trusted CA.'],
};

const stack = new RegExp(model.stack);
const error = new RegExp(model.error, 'i');
const prefix = new RegExp(model.prefix);
const stop = new Set(model.stop);
const rules = model.rules.map(([label, pattern]) => ({ label, pattern: new RegExp(pattern, 'i') }));
let weights: Int8Array | undefined;

/** FNV-1a. Features are plain ASCII. */
function bucket(feature: string): number {
  let hash = 2166136261;
  for (let i = 0; i < feature.length; i++) hash = Math.imul(hash ^ feature.charCodeAt(i), 16777619);
  return (hash >>> 0) % model.size;
}

function features(lines: string[]): Map<number, number> {
  const useful = lines.slice(-100).map(line => line.replace(prefix, '').slice(0, 400))
    .filter(line => line.trim() && !stack.test(line)).slice(-40);
  const errors = useful.filter(line => error.test(line));
  const kept = (errors.length ? errors : useful).slice(-12);
  const found = new Map<number, number>();
  const add = (feature: string, weight: number) => {
    const key = bucket(feature);
    found.set(key, Math.max(found.get(key) ?? 0, weight));
  };
  kept.reverse().forEach((line, age) => {
    const weight = age < 3 ? 1 : 0.6;
    const words = (line.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/\d+/g, '0').match(/[a-z]+|\d+|[#$]/g) ?? [])
      .filter(word => !stop.has(word));
    words.forEach((word, i) => {
      add('w:' + word, weight);
      if (i + 1 < words.length) add('p:' + word + ' ' + words[i + 1], weight);
      if (i + 2 < words.length) add('t:' + word + ' ' + words[i + 1] + ' ' + words[i + 2], weight);
      if (word.length > 6) for (let j = 0; j + 5 <= word.length; j++) add('c:' + word.slice(j, j + 5), weight);
    });
  });
  if (!errors.length) add('no-error-line', 1);
  for (const { label, pattern } of rules) if (kept.some(line => pattern.test(line))) add('rule:' + label, 1.5);
  return found;
}

/** The best label with its probability, including "unknown". */
export function classifyCrash(lines: string[]): { label: string; confidence: number } {
  weights ??= new Int8Array(inflateSync(Buffer.from(model.weights, 'base64')));
  const found = features(lines);
  const length = Math.sqrt([...found.values()].reduce((sum, v) => sum + v * v, 0)) || 1;
  const count = model.labels.length;
  const scores = model.bias.map((bias, label) => {
    let sum = 0;
    for (const [key, value] of found) sum += value * weights![key * count + label];
    return (sum / length * model.scale + bias) * model.temperature;
  });
  const top = Math.max(...scores);
  const total = scores.reduce((sum, score) => sum + Math.exp(score - top), 0);
  return { label: model.labels[scores.indexOf(top)], confidence: 1 / total };
}

/** A cause worth showing, or nothing when the log is unclear. */
export function likelyCause(lines: string[]): CrashCause | undefined {
  if (!lines.length) return;
  const { label, confidence } = classifyCrash(lines);
  const text = TEXT[label];
  if (!text || confidence < model.threshold) return;
  return { label, confidence, title: text[0], hint: text[1] };
}
