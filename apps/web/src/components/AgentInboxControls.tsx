import { useId, useLayoutEffect, useRef, useState } from 'react';
import { describeIncomingAgentRequest, type IncomingAgentRequest } from '../agent-activation.js';
import type { AgentInboxContext, AgentInboxItem } from '../agent-inbox.js';

export function AgentActivationDialog({
  folderName,
  request,
  onActivate,
  onDismiss,
}: {
  folderName: string;
  request: IncomingAgentRequest;
  onActivate(): void;
  onDismiss(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const activateButton = useRef<HTMLButtonElement>(null);
  const title = useId();
  const detail = describeIncomingAgentRequest(request);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!element.open) element.showModal();
    activateButton.current?.focus();
    return () => {
      if (element.open) element.close();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className="agent-request-dialog agent-activation-dialog"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
    >
      <h2 id={title}>Activate AI agent channel?</h2>
      <p className="agent-request-context">
        An AI agent wants to talk to this tab for <strong>{folderName}</strong>.
      </p>
      {detail && <p className="agent-activation-detail">{detail}</p>}
      <p className="agent-activation-note">
        Activating lets agents in this folder see your open document and selection, open, save, or export documents, add
        comments, and propose edits for review. You can turn this off anytime in Settings.
      </p>
      <div className="agent-request-actions">
        <button type="button" onClick={onDismiss}>
          Not now
        </button>
        <button ref={activateButton} type="button" className="primary" onClick={onActivate}>
          Activate for {folderName}
        </button>
      </div>
    </dialog>
  );
}

export function AgentRequestDialog({
  context,
  onSend,
  onClose,
}: {
  context: AgentInboxContext;
  onSend(message: string): Promise<unknown>;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const messageField = useRef<HTMLTextAreaElement>(null);
  const title = useId();
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    messageField.current?.focus();
    return () => {
      if (element.open) element.close();
    };
  }, []);

  async function submit() {
    if (sending || !message.trim()) return;
    setSending(true);
    setFailed(false);
    try {
      await onSend(message.trim());
      onClose();
    } catch {
      setFailed(true);
      setSending(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="agent-request-dialog"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!sending) onClose();
      }}
    >
      <h2 id={title}>{context.kind === 'thread' ? 'Send to AI agent' : 'Ask AI agent'}</h2>
      <p className="agent-request-context">{contextDescription(context)}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span>Message</span>
          <textarea
            ref={messageField}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            readOnly={sending}
            rows={4}
            required
          />
        </label>
        {failed && <p role="alert">Could not send the request. Try again.</p>}
        <div className="agent-request-actions">
          <button type="button" onClick={onClose} disabled={sending}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={sending || !message.trim()}>
            {sending ? 'Sending…' : 'Send request'}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function AgentInboxList({
  items,
  onWithdraw,
}: {
  items: readonly AgentInboxItem[];
  onWithdraw(id: string): void;
}) {
  const title = useId();
  return (
    <section className="agent-inbox" aria-labelledby={title}>
      <h3 id={title}>Requests to AI agents</h3>
      {items.length ? (
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <p id={`${title}-${item.id}`}>{item.message}</p>
              <small>{contextDescription(item)}</small>
              <button type="button" aria-describedby={`${title}-${item.id}`} onClick={() => onWithdraw(item.id)}>
                Withdraw
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>No requests waiting.</p>
      )}
    </section>
  );
}

function contextDescription(context: AgentInboxContext): string {
  const kind = context.kind === 'thread' ? 'Comment thread' : 'Selection';
  if (!context.document) return kind;
  const line = context.selection ? ` · line ${context.selection.line}` : '';
  return `${kind} in ${context.document}${line}`;
}
