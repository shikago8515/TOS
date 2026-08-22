const { isTrustedRendererNavigation } = require('./main-window-navigation-policy')

function isTrustedMainWindowSender(event, mainWindow, trustedEntryUrl) {
  return Boolean(
    mainWindow
    && !mainWindow.isDestroyed()
    && event
    && event.sender === mainWindow.webContents
    && event.senderFrame === mainWindow.webContents.mainFrame
    && isTrustedRendererNavigation(event.senderFrame.url, trustedEntryUrl)
  )
}

module.exports = { isTrustedMainWindowSender }
