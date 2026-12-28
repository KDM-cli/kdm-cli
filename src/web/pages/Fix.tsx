import { useEffect, useState, type FormEvent } from 'react';
import type { WebFix, WebReview } from '../../server/web-actions';
import { useAction } from '../hooks';
import { plain } from '../model';
import { Dialog, Notice } from '../parts';

/** Position of a finding in a report. */
export interface FixTarget { scanId: string; result: number; finding: number }
/** Names the exact change that the user approved. */
export interface Approval { fixId: string; reviewId: string }

/** What will change and what is known about the problem. */
const Facts = ({ fix }: { fix: WebFix }) => (
  <>
    <p>{fix.summary}</p>
    <dl className="facts">
      <div><dt>Cluster</dt><dd>{fix.context}</dd></div>
      <div><dt>Changes</dt><dd>{[fix.target.namespace, fix.target.kind + '/' + fix.target.name].filter(Boolean).join(' / ')}</dd></div>
      {fix.container && <div><dt>Container</dt><dd>{fix.container}</dd></div>}
    </dl>
    <Notice title={fix.warning}>{fix.history}</Notice>
  </>
);

/** Log lines from the crash and their likely cause. */
const Evidence = ({ likely, logs }: WebFix) => (
  <>
    {likely && <p>Likely cause: <strong>{likely.title}</strong> ({Math.round(likely.confidence * 100)}% sure, from the log). {likely.hint}</p>}
    {Boolean(logs?.length) && <><p className="quiet">Log lines from the crash</p><pre className="excerpt">{logs!.map(plain).join('\n')}</pre></>}
  </>
);

interface ValueProps { fix: WebFix; value: string; busy: boolean; change: (value: string) => void; review: () => void; close: () => void }

/** Asks for the new value. */
function ValueForm({ fix, value, busy, change, review, close }: ValueProps) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    review();
  };
  return (
    <form onSubmit={submit}>
      <Evidence {...fix} />
      <p>Current value: <code>{fix.current}</code></p>
      <label>{fix.prompt}<input value={value} onChange={event => change(event.target.value)} type={fix.secret ? 'password' : 'text'}
        autoComplete={fix.secret ? 'new-password' : 'off'} autoCapitalize="off" spellCheck={false} autoFocus /></label>
      <p className="quiet">{fix.note}</p>
      <div className="toolbar">
        <button type="submit" className="primary" disabled={busy || !value}>Review change</button>
        <button type="button" onClick={close}>Cancel</button>
        {busy && <span role="status"><span className="spinner" aria-hidden="true" /> Checking with Kubernetes, nothing is changed yet…</span>}
      </div>
    </form>
  );
}

/** Shows the exact change and asks for approval. */
const ReviewStep = ({ review, approve, back }: { review: WebReview; approve: () => void; back: () => void }) => (
  <>
    <p className="status healthy">Kubernetes accepts this change (dry run)</p>
    <div className="change">
      <strong>{review.field}</strong>
      <div><span className="quiet">From</span><code>{review.old ?? '(not set)'}</code></div>
      <div><span className="quiet">To</span><code>{review.value}</code></div>
    </div>
    <p>{review.destructive ? 'This deletes the Pod and creates it again.' : 'This changes the live cluster.'}</p>
    <div className="toolbar">
      <button type="button" className={review.destructive ? 'danger' : 'primary'} onClick={approve}>{review.destructive ? 'Delete and recreate Pod' : 'Apply change'}</button>
      {/* Focus starts here, so a second Enter after the value cannot apply the change. */}
      <button type="button" onClick={back} autoFocus>Back</button>
    </div>
  </>
);

interface Props { target: FixTarget; close: () => void; apply: (approval: Approval) => void }

/** Guides the user from a finding to an approved change. */
export function Fix({ target, close, apply }: Props) {
  const { busy, error, send } = useAction();
  const [fix, setFix] = useState<WebFix>();
  const [value, setValue] = useState('');
  const [review, setReview] = useState<WebReview>();
  useEffect(() => {
    void send<WebFix>('/api/fix', target).then(answer => {
      setFix(answer);
      setValue(answer?.suggested ?? '');
    });
  }, []);
  const check = async () => setReview(await send<WebReview>('/api/fix/review', { fixId: fix!.fixId, input: value }));
  return (
    <Dialog title="Fix this finding" close={close}>
      {!fix && !error && <p role="status"><span className="spinner" aria-hidden="true" /> Checking the live resource and its owner…</p>}
      {fix && <Facts fix={fix} />}
      {error && <Notice title={fix ? 'Change this value' : 'KDM cannot fix this from here'} urgent>{error}</Notice>}
      {fix && !review && <ValueForm fix={fix} value={value} busy={busy} change={setValue} review={check} close={close} />}
      {fix && review && <ReviewStep review={review} back={() => setReview(undefined)} approve={() => apply({ fixId: fix.fixId, reviewId: review.reviewId })} />}
      {!fix && <div className="toolbar"><button type="button" onClick={close}>Close</button></div>}
    </Dialog>
  );
}
