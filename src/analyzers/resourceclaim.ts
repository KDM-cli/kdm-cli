// Checks adapted from K8sGPT pkg/analyzer/resource_claim.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, list, optional } from './optional-resource';
const version = 'resource.k8s.io/v1';
const deviceClass = api('DeviceClass', version, true, 'deviceclasses');
export const resourceClaim = optional(api('ResourceClaim', version), async (obj, c, errors) => {
  const requests = obj.spec?.devices?.requests ?? [];
  const names = new Set<string>(requests.flatMap((r: any) =>
    [r.exactly ?? r, ...(r.firstAvailable ?? [])].map(v => v.deviceClassName).filter(Boolean)));
  for (const name of names) {
    const found = await list({ ...c, fieldSelector: 'metadata.name=' + name }, deviceClass);
    if (!found.some(v => v.metadata?.name === name)) errors.push({ code: 'missing-device-class', text: 'Missing DeviceClass ' + name });
  }
}, [deviceClass]);
