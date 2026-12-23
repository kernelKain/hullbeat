import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { HullbeatApp } from './HullbeatApp';
import { SonarConsole } from './SonarConsole';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

const query = new URLSearchParams(location.search);
createRoot(rootEl).render(
  <StrictMode>
    {query.get('probe') === '1' ? <App /> : query.get('fixture') === '1' ? <SonarConsole /> : <HullbeatApp />}
  </StrictMode>,
);
