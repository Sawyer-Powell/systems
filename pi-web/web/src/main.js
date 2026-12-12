import { mount } from 'svelte';
import { styles as typescaleStyles } from '@material/web/typography/md-typescale-styles.js';
import '@material/web/button/filled-button.js';
import '@material/web/button/filled-tonal-button.js';
import '@material/web/button/outlined-button.js';
import '@material/web/button/text-button.js';
import '@material/web/iconbutton/icon-button.js';
import '@material/web/iconbutton/filled-icon-button.js';
import '@material/web/iconbutton/filled-tonal-icon-button.js';
import '@material/web/chips/assist-chip.js';
import '@material/web/chips/chip-set.js';
import '@material/web/icon/icon.js';
import '@material/web/progress/circular-progress.js';
import '@material/web/progress/linear-progress.js';
import '@material/web/ripple/ripple.js';
import './theme.css';
import { applyMaterialTheme } from './theme.js';
import App from './App.svelte';

let savedTheme = null;
try {
  savedTheme = localStorage.getItem('pi-web-theme');
} catch {
  // ignore
}
const prefersDark =
  savedTheme !== null
    ? savedTheme === 'dark'
    : window.matchMedia('(prefers-color-scheme: dark)').matches;

applyMaterialTheme(prefersDark);
document.adoptedStyleSheets.push(typescaleStyles.styleSheet);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((err) => {
    console.warn('[sw] registration failed:', err);
  });
}

mount(App, {
  target: document.getElementById('app'),
});
