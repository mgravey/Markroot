import { memo, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { MapPin, MessageSquare, Mic, Pencil, RefreshCw, Square, TextQuote, X } from 'lucide-react';
import type { SourceRange } from '@markroot/core';
import type { CommentMessage, ParsedComments } from '@markroot/comments';
import { editKey, type CommentEdit } from '../hooks/useComments.js';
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
  parsed: ParsedComments | undefined;
  activeId: string | undefined;
  revealRequest?: number;
  selection: SourceRange | undefined;
  actorId: string;
  edits: ReadonlyMap<string, CommentEdit>;
  setEdit(key: string, edit: CommentEdit | undefined): void;
  onSaveEdit(threadId: string, messageId: string): void;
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
  revealRequest,
  selection,
  actorId,
  edits,
  setEdit,
  onSaveEdit,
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
  const targetId = useId();
  const activeThread = useRef<HTMLElement>(null);
  const activePresent = parsed?.threads.some((thread) => thread.id === activeId);
  const canPost = Boolean(selection && body.trim());

  // A new ID may arrive before the sidecars have reloaded. Leave manual scrolling alone on other renders.
  useLayoutEffect(() => {
    const card = activeThread.current;
    const list = card?.parentElement;
    if (!card || !list) return;
    const top = card.offsetTop - 8;
    const bottom = card.offsetTop + card.offsetHeight + 8;
    if (top < list.scrollTop || bottom - top > list.clientHeight) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [activeId, activePresent, revealRequest]);

  useEffect(() => {
    if (!focusRequest || focusRequest === handledFocusRequest.current || busy) return;
    handledFocusRequest.current = focusRequest;
    const input = newCommentInput.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }, [focusRequest, busy]);

  return (
    <fieldset disabled={busy} className="inspector-body comments-panel">
      <div className="comments-layout">
        <div className="thread-list" role="region" aria-label="Comment threads">
          {parsed?.orphans.length ? (
            <p className="warning">
              {parsed.orphans.length} detached {parsed.orphans.length === 1 ? 'thread' : 'threads'}. Place the cursor or
              select text to reattach.
            </p>
          ) : null}
          {!parsed?.threads.length && <p className="comments-empty">No comments yet</p>}
          {parsed?.threads.map((thread) => {
            const range = parsed.ranges.get(thread.id);
            const orphan = !range;
            const active = thread.id === activeId;
            return (
              <article
                key={thread.id}
                ref={active ? activeThread : undefined}
                className={`${thread.status === 'resolved' ? 'resolved' : ''}${active ? ' active' : ''}`}
              >
                <header>
                  <button onClick={() => onNavigate(thread.id)}>
                    {orphan ? 'detached' : parsed.needsReview?.includes(thread.id) ? 'needs review' : thread.status}
                  </button>
                  {orphan && (
                    <button disabled={!selection} onClick={() => onRepair(thread.id)}>
                      {selection && selection.from === selection.to ? 'Attach at cursor' : 'Attach to selection'}
                    </button>
                  )}
                  <button onClick={() => onStatus(thread.id, thread.status === 'open' ? 'resolved' : 'open')}>
                    {thread.status === 'open' ? 'Resolve' : 'Reopen'}
                  </button>
                  <button onClick={() => onDelete(thread.id)} title="Delete thread" aria-label="Delete comment thread">
                    <X size={13} />
                  </button>
                </header>
                {range && (
                  <button className="thread-anchor" onClick={() => onNavigate(thread.id)} title="Go to comment">
                    <CommentTarget source={parsed.cleanSource} range={range} />
                  </button>
                )}
                {thread.messages.map((message) => (
                  <ThreadMessage
                    key={message.id}
                    message={message}
                    editable={message.author.actorId === actorId}
                    edit={edits.get(editKey(thread.id, message.id))}
                    onChange={(edit) => setEdit(editKey(thread.id, message.id), edit)}
                    onSave={() => onSaveEdit(thread.id, message.id)}
                  />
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
        <div className="comment-composer">
          <div className="field">
            <div className="comment-field-header">
              <label htmlFor={commentInputId}>New comment</label>
              {voice && <VoiceCommentControls voice={voice} />}
            </div>
            <div id={targetId} className="comment-context">
              {selection && parsed ? (
                <CommentTarget source={parsed.cleanSource} range={selection} />
              ) : (
                'Click a spot or select text in the document.'
              )}
            </div>
            <textarea
              id={commentInputId}
              aria-describedby={targetId}
              ref={newCommentInput}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canPost) {
                  event.preventDefault();
                  onAdd();
                }
              }}
              placeholder="Write a comment…"
              rows={2}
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
          <div className="comment-actions">
            <button className="primary" disabled={!canPost} onClick={onAdd}>
              <MessageSquare size={15} />
              Add comment
            </button>
            {onAskAgent && (
              <button
                className="comment-agent-action"
                disabled={!selection || selection.to <= selection.from}
                onClick={onAskAgent}
              >
                Ask AI agent
              </button>
            )}
          </div>
        </div>
      </div>
    </fieldset>
  );
});

function CommentTarget({ source, range: { from, to } }: { source: string; range: SourceRange }) {
  if (from !== to) {
    return (
      <span className="comment-target" title={`Selected range: ${from}–${to}`}>
        <TextQuote size={14} />
        <span>{source.slice(from, Math.min(to, from + 120))}</span>
      </span>
    );
  }
  return (
    <span className="comment-target point" title={`Cursor at position ${from}`}>
      <MapPin size={14} />
      <span className="before-point">
        <bdi>{source.slice(Math.max(0, from - 32), from).replace(/\r?\n/g, '↵')}</bdi>
      </span>
      <span className="point-marker" role="img" aria-label="Insertion point" />
      <span>{source.slice(from, from + 32).replace(/\r?\n/g, '↵')}</span>
    </span>
  );
}

function ThreadMessage({
  message,
  editable,
  edit,
  onChange,
  onSave,
}: {
  message: CommentMessage;
  editable: boolean;
  edit: CommentEdit | undefined;
  onChange(edit: CommentEdit | undefined): void;
  onSave(): void;
}) {
  const editButton = useRef<HTMLButtonElement>(null);
  const editing = editable && edit !== undefined;
  const stale = edit && edit.original !== message.body;
  const canSave = edit && !stale && edit.body.trim() && edit.body.trim() !== message.body.trim();
  const cancel = () => {
    onChange(undefined);
    editButton.current?.focus({ preventScroll: true });
  };
  return (
    <div className="message">
      <div className="message-header">
        <strong>{message.author.displayName}</strong>
        {editable && (
          <button
            ref={editButton}
            onClick={() => (editing ? cancel() : onChange({ original: message.body, body: message.body }))}
          >
            {editing ? (
              'Cancel'
            ) : (
              <>
                <Pencil size={12} /> Edit
              </>
            )}
          </button>
        )}
        {editing && (
          <button className="primary" disabled={!canSave} onClick={onSave}>
            Save edit
          </button>
        )}
      </div>
      {editing ? (
        <div className="field message-edit">
          {stale && (
            <div role="alert" className="warning">
              This comment changed elsewhere. Copy your draft before cancelling. Current text: {message.body}
            </div>
          )}
          <textarea
            autoFocus
            aria-label="Edit comment"
            rows={3}
            value={edit.body}
            onChange={(event) => onChange({ ...edit, body: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                cancel();
              } else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canSave) {
                event.preventDefault();
                onSave();
              }
            }}
          />
        </div>
      ) : (
        <p>{message.body}</p>
      )}
      <time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString()}</time>
      {message.editedAt && (
        <time dateTime={message.editedAt} title={new Date(message.editedAt).toLocaleString()}>
          {' '}
          · edited
        </time>
      )}
    </div>
  );
}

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
