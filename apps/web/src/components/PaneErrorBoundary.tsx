import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  /** Shown in the fallback, e.g. "Rendered view". */
  readonly label: string;
  /** When any value changes (open document, panel, mode), a failed pane retries automatically. */
  readonly resetKeys?: readonly unknown[];
  readonly children: ReactNode;
  readonly onError?: (error: unknown, info: ErrorInfo) => void;
}

interface State {
  readonly error: unknown;
  readonly failed: boolean;
}

/** A lazy chunk that no longer exists (typically after a redeploy) only recovers with a full reload. */
export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
    message,
  );
}

function sameKeys(a: readonly unknown[] = [], b: readonly unknown[] = []): boolean {
  return a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
}

/**
 * Keeps a render failure inside one pane, so the rest of the workspace (and unsaved source) stays usable.
 */
export class PaneErrorBoundary extends Component<Props, State> {
  override state: State = { error: undefined, failed: false };

  static getDerivedStateFromError(error: unknown): State {
    return { error, failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(`${this.props.label} failed to render`, error, info.componentStack);
    this.props.onError?.(error, info);
  }

  override componentDidUpdate(previous: Props): void {
    if (this.state.failed && !sameKeys(previous.resetKeys, this.props.resetKeys)) this.reset();
  }

  private readonly reset = () => this.setState({ error: undefined, failed: false });

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const { error } = this.state;
    const chunk = isChunkLoadError(error);
    return (
      <div className="pane-error" role="alert">
        <strong>{this.props.label} could not be displayed.</strong>
        <p>
          {chunk
            ? 'Markroot was updated since this page loaded. Reload to get the latest version.'
            : error instanceof Error
              ? error.message
              : String(error)}
        </p>
        <div className="pane-error-actions">
          {chunk ? (
            <button className="primary" onClick={() => window.location.reload()}>
              Reload
            </button>
          ) : (
            <button className="primary" onClick={this.reset}>
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }
}
