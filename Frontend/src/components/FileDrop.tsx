import { useEffect, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from 'react';
import { Modal } from './Modal';

const ACCEPTED = /\.(xlsx|csv)$/i;

const fmtSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

interface Props {
  title: string;
  hint?: string;
  busy?: boolean;
  /** Resolve true on success so the file is cleared; on failure the file stays for a retry. `answer` is what `ask` collected. */
  onSubmit: (file: File, answer: string) => Promise<boolean | void>;
  submitLabel?: string;
  /** When given, clicking the box (or dropping a file) first asks for this value in a small dialog; only then can a file be chosen. */
  ask?: { title: string; label: string; placeholder?: string };
  /** Called whenever the chosen file (or the asked value) changes, and with null when it is removed; used to preview a file before it is sent. */
  onPick?: (file: File | null, answer: string) => void;
  /** Keeps the submit button disabled, e.g. while a preview shows problems. */
  blocked?: boolean;
  /** Shown under the chosen file, e.g. a preview of what will be uploaded. */
  children?: ReactNode;
}

/** Drop area plus a confirm card. */
export function FileDrop({ title, hint, busy, onSubmit, submitLabel = 'Upload', ask, onPick, blocked, children }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState('');
  // what the dialog asked for, once given; a file dropped while the dialog is open waits here
  const [answer, setAnswer] = useState('');
  const [asking, setAsking] = useState(false);
  const [draft, setDraft] = useState('');
  const [waiting, setWaiting] = useState<File | null>(null);

  useEffect(() => {
    if (!onPick) return;
    onPick(file && (!ask || answer) ? file : null, answer);
    // onPick is a fresh function each render; only a new file or answer should trigger it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, answer]);

  function pick(f: File | undefined) {
    if (!f) return;
    if (!ACCEPTED.test(f.name)) {
      setError('Please choose an Excel file (.xlsx) or a .csv file.');
      return;
    }
    setError('');
    setFile(f);
  }

  /** Clicking the box or dropping a file: ask first if something is still needed, otherwise go straight to choosing. */
  function start(dropped?: File) {
    if (ask && !answer) {
      setWaiting(dropped ?? null);
      setDraft('');
      setAsking(true);
      return;
    }
    if (dropped) pick(dropped);
    else input.current?.click();
  }

  function confirmAnswer(e: FormEvent) {
    e.preventDefault();
    const value = draft.trim();
    if (!value) return;
    setAnswer(value);
    setAsking(false);
    // a dropped file carries on; otherwise open the file chooser (this runs in the same click, so the browser allows it)
    if (waiting) pick(waiting);
    else if (!file) input.current?.click();
    setWaiting(null);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    const dropped = e.dataTransfer.files[0];
    if (dropped) start(dropped);
  }

  function clear() {
    setFile(null);
    setAnswer('');
    if (input.current) input.current.value = '';
  }

  return (
    <>
      <div
        className={`dropzone${over ? ' over' : ''}${busy ? ' busy' : ''}`}
        onClick={() => start()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && start()}
      >
        <span className="dropzone-icon">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
          </svg>
        </span>
        <strong>{title}</strong>
        {hint && <span className="muted">{hint}</span>}
        <input ref={input} type="file" accept=".xlsx,.csv" hidden onClick={(e) => e.stopPropagation()} onChange={(e) => pick(e.target.files?.[0])} />
      </div>

      {ask && asking && (
        <Modal title={ask.title} onClose={() => setAsking(false)}>
          <form className="stack" onSubmit={confirmAnswer}>
            <div className="field">
              <label htmlFor="ask-value">{ask.label}</label>
              <input id="ask-value" className="input" autoFocus autoComplete="off" placeholder={ask.placeholder} value={draft} onChange={(e) => setDraft(e.target.value)} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
              <button className="btn" disabled={!draft.trim()}>
                Continue
              </button>
              <button type="button" className="btn btn-danger" onClick={() => setAsking(false)}>
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}

      {error && (
        <div className="alert" style={{ marginTop: 18 }}>
          {error}
        </div>
      )}

      {file && (
        <div className="card file-card" style={{ marginTop: 18 }}>
          <span className="file-icon">{(file.name.split('.').pop() ?? '').toUpperCase()}</span>
          <div className="file-meta">
            <strong>{file.name}</strong>
            <span>{fmtSize(file.size)}</span>
            {ask && answer && (
              <span className="file-answer">
                {ask.title}: <strong>{answer}</strong>
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    setDraft(answer);
                    setAsking(true);
                  }}
                >
                  Change
                </button>
              </span>
            )}
          </div>
          <button className="btn btn-quiet" disabled={busy} onClick={clear}>
            Remove
          </button>
          <button
            className="btn"
            disabled={busy || blocked}
            onClick={async () => {
              if ((await onSubmit(file, answer)) !== false) clear();
            }}
          >
            {busy ? 'Uploading…' : submitLabel}
          </button>
        </div>
      )}
      {file && children}
    </>
  );
}
