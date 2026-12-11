import { $, $$, el, icon, button, post, rpc, toast, menu, modal, promptBox, hideMenu } from './common.js'
import { makeEditor } from './editor.js'
import { settings, prefs, initPrefs, persist } from './settings.js'

const names = { all: 'All notes', pins: 'Pinned', files: 'Attachments', locked: 'Locked', trash: 'Trash' }
let notes = [],
  folders = [],
  current = null,
  scope = 'all',
  tags = '',
  editable = false,
  opened = false
let timer,
  searchTimer,
  generation = 0,
  revision = 0,
  saved = 0,
  inflight = null,
  navigating = false
const title = $('#title'),
  list = $('#list'),
  search = $('#query'),
  shell = $('#shell')
const editor = makeEditor(change, (flag) => {
  if (flag) status('Adding file…')
  else if (revision === saved) status('Saved locally')
})
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const isToday = (ms) => new Date(ms).toDateString() === new Date().toDateString()
const privateLabel = (id) => 'Private note · ' + id
const label = (n) => (n.locked ? privateLabel(n.id) : n.title.trim() || 'Untitled')
const folder = (id) => folders.find((f) => f.id === id)
const error = (e) => toast(e.message, true)
const folderName = (n) => folder(n?.folder)?.name || 'All notes'
const rows = () =>
  notes.filter((n) => {
    if (n.trashed) return scope === 'trash'
    if (scope === 'trash') return false
    if (scope === 'pins') return n.pinned
    if (scope === 'locked') return n.locked
    if (scope === 'files') return n.files
    return typeof scope === 'number' ? n.folder === scope : true
  })

function setFocus(on) {
  shell.classList.toggle('focus', on)
  $('#focus').replaceChildren(icon(on ? 'Minimize' : 'Maximize'))
  $('#focus').classList.toggle('active', on)
}
function setView() {
  $('#list-title').textContent = names[scope] ?? folder(scope)?.name ?? 'All notes'
  for (const b of $$('[data-view]')) b.classList.toggle('selected', b.dataset.view === String(scope))
  $('#location').textContent = folderName(current)
  $('#pin').classList.toggle('active', !!current?.pinned)
  $('#pin').title = current?.pinned ? 'Unpin note' : 'Pin note'
  $('#pin').disabled = $('#move').disabled = !current || current.trashed
  $('#more').disabled = !current
  const lock = $('#lock-note')
  lock.disabled = !current || (!current.locked && current.trashed)
  lock.classList.toggle('active', !!current?.locked)
  lock.title = current?.locked ? (opened ? 'Lock now' : 'Unlock note') : 'Lock with password'
  lock.setAttribute('aria-label', lock.title)
  lock.replaceChildren(icon(current?.locked && opened ? 'Unlock' : 'LockKeyhole'))
}
function renderNav() {
  const box = $('#folders')
  box.replaceChildren()
  for (const f of folders) {
    const row = el('div', 'folder-line')
    const open = button(f.name, 'row', 'Folder', () => switchScope(f.id))
    open.dataset.view = f.id
    open.title = f.name
    if (/^#[0-9a-f]{6}$/i.test(f.color)) open.firstChild.style.color = f.color
    const dots = button('', 'ic', 'Ellipsis', () => folderMenu(f, dots))
    dots.title = 'Folder options'
    row.oncontextmenu = (e) => {
      e.preventDefault()
      folderMenu(f, dots, [e.clientX, e.clientY])
    }
    row.append(open, dots)
    box.append(row)
  }
}
function renderList() {
  const oldScroll = list.scrollTop
  list.replaceChildren()
  const ordered = rows().sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      (prefs.sort === 'title'
        ? label(a).localeCompare(label(b))
        : prefs.sort === 'created'
          ? b.created - a.created
          : b.updated - a.updated) ||
      b.id - a.id,
  )
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  let section = ''
  for (const n of ordered) {
    const ms = prefs.sort === 'created' ? n.created : n.updated
    const group = n.pinned
      ? 'Pinned'
      : prefs.sort === 'title'
        ? 'A – Z'
        : isToday(ms)
          ? 'Today'
          : new Date(ms).toDateString() === yesterday.toDateString()
            ? 'Yesterday'
            : 'Earlier'
    if (group !== section) {
      const cap = el('div', 'section')
      if (n.pinned) cap.append(icon('Pin'))
      cap.append(group)
      list.append(cap)
      section = group
    }
    const item = el('button', 'note' + (current?.id === n.id ? ' selected' : ''))
    item.dataset.id = n.id
    item.classList.toggle('pinned', n.pinned)
    item.classList.toggle('private', n.locked)
    item.title = label(n)
    const top = el('div'),
      sub = el('div')
    top.append(
      el('strong', '', label(n)),
      el(
        'time',
        '',
        isToday(ms)
          ? time.format(ms)
          : new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
      ),
    )
    sub.append(el('span', '', n.locked ? 'Locked note' : n.preview || 'Empty note'))
    if (n.locked || n.files) sub.append(icon(n.locked ? 'LockKeyhole' : 'Paperclip'))
    item.append(top, sub)
    item.onclick = () => navigate(() => openNote(n))
    item.oncontextmenu = (e) => {
      e.preventDefault()
      noteMenu(item, n, [e.clientX, e.clientY])
    }
    list.append(item)
  }
  if (!ordered.length)
    list.append(
      el(
        'p',
        'list-empty',
        search.value ? 'No matching notes' : scope === 'trash' ? 'Trash is empty' : 'No notes here yet',
      ),
    )
  list.scrollTop = oldScroll
  setView()
  return ordered
}
async function refresh() {
  const token = ++generation
  const result = await rpc('list', { q: search.value })
  if (token !== generation) return
  notes = result.notes
  folders = result.folders
  if (current) current = notes.find((n) => n.id === current.id) || current
  renderNav()
  return renderList()
}
function status(value, bad = false) {
  $('#saved span').textContent = value
  $('#saved').classList.toggle('danger', bad)
  $('#saved svg').replaceWith(icon(bad ? 'CircleAlert' : value === 'Saved locally' ? 'Check' : 'HardDrive'))
}
function resizeTitle() {
  title.style.height = 'auto'
  title.style.height = title.scrollHeight + 'px'
}
function wordCount() {
  const text = editor.text().trim()
  const n = text ? text.split(/\s+/u).length : 0
  $('#count').textContent = n + (n === 1 ? ' word' : ' words')
}
function change() {
  if (!current || !editable) return
  revision++
  if (revision === saved + 1) status('Saving…')
  const name = title.value
  if (!current.locked) current.title = name
  const row = $('.note.selected')
  if (row && Number(row.dataset.id) === current.id) {
    row.querySelector('strong').textContent = label(current)
    row.title = label(current)
  }
  clearTimeout(timer)
  timer = setTimeout(() => save().catch(error), 320)
}
async function save() {
  clearTimeout(timer)
  if (inflight) await inflight
  if (!current || !editable || saved === revision) return
  const id = current.id,
    target = revision
  const body = { doc: editor.body(), tags }
  const text = editor.text()
  const name = title.value
  inflight = rpc('save', { id, title: name, body })
    .then(() => {
      saved = target
      if (current?.id !== id) return
      current.preview = current.locked ? '' : text.trim().replace(/\s+/g, ' ').slice(0, 160)
      current.files = !!$('#editor figure')
      current.updated = Date.now()
      if (target === revision) status('Saved locally')
      wordCount()
      // Ordinary edits change one preview. Only rebuild the full list if its order changes.
      const row = $('.note.selected')
      const first = list.querySelector('.note:not(.pinned)')
      const ordered = current.pinned ? row === list.querySelector('.note') : row === first
      if (!row || !ordered || prefs.sort === 'title' || scope === 'files') renderList()
      else {
        row.querySelector('span').textContent = current.locked
          ? 'Locked note'
          : current.preview || 'Empty note'
        if (prefs.sort !== 'created') row.querySelector('time').textContent = time.format(current.updated)
        const sub = row.lastChild
        if (!current.locked) {
          if (current.files && !sub.querySelector('svg')) sub.append(icon('Paperclip'))
          if (!current.files) sub.querySelector('svg')?.remove()
        }
      }
    })
    .catch((e) => {
      status('Save failed · retry', true)
      throw e
    })
    .finally(() => {
      inflight = null
    })
  await inflight
}
async function flush() {
  await editor.pending()
  do {
    await save()
  } while (editable && revision !== saved)
}
async function navigate(task) {
  if (navigating) return
  navigating = true
  try {
    await flush()
    $('#paper').inert = true
    await task()
  } catch (e) {
    error(e)
  } finally {
    navigating = false
    $('#paper').inert = false
  }
}
function showBlank(ic, head, message, cta, fn) {
  const b = $('#blank')
  b.replaceChildren(icon(ic), el('h2', '', head), el('p', '', message))
  if (cta) b.append(button(cta, 'primary', null, fn))
  b.hidden = false
}
function renderTags() {
  const box = $('#tag-list')
  box.replaceChildren()
  for (const tag of tags.split(/\s+/).filter(Boolean)) {
    box.append(button('#' + tag, 'tag', null, () => searchNotes(tag)))
  }
  $('#tags').classList.toggle('subtle', !!tags)
}
async function openNote(n, preloaded) {
  hideMenu()
  const locked = n?.locked && !preloaded
  if (!preloaded && current) await rpc('forget')
  const body = !n || locked ? null : preloaded || (await rpc('read', { id: n.id }))
  current = n || null
  opened = !!body
  editable = opened && !n.trashed
  saved = revision = 0
  editor.clear()
  title.value = ''
  tags = ''
  renderTags()
  $('#paper').hidden = true
  $('#blank').hidden = true
  $('#blank').replaceChildren()
  $('#relock').hidden = true
  $('#scroll').scrollTop = 0
  $('#count').textContent = ''
  $('#tools').hidden = !editable
  $('#trash-tools').hidden = !n?.trashed
  $('#saved').hidden = !opened
  renderList()
  if (!n) {
    if (scope === 'trash') showBlank('Trash2', 'Trash is empty', 'Deleted notes will appear here.')
    else if (search.value)
      showBlank('Search', 'No matches', 'Try a different name, tag or phrase.', 'Clear search', () =>
        searchNotes(''),
      )
    else
      showBlank(
        'NotebookText',
        'Room for a new idea',
        'Create a note to start writing.',
        'New note',
        newNote,
      )
    return
  }
  if (locked) {
    showBlank('LockKeyhole', label(n), 'Enter the password to read this note.', 'Unlock note', unlockNote)
    const reset = button('Reset password', '', 'KeyRound', resetPassword)
    reset.id = 'reset-password'
    $('#blank').append(reset)
    return
  }
  $('#paper').hidden = false
  $('#paper').classList.toggle('readonly', !editable)
  title.value = n.locked ? (body.privateTitle ?? '') : n.title
  title.readOnly = !editable
  tags = body.tags || ''
  renderTags()
  $('#date').textContent = day.format(n.created)
  $('#relock').hidden = !n.locked
  $('#tags').hidden = !editable
  resizeTitle()
  editor.load(n.id, body.doc, !editable)
  wordCount()
  status('Saved locally')
  $('#scroll').scrollTop = 0
}
function resetQuery() {
  clearTimeout(searchTimer)
  search.value = ''
  $('#search-box').hidden = true
  $('#search').classList.remove('selected')
}
const narrow = matchMedia('(max-width: 948px)')
narrow.addEventListener('change', () => shell.classList.toggle('compact', narrow.matches))
function closeDrawer() {
  if (innerWidth <= 814) shell.classList.add('compact')
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#sidebar,#sidebar-toggle,#menu,dialog')) closeDrawer()
})
async function selectFirst(id) {
  const ordered = await refresh()
  if (ordered) await openNote(ordered.find((n) => n.id === id) || ordered[0])
}
function switchScope(view) {
  closeDrawer()
  return navigate(async () => {
    resetQuery()
    scope = view
    list.scrollTop = 0
    await selectFirst(current?.id)
  })
}
async function newNote() {
  closeDrawer()
  let id
  await navigate(async () => {
    resetQuery()
    setFocus(false)
    const folder = typeof scope === 'number' ? scope : null
    id = await rpc('new', { folder })
    if (!folder) scope = 'all'
    await selectFirst(id)
    $('.note.selected')?.scrollIntoView({ block: 'nearest' })
  })
  // navigate makes the paper inert until the new document has loaded.
  if (id && current?.id === id) editor.focus()
}
function searchNotes(query) {
  closeDrawer()
  setFocus(false)
  $('#search-box').hidden = false
  $('#search').classList.add('selected')
  search.focus()
  if (query != null) {
    search.value = query
    runSearch()
  } else search.select()
}
async function runSearch() {
  if (scope !== 'trash') scope = 'all'
  await refresh()
  list.scrollTop = 0
}
search.oninput = () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(runSearch, 95)
}
search.onkeydown = async (e) => {
  if (e.key === 'Escape') switchScope('all')
  if (e.key === 'Enter') {
    clearTimeout(searchTimer)
    await runSearch()
    const first = $('#list .note')
    if (first) {
      first.click()
      search.blur()
    }
  }
}
$('#clear-search').onclick = () => switchScope('all')
$('#search').onclick = () => searchNotes()
$('#new').onclick = newNote
$('#saved').onclick = () => flush().then(() => toast('Saved locally'))
$('#sort').onclick = () =>
  menu(
    $('#sort'),
    [
      ['Last edited', 'recent'],
      ['Date created', 'created'],
      ['Title', 'title'],
    ].map(([text, key]) => [
      text,
      null,
      () => {
        prefs.sort = key
        renderList()
        persist()
      },
      prefs.sort === key,
    ]),
  )
for (const b of $$('[data-view]')) b.onclick = () => switchScope(b.dataset.view)
title.oninput = () => {
  resizeTitle()
  change()
}
title.onkeydown = (e) => {
  if (e.key === 'Enter' || e.key === 'ArrowDown') {
    e.preventDefault()
    editor.focus()
  }
}
new ResizeObserver(() => {
  if (!$('#paper').hidden) resizeTitle()
}).observe($('#scroll'))
document.fonts.ready.then(resizeTitle)
$('#tags').onclick = () =>
  promptBox('Edit tags', {
    fields: [{ label: 'Separate tags with spaces', value: tags, placeholder: 'design ideas' }],
    action: (v) => {
      tags = [...new Set(v.split(/[\s,#]+/).filter(Boolean))].slice(0, 16).join(' ')
      renderTags()
      change()
    },
  })
function folderDialog(f) {
  const colors = ['#ff91b6', '#aab5ff', '#a5eaca', '#f9d88e', '#cca1fc', '#7dd6ef']
  const choices = el('div', 'swatches')
  let color = f?.color || colors[folders.length % colors.length]
  for (const c of colors) {
    const b = button('', c === color ? 'chosen' : '', null, () => {
      color = c
      for (const item of choices.children) item.classList.toggle('chosen', item === b)
    })
    b.style.background = c
    b.title = c
    choices.append(b)
  }
  promptBox(f ? 'Edit folder' : 'New folder', {
    fields: [{ label: 'Folder name', value: f?.name || '', max: 60, required: true }],
    extra: choices,
    submit: f ? 'Save' : 'Create',
    action: async (name) => {
      const id = await rpc('folder', { name, color, id: f?.id })
      if (f) await refresh()
      else await switchScope(id)
    },
  })
}
$('#new-folder').onclick = () => folderDialog()
function folderMenu(f, anchor, xy) {
  menu(
    anchor,
    [
      ['Edit folder', 'Pencil', () => folderDialog(f)],
      [
        'Remove folder',
        'Trash2',
        () =>
          promptBox('Remove folder?', {
            description: 'All notes in “' + f.name + '” will stay in All notes.',
            submit: 'Remove',
            danger: true,
            action: async () => {
              await rpc('removeFolder', { id: f.id })
              await switchScope('all')
            },
          }),
        false,
        true,
      ],
    ],
    xy,
  )
}
function update(n, op, args = {}) {
  return navigate(async () => {
    await rpc(op, { id: n.id, ...args })
    const ordered = await refresh()
    if (!ordered) return
    if (!ordered.find((x) => x.id === current?.id)) await openNote(ordered[0])
    else setView()
    if (op === 'trash') toast(args.value ? 'Moved to Trash' : 'Note restored')
  })
}
function move(n, anchor) {
  menu(anchor, [
    ['No folder', 'NotebookText', () => update(n, 'move', { folder: null }), !n.folder],
    ...folders.map((f) => [f.name, 'Folder', () => update(n, 'move', { folder: f.id }), n.folder === f.id]),
  ])
}
function unlockNote() {
  const n = current
  promptBox('Unlock note', {
    submit: 'Unlock',
    fields: [{ label: 'Password', type: 'password', required: true }],
    action: async (password) => {
      const body = await rpc('unlock', { id: n.id, password })
      await openNote(n, body)
    },
  })
}
function showRecovery(recovery, reset) {
  const dialog = modal(reset ? 'Save your new recovery key' : 'Save your recovery key', 'recovery')
  dialog.oncancel = (e) => e.preventDefault()
  const description = el(
    'p',
    'hint',
    'This key is shown only once. Keep it somewhere private, outside this notebook. Anyone with the key can reset this note’s password.',
  )
  const key = el('code', '', recovery)
  key.id = 'recovery-key'
  key.tabIndex = 0
  const warning = el(
    'p',
    'hint',
    reset
      ? 'The previous password and recovery key no longer work.'
      : 'If you lose both your password and this key, the note cannot be recovered.',
  )
  const actions = el('div', 'actions')
  const copy = button('Copy key', 'secondary', 'Copy', async () => {
    try {
      await navigator.clipboard.writeText(key.textContent)
      copy.replaceChildren(icon('Check'), el('span', '', 'Copied'))
    } catch {
      key.focus()
      window.getSelection().selectAllChildren(key)
      toast('Press Ctrl+C to copy your key.')
    }
  })
  copy.id = 'recovery-copy'
  const done = button('Done', 'primary', null, () => {
    key.textContent = ''
    dialog.close()
  })
  done.id = 'recovery-done'
  actions.append(copy, done)
  dialog.append(description, key, warning, actions)
  key.focus()
}
function setPassword(reset) {
  const n = current
  const fields = [
    {
      label: reset ? 'New password' : 'Password',
      type: 'password',
      required: true,
      placeholder: 'At least 8 characters',
    },
    { label: reset ? 'Confirm new password' : 'Confirm password', type: 'password', required: true },
  ]
  if (reset)
    fields.unshift({
      label: n.hasRecovery === false ? 'Current password' : 'Current password or recovery key',
      type: 'password',
      required: true,
    })
  const caption = reset ? 'Reset password' : 'Lock note'
  const description = reset
    ? 'Choose a new password. You’ll receive a new recovery key and the note will lock again.'
    : 'Encrypt this note’s title, text, tags and files. Its folder and dates stay visible. You’ll receive a private recovery key.'
  promptBox(caption, {
    description,
    submit: caption,
    fields,
    action: async (...values) => {
      const credential = reset ? values.shift() : undefined
      const [password, confirm] = values
      if ([...password].length < 8) throw new Error('Use at least 8 characters.')
      if (password !== confirm) throw new Error('The passwords do not match.')
      await flush()
      const { recovery } = await rpc(reset ? 'resetPassword' : 'lock', { id: n.id, credential, password })
      // Discard sensitive fields before fetching any fresh list metadata.
      resetQuery()
      Object.assign(n, { locked: true, hasRecovery: true, title: privateLabel(n.id), preview: '' })
      const entry = notes.find((row) => row.id === n.id)
      if (entry) Object.assign(entry, n)
      showRecovery(recovery, reset)
      await openNote(n)
      await refresh()
      $('.note.selected')?.scrollIntoView({ block: 'nearest' })
    },
  })
}
function protect() {
  setPassword(false)
}
function resetPassword() {
  setPassword(true)
}
function unprotect() {
  const n = current
  promptBox('Remove password?', {
    description: 'Anyone who opens the notebook will be able to read this note.',
    submit: 'Remove password',
    action: async () => {
      await flush()
      await rpc('unprotect', { id: n.id })
      await selectFirst(n.id)
    },
  })
}
function erase(n) {
  promptBox('Delete permanently?', {
    description:
      '“' +
      label(n) +
      '” and its attached files will be removed from this notebook. This cannot be undone.',
    submit: 'Delete',
    danger: true,
    action: () => update(n, 'delete'),
  })
}
function noteMenu(anchor, n, xy) {
  if (!n) return
  const actions = []
  if (n.trashed) {
    actions.push(
      ['Restore', 'RotateCcw', () => update(n, 'trash', { value: false })],
      ['Delete permanently', 'Trash2', () => erase(n), false, true],
    )
  } else {
    actions.push([
      n.pinned ? 'Unpin' : 'Pin note',
      n.pinned ? 'PinOff' : 'Pin',
      () => update(n, 'pin', { value: !n.pinned }),
    ])
    actions.push(['Move to folder', 'FolderInput', () => move(n, anchor)])
    if (n.id === current?.id && opened) {
      if (n.locked)
        actions.push(
          ['Lock now', 'LockKeyhole', () => navigate(() => openNote(current))],
          ['Reset password', 'KeyRound', resetPassword],
          ['Remove password', 'Unlock', unprotect],
        )
      else actions.push(['Lock with password', 'LockKeyhole', protect])
      if (!n.locked)
        actions.push([
          'Duplicate',
          'Copy',
          () =>
            navigate(async () => {
              const id = await rpc('duplicate', { id: n.id })
              resetQuery()
              scope = 'all'
              await selectFirst(id)
            }),
        ])
      actions.push([
        'Export text',
        'FileDown',
        async () => {
          await flush()
          const exportedTitle = title.value.trim() || 'Untitled'
          const done = await rpc('export', {
            name: label(n) + '.txt',
            text: exportedTitle + '\n\n' + editor.text(),
          })
          if (done) toast('Text file saved')
        },
      ])
    }
    actions.push(null, ['Move to Trash', 'Trash2', () => update(n, 'trash', { value: true }), false, true])
  }
  menu(anchor, actions, xy)
}
$('#lock-note').onclick = () => {
  if (!current || navigating) return
  if (!current.locked) protect()
  else if (opened) navigate(() => openNote(current))
  else unlockNote()
}
$('#pin').onclick = () => update(current, 'pin', { value: !current.pinned })
$('#move').onclick = () => move(current, $('#move'))
$('#more').onclick = () => noteMenu($('#more'), current)
$('#restore-note').onclick = () => update(current, 'trash', { value: false })
$('#erase').onclick = () => erase(current)
$('#relock').onclick = () => navigate(() => openNote(current))
$('#settings').onclick = () => settings(flush)
$('#focus').onclick = () => setFocus(!shell.classList.contains('focus'))
$('#sidebar-toggle').onclick = () => {
  if (shell.classList.contains('focus')) setFocus(false)
  else shell.classList.toggle('compact')
}
$('#minimize').onclick = () => post('minimize')
$('#maximize').onclick = () => post('maximize')
$('#quit').onclick = () => window.closeNotebook()
for (const edge of ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']) {
  const handle = el('div', edge)
  handle.onmousedown = (e) => {
    if (e.button === 0) post('resize', { edge })
  }
  $('#edges').append(handle)
}
for (const drag of $$('.drag')) {
  drag.onmousedown = (e) => {
    if (e.button === 0 && !e.target.closest('button') && e.detail === 1) post('drag')
  }
  drag.ondblclick = (e) => {
    if (!e.target.closest('button')) post('maximize')
  }
}
document.addEventListener('keydown', (e) => {
  if ($('#dialog').open) return
  const k = e.key.toLowerCase()
  if (e.key === 'Escape' && shell.classList.contains('focus')) setFocus(false)
  if (e.key === 'F11') {
    e.preventDefault()
    $('#focus').click()
  }
  if (!e.ctrlKey || e.altKey) return
  const actions = {
    n: newNote,
    k: () => searchNotes(),
    s: () => $('#saved').click(),
    ',': () => settings(flush),
    '\\': () => $('#sidebar-toggle').click(),
  }
  if (actions[k]) {
    e.preventDefault()
    actions[k]()
  }
})
window.addEventListener('blur', () => {
  hideMenu()
  if (editable && revision !== saved) save().catch(error)
})
let exiting = false
window.closeNotebook = async () => {
  if (exiting) return
  exiting = true
  try {
    await flush()
    document.body.inert = true
    await persist()
    await rpc('forget')
    post('quit')
  } catch (e) {
    document.body.inert = false
    exiting = false
    post('cancelClose')
    error(e)
  }
}
async function init() {
  const state = await rpc('init')
  initPrefs(state)
  shell.classList.toggle('compact', narrow.matches)
  await selectFirst(state.draftId)
  $('.note.selected')?.scrollIntoView({ block: 'nearest' })
  if (current?.id === state.draftId) editor.focus()
}
init().catch((e) => {
  toast(e.message, true)
  showBlank('CircleAlert', 'Could not open your notebook', e.message, 'Retry', () => location.reload())
})
