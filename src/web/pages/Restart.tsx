import { useAction } from '../hooks';
import type { Workload } from '../model';
import { Dialog, Notice } from '../parts';

interface Props { workload: Workload; close: () => void; done: (message: string) => void }

/** Asks before restarting a container or deleting a Pod. */
export function Restart({ workload: { kind, name, namespace }, close, done }: Props) {
  const { busy, error, send } = useAction();
  const isPod = kind === 'pod';
  const confirm = async () => {
    const answer = await send<{ message: string }>('/api/restart', { kind, name, namespace });
    if (answer) done(answer.message);
  };
  return (
    <Dialog title={isPod ? 'Delete this Pod?' : 'Restart this container?'} close={close}>
      <p><strong>{isPod ? namespace + ' / ' + name : name}</strong></p>
      <p>{isPod ? 'Its controller, for example a Deployment, may create a new one. A Pod without a controller does not come back.'
        : 'It stops and starts again. Open connections to it are closed.'}</p>
      {error && <Notice title="That did not work" urgent>{error}</Notice>}
      <div className="toolbar">
        <button type="button" className={isPod ? 'danger' : 'primary'} disabled={busy} onClick={confirm}>{isPod ? 'Delete Pod' : 'Restart container'}</button>
        <button type="button" onClick={close}>Cancel</button>
        {busy && <span className="spinner" aria-label="Working" />}
      </div>
    </Dialog>
  );
}
