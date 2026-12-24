/**
 * @file ErrorBoundary.jsx
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description Enhanced error boundary with analytics logging and sophisticated fallback UI
 */

/* eslint-disable no-undef */
import React from 'react';
import { motion } from 'motion/react';
import {
  RefreshCw,
  AlertTriangle,
  Home,
  Copy,
  Bug,
  CheckCircle2,
  ExternalLink,
} from 'lucide-react';

// Web Storage is not always available: Safari's private mode throws on setItem,
// browsers with cookies disabled throw on access, and an error loop can exhaust the
// origin quota. That matters more here than anywhere else in the app — these helpers
// run from componentDidCatch, and a throw there escapes the boundary, so React gives
// up on the subtree and renders nothing. Losing the log is acceptable; losing the
// fallback turns a contained failure into a blank page.
const readStorage = (storage, key) => {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
};

const writeStorage = (storage, key, value) => {
  try {
    storage.setItem(key, value);
  } catch (e) {
    console.warn(`Failed to write ${key} to storage:`, e);
  }
};

// Error analytics service
class ErrorAnalytics {
  static logError(error, errorInfo, context = {}) {
    const errorData = {
      timestamp: new Date().toISOString(),
      // `throw` accepts any value, and third-party code does throw bare strings and
      // plain objects. Those have no .message/.name/.stack, so read them defensively
      // and fall back to the value itself for the message.
      message: error?.message ?? String(error),
      stack: error?.stack ?? '',
      componentStack: errorInfo?.componentStack ?? '',
      userAgent: navigator.userAgent,
      url: window.location.href,
      userId: this.getUserId(),
      sessionId: this.getSessionId(),
      context,
      errorType: error?.name ?? typeof error,
      severity: this.calculateSeverity(error),
    };

    // Log to multiple services
    this.logToConsole(errorData);
    this.logToLocalStorage(errorData);
    this.logToAnalytics(errorData);
  }

  static logToConsole(errorData) {
    console.group('🚨 Error Boundary Caught Error');
    console.error('Error:', errorData.message);
    console.error('Stack:', errorData.stack);
    console.error('Component Stack:', errorData.componentStack);
    console.error('Full Error Data:', errorData);
    console.groupEnd();
  }

  static logToLocalStorage(errorData) {
    let errors = [];
    try {
      errors = JSON.parse(readStorage(localStorage, 'portfolio_errors') || '[]');
    } catch (e) {
      // Corrupt history — start over rather than dropping this report too.
      console.warn('Failed to read error history; starting a new one:', e);
    }

    errors.push(errorData);

    // Keep only last 50 errors
    if (errors.length > 50) {
      errors.splice(0, errors.length - 50);
    }

    writeStorage(localStorage, 'portfolio_errors', JSON.stringify(errors));
  }

  static logToAnalytics(errorData) {
    // Google Analytics 4 error tracking
    if (typeof gtag !== 'undefined') {
      gtag('event', 'exception', {
        description: errorData.message,
        fatal: errorData.severity === 'fatal',
        custom_map: {
          error_type: errorData.errorType,
          error_severity: errorData.severity,
          error_context: JSON.stringify(errorData.context),
        },
      });
    }

    // Custom analytics endpoint (if available)
    if (import.meta.env.VITE_ANALYTICS_ENDPOINT) {
      fetch(import.meta.env.VITE_ANALYTICS_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(errorData),
      }).catch(e => console.warn('Failed to send error to analytics:', e));
    }
  }

  static getUserId() {
    return readStorage(localStorage, 'portfolio_user_id') || 'anonymous';
  }

  static getSessionId() {
    let sessionId = readStorage(sessionStorage, 'portfolio_session_id');
    if (!sessionId) {
      // Non-security correlation ID for grouping error reports by session.
      sessionId = crypto.randomUUID();
      writeStorage(sessionStorage, 'portfolio_session_id', sessionId);
    }
    return sessionId;
  }

  static calculateSeverity(error) {
    if (error?.name === 'ChunkLoadError') return 'warning';
    // A thrown string or plain object has no .message, and reading .includes off
    // undefined threw from inside componentDidCatch — which escapes the boundary and
    // leaves React with no fallback to render, i.e. a blank page instead of a
    // recoverable error screen. Normalise before matching.
    const message = String(error?.message ?? error ?? '');
    if (message.includes('Network')) return 'warning';
    if (message.includes('Loading')) return 'warning';
    return 'error';
  }
}

// Enhanced Error Boundary Component
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
      errorId: null,
      retryCount: 0,
      isRetrying: false,
      showDetails: false,
      copied: false,
    };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      error,
      errorId: `${Date.now().toString(36)}-${crypto.randomUUID()}`,
    };
  }

  componentDidCatch(error, errorInfo) {
    this.setState({ errorInfo });

    // Belt and braces around the individual guards in ErrorAnalytics: anything that
    // escapes this method escapes the boundary too, and React then unmounts the
    // subtree without rendering the fallback. Reporting is best-effort; showing the
    // visitor a recoverable error page is not.
    try {
      ErrorAnalytics.logError(error, errorInfo, {
        component: this.props.fallbackComponent || 'Unknown',
        retryCount: this.state.retryCount,
        timestamp: Date.now(),
        props: this.props.context || {},
      });
    } catch (e) {
      console.warn('Failed to report caught error:', e);
    }
  }

  handleRetry = async () => {
    this.setState({ isRetrying: true });

    // Simulate loading time for better UX
    await new Promise(resolve => setTimeout(resolve, 1000));

    this.setState(prevState => ({
      hasError: false,
      error: null,
      errorInfo: null,
      errorId: null,
      retryCount: prevState.retryCount + 1,
      isRetrying: false,
      showDetails: false,
    }));
  };

  handleRefresh = () => {
    window.location.reload();
  };

  handleGoHome = () => {
    window.location.href = '/';
  };

  handleCopyError = async () => {
    const errorText = `
Error ID: ${this.state.errorId}
Message: ${this.state.error?.message}
Stack: ${this.state.error?.stack}
Component Stack: ${this.state.errorInfo?.componentStack}
Timestamp: ${new Date().toISOString()}
URL: ${window.location.href}
User Agent: ${navigator.userAgent}
    `.trim();

    try {
      await navigator.clipboard.writeText(errorText);
      this.setState({ copied: true });
      setTimeout(() => this.setState({ copied: false }), 2000);
    } catch (e) {
      console.warn('Failed to copy error to clipboard:', e);
    }
  };

  render() {
    if (this.state.hasError) {
      const { error, errorInfo, errorId, isRetrying, showDetails, copied } = this.state;
      const { level = 'component', fallbackComponent = 'Component' } = this.props;

      // The site's own palette, not the light red-on-white card this used to be: a
      // white full-screen panel in the middle of a dark site read as a second,
      // broken website. Page- and app-level fallbacks replace the whole view, so
      // they fill it and clear the fixed nav (pt-24); a component-level one sits
      // inside a page that is otherwise still working, so it only takes the room
      // it needs instead of pushing that page a full screen down.
      const frame =
        level === 'component'
          ? 'flex justify-center px-4 py-6'
          : 'flex min-h-dvh items-center justify-center bg-ink px-4 pb-12 pt-24';

      return (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className={frame}
          role='alert'
        >
          <div className='card-surface w-full max-w-2xl overflow-hidden'>
            {/* Header */}
            <div className='border-b border-hairline bg-red-500/10 p-6 text-white'>
              <div className='flex items-center space-x-4'>
                <div className='rounded-full border border-red-500/30 bg-red-500/10 p-3 text-red-300'>
                  <AlertTriangle size={32} aria-hidden='true' />
                </div>
                <div>
                  <h1 className='text-2xl font-bold'>Oops! Something went wrong</h1>
                  <p className='mt-1 text-slate-300'>
                    {level === 'app' ? 'Application Error' : `${fallbackComponent} Error`}
                  </p>
                </div>
              </div>
            </div>

            {/* Content */}
            <div className='p-8'>
              <div className='text-center mb-8'>
                <div className='mb-4 inline-flex max-w-full items-center space-x-2 rounded-full border border-red-500/30 bg-red-500/10 px-4 py-2 font-mono text-xs font-medium text-red-300'>
                  <Bug size={16} />
                  <span className='break-all'>Error ID: {errorId}</span>
                </div>

                {/* Says only what is true. This used to promise that "our team has
                    been notified": there is no team, and nothing pages anyone. */}
                <p className='text-lg leading-relaxed text-slate-400'>
                  This part of the site hit an unexpected error. You can try again, refresh the
                  page, or go back to the homepage.
                </p>
              </div>

              {/* Action Buttons */}
              <div className='flex flex-col sm:flex-row gap-4 mb-8'>
                <motion.button
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.98 }}
                  onClick={this.handleRetry}
                  disabled={isRetrying}
                  className='flex flex-1 items-center justify-center space-x-3 rounded-xl bg-linear-to-r from-brand-500 to-cyan-500 text-ink px-6 py-4 font-semibold shadow-lg shadow-brand-500/20 disabled:opacity-50'
                >
                  <RefreshCw size={20} className={isRetrying ? 'animate-spin' : ''} />
                  <span>{isRetrying ? 'Retrying...' : 'Try Again'}</span>
                </motion.button>

                <motion.button
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.98 }}
                  onClick={this.handleGoHome}
                  className='flex flex-1 items-center justify-center space-x-3 rounded-xl border border-hairline bg-surface-2 text-slate-200 hover:border-brand-500/40 hover:text-white transition-colors px-6 py-4 font-semibold'
                >
                  <Home size={20} />
                  <span>Go Home</span>
                </motion.button>
              </div>

              {/* Secondary Actions */}
              <div className='flex flex-col sm:flex-row gap-4 mb-8'>
                <motion.button
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.98 }}
                  onClick={this.handleRefresh}
                  className='flex flex-1 items-center justify-center space-x-3 rounded-xl border border-hairline bg-surface-2 text-slate-200 hover:border-brand-500/40 hover:text-white transition-colors px-6 py-3 font-medium'
                >
                  <RefreshCw size={18} />
                  <span>Refresh Page</span>
                </motion.button>

                <motion.button
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.98 }}
                  onClick={this.handleCopyError}
                  className='flex flex-1 items-center justify-center space-x-3 rounded-xl border border-hairline bg-surface-2 text-slate-200 hover:border-brand-500/40 hover:text-white transition-colors px-6 py-3 font-medium'
                >
                  {copied ? <CheckCircle2 size={18} /> : <Copy size={18} />}
                  <span>{copied ? 'Copied!' : 'Copy Error'}</span>
                </motion.button>
              </div>

              {/* Error Details Toggle */}
              <div className='border-t border-hairline pt-6'>
                <motion.button
                  whileHover={{ scale: 1.01 }}
                  whileTap={{ scale: 0.99 }}
                  onClick={() => this.setState({ showDetails: !showDetails })}
                  className='mx-auto flex items-center justify-center space-x-2 text-slate-400 transition-colors hover:text-white'
                  aria-expanded={showDetails}
                >
                  <Bug size={16} />
                  <span>{showDetails ? 'Hide' : 'Show'} Technical Details</span>
                </motion.button>

                {showDetails && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    className='mt-6 rounded-xl border border-hairline bg-surface-2 p-6'
                  >
                    <h2 className='mb-4 font-semibold text-white'>Error Details</h2>
                    <div className='space-y-4 text-sm'>
                      <div>
                        <span className='font-medium text-slate-400'>Message:</span>
                        <p className='mt-1 rounded-sm bg-ink p-2 font-mono break-words text-slate-200'>
                          {error?.message || 'Unknown error'}
                        </p>
                      </div>
                      <div>
                        <span className='font-medium text-slate-400'>Stack Trace:</span>
                        <pre className='mt-1 rounded-sm bg-ink p-2 font-mono text-xs break-words whitespace-pre-wrap text-slate-200'>
                          {error?.stack || 'No stack trace available'}
                        </pre>
                      </div>
                      {errorInfo?.componentStack && (
                        <div>
                          <span className='font-medium text-slate-400'>Component Stack:</span>
                          <pre className='mt-1 rounded-sm bg-ink p-2 font-mono text-xs break-words whitespace-pre-wrap text-slate-200'>
                            {errorInfo.componentStack}
                          </pre>
                        </div>
                      )}
                    </div>
                  </motion.div>
                )}
              </div>

              {/* Support Link */}
              <div className='mt-8 border-t border-hairline pt-6 text-center'>
                <p className='mb-3 text-sm text-slate-400'>If it keeps happening, let me know:</p>
                <motion.a
                  whileHover={{ scale: 1.05 }}
                  whileTap={{ scale: 0.95 }}
                  href='mailto:contact@aswincloud.com'
                  className='inline-flex items-center space-x-2 font-medium text-brand-300 underline underline-offset-2 hover:text-brand-200'
                >
                  <ExternalLink size={16} />
                  <span>contact@aswincloud.com</span>
                </motion.a>
              </div>
            </div>
          </div>
        </motion.div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
