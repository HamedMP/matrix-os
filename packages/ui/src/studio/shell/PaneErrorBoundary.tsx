import { Component, type ErrorInfo, type ReactNode } from "react";

export interface PaneErrorBoundaryProps {
  /** Which pane, right-panel tab or segment this guards (sent as the failure kind, never the message). */
  name: string;
  children: ReactNode;
  onError?: (name: string, errorName: string) => void;
  /** Compact: render nothing on failure (status segments). */
  silent?: boolean;
}

interface State { failed: boolean }

/** Isolates one registered surface: a throwing pane never blanks the shell (graceful degradation). */
export class PaneErrorBoundary extends Component<PaneErrorBoundaryProps, State> {
  override state: State = { failed: false };
  private reported = false;

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, _info: ErrorInfo) {
    const errorName = error instanceof Error ? error.name : typeof error;
    console.warn(`[studio] ${this.props.name} failed:`, errorName);
    if (!this.reported) {
      this.reported = true;
      this.props.onError?.(this.props.name, errorName);
    }
  }

  private retry = () => this.setState({ failed: false });

  override render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.silent) return null;
    return (
      <div className="st-pane-error" role="alert">
        <span>This part couldn&apos;t load.</span>
        <button type="button" className="st-btn" data-variant="secondary" data-size="sm" onClick={this.retry}>Retry</button>
      </div>
    );
  }
}
