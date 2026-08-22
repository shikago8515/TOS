import { randomBytes } from 'node:crypto'
import { mkdir, readdir, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))

export const DEFAULT_SMTP_OPTIONS = Object.freeze({
  host: '127.0.0.1',
  port: 1025,
  storageDir: resolve(scriptDirectory, '..', '..', '.tos-local', 'mail'),
  allowedStorageRoot: resolve(scriptDirectory, '..', '..', '.tos-local'),
  maxMessageBytes: 1024 * 1024,
  maxTotalBytes: 10 * 1024 * 1024,
  maxMessages: 50,
})

export function assertLoopbackHost(host) {
  if (host !== '127.0.0.1') {
    throw new Error('SMTP sink host must be exactly 127.0.0.1.')
  }
}

export function parseSmtpOptions(argv = []) {
  const options = { ...DEFAULT_SMTP_OPTIONS }
  const optionNames = new Map([
    ['--host', 'host'],
    ['--port', 'port'],
    ['--storage-dir', 'storageDir'],
    ['--max-message-bytes', 'maxMessageBytes'],
    ['--max-total-bytes', 'maxTotalBytes'],
    ['--max-messages', 'maxMessages'],
  ])

  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index]
    const key = optionNames.get(flag)
    const value = argv[index + 1]
    if (!key || value === undefined) {
      throw new Error(`Invalid SMTP sink option: ${flag || '<missing>'}`)
    }
    options[key] = key === 'host' || key === 'storageDir' ? value : parseInteger(value, flag)
  }

  return normalizeOptions(options)
}

export async function startSmtpSink(rawOptions = {}) {
  const options = normalizeOptions({ ...DEFAULT_SMTP_OPTIONS, ...rawOptions })
  await mkdir(options.storageDir, { recursive: true })
  const [realStorageRoot, realStorageDir] = await Promise.all([
    realpath(options.allowedStorageRoot),
    realpath(options.storageDir),
  ])
  assertStorageContained(realStorageRoot, realStorageDir)
  options.allowedStorageRoot = realStorageRoot
  options.storageDir = realStorageDir
  await pruneStoredMessages(options, 0, 0)

  let storageQueue = Promise.resolve()
  const persist = (message) => {
    const operation = storageQueue.then(() => persistMessage(options, message))
    storageQueue = operation.catch(() => undefined)
    return operation
  }

  const server = createServer((socket) => handleClient(socket, options, persist))
  server.maxConnections = 20

  await new Promise((resolveListen, rejectListen) => {
    const onError = (error) => rejectListen(error)
    server.once('error', onError)
    server.listen(options.port, options.host, () => {
      server.off('error', onError)
      resolveListen()
    })
  })

  return {
    server,
    options,
    address: server.address(),
    close: () => new Promise((resolveClose, rejectClose) => {
      server.close((error) => error ? rejectClose(error) : resolveClose())
    }),
  }
}

function normalizeOptions(options) {
  assertLoopbackHost(options.host)
  const normalized = {
    ...options,
    storageDir: resolve(String(options.storageDir)),
    allowedStorageRoot: resolve(String(options.allowedStorageRoot)),
    port: requireInteger(options.port, 'port', 0, 65535),
    maxMessageBytes: requireInteger(options.maxMessageBytes, 'maxMessageBytes', 1, Number.MAX_SAFE_INTEGER),
    maxTotalBytes: requireInteger(options.maxTotalBytes, 'maxTotalBytes', 1, Number.MAX_SAFE_INTEGER),
    maxMessages: requireInteger(options.maxMessages, 'maxMessages', 1, 10000),
  }
  if (normalized.maxTotalBytes < normalized.maxMessageBytes) {
    throw new Error('maxTotalBytes must be greater than or equal to maxMessageBytes.')
  }
  assertStorageContained(normalized.allowedStorageRoot, normalized.storageDir)
  return normalized
}

function assertStorageContained(allowedRoot, storageDir) {
  const storageRelativePath = relative(allowedRoot, storageDir)
  if (storageRelativePath === '..' || storageRelativePath.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)) {
    throw new Error('SMTP storage directory must stay under the controlled local runtime root.')
  }
}

function parseInteger(value, name) {
  if (!/^\d+$/.test(String(value))) {
    throw new Error(`${name} must be an integer.`)
  }
  return Number(value)
}

function requireInteger(value, name, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}.`)
  }
  return value
}

function handleClient(socket, options, persist) {
  const session = {
    pending: Buffer.alloc(0),
    processing: false,
    inData: false,
    mailFrom: '',
    recipients: [],
    messageChunks: [],
    messageBytes: 0,
    messageTooLarge: false,
  }

  socket.setNoDelay(true)
  socket.setTimeout(60_000, () => socket.destroy())
  socket.on('error', () => undefined)
  socket.write('220 localhost TOS local SMTP sink ready\r\n')

  socket.on('data', (chunk) => {
    session.pending = Buffer.concat([session.pending, chunk])
    if (!session.processing) {
      void drainLines(socket, session, options, persist)
    }
  })
}

async function drainLines(socket, session, options, persist) {
  session.processing = true
  try {
    while (!socket.destroyed) {
      const newlineIndex = session.pending.indexOf(0x0a)
      if (newlineIndex < 0) {
        const pendingLimit = session.inData ? options.maxMessageBytes + 2 : 8192
        if (session.pending.length > pendingLimit) {
          socket.end(session.inData
            ? '552 5.3.4 Message exceeds fixed maximum message size\r\n'
            : '500 5.5.2 Command line too long\r\n')
        }
        break
      }

      let line = session.pending.subarray(0, newlineIndex)
      session.pending = session.pending.subarray(newlineIndex + 1)
      if (line.at(-1) === 0x0d) {
        line = line.subarray(0, -1)
      }
      await handleLine(socket, session, options, persist, line)
    }
  } finally {
    session.processing = false
    if (!socket.destroyed && session.pending.includes(0x0a)) {
      void drainLines(socket, session, options, persist)
    }
  }
}

async function handleLine(socket, session, options, persist, line) {
  if (session.inData) {
    await handleDataLine(socket, session, options, persist, line)
    return
  }

  if (line.length > 8192) {
    socket.write('500 5.5.2 Command line too long\r\n')
    return
  }

  const commandLine = line.toString('ascii')
  const match = /^([A-Za-z]+)(?:[ \t]+(.*))?$/.exec(commandLine)
  if (!match) {
    socket.write('500 5.5.2 Invalid command\r\n')
    return
  }

  const command = match[1].toUpperCase()
  const argument = (match[2] || '').trim()
  if (command === 'EHLO') {
    socket.write(`250-localhost\r\n250-SIZE ${options.maxMessageBytes}\r\n250-8BITMIME\r\n250 PIPELINING\r\n`)
    return
  }
  if (command === 'HELO') {
    socket.write('250 localhost\r\n')
    return
  }
  if (command === 'MAIL') {
    const address = readEnvelopeAddress(argument, 'FROM')
    if (address === null) {
      socket.write('501 5.5.4 Expected MAIL FROM:<address>\r\n')
      return
    }
    resetEnvelope(session)
    session.mailFrom = address
    socket.write('250 2.1.0 Sender accepted\r\n')
    return
  }
  if (command === 'RCPT') {
    if (!session.mailFrom) {
      socket.write('503 5.5.1 MAIL command required\r\n')
      return
    }
    const address = readEnvelopeAddress(argument, 'TO')
    if (address === null) {
      socket.write('501 5.5.4 Expected RCPT TO:<address>\r\n')
      return
    }
    session.recipients.push(address)
    socket.write('250 2.1.5 Recipient accepted\r\n')
    return
  }
  if (command === 'DATA') {
    if (!session.mailFrom || session.recipients.length === 0) {
      socket.write('503 5.5.1 MAIL and RCPT commands required\r\n')
      return
    }
    session.inData = true
    session.messageChunks = []
    session.messageBytes = 0
    session.messageTooLarge = false
    socket.write('354 End data with <CR><LF>.<CR><LF>\r\n')
    return
  }
  if (command === 'RSET') {
    resetEnvelope(session)
    socket.write('250 2.0.0 Reset\r\n')
    return
  }
  if (command === 'NOOP') {
    socket.write('250 2.0.0 OK\r\n')
    return
  }
  if (command === 'QUIT') {
    socket.end('221 2.0.0 Bye\r\n')
    return
  }
  socket.write('502 5.5.1 Command not implemented\r\n')
}

async function handleDataLine(socket, session, options, persist, rawLine) {
  if (rawLine.length === 1 && rawLine[0] === 0x2e) {
    session.inData = false
    if (session.messageTooLarge) {
      resetEnvelope(session)
      socket.write('552 5.3.4 Message exceeds fixed maximum message size\r\n')
      return
    }

    try {
      await persist(Buffer.concat(session.messageChunks, session.messageBytes))
      resetEnvelope(session)
      socket.write('250 2.0.0 Message stored locally\r\n')
    } catch {
      resetEnvelope(session)
      socket.write('451 4.3.0 Local message storage failed\r\n')
    }
    return
  }

  const line = rawLine.length > 1 && rawLine[0] === 0x2e && rawLine[1] === 0x2e
    ? rawLine.subarray(1)
    : rawLine
  const bytesToAdd = line.length + 2
  if (session.messageBytes + bytesToAdd > options.maxMessageBytes) {
    session.messageTooLarge = true
    session.messageChunks = []
    session.messageBytes = 0
    return
  }
  if (!session.messageTooLarge) {
    session.messageChunks.push(line, Buffer.from('\r\n'))
    session.messageBytes += bytesToAdd
  }
}

function readEnvelopeAddress(argument, prefix) {
  const match = new RegExp(`^${prefix}:\\s*<([^>]*)>(?:\\s+.*)?$`, 'i').exec(argument)
  return match ? match[1] : null
}

function resetEnvelope(session) {
  session.inData = false
  session.mailFrom = ''
  session.recipients = []
  session.messageChunks = []
  session.messageBytes = 0
  session.messageTooLarge = false
}

async function persistMessage(options, message) {
  if (message.length > options.maxMessageBytes || message.length > options.maxTotalBytes) {
    throw new Error('Message exceeds storage limits.')
  }
  await pruneStoredMessages(options, message.length, 1)

  const timestamp = new Date().toISOString().replace(/[-:.]/g, '')
  const suffix = randomBytes(6).toString('hex')
  const filename = `${timestamp}-${suffix}.eml`
  const finalPath = join(options.storageDir, filename)
  const partialPath = `${finalPath}.partial`
  try {
    await writeFile(partialPath, message, { flag: 'wx', mode: 0o600 })
    await rename(partialPath, finalPath)
  } catch (error) {
    await unlink(partialPath).catch(() => undefined)
    throw error
  }
  await pruneStoredMessages(options, 0, 0)
}

async function pruneStoredMessages(options, incomingBytes, incomingMessages) {
  const entries = await readdir(options.storageDir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = join(options.storageDir, entry.name)
    if (entry.isFile() && isManagedPartialFilename(entry.name)) {
      await unlink(path).catch(() => undefined)
      continue
    }
    if (!entry.isFile() || !isManagedMessageFilename(entry.name)) {
      continue
    }
    const metadata = await stat(path)
    files.push({ path, size: metadata.size, modified: metadata.mtimeMs, name: entry.name })
  }

  files.sort((left, right) => left.modified - right.modified || left.name.localeCompare(right.name))
  let totalBytes = files.reduce((total, file) => total + file.size, 0)
  while (files.length > 0 && (
    files.length + incomingMessages > options.maxMessages
    || totalBytes + incomingBytes > options.maxTotalBytes
  )) {
    const oldest = files.shift()
    await unlink(oldest.path)
    totalBytes -= oldest.size
  }
  if (totalBytes + incomingBytes > options.maxTotalBytes) {
    throw new Error('SMTP storage limit cannot accommodate the message.')
  }
}

function isManagedMessageFilename(name) {
  return /^\d{8}T\d{9}Z-[a-f0-9]{12}\.eml$/.test(name)
}

function isManagedPartialFilename(name) {
  return /^\d{8}T\d{9}Z-[a-f0-9]{12}\.eml\.partial$/.test(name)
}

async function main() {
  const options = parseSmtpOptions(process.argv.slice(2))
  const sink = await startSmtpSink(options)
  process.stdout.write(`Local SMTP sink listening on ${options.host}:${sink.address.port}; message content is stored only on disk.\n`)

  const shutdown = async () => {
    await sink.close().catch(() => undefined)
    process.exit(0)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

const entrypoint = process.argv[1]
if (entrypoint && import.meta.url === pathToFileURL(entrypoint).href) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : 'Unknown startup error'
    process.stderr.write(`Local SMTP sink failed: ${message}\n`)
    process.exit(1)
  })
}
