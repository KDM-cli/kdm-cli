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
  // A server-wide default filter must not override a profile or resource the caller asked for.
  if (request.profile || request.targetResource) defaults = { ...defaults, filters: undefined };
  return { ...defaults, ...request, output: 'json' as const };
}
