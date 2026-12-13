import { analyzerProfiles } from '../analyzers/descriptors';
import { z } from 'zod';
import { parseTarget } from './request';

const name = z.string().trim().min(1).max(253);
export const adapterSchema = z.object({
  profile: z.enum([...analyzerProfiles]).optional(),
  filters: z.array(name).min(1).max(64).optional(),
  namespace: name.optional(), targetResource: name.optional(), labelSelector: name.optional(),
  explain: z.boolean().optional(), anonymize: z.boolean().optional(), backend: name.optional(),
  model: name.optional(), withDocs: z.boolean().optional(), withStats: z.boolean().optional(),
  output: z.enum(['text', 'json']).optional(),
}).strict();

export function adapterOptions(input: unknown, defaults: { backend?: string; filters?: string[] } = {}) {
  const request = adapterSchema.parse(input);
  parseTarget(request.targetResource);
  return { ...defaults, ...request, output: 'json' as const };
}
