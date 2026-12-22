import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { SonarConsole } from './SonarConsole';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

createRoot(rootEl).render(
  <StrictMode>
    {new URLSearchParams(location.search).get('probe') === '1' ? <App /> : <SonarConsole />}
  </StrictMode>,
);
