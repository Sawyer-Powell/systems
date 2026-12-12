import {
  Hct,
  MaterialDynamicColors,
  SchemeTonalSpot,
  argbFromHex,
  hexFromArgb,
} from '@material/material-color-utilities';

const GRUVBOX_ORANGE_SEED = '#fe8019';
const CONTRAST_LEVEL = 0.35;

export function applyMaterialTheme(isDark) {
  const source = Hct.fromInt(argbFromHex(GRUVBOX_ORANGE_SEED));
  const scheme = new SchemeTonalSpot(source, isDark, CONTRAST_LEVEL);
  const mdc = new MaterialDynamicColors();
  const rootStyle = document.documentElement.style;

  for (const color of mdc.allColors) {
    const token = `--md-sys-color-${color.name.replaceAll('_', '-')}`;
    rootStyle.setProperty(token, hexFromArgb(color.getArgb(scheme)));
  }

  const surfaceHex = hexFromArgb(mdc.surface().getArgb(scheme));
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute('content', surfaceHex);
  }

  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  try {
    localStorage.setItem('pi-web-theme', isDark ? 'dark' : 'light');
  } catch {
    // ignore
  }
}
