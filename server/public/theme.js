// A blocking script in <head>, so a page never flashes the wrong look while it loads.
const APPEARANCE = {
  theme: { key: 'kb-theme', values: ['auto', 'dark', 'light'] },
  accent: { key: 'kb-accent', values: ['default', 'blue', 'teal', 'green', 'violet', 'rose', 'amber'] },
  display: { key: 'kb-display', values: ['clean', 'bordered'] },
};
const HLJS_STYLES = { dark: 'github-dark', light: 'github' };
// The phone's status bar takes this colour; keep it equal to --bg in style.css.
const THEME_COLORS = { dark: '#0e1014', light: '#f7f8fa' };
const systemLight = window.matchMedia('(prefers-color-scheme: light)');
let appliedAppearance = null;

function savedAppearance() {
  return Object.fromEntries(Object.entries(APPEARANCE).map(([name, { key, values }]) => {
    const stored = localStorage.getItem(key);
    return [name, values.includes(stored) ? stored : values[0]];
  }));
}

function saveAppearance(appearance) {
  for (const [name, { key }] of Object.entries(APPEARANCE)) localStorage.setItem(key, appearance[name]);
}

function applyAppearance(appearance) {
  appliedAppearance = appearance;
  const theme = appearance.theme === 'auto' ? (systemLight.matches ? 'light' : 'dark') : appearance.theme;
  Object.assign(document.documentElement.dataset, { theme, accent: appearance.accent, display: appearance.display });
  const hljs = document.getElementById('hljs-theme');
  if (hljs) hljs.href = `/vendor/hljs/styles/${HLJS_STYLES[theme]}.min.css`;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[theme]);
}

applyAppearance(savedAppearance());
systemLight.addEventListener('change', () => { if (appliedAppearance.theme === 'auto') applyAppearance(appliedAppearance); });
// Open pages follow a change made in another tab.
window.addEventListener('storage', (e) => {
  if (Object.values(APPEARANCE).some(({ key }) => key === e.key)) applyAppearance(savedAppearance());
});
