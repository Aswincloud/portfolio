/**
 * @file SectionErrorBoundary.jsx
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description Lightweight error boundary for section-level errors
 */

import React from 'react';
import { motion } from 'motion/react';
import { AlertTriangle, RefreshCw, SkipForward } from 'lucide-react';

// Section Error Fallback Component
const SectionErrorFallback = ({ errorId, onRetry, onSkip, sectionName }) => {
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      className='section-padding border-y border-hairline bg-canvas'
      role='alert'
    >
      <div className='container-custom'>
        <div className='text-center py-12'>
          <div className='mb-6 inline-flex h-16 w-16 items-center justify-center rounded-full border border-red-500/30 bg-red-500/10'>
            <AlertTriangle size={32} className='text-red-300' aria-hidden='true' />
          </div>

          <h2 className='mb-2 text-2xl font-bold text-white'>{sectionName} Section Error</h2>

          <p className='mx-auto mb-6 max-w-md text-slate-400'>
            This section encountered an issue while loading. You can try reloading it or skip to the
            next section.
          </p>

          <div className='mb-8 inline-flex items-center space-x-2 rounded-full border border-red-500/30 bg-red-500/10 px-3 py-1 font-mono text-xs font-medium text-red-300'>
            <span>Error ID: {errorId}</span>
          </div>

          <div className='flex flex-col sm:flex-row gap-4 justify-center'>
            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={onRetry}
              className='flex items-center justify-center space-x-2 rounded-xl bg-linear-to-r from-brand-500 to-cyan-500 text-ink px-6 py-3 font-semibold shadow-lg shadow-brand-500/20'
            >
              <RefreshCw size={18} />
              <span>Try Again</span>
            </motion.button>

            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={onSkip}
              className='flex items-center justify-center space-x-2 rounded-xl border border-hairline bg-surface-2 text-slate-200 hover:border-brand-500/40 hover:text-white transition-colors px-6 py-3 font-medium'
            >
              <SkipForward size={18} />
              <span>Skip Section</span>
            </motion.button>
          </div>
        </div>
      </div>
    </motion.div>
  );
};

// Section Error Boundary Component
class SectionErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      retryCount: 0,
      isSkipped: false,
    };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error) {
    // Log to console for debugging
    console.error(`Section Error in ${this.props.sectionName}:`, error);

    // Log to analytics if available
    if (import.meta.env.PROD && typeof gtag !== 'undefined') {
      // eslint-disable-next-line no-undef
      gtag('event', 'exception', {
        description: `Section Error: ${this.props.sectionName} - ${error.message}`,
        fatal: false,
        section: this.props.sectionName,
        error_boundary: 'section',
      });
    }
  }

  handleRetry = () => {
    this.setState(prevState => ({
      hasError: false,
      retryCount: prevState.retryCount + 1,
      isSkipped: false,
    }));
  };

  handleSkip = () => {
    this.setState({
      hasError: false,
      isSkipped: true,
    });
  };

  render() {
    if (this.state.hasError && !this.state.isSkipped) {
      return (
        <SectionErrorFallback
          errorId={Date.now().toString(36)}
          onRetry={this.handleRetry}
          onSkip={this.handleSkip}
          sectionName={this.props.sectionName || 'Unknown'}
        />
      );
    }

    if (this.state.isSkipped) {
      return (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className='border-y border-hairline bg-canvas py-6'
        >
          <div className='container-custom'>
            <div className='text-center'>
              <p className='text-sm text-slate-400'>
                {this.props.sectionName} section was skipped due to an error.
              </p>
            </div>
          </div>
        </motion.div>
      );
    }

    return this.props.children;
  }
}

export default SectionErrorBoundary;
