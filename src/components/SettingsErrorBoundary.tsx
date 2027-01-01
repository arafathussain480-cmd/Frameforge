import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props { children: ReactNode; }
interface State { error: Error | null; componentStack: string | null; }

/** Isolates Settings rendering failures so the full app remains usable. */
export class SettingsErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[FrameForge Settings render error]', error, info.componentStack);
    this.setState({ componentStack: info.componentStack ?? null });
  }

  private retry = () => this.setState({ error: null, componentStack: null });

  render() {
    if (this.state.error) {
      return (
        <section role="alert" className="space-y-3 rounded-lg border border-[#5C2328] bg-[#231416] p-5 text-[#FCA5A5]">
          <h2 className="text-lg font-semibold">Settings could not be displayed</h2>
          <p className="text-sm">The rest of FrameForge is still available. A Settings component encountered a rendering error.</p>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-[#0B0D10] p-3 text-xs">{this.state.error.message}{this.state.componentStack ? '\n\nComponent trace:' + this.state.componentStack : ''}</pre>
          <button type="button" onClick={this.retry} className="min-h-[40px] rounded-lg bg-[#2563EB] px-4 text-sm font-medium text-white">Try Settings again</button>
        </section>
      );
    }
    return this.props.children;
  }
}
