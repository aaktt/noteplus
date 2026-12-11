import { Editor, Node } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import Placeholder from '@tiptap/extension-placeholder'
import {
  $,
  $$,
  el,
  button,
  icon,
  rpc,
  toast,
  menu,
  promptBox,
  modal,
  dataURL,
  imageBlob,
} from './common.js'

const emptyDoc = () => ({ type: 'doc', content: [{ type: 'paragraph' }] })
const bytes = (n) =>
  n > 1048575 ? (n / 1048576).toFixed(1) + ' MB' : n > 1023 ? Math.ceil(n / 1024) + ' KB' : n + ' B'
function linkURL(input) {
  const url = new URL(/^[a-z]+:/i.test(input) ? input : 'https://' + input)
  if (!['https:', 'http:', 'mailto:'].includes(url.protocol))
    throw new Error('Use a web address or email link.')
  return url.href
}

export function makeEditor(onEdit, busy) {
  let editor,
    noteId,
    pendingWork = Promise.resolve()
  const cover = Node.create({
    name: 'cover',
    group: 'block',
    atom: true,
    draggable: true,
    renderHTML() {
      return ['img', { src: '/dusk.svg', alt: 'A crescent moon above a mountain lake', class: 'cover' }]
    },
  })
  function download(attrs, id) {
    return rpc('download', { id, file: attrs.id, name: attrs.name }).then((done) => {
      if (done) toast('File saved')
    })
  }
  const asset = Node.create({
    name: 'asset',
    group: 'block',
    atom: true,
    draggable: true,
    addAttributes() {
      return {
        id: { default: 0 },
        name: { default: 'Attachment' },
        bytes: { default: 0 },
        image: { default: false },
      }
    },
    renderHTML({ node }) {
      return ['span', {}, node.attrs.name]
    },
    addNodeView() {
      return ({ node, editor: ed, getPos }) => {
        const a = node.attrs,
          id = noteId
        const dom = el('figure', a.image ? 'picture' : 'file-card')
        dom.contentEditable = 'false'
        const src = '/media/' + Number(id) + '/' + Number(a.id)
        if (a.image) {
          const pic = el('img')
          pic.src = src
          pic.alt = a.name
          pic.loading = 'lazy'
          dom.append(pic)
          pic.ondblclick = (e) => {
            e.preventDefault()
            const d = modal(a.name, 'lightbox')
            const big = el('img')
            big.src = src
            d.append(
              big,
              button('Save a copy', 'secondary', 'Download', () => download(a, id)),
            )
          }
        } else {
          const meta = el('div')
          meta.append(el('strong', '', a.name), el('small', '', bytes(a.bytes)))
          dom.append(icon('FileBox'), meta)
        }
        const save = button('', 'ic', 'Download', () => download(a, id))
        save.title = 'Save a copy'
        const remove = button('', 'ic', 'X', () => {
          const start = getPos()
          if (ed.isEditable && start != null)
            ed.chain()
              .focus()
              .deleteRange({ from: start, to: start + node.nodeSize })
              .run()
        })
        remove.title = 'Remove from note'
        const controls = el('div', 'file-buttons')
        controls.append(save)
        if (ed.isEditable) controls.append(remove)
        dom.append(controls)
        return { dom, stopEvent: (e) => !!e.target.closest('button') }
      }
    },
  })
  function insertFiles(files, asImage = true) {
    if (!editor?.isEditable) return
    const id = noteId
    const list = Array.from(files)
    if (!list.length) return
    busy(true)
    pendingWork = pendingWork
      .then(async () => {
        for (const file of list) {
          const image = asImage && file.type.startsWith('image/')
          if (file.size > 32 * 1024 * 1024) {
            toast(file.name + ' is larger than 32 MB.', true)
            continue
          }
          const blob =
            image && !['image/webp', 'image/jpeg', 'image/png', 'image/gif'].includes(file.type)
              ? await imageBlob(file, 4000)
              : file
          const data = await dataURL(blob)
          const fileId = await rpc('add', { id, data })
          if (id !== noteId) continue
          editor
            .chain()
            .focus()
            .insertContent({
              type: 'asset',
              attrs: {
                id: fileId,
                bytes: blob.size,
                name: blob !== file ? file.name.replace(/\.[^.]*$/, '') + '.webp' : file.name,
                image,
              },
            })
            .run()
        }
      })
      .catch((e) => toast(e.message, true))
      .finally(() => busy(false))
    return pendingWork
  }
  for (const [b, input, asImage] of [
    ['#photo', '#picture-input', true],
    ['#attach', '#file-input', false],
  ]) {
    $(b).onclick = () => $(input).click()
    $(input).onchange = () => {
      insertFiles($(input).files, asImage)
      $(input).value = ''
    }
  }
  function linkDialog(href) {
    if (!editor) return
    const { from, to } = editor.state.selection
    const label = editor.state.doc.textBetween(from, to, ' ')
    return promptBox('Link', {
      fields: [{ label: 'Address', value: href || '', placeholder: 'https://…' }],
      description: 'Links are stored as text. Copy an address to open it in your browser.',
      extra: href
        ? button('Copy address', 'secondary', 'Copy', async () => {
            await navigator.clipboard.writeText(href)
            toast('Address copied')
          })
        : undefined,
      action: (value) => {
        if (!value.trim()) {
          editor.chain().focus().extendMarkRange('link').unsetLink().run()
          return
        }
        const url = linkURL(value.trim())
        if (label || href) editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
        else
          editor
            .chain()
            .focus()
            .insertContent({ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] })
            .run()
      },
    })
  }
  $('#link').onclick = () => linkDialog(editor.getAttributes('link').href)
  function active() {
    if (!editor) return
    for (const b of $$('[data-cmd]')) b.classList.toggle('active', editor.isActive(b.dataset.cmd))
    $('#link').classList.toggle('active', editor.isActive('link'))
    $('#format span').textContent = editor.isActive('heading')
      ? 'Heading ' + editor.getAttributes('heading').level
      : editor.isActive('codeBlock')
        ? 'Code'
        : editor.isActive('blockquote')
          ? 'Quote'
          : 'Text'
  }
  $('#tools').onmousedown = (e) => e.preventDefault()
  for (const b of $$('[data-cmd]')) {
    b.onclick = () => {
      const cmd = b.dataset.cmd
      editor.chain().focus()['toggle' + cmd[0].toUpperCase() + cmd.slice(1)]().run()
    }
  }
  $('#format').onclick = () => {
    const run = (op, arg) => () => editor.chain().focus()[op](arg).run()
    menu($('#format'), [
      ['Text', 'Type', run('setParagraph')],
      ...[1, 2, 3].map((level) => ['Heading ' + level, 'CaseSensitive', run('toggleHeading', { level })]),
      ['Numbered list', 'ListOrdered', run('toggleOrderedList')],
      ['Quote', 'TextAlignStart', run('toggleBlockquote')],
      ['Code block', 'Code', run('toggleCodeBlock')],
      ['Strikethrough', 'Strikethrough', run('toggleStrike')],
      null,
      ['Undo', 'Undo2', run('undo')],
      ['Redo', 'Redo2', run('redo')],
    ])
  }
  function clear() {
    editor?.destroy()
    editor = null
    noteId = null
    $('#editor').replaceChildren()
  }
  function load(id, doc, readOnly) {
    clear()
    noteId = id
    editor = new Editor({
      element: $('#editor'),
      extensions: [
        StarterKit.configure({
          link: { openOnClick: false, autolink: false, linkOnPaste: false },
          heading: { levels: [1, 2, 3] },
        }),
        TaskList,
        TaskItem.configure({ nested: true }),
        Placeholder.configure({ placeholder: 'Start writing…', showOnlyCurrent: false }),
        cover,
        asset,
      ],
      content: doc || emptyDoc(),
      editable: !readOnly,
      enableContentCheck: true,
      onContentError: ({ error }) => {
        throw error
      },
      editorProps: {
        attributes: {
          spellcheck: 'false',
          'aria-label': 'Note text',
          role: 'textbox',
          'aria-multiline': 'true',
        },
        handleDOMEvents: {
          click(view, e) {
            const a = e.target.closest('a')
            if (!a) return false
            e.preventDefault()
            const pos = view.posAtDOM(a, 0)
            editor.commands.setTextSelection(pos)
            if (readOnly) navigator.clipboard.writeText(a.href).then(() => toast('Address copied'))
            else linkDialog(a.getAttribute('href'))
            return true
          },
        },
        handlePaste(_, event) {
          if (!event.clipboardData.files.length) return false
          insertFiles(event.clipboardData.files)
          return true
        },
        handleDrop(view, e) {
          if (!e.dataTransfer.files.length) return false
          const point = view.posAtCoords({ left: e.clientX, top: e.clientY })
          if (point) editor.commands.setTextSelection(point.pos)
          insertFiles(e.dataTransfer.files)
          return true
        },
      },
      onUpdate: () => {
        active()
        onEdit()
      },
      onSelectionUpdate: active,
    })
    active()
  }
  $('#scroll').addEventListener('dragover', (e) => {
    if (editor?.isEditable && e.dataTransfer.types.includes('Files')) e.preventDefault()
  })
  $('#scroll').addEventListener('drop', (e) => {
    if (e.defaultPrevented || !editor?.isEditable || !e.dataTransfer.files.length) return
    e.preventDefault()
    insertFiles(e.dataTransfer.files)
  })
  return {
    load,
    clear,
    pending: () => pendingWork,
    body: () => editor?.getJSON() || emptyDoc(),
    text: () => editor?.getText() || '',
    focus: () => {
      if (editor?.isEditable) {
        editor.commands.setTextSelection(0)
        editor.view.focus()
      }
    },
  }
}
