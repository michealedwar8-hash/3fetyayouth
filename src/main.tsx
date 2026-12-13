import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { installVitePreloadErrorHandler } from './utils/lazyWithRetry';
import './index.css';

installVitePreloadErrorHandler();

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>
);
