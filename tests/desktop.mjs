import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { Resvg } from '@resvg/resvg-js'

const root = fileURLToPath(new URL('../', import.meta.url))
const exe = resolve(process.env.NOTEPLUS_EXE || join(root, 'dist', 'noteplus', 'noteplus.exe'))
const output = join(root, 'test-output')
await access(exe)
await mkdir(output, { recursive: true })
const profile = await mkdtemp(join(output, 'profile-'))
const origin = 'http://noteplus.localhost/'
const title = 'Sample project'
const text = 'The violet bridge opens in March.'
const passphrase = 'temporary test password'
const replacement = 'replacement test password'
const picture = {
  name: 'aurora.png',
  mimeType: 'image/png',
  buffer: new Resvg(await readFile(join(root, 'ui', 'aurora.svg')), {
    fitTo: { mode: 'width', value: 840 },
  })
    .render()
    .asPng(),
}
// Two 1 × 1 frames alternating between similar purple colours once a second.
const animation = {
  name: 'loop.gif',
  mimeType: 'image/gif',
  buffer: Buffer.from(
    '474946383961010001008000006559916a5e97' +
      '21ff0b4e45545343415045322e300301000000' +
      '21f90400640000002c0000000001000100000202440100' +
      '21f90400640000002c00000000010001000002024c01003b',
    'hex',
  ),
}

// Reserve a fresh local port for this test process. Only connect after a note+ target appears.
async function freePort() {
  const socket = createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  return port
}

async function desktop(run, test) {
  const port = await freePort()
  const endpoint = 'http://127.0.0.1:' + port
  const app = spawn(exe, [], {
    cwd: dirname(exe),
    windowsHide: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      LOCALAPPDATA: profile,
      WEBVIEW2_USER_DATA_FOLDER: join(profile, 'WebView-test-' + run),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port,
    },
  })
  const exited = new Promise((resolve) => app.once('exit', resolve))
  const errors = []
  let browser, page, spawnError
  app.once('error', (error) => {
    spawnError = error
  })
  try {
    const deadline = Date.now() + 25000
    let targets
    do {
      if (spawnError) throw spawnError
      if (app.exitCode !== null) throw new Error('note+ exited prematurely, status ' + app.exitCode)
      targets = await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(750) })
        .then((r) => r.json())
        .catch(() => [])
      if (targets.some((t) => t.url === origin)) break
      await delay(100)
    } while (Date.now() < deadline)
    assert(
      targets.some((t) => t.url === origin),
      'No note+ WebView found. Targets: ' + targets.map((t) => t.url),
    )
    browser = await chromium.connectOverCDP(endpoint, { timeout: 10000 })
    for (let n = 0; n < 80 && !page; n++) {
      page = browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => p.url() === origin)
      if (!page) await delay(40)
    }
    assert(page, 'No note+ page in WebView2')
    page.setDefaultTimeout(9500)
    page.on('pageerror', (e) => {
      errors.push(e.message)
      console.error(e)
    })
    page.on('console', (m) => {
      if (m.type() === 'error') console.error(m.text())
    })
    await page.locator('#editor [contenteditable=true], #blank:not([hidden])').first().waitFor()
    await page.evaluate(() => document.fonts.ready.then(() => true))
    await access(join(profile, 'noteplus', 'notebook.sqlite3'))
    await test(page)
    assert.deepEqual(errors, [])
    // Use the normal close handler so pending edits and preferences have to flush.
    await page
      .locator('#quit')
      .click()
      .catch((error) => {
        if (!page.isClosed()) throw error
      })
    const timeout = Symbol()
    const code = await Promise.race([exited, delay(9000, timeout, { ref: false })])
    assert.notEqual(code, timeout, 'note+ did not close')
    assert.equal(code, 0)
  } catch (error) {
    if (page && !page.isClosed()) {
      await page.screenshot({ path: join(output, 'failure.png'), timeout: 3000 }).catch(() => {})
      console.error(
        await page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => ''),
      )
    }
    throw error
  } finally {
    if (app.pid && app.exitCode === null) {
      app.kill()
      await exited
    }
    await browser?.close().catch(() => {})
  }
}

const snapshot = (page, name) =>
  page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
const saved = (page) => page.locator('#saved span').filter({ hasText: 'Saved locally' }).waitFor()
const note = (page) => page.locator('#list .note').filter({ hasText: title })
const editor = (page) => page.locator('#editor [contenteditable=true]')
let privateId
const privateNote = (page) => page.locator('#list .note[data-id="' + privateId + '"]')

async function verifyBlank(page) {
  await page.locator('#editor [contenteditable=true]:focus').waitFor()
  assert.equal(await page.locator('#title').inputValue(), '')
  assert.equal(await editor(page).textContent(), '')
  assert.equal(await editor(page).locator('img, li, figure').count(), 0)
  const selected = page.locator('#list .note.selected')
  assert.equal(await selected.locator('strong').textContent(), 'Untitled')
  return selected.getAttribute('data-id')
}

async function verifyLocked(page) {
  await page.locator('#dialog').waitFor({ state: 'hidden' })
  await privateNote(page).filter({ hasText: 'Locked note' }).waitFor()
  await page.locator('#blank').getByText('Unlock note').waitFor()
  assert.equal(await privateNote(page).locator('strong').textContent(), 'Private note · ' + privateId)
  assert.equal(await page.locator('#title').inputValue(), '')
  assert.equal(await editor(page).count(), 0)
  const displayed = await page.locator('body').innerHTML()
  assert.doesNotMatch(displayed, /NP-(?:[A-F0-9]{8}-){7}[A-F0-9]{8}/i)
  for (const secret of [title, 'violet bridge', 'sample.txt']) {
    assert(!displayed.includes(secret), 'A locked note exposed private content')
  }
}

async function submitPasswords(page, ...values) {
  const fields = page.locator('#dialog input[type=password]')
  await fields.first().waitFor()
  assert.equal(await fields.count(), values.length, 'Unexpected credential prompt')
  for (const [index, value] of values.entries()) await fields.nth(index).fill(value)
  await page.locator('#dialog button[type=submit]').click()
}

async function checkWallpaper(page, width = 840, endpoint = '/background?') {
  await page.waitForFunction(
    (path) => document.querySelector('#wall').style.backgroundImage.includes(path),
    endpoint,
  )
  const size = await page.evaluate(async () => {
    const img = new Image()
    img.src = document.querySelector('#wall').style.backgroundImage.split('"')[1]
    await img.decode()
    return img.naturalWidth
  })
  assert.equal(size, width)
}

async function checkAppIcon(page, custom) {
  const preview = page.locator('#icon-preview')
  const state = custom ? 'visible' : 'hidden'
  await page.locator('#remove-icon').waitFor({ state })
  await preview.waitFor({ state })
  if (!custom) return
  await preview.evaluate((img) => img.decode())
  const bytes = await readFile(join(profile, 'noteplus', 'app-icon.ico'))
  assert.deepEqual([...bytes.subarray(0, 4)], [0, 0, 1, 0])
  return bytes
}

try {
  let blankId, savedIcon
  await desktop(0, async (page) => {
    blankId = await verifyBlank(page)
    assert.equal(await page.locator('#list .note').count(), 1)
    await snapshot(page, 'first-load')
  })
  await desktop(1, async (page) => {
    assert.equal(await verifyBlank(page), blankId)
    assert.equal(await page.locator('#list .note').count(), 1)
    await page.keyboard.type('Quick thought')
    assert.equal(await editor(page).textContent(), 'Quick thought')
    await saved(page)
    await page.keyboard.press('Control+n')
    await page.locator('#list .note').nth(1).waitFor()
    blankId = await verifyBlank(page)
    await page.keyboard.type('Another thought')
    await saved(page)
    console.log('Passed blank first launch, reuse on restart, immediate typing and Ctrl+N')
    await page.locator('#settings').click()
    await checkAppIcon(page, false)
    await page.locator('#background-file').setInputFiles(animation)
    await checkWallpaper(page, 1)
    for (const [name, endpoint] of [
      ['Pause', '/poster?'],
      ['Play', '/background?'],
    ]) {
      const toggle = page.locator('#dialog').getByRole('button', { name, exact: true })
      await toggle.click()
      await checkWallpaper(page, 1, endpoint)
      assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
    }
    console.log('Passed GIF playback, pause to still frame and resume')
    await page.locator('#icon-file').setInputFiles(picture)
    savedIcon = await checkAppIcon(page, true)
    await page.locator('#icon-file').setInputFiles({
      name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('invalid image'),
    })
    await page.locator('#toast.bad').waitFor()
    assert(savedIcon.equals(await checkAppIcon(page, true)))
    await checkWallpaper(page, 1)
    await page.locator('#background-file').setInputFiles(picture)
    await page.locator('#dialog').getByRole('button', { name: 'My image', exact: true }).waitFor()
    await checkWallpaper(page)
    await page.locator('input[aria-label=Blur]').press('ArrowRight')
    await snapshot(page, 'appearance')
    await page.locator('#dialog').getByRole('button', { name: 'Done' }).click()
    await page.locator('#new').click()
    assert.notEqual(await verifyBlank(page), blankId)
    await page.keyboard.insertText(text)
    await page.locator('#title').fill(title)
    await note(page).filter({ hasText: 'violet' }).waitFor()
    await page
      .locator('#file-input')
      .setInputFiles({ name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('Test attachment') })
    await page.locator('#editor .file-card').filter({ hasText: 'sample.txt' }).waitFor()
    await saved(page)
    await page.locator('#search').click()
    await page.locator('#query').fill('violet bridge')
    await page.waitForFunction(() => document.querySelectorAll('#list .note').length === 1)
    assert.equal(await note(page).count(), 1)
    await page.locator('#clear-search').click()
    await page.locator('#query').waitFor({ state: 'hidden' })
    await page.locator('#paper:not([inert])').waitFor()
    privateId = await note(page).getAttribute('data-id')
    await page.locator('#lock-note').click()
    await submitPasswords(page, passphrase, passphrase)
    await verifyLocked(page)
    console.log('Passed creation, autosave, attachment, search, wallpaper and locking')
  })
  await desktop(2, async (page) => {
    await verifyBlank(page)
    await page.locator('#list .note').filter({ hasText: 'Quick thought' }).waitFor()
    await checkWallpaper(page)
    assert.equal(await page.locator('#wall').evaluate((e) => e.style.filter), 'blur(1px)')
    await page.locator('#settings').click()
    assert(savedIcon.equals(await checkAppIcon(page, true)), 'App icon changed on restart')
    await page.locator('#remove-icon').click()
    await checkAppIcon(page, false)
    await checkWallpaper(page)
    await page.locator('#dialog').getByRole('button', { name: 'Done' }).click()
    console.log('Passed blank icon, PNG import, restart, removal and wallpaper independence')
    await privateNote(page).click()
    await verifyLocked(page)
    await page.locator('#reset-password').click()
    await submitPasswords(page, replacement, replacement + ' mismatch')
    await page.locator('#dialog .err').filter({ hasText: /match/i }).waitFor()
    assert.equal(await editor(page).count(), 0)
    await page.locator('#dialog').getByRole('button', { name: 'Cancel' }).click()
    await verifyLocked(page)
    await page.locator('#reset-password').click()
    assert.equal(await page.locator('#dialog input[type=password]').first().inputValue(), '')
    await submitPasswords(page, replacement, replacement)
    await verifyLocked(page)
    console.log('Passed confirmation mismatch, cancellation and keyless reset without showing the note')
    await page.locator('#blank').getByText('Unlock note').click()
    await submitPasswords(page, passphrase)
    await page
      .locator('#dialog .err')
      .filter({ hasText: /password/i })
      .waitFor()
    assert.equal(await editor(page).count(), 0)
    await submitPasswords(page, replacement)
    await editor(page).filter({ hasText: text }).waitFor()
    assert.equal(await page.locator('#title').inputValue(), title)
    await page.locator('#editor .file-card').filter({ hasText: 'sample.txt' }).waitFor()
    // Reset from the open editor must hide the document behind the dialog too.
    await page.locator('#more').click()
    await page.locator('#menu').getByText('Reset password').click()
    await page.locator('#dialog input[type=password]').first().waitFor()
    assert.equal(await editor(page).count(), 0)
    assert.equal(await page.locator('#title').inputValue(), '')
    assert(!(await page.locator('body').innerText()).includes(text))
    await page.locator('#dialog').getByRole('button', { name: 'Cancel' }).click()
    await verifyLocked(page)
    await page.locator('#blank').getByText('Unlock note').click()
    await submitPasswords(page, replacement)
    await editor(page).filter({ hasText: text }).waitFor()
    await page.locator('#more').click()
    await page.locator('#menu').getByText('Move to Trash').click()
    await privateNote(page).waitFor({ state: 'detached' })
    await page.locator('[data-view=trash]').click()
    await verifyLocked(page)
    await page.locator('#restore-note').click()
    await privateNote(page).waitFor({ state: 'detached' })
    await page.locator('[data-view=all]').click()
    await privateNote(page).click()
    await verifyLocked(page)
    await page.locator('#blank').getByText('Unlock note').click()
    await submitPasswords(page, replacement)
    await editor(page).filter({ hasText: text }).waitFor()
    await page.locator('#editor .file-card').filter({ hasText: 'sample.txt' }).waitFor()
    console.log('Passed restart, wallpaper persistence, unlock, retained attachment, trash and restore')
  })
} finally {
  if (dirname(profile) === output && profile.startsWith(join(output, 'profile-'))) {
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }).catch((e) =>
      console.warn(e.message),
    )
  }
}
