// The side panel, wired to the real worker.
import { render } from 'preact';
import { App, LENS_DEFAULT } from './app';
import { chromeClient } from './client';
import './panel.css';

const root = document.getElementById('root');
if (root !== null) render(<App client={chromeClient()} clock={Date.now} lens={LENS_DEFAULT} />, root);
