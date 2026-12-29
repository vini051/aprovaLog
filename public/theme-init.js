(function initAprovaLogTheme() {
  var THEME_KEY = 'aprovalog_v1:theme';
  var DARK_COLOR = '#09090b';
  var LIGHT_COLOR = '#f8fafc';

  try {
    var stored = window.localStorage ? window.localStorage.getItem(THEME_KEY) : null;
    var pref = stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'dark';
    var prefersDark =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    var resolved = pref === 'system' ? (prefersDark ? 'dark' : 'light') : pref;

    var root = document.documentElement;
    if (resolved === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    root.style.colorScheme = resolved;

    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', resolved === 'dark' ? DARK_COLOR : LIGHT_COLOR);
    }
  } catch (_err) {
    document.documentElement.classList.add('dark');
    document.documentElement.style.colorScheme = 'dark';
  }
})();
