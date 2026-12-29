// Shared clock phase so the boot progress bar does not jump between the
// root login document and the app shell during a cold start navigation.
(function () {
  try {
    var duration = 1100
    var offset = Date.now() % duration
    document.documentElement.style.setProperty('--app-boot-delay', '-' + offset + 'ms')
  } catch {}
})()
