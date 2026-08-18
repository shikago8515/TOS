const MAXIMUM_TITLE_LENGTH = 96
const MAXIMUM_BODY_LENGTH = 320
const MAXIMUM_ACTION_PATH_LENGTH = 200

function normalizeDesktopNotificationRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new TypeError('Desktop notification request must be an object.')
  }
  const title = normalizeText(request.title, MAXIMUM_TITLE_LENGTH, 'title')
  const body = normalizeText(request.body, MAXIMUM_BODY_LENGTH, 'body')
  const actionPath = normalizeActionPath(request.actionPath)
  return { title, body, actionPath }
}

function normalizeText(value, maximumLength, fieldName) {
  const rawText = typeof value === 'string' ? value : ''
  if (/[\u0000-\u001f\u007f]/.test(rawText)) {
    throw new TypeError(`Desktop notification ${fieldName} is invalid.`)
  }
  const text = rawText.trim().replace(/\s+/g, ' ')
  if (!text || text.length > maximumLength) {
    throw new TypeError(`Desktop notification ${fieldName} is invalid.`)
  }
  return text
}

function normalizeActionPath(value) {
  const path = typeof value === 'string' ? value.trim() : ''
  if (!path) return ''
  if (path.length > MAXIMUM_ACTION_PATH_LENGTH
      || !/^\/[a-z0-9][a-z0-9/_-]*$/i.test(path)
      || path.includes('//')
      || path.includes('..')) {
    throw new TypeError('Desktop notification action path is invalid.')
  }
  return path
}

module.exports = {
  normalizeDesktopNotificationRequest,
}
