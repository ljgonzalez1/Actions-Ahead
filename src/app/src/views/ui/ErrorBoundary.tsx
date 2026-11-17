import { Component, useState, type ErrorInfo, type ReactNode } from 'react';
import { developerText, describeError, reportError } from '../../app/errors.ts';
import { hardReload } from '../../app/pwa.ts';
import { t } from '../../i18n/index.ts';
import { copyText } from '../../lib/files.ts';
import { Icon } from './Icon.tsx';

/**
 * A part of the screen that failed shows a small panel instead of taking the whole site down:
 *  · «app»: the whole screen (try again, reload, reload everything)
 *  · «area»: one view (the diagram, the board…) keeps the rest of the screen working
 *  · «window»: a dialog or an editor closes itself (onClose) and a message says why
 * The error is reported once (console, the server, a notice), never in a loop. The panel shows the
 * technical details for whoever fixes it (they can be copied). When the panel itself cannot be
 * drawn the error goes up to the boundary around it, and above the outermost one the site shows
 * its static error page (main.tsx, onUncaughtError).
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
  /** The technical text of the error (once caught) */
  details: string;
  key: unknown;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, details: '', key: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return Object.is(props.resetKey, state.key) ? null : { error: null, details: '', key: props.resetKey };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    const componentStack = info.componentStack ?? '';
    reportError(error, this.props.scope, { scope: this.props.scope, componentStack });
    try {
      const d = describeError(error);
      this.setState({ details: developerText({ ...d, scope: this.props.scope, where: this.props.scope, componentStack, at: new Date().toISOString(), ref: null }) });
    } catch {
      this.setState({ details: String(error) });
    }
    if (this.props.scope === 'window') this.props.onClose?.();
  }

  private retry = (): void => this.setState({ error: null, details: '' });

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
          <CrashDetails label={m.details} copy={m.copy} copied={m.copied} text={this.state.details || `${this.state.error.name}: ${this.state.error.message}`} />
        </div>
      </div>
    );
  }
}

/** The technical text, folded (no hooks of the language: it must draw even without it) */
function CrashDetails({ label, copy, copied, text }: { label: string; copy: string; copied: string; text: string }) {
  const [done, setDone] = useState(false);
  return (
    <details className="crash-details">
      <summary>{label}</summary>
      <pre className="pre">{text}</pre>
      <button type="button" className="btn btn-text btn-sm" onClick={() => void copyText(text).then(setDone)}>
        <Icon name="contentCopy" />
        {done ? copied : copy}
      </button>
    </details>
  );
}

/** The texts, even when the language could not be loaded */
function safeMessages(): { title: string; body: string; retry: string; reload: string; reset: string; details: string; copy: string; copied: string } {
  try {
    const m = t();
    return { title: m.crash.title, body: m.crash.body, retry: m.common.retry, reload: m.common.reload, reset: m.reload.button, details: m.crash.fatalDetails, copy: m.common.copy, copied: m.common.copied };
  } catch {
    return { title: 'Something went wrong', body: 'Your plan is safe on the server.', retry: 'Try again', reload: 'Reload', reset: 'Reload the app', details: 'Technical details', copy: 'Copy', copied: 'Copied' };
  }
}
