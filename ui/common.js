import {
  createElement,
  Plus,
  Search,
  NotebookText,
  Pin,
  Paperclip,
  LockKeyhole,
  Trash2,
  Settings,
  ArrowDownWideNarrow,
  X,
  PanelLeft,
  Folder,
  ChevronRight,
  Maximize,
  Minimize,
  Ellipsis,
  Minus,
  Square,
  Copy,
  Check,
  ChevronDown,
  Bold,
  Italic,
  Underline,
  List,
  SquareCheckBig,
  Link2,
  Image,
  ArrowUpRight,
  Pencil,
  KeyRound,
  PinOff,
  FolderInput,
  FolderPlus,
  Download,
  Unlock,
  FileText,
  File,
  FileArchive,
  FileCode,
  FileBox,
  FileImage,
  Database,
  Sun,
  Moon,
  HardDrive,
  Palette,
  RotateCcw,
  Undo2,
  Redo2,
  ImagePlus,
  ChevronLeft,
  SquarePen,
  Highlighter,
  Trash,
  Type,
  ListOrdered,
  FilePlus,
  ExternalLink,
  Eye,
  EyeOff,
  ZoomIn,
  Star,
  ListChecks,
  CaseSensitive,
  TextAlignStart,
  Replace,
  ImageOff,
  Strikethrough,
  Code,
  FileDown,
  FolderOpen,
  CircleAlert,
} from 'lucide'

const glyphs = {
  Plus,
  Search,
  NotebookText,
  Pin,
  Paperclip,
  LockKeyhole,
  Trash2,
  Settings,
  ArrowDownWideNarrow,
  X,
  PanelLeft,
  Folder,
  ChevronRight,
  Maximize,
  Minimize,
  Ellipsis,
  Minus,
  Square,
  Copy,
  Check,
  ChevronDown,
  Bold,
  Italic,
  Underline,
  List,
  SquareCheckBig,
  Link2,
  Image,
  ArrowUpRight,
  Pencil,
  KeyRound,
  PinOff,
  FolderInput,
  FolderPlus,
  Download,
  Unlock,
  FileText,
  File,
  FileArchive,
  FileCode,
  FileBox,
  FileImage,
  Database,
  Sun,
  Moon,
  HardDrive,
  Palette,
  RotateCcw,
  Undo2,
  Redo2,
  ImagePlus,
  ChevronLeft,
  SquarePen,
  Highlighter,
  Trash,
  Type,
  ListOrdered,
  FilePlus,
  ExternalLink,
  Eye,
  EyeOff,
  ZoomIn,
  Star,
  ListChecks,
  CaseSensitive,
  TextAlignStart,
  Replace,
  ImageOff,
  Strikethrough,
  Code,
  FileDown,
  FolderOpen,
  CircleAlert,
}
export const $ = (s) => document.querySelector(s)
export const $$ = (s) => Array.from(document.querySelectorAll(s))
export function el(tag, cls, text) {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  if (text != null) n.textContent = text
  return n
}
export function icon(name) {
  const svg = createElement(glyphs[name])
  svg.setAttribute('stroke-width', name === 'Bold' ? 2.3 : 1.75)
  svg.setAttribute('aria-hidden', 'true')
  return svg
}
for (const node of $$('[data-i]')) node.replaceWith(icon(node.dataset.i))
for (const b of $$('button[title]')) b.setAttribute('aria-label', b.title)
export function button(label, cls, ic, fn) {
  const b = el('button', cls)
  b.type = 'button'
  if (ic) b.append(icon(ic))
  if (label) b.append(el('span', '', label))
  if (fn) b.onclick = fn
  return b
}
export const post = (op, args = {}) => window.ipc.postMessage(JSON.stringify({ op, ...args }))
let seq = 0
const callbacks = new Map()
export function rpc(op, args = {}) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    callbacks.set(id, { resolve, reject })
    post(op, { ...args, seq: id })
  })
}
window.receive = ({ seq, value, error }) => {
  const job = callbacks.get(seq)
  if (!job) return
  callbacks.delete(seq)
  if (error) job.reject(new Error(error))
  else job.resolve(value)
}

let toastTimer
export function toast(message, error = false) {
  const box = $('#toast')
  clearTimeout(toastTimer)
  const host = $('#dialog').open ? $('#dialog') : document.body
  host.append(box)
  box.textContent = message
  box.classList.toggle('bad', error)
  box.hidden = false
  toastTimer = setTimeout(
    () => {
      box.hidden = true
    },
    error ? 5500 : 2600,
  )
}
window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || String(e.reason), true))
export const hideMenu = () => {
  $('#menu').hidden = true
}
export function menu(anchor, items, xy) {
  const m = $('#menu')
  m.replaceChildren()
  for (const item of items) {
    if (!item) {
      m.append(el('hr'))
      continue
    }
    const [label, glyph, fn, selected, destructive] = item
    const b = button(label, destructive ? 'danger' : '', glyph, () => {
      hideMenu()
      return fn()
    })
    if (selected) b.append(icon('Check'))
    m.append(b)
  }
  const r = anchor.getBoundingClientRect()
  m.hidden = false
  m.style.left = Math.max(6, Math.min(innerWidth - m.offsetWidth - 8, xy?.[0] ?? r.left)) + 'px'
  const y = xy?.[1] ?? r.bottom + 6
  m.style.top =
    Math.max(
      6,
      y + m.offsetHeight > innerHeight - 6
        ? xy
          ? innerHeight - m.offsetHeight - 6
          : r.top - m.offsetHeight - 6
        : y,
    ) + 'px'
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#menu')) hideMenu()
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideMenu()
})
window.addEventListener('resize', hideMenu)
export function modal(title, cls = '') {
  hideMenu()
  const d = $('#dialog')
  d.oncancel = null
  d.removeAttribute('aria-busy')
  if (d.contains($('#toast'))) document.body.append($('#toast'))
  d.replaceChildren()
  d.className = cls
  const head = el('div', 'dialog-head')
  const close = button('', 'ic', 'X', () => d.close())
  close.title = 'Close'
  head.append(el('h2', '', title), close)
  d.append(head)
  d.onclose = null
  if (!d.open) d.showModal()
  return d
}
// Never keep dismissed passwords, note previews or recovery keys in a hidden dialog.
$('#dialog').addEventListener('close', (e) => {
  const d = e.currentTarget
  if (d.open) return
  if (d.contains($('#toast'))) document.body.append($('#toast'))
  d.replaceChildren()
  d.oncancel = null
})
$('#dialog').addEventListener('click', (e) => {
  const d = e.currentTarget,
    r = d.getBoundingClientRect()
  if (
    !d.hasAttribute('aria-busy') &&
    !d.classList.contains('recovery') &&
    e.target === d &&
    (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
  )
    d.close()
})
export function promptBox(
  title,
  { description, fields = [], submit = 'Save', danger = false, extra, action } = {},
) {
  const d = modal(title, 'prompt')
  const form = el('form')
  if (description) form.append(el('p', 'hint', description))
  const inputs = fields.map(
    ({ label, value = '', type = 'text', placeholder = '', max = 200, required = false }) => {
      const wrap = el('label', 'field', label)
      const input = el('input')
      Object.assign(input, { type, placeholder, value, maxLength: max, required, autocomplete: 'off' })
      wrap.append(input)
      form.append(wrap)
      return input
    },
  )
  if (extra) form.append(extra)
  const controls = el('div', 'actions')
  const ok = button(submit, danger ? 'destructive' : 'primary')
  ok.type = 'submit'
  controls.append(
    button('Cancel', 'secondary', null, () => d.close()),
    ok,
  )
  const error = el('div', 'err')
  error.setAttribute('role', 'alert')
  form.append(error, controls)
  d.append(form)
  inputs[0]?.focus()
  inputs[0]?.select()
  form.onsubmit = async (event) => {
    event.preventDefault()
    if (ok.disabled) return
    // Stay modal while a password operation runs, even if Esc is pressed.
    const disabled = [...d.querySelectorAll('button:not(:disabled), input:not(:disabled)')]
    for (const control of disabled) control.disabled = true
    d.setAttribute('aria-busy', 'true')
    d.oncancel = (e) => e.preventDefault()
    try {
      await action(...inputs.map((i) => i.value))
      if (form.isConnected) d.close()
    } catch (e) {
      error.textContent = e.message
      for (const control of disabled) control.disabled = false
      if (form.isConnected) {
        d.removeAttribute('aria-busy')
        d.oncancel = null
        const secret = inputs.find((i) => i.type === 'password')
        secret?.focus()
        secret?.select()
      }
    }
  }
  return d
}
export function dataURL(blob) {
  return new Promise((res, rej) => {
    const reader = new FileReader()
    reader.onerror = () => rej(new Error("Couldn't read the file."))
    reader.onload = () => res(reader.result.split(',')[1])
    reader.readAsDataURL(blob)
  })
}
export async function imageBlob(file, max) {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height))
  const canvas = el('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return new Promise((res, rej) =>
    canvas.toBlob(
      (blob) => (blob ? res(blob) : rej(new Error('Couldn’t convert the image.'))),
      'image/webp',
      0.92,
    ),
  )
}
