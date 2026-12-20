import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error.message || 'Ett oväntat fel uppstod.' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Applikationsfel:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC] px-6">
          <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8">
            <h1 className="text-lg font-semibold text-slate-900">Något gick fel</h1>
            <p className="mt-2 text-sm text-slate-600 leading-relaxed">
              Applikationen stötte på ett fel och kunde inte visa vyn korrekt.
            </p>
            <p className="mt-4 text-xs font-mono text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-3 break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-6 px-4 py-2 text-sm font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] transition-colors cursor-pointer"
            >
              Ladda om sidan
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
