import { memo, useEffect, useId, useRef } from 'react';
import { MessageSquare, Mic, RefreshCw, Square, X } from 'lucide-react';
import type { SourceRange } from '@markroot/core';
import type { locateComments } from '@markroot/comments';
import type { VoiceCommentUiState } from '../hooks/useVoiceComment.js';

export interface CommentsPanelVoiceProps {
  readonly state: VoiceCommentUiState;
  readonly shortcut?: string | undefined;
  readonly onStart: () => void;
  readonly onStop: () => void;
  readonly onCancel: () => void;
}

interface Props {
  busy: boolean;
  parsed: ReturnType<typeof locateComments> | undefined;
  activeId: string | undefined;
  selection: SourceRange;
  body: string;
  setBody(value: string): void;
  focusRequest?: number | undefined;
  replies: Record<string, string>;
  setReplies(value: Record<string, string>): void;
  onAdd(): void;
  onNavigate(id: string): void;
  onRepair(id: string): void;
  onReply(id: string): void;
  onStatus(id: string, status: 'open' | 'resolved'): void;
  onDelete(id: string): void;
  onAskAgent?: (() => void) | undefined;
  onSendThreadToAgent?: ((id: string) => void) | undefined;
  voice?: CommentsPanelVoiceProps | undefined;
}

export const CommentsPanel = memo(function CommentsPanel({
  busy,
  parsed,
  activeId,
  selection,
  body,
  setBody,
  focusRequest,
  replies,
  setReplies,
  onAdd,
  onNavigate,
  onRepair,
  onReply,
  onStatus,
  onDelete,
  onAskAgent,
  onSendThreadToAgent,
  voice,
}: Props) {
  const newCommentInput = useRef<HTMLTextAreaElement>(null);
  const handledFocusRequest = useRef(0);
  const commentInputId = useId();

  useEffect(() => {
    if (!focusRequest || focusRequest === handledFocusRequest.current || busy) return;
    handledFocusRequest.current = focusRequest;
    const input = newCommentInput.current;
    if (!input) return;
    input.focus();
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }, [focusRequest, busy]);

  return (
    <fieldset disabled={busy} className="inspector-body" style={{ border: 0, margin: 0, minWidth: 0 }}>
      <div className="selection-chip">
        Selected range: {selection.from}–{selection.to}
      </div>
      <div className="field">
        <div className="comment-field-header">
          <label htmlFor={commentInputId}>New comment</label>
          {voice && <VoiceCommentControls voice={voice} />}
        </div>
        <textarea
          id={commentInputId}
          ref={newCommentInput}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => {
            if (
              (event.metaKey || event.ctrlKey) &&
              event.key === 'Enter' &&
              selection.to > selection.from &&
              body.trim()
            ) {
              event.preventDefault();
              onAdd();
            }
          }}
          placeholder="Add a precise note…"
          rows={3}
        />
        {voice?.state.phase === 'transcribing' && voice.state.message && (
          <p className="microcopy voice-comment-status" role="status" aria-live="polite">
            {voice.state.message}
          </p>
        )}
        {voice?.state.error && (
          <p className="voice-comment-error" role="alert">
            {voice.state.error}
          </p>
        )}
      </div>
      <button className="primary wide" disabled={selection.to <= selection.from || !body.trim()} onClick={onAdd}>
        <MessageSquare size={15} />
        Add comment
      </button>
      {onAskAgent && (
        <button className="wide comment-agent-action" disabled={selection.to <= selection.from} onClick={onAskAgent}>
          Ask AI agent
        </button>
      )}
      <div className="thread-list">
        {parsed?.threads.map((thread) => {
          const orphan = parsed.orphans.includes(thread.id);
          return (
            <article
              key={thread.id}
              className={`${thread.status === 'resolved' ? 'resolved' : ''}${thread.id === activeId ? ' active' : ''}`}
            >
              <header>
                <button onClick={() => onNavigate(thread.id)}>
                  {orphan ? 'detached' : parsed.needsReview?.includes(thread.id) ? 'needs review' : thread.status}
                </button>
                {orphan && (
                  <button disabled={selection.to <= selection.from} onClick={() => onRepair(thread.id)}>
                    Attach to selection
                  </button>
                )}
                <button onClick={() => onStatus(thread.id, thread.status === 'open' ? 'resolved' : 'open')}>
                  {thread.status === 'open' ? 'Resolve' : 'Reopen'}
                </button>
                <button onClick={() => onDelete(thread.id)} title="Delete thread" aria-label="Delete comment thread">
                  <X size={13} />
                </button>
              </header>
              {thread.messages.map((message) => (
                <div className="message" key={message.id}>
                  <strong>{message.author.displayName}</strong>
                  <p>{message.body}</p>
                  <time>{new Date(message.createdAt).toLocaleString()}</time>
                </div>
              ))}
              <div className="reply">
                <input
                  aria-label="Reply"
                  value={replies[thread.id] ?? ''}
                  onChange={(event) => setReplies({ ...replies, [thread.id]: event.target.value })}
                  placeholder="Reply…"
                />
                <button onClick={() => onReply(thread.id)}>Send</button>
              </div>
              {onSendThreadToAgent && (
                <button className="comment-agent-action" onClick={() => onSendThreadToAgent(thread.id)}>
                  Send to AI agent
                </button>
              )}
            </article>
          );
        })}
      </div>
      {parsed?.orphans.length ? (
        <p className="warning">
          {parsed.orphans.length} thread(s) are detached. Select their passage and choose Attach to selection.
        </p>
      ) : null}
    </fieldset>
  );
});

function VoiceCommentControls({ voice }: { voice: CommentsPanelVoiceProps }) {
  const { state, shortcut, onStart, onStop, onCancel } = voice;
  if (state.phase === 'idle') {
    const title = shortcut
      ? `Tap or hold ${shortcut} to dictate, Esc to cancel`
      : 'Dictate a comment with Chrome on-device AI';
    return (
      <div className="voice-comment-controls">
        <button type="button" className="voice-comment-button" onClick={onStart} title={title}>
          <Mic size={13} />
          Dictate
          {shortcut && <kbd className="voice-shortcut-key">{shortcut}</kbd>}
        </button>
      </div>
    );
  }
  if (state.phase === 'recording') {
    const title = shortcut ? `Release or press ${shortcut} to transcribe, Esc to cancel` : 'Stop and transcribe';
    return (
      <div className="voice-comment-controls">
        <button type="button" className="voice-comment-button recording" onClick={onStop} title={title}>
          <Square size={11} />
          Stop ({formatElapsed(state.elapsedSeconds)})
        </button>
        <button
          type="button"
          className="voice-comment-cancel"
          onClick={onCancel}
          title="Cancel dictation (Esc)"
          aria-label="Cancel dictation"
        >
          <X size={13} />
        </button>
      </div>
    );
  }
  return (
    <div className="voice-comment-controls">
      <span className="voice-comment-busy">
        <RefreshCw className="spin" size={12} />
        {state.phase === 'starting' ? 'Starting…' : 'Transcribing…'}
      </span>
      <button
        type="button"
        className="voice-comment-cancel"
        onClick={onCancel}
        title="Cancel dictation"
        aria-label="Cancel dictation"
      >
        <X size={13} />
      </button>
    </div>
  );
}

function formatElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
