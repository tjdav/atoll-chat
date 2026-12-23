// Capacitor's local server serves the root index.html for extensionless
// directory paths (/app/, /register/, ...). On native shells redirect to the
// page's own index.html so each multi-page entry loads correctly.
(function () {
  var protocol = location.protocol
  var host = location.hostname
  var nativeShell = (protocol === 'https:' && host === 'localhost') ||
    protocol === 'capacitor:' || protocol === 'tauri:' ||
    (protocol === 'http:' && host === 'tauri.localhost')
  var path = location.pathname
  if (nativeShell && path.length > 1 && path.charAt(path.length - 1) === '/') {
    location.replace(path + 'index.html' + location.search + location.hash)
  }
})()
