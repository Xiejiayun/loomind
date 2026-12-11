import React from "react";
import { isDynamicImportError } from "./lazy-component.js";

export interface EditorErrorBoundaryProps {
  children: React.ReactNode;
  fallback?: (error: Error, reset: () => void) => React.ReactNode;
  onError?: (error: Error, info: React.ErrorInfo) => void;
  /** Optional callback to close/dismiss an overlay panel if recovery is skipped */
  onClose?: () => void;
  /** Optional label shown in default fallback UI */
  label?: string;
  /** Render fallback as a centered fullscreen overlay (used for modal/fullscreen views like Pitch Mode) */
  overlay?: boolean;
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

  private handleReload = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) {
      return this.props.fallback(error, this.handleReset);
    }
    const isChunkError = isDynamicImportError(error);
    const containerClass = this.props.overlay
      ? "fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-[var(--lm-bg-canvas)]/95 p-6 text-center text-xs text-[var(--lm-text-secondary)] backdrop-blur-sm"
      : "flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center text-xs text-[var(--lm-text-secondary)]";
    return (
      <div role="alert" className={containerClass}>
        <p className="font-semibold text-[var(--lm-text-primary)]">
          {this.props.label ?? "Something went wrong while rendering this panel."}
        </p>
        <p className="max-w-md break-words opacity-75">
          {isChunkError
            ? "A newer version of the app may be available, or the network interrupted loading this module. Reload the page or retry."
            : error.message}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {isChunkError && (
            <button
              type="button"
              onClick={this.handleReload}
              className="rounded-lg bg-[var(--lm-button)] px-3 py-1.5 font-medium text-[var(--lm-button-text)] hover:bg-[var(--lm-button-hover)]"
            >
              Reload page
            </button>
          )}
          <button
            type="button"
            onClick={this.handleReset}
            className="rounded-lg border border-[var(--lm-border-strong)] bg-[var(--lm-bg-surface)] px-3 py-1.5 font-medium text-[var(--lm-text-primary)] hover:bg-[var(--lm-bg-hover)]"
          >
            Retry
          </button>
          {this.props.onClose && (
            <button
              type="button"
              onClick={() => {
                this.setState({ error: null });
                this.props.onClose?.();
              }}
              className="rounded-lg border border-[var(--lm-border-subtle)] px-3 py-1.5 font-medium text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
            >
              Close
            </button>
          )}
        </div>
      </div>
    );
  }
}
