import React from "react";

export interface EditorErrorBoundaryProps {
  children: React.ReactNode;
  fallback?: (error: Error, reset: () => void) => React.ReactNode;
  onError?: (error: Error, info: React.ErrorInfo) => void;
  /** Optional label shown in default fallback UI */
  label?: string;
}

interface EditorErrorBoundaryState {
  error: Error | null;
}

export class EditorErrorBoundary extends React.Component<
  EditorErrorBoundaryProps,
  EditorErrorBoundaryState
> {
  state: EditorErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): EditorErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    this.props.onError?.(error, info);
  }

  private handleReset = (): void => {
    this.setState({ error: null });
  };

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) {
      return this.props.fallback(error, this.handleReset);
    }
    return (
      <div
        role="alert"
        className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center text-xs text-[var(--lm-text-secondary)]"
      >
        <p className="font-semibold text-[var(--lm-text-primary)]">
          {this.props.label ?? "Something went wrong while rendering this panel."}
        </p>
        <p className="max-w-md break-words opacity-75">{error.message}</p>
        <button
          type="button"
          onClick={this.handleReset}
          className="rounded-lg border border-[var(--lm-border-strong)] bg-[var(--lm-bg-surface)] px-3 py-1.5 font-medium text-[var(--lm-text-primary)] hover:bg-[var(--lm-bg-hover)]"
        >
          Retry
        </button>
      </div>
    );
  }
}
