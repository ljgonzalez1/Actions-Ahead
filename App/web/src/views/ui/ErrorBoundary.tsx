import { Component, type ErrorInfo, type ReactNode } from 'react';
import { hardReload } from '../../app/pwa.ts';
import { reportError } from '../../app/errors.ts';
import { t } from '../../i18n/index.ts';
import { Icon } from './Icon.tsx';

/**
 * A part of the screen that failed shows a small panel instead of taking the whole site down:
 *  · «app»: the whole screen (try again, reload, reload everything)
 *  · «area»: one view (the diagram, the board…) keeps the rest of the screen working
 *  · «window»: a dialog or an editor closes itself (onClose) and a message says why
 * The error is reported once (console and a snackbar), never in a loop.
 */

interface Props {
  scope: 'app' | 'area' | 'window';
  /** Windows: what closes them */
  onClose?: () => void;
  /** Changing it clears the error (for example another view) */
  resetKey?: unknown;
  children: ReactNode;
}

interface State {
  error: Error | null;
  key: unknown;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, key: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return Object.is(props.resetKey, state.key) ? null : { error: null, key: props.resetKey };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    reportError(error, `${this.props.scope}${info.componentStack ? `\n${info.componentStack.split('\n').slice(0, 6).join('\n')}` : ''}`);
    if (this.props.scope === 'window') this.props.onClose?.();
  }

  private retry = (): void => this.setState({ error: null });

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    if (this.props.scope === 'window') return null;
    const m = safeMessages();
    return (
      <div className={this.props.scope === 'app' ? 'center-screen' : 'area-error'} role="alert">
        <div className="empty-card">
          <Icon name="warning" size="2rem" className="text-error" />
          <h2>{m.title}</h2>
          <p>{m.body}</p>
          <div className="row-actions">
            <button type="button" className="btn btn-filled" onClick={this.retry}>
              <Icon name="refresh" />
              {m.retry}
            </button>
            <button type="button" className="btn btn-tonal" onClick={() => location.reload()}>
              {m.reload}
            </button>
            {this.props.scope === 'app' && (
              <button type="button" className="btn btn-text" onClick={() => void hardReload()}>
                {m.reset}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}

/** The texts, even when the language could not be loaded */
function safeMessages(): { title: string; body: string; retry: string; reload: string; reset: string } {
  try {
    const m = t();
    return { title: m.crash.title, body: m.crash.body, retry: m.common.retry, reload: m.common.reload, reset: m.reload.button };
  } catch {
    return { title: 'Something went wrong', body: 'Your plan is safe on the server.', retry: 'Try again', reload: 'Reload', reset: 'Reload the app' };
  }
}
