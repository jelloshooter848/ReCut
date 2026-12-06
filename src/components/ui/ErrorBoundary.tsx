/**
 * React error boundaries for individual workspace panels and the top-level app shell (#181).
 *
 * Prevents a single render exception (e.g. a malformed state in one panel) from blanking the entire
 * window and cutting the user off from File › Save.
 */
import React from 'react';
import { PRODUCT_NAME } from '@shared/productIdentity';

export interface ErrorBoundaryProps {
  /** 'panel' isolates one panel inside TabbedZone; 'app' wraps the root shell with Reload and recover. */
  scope: 'panel' | 'app';
  /** Human-readable panel name shown in the fallback UI (e.g. "Transcript"). */
  label?: string;
  /** Changing this key resets the error state automatically (e.g. switching active project). */
  resetKey?: string | number;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const where = this.props.label ? `${this.props.scope}:${this.props.label}` : this.props.scope;
    console.error(`[ErrorBoundary:${where}]`, error, info.componentStack);
    const detail = `${error.name}: ${error.message}${info.componentStack ? `\n${info.componentStack.trim().slice(0, 600)}` : ''}`;
    try {
      void window.recut?.logWrite?.('error', `renderer:${where}`, detail)?.catch?.(() => {});
    } catch { /* ignore when preload absent */ }
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private retry = (): void => {
    this.setState({ error: null });
  };

  private reloadAndRecover = (): void => {
    window.location.reload();
  };

  override render(): React.ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    if (this.props.scope === 'panel') {
      return (
        <div
          className="col grow"
          data-testid="panel-error-boundary"
          style={{ padding: 16, gap: 10, justifyContent: 'center', alignItems: 'center', textAlign: 'center' }}
        >
          <div style={{ fontWeight: 600, fontSize: 13 }}>
            {this.props.label ? `${this.props.label} ran into an error` : 'This panel ran into an error'}
          </div>
          <div className="text-dim text-sm" style={{ maxWidth: 420, wordBreak: 'break-word' }}>
            {error.message || String(error)}
          </div>
          <div className="text-faint text-xs" style={{ maxWidth: 420 }}>
            Other panels and File › Save still work. You can retry this panel or save your project first.
          </div>
          <button type="button" className="btn btn-sm" onClick={this.retry}>
            Retry panel
          </button>
        </div>
      );
    }

    return (
      <div
        data-testid="app-error-boundary"
        style={{
          height: '100vh', width: '100vw', display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24,
          background: '#141519', color: '#e6e8ee', fontFamily: 'system-ui, sans-serif', textAlign: 'center',
        }}
      >
        <h2 style={{ margin: 0, fontSize: 18 }}>{PRODUCT_NAME} ran into an unexpected display error</h2>
        <p style={{ margin: 0, maxWidth: 520, color: '#a5adbc', fontSize: 13, wordBreak: 'break-word' }}>
          {error.message || String(error)}
        </p>
        <p style={{ margin: 0, maxWidth: 520, color: '#7d8596', fontSize: 12 }}>
          Reloading restores the window and offers autosave recovery if you had unsaved edits.
        </p>
        <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
          <button
            type="button"
            onClick={this.reloadAndRecover}
            style={{
              padding: '7px 14px', borderRadius: 6, border: 'none', cursor: 'pointer',
              background: '#4d7cfe', color: '#fff', fontWeight: 600, fontSize: 13,
            }}
          >
            Reload and recover
          </button>
          <button
            type="button"
            onClick={this.retry}
            style={{
              padding: '7px 14px', borderRadius: 6, border: '1px solid #353a46', cursor: 'pointer',
              background: 'transparent', color: '#d0d5df', fontSize: 13,
            }}
          >
            Try continuing
          </button>
        </div>
      </div>
    );
  }
}
