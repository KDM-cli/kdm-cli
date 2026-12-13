import { volumes } from '../kubernetes/related';
import { attempt,dependencies } from './inspect';
import type * as k8s from '@kubernetes/client-node';
import type { Analyzer, AnalyzerContext, AnalyzerResult, Failure } from './types';
import { listStorageClasses, listPersistentVolumeClaims } from '../kubernetes/resources';

/**
 * Checks for PVCs referencing non-existent StorageClasses.
 * @param pvcs List of PVCs.
 * @param storageClassNames Set of valid StorageClass names.
 * @returns Array of failures found.
 */
const checkOrphanedPVCs = (
  pvcs: k8s.V1PersistentVolumeClaim[],
  storageClassNames: Set<string>,
): AnalyzerResult[] => {
  return pvcs.flatMap((pvc) => {
    const scName = pvc.spec?.storageClassName;
    if (!scName || storageClassNames.has(scName)) return [];
    return [{
      kind: 'Storage',
      name: pvc.metadata?.name ?? 'unknown-pvc',
      namespace: pvc.metadata?.namespace ?? 'default',
      errors: [{ text: `PVC references StorageClass '${scName}' which does not exist` }],
    }];
  });
};

/**
 * Checks StorageClasses for deprecated or unusual provisioners.
 * @param sc The StorageClass object.
 * @returns Array of failures found.
 */
const checkStorageClassProvisioner = (sc: k8s.V1StorageClass): Failure[] => {
  if (!sc.provisioner) {
    return [{ text: 'StorageClass has no provisioner set' }];
  }
  return [];
};

/**
 * Analyzer implementation focused on Kubernetes storage resources.
 * Checks StorageClasses and PVC-to-StorageClass references.
 */
export const StorageAnalyzer: Analyzer = {
  name: 'Storage',
  async analyze(context: AnalyzerContext): Promise<AnalyzerResult[]> {
    // PVC labels and names do not constrain the StorageClasses they reference.
    const [classes, claims] = await Promise.allSettled([
      listStorageClasses({ ...context, requireCompleteList: true, labelSelector: undefined, fieldSelector: undefined }),
      listPersistentVolumeClaims(context),
    ]);
    if (classes.status==='rejected') {
      if (!context.reportReadError) throw classes.reason;
      context.reportReadError('StorageClasses',classes.reason);
    }
    const storageClasses = classes.status==='fulfilled' ? classes.value : [];
    if (claims.status === 'rejected') {
      if (!context.reportReadError) throw claims.reason;
      context.reportReadError('PersistentVolumeClaims', claims.reason);
    }
    const pvcs = claims.status === 'fulfilled' ? claims.value : [];
    const referenced = new Set(pvcs.map(pvc => pvc.spec?.storageClassName));

    const scNames = new Set(storageClasses.map((sc) => sc.metadata?.name ?? ''));
    const results: AnalyzerResult[] = [];

    const defaults=storageClasses.filter(sc=>['storageclass.kubernetes.io/is-default-class','storageclass.beta.kubernetes.io/is-default-class']
      .some(key=>sc.metadata?.annotations?.[key]==='true'));
    for (const sc of storageClasses) {
      if ((context.selected || context.labelSelector) && !referenced.has(sc.metadata?.name)) continue;
      const errors = checkStorageClassProvisioner(sc);
      if (defaults.length>1 && defaults.includes(sc)) errors.push({severity:'info',code:'multiple-defaults',text:'Multiple default StorageClasses'});
      if (errors.length > 0) {
        results.push({
          kind: 'Storage',
          name: sc.metadata?.name ?? 'unknown-storageclass',
          errors,
        });
      }
    }

    if (classes.status==='fulfilled') results.push(...checkOrphanedPVCs(pvcs, scNames));
    if (context.reads) {
      const c=dependencies(context);
      const scoped=context.namespace || context.selected || context.labelSelector;
      const names=new Set(pvcs.map(p=>p.spec?.volumeName).filter(Boolean));
      if (!scoped || names.size) {
        const items=await attempt(c,'PersistentVolumes',()=>volumes(c));
        for (const pv of items ?? []) {
          const name=pv.metadata?.name;
          const phase=pv.status?.phase;
          if (!name || (scoped && !names.has(name)) || !['Released','Failed'].includes(phase ?? '')) continue;
          results.push({kind:'PersistentVolume',name,errors:[{severity:phase==='Released'?'info':'error',code:'phase',text:'PersistentVolume is '+phase}]});
        }
      }
    }
    return results;
  },
};
