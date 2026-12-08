// Runs before styles paint. Only a theme preference is stored locally.
;(function () {
  try {
    var stored = localStorage.getItem('parquetcat.theme')
    var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
    var theme = stored === 'light' || stored === 'dark' ? stored : dark ? 'dark' : 'light'
    document.documentElement.dataset.theme = theme
  } catch (_error) {
    document.documentElement.dataset.theme = 'light'
  }
})()
