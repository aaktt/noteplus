import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const release = resolve(process.env.CARGO_TARGET_DIR || 'target', 'release')
const destination = resolve('dist/noteplus')
const archive = resolve('dist/noteplus-windows-x64.zip')
const exe = join(release, 'noteplus.exe')
const binary = readFileSync(exe)
if (binary.readUInt16LE(binary.readUInt32LE(0x3c) + 4) !== 0x8664) {
  throw new Error('This package requires a Windows x64 executable.')
}

// MSVC links the loader statically. The GNU executable imports it from a sibling DLL.
const sources = new Map([
  ['noteplus.exe', exe],
  ['Inter-OFL.txt', 'node_modules/@fontsource-variable/inter/LICENSE'],
])
if (binary.includes('WebView2Loader.dll')) {
  const build = join(release, 'build')
  const candidates = globSync(
    ['webview2-com-sys/**/out/x64/WebView2Loader.dll', 'webview2-com-sys-*/out/x64/WebView2Loader.dll'],
    { cwd: build },
  ).map((file) => join(build, file))
  candidates.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  if (!candidates.length) throw new Error('Missing x64 WebView2Loader.dll in ' + build)
  sources.set('WebView2Loader.dll', candidates[0])
}

const read = (path) => readFileSync(path, 'utf8')
const licenses = new Map()
function collect(name, dir) {
  for (const file of readdirSync(dir, { withFileTypes: true })) {
    if (!file.isFile() || !/^(license|licence|copyright|copying|notice)([-.]|$)/i.test(file.name)) continue
    const text = read(join(dir, file.name)).trim().replaceAll('\r\n', '\n')
    if (!licenses.has(text)) licenses.set(text, new Set())
    licenses.get(text).add(name)
  }
}

for (const [path, pkg] of Object.entries(JSON.parse(read('package-lock.json')).packages)) {
  if (!path || pkg.dev || path === 'node_modules/@fontsource-variable/inter' || !existsSync(path)) continue
  collect(path.split('node_modules/').at(-1) + ' ' + pkg.version, path)
}

const registries = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'registry', 'src')
if (existsSync(registries)) {
  const roots = readdirSync(registries).map((dir) => join(registries, dir))
  for (const [, name, version] of read('Cargo.lock').matchAll(
    /^name = "([\w-]+)"\r?\nversion = "([\w.+-]+)"/gm,
  )) {
    const folder = roots.map((root) => join(root, name + '-' + version)).find((dir) => existsSync(dir))
    if (folder) collect(name + ' ' + version, folder)
  }
}

const notices = [
  'note+ third-party notices',
  'Inter is covered by the accompanying Inter-OFL.txt.',
  'Microsoft Edge WebView2 Loader is a Microsoft component. https://developer.microsoft.com/microsoft-edge/webview2/',
  'SQLite is in the public domain. https://sqlite.org/copyright.html',
  'License files from the UI packages and locally available Rust dependencies follow.',
  ...Array.from(licenses, ([license, names]) => [...names].sort().join(', ') + '\n\n' + license),
]
mkdirSync(destination, { recursive: true })
for (const [name, path] of sources) copyFileSync(path, join(destination, name))
writeFileSync(join(destination, 'Third-party notices.txt'), notices.join('\n\n') + '\n')

// Only the listed release files belong in the archive, even if someone opened this folder before.
const files = [...sources.keys(), 'Third-party notices.txt']
const tar = join(process.env.SystemRoot, 'System32', 'tar.exe')
execFileSync(tar, ['-a', '-cf', archive, ...files], { cwd: destination, windowsHide: true })
const contents = execFileSync(tar, ['-tf', archive], { encoding: 'utf8', windowsHide: true })
  .trim()
  .split(/\r?\n/)
if (contents.length !== files.length || files.some((file) => !contents.includes(file))) {
  throw new Error('The portable archive does not match the expected release files.')
}
console.log('App     ' + join(destination, 'noteplus.exe'))
console.log('Archive ' + archive)
