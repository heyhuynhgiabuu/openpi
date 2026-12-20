'use strict'
// Playwright's electron loader appends --password-store=basic; restore gnome-libsecret
// before app ready when the Linux CI keyring test runs with a real gnome-keyring-daemon.
const { app } = require('electron')
if (process.platform === 'linux' && process.env.OPENPI_E2E_KEYRING === 'gnome') {
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret')
}
