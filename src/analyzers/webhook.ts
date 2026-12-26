import type { Analyzer } from './types';
import { grouped } from '../kubernetes/related';
import { listServices } from '../kubernetes/resources';
import { attempt, inspect, receivers } from './inspect';

export function webhook(kind: string): Analyzer {
  return {
    name: kind,
    async analyze(context) {
      const items = await grouped(context, kind, kind.toLowerCase() + 's');
      return inspect(
        context,
        kind,
        items,
        () => [],
        async (config, c, errors) => {
          for (const hook of config.webhooks ?? []) {
            const ref = hook.clientConfig?.service;
            if (!ref && hook.clientConfig?.url) continue;
            const prefix = hook.name + ' — ';
            if (!ref?.name || !ref.namespace) {
              errors.push({ text: prefix + 'Missing receiver reference' });
              continue;
            }
            await attempt(c, prefix + 'receiver', async () => {
              const services = await listServices({
                ...c,
                namespace: ref.namespace,
                fieldSelector: 'metadata.name=' + ref.name,
              });
              const svc = services.find((s) => s.metadata?.name === ref.name);
              const receiver = ref.namespace + '/' + ref.name;
              if (!svc)
                return void errors.push({
                  code: 'missing-service',
                  text: prefix + 'Missing Service ' + receiver,
                });
              if (!svc.spec?.ports?.some((p) => p.port === (ref.port ?? 443))) {
                errors.push({
                  code: 'receiver-port',
                  text: prefix + 'Service ' + receiver + ' lacks port ' + (ref.port ?? 443),
                });
              }
              if (svc.spec?.type === 'ExternalName') return;
              for (const issue of await receivers(c, ref.name, ref.namespace)) {
                errors.push({ code: 'receiver', text: prefix + receiver + ' ' + issue.text });
              }
            });
          }
        },
      );
    },
  };
}
