import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/jetbrains-mono/wght.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, makeClient } from './app.tsx';
import { applyTheme } from './lib/theme.ts';

applyTheme();

createRoot(document.getElementById('root')!).render(<StrictMode><App client={makeClient()} /></StrictMode>);
