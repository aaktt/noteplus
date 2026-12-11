import { button, dataURL, el, rpc, toast } from './common.js'
import { iconSizes, packIcon } from './ico.js'

async function makeIcon(file) {
  if (file.size > 32 * 1024 * 1024) throw new Error('Choose an image of 32 MB or less.')
  const image = new Image()
  image.src = URL.createObjectURL(file)
  try {
    await image.decode().catch(() => {
      throw new Error('Choose a valid picture or Windows icon.')
    })
    const { naturalWidth: w, naturalHeight: h } = image
    if (!w || !h) throw new Error('The image is empty.')
    const pngs = await Promise.all(
      iconSizes.map(async (size) => {
        const canvas = el('canvas')
        canvas.width = canvas.height = size
        const ctx = canvas.getContext('2d')
        ctx.imageSmoothingQuality = 'high'
        // Keep the full image and use transparent margins for non-square pictures.
        const scale = size / Math.max(w, h)
        const width = Math.max(1, Math.round(w * scale))
        const height = Math.max(1, Math.round(h * scale))
        ctx.drawImage(image, Math.floor((size - width) / 2), Math.floor((size - height) / 2), width, height)
        const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
        if (!png) throw new Error('Could not convert this picture.')
        return new Uint8Array(await png.arrayBuffer())
      }),
    )
    return dataURL(new Blob([packIcon(pngs)], { type: 'image/x-icon' }))
  } finally {
    URL.revokeObjectURL(image.src)
  }
}

let current
export function appIconControls(row) {
  const controls = el('div', 'icon-controls')
  const input = el('input')
  Object.assign(input, { type: 'file', id: 'icon-file', accept: 'image/*,.ico', hidden: true })
  const preview = el('img')
  Object.assign(preview, { id: 'icon-preview', alt: 'Current app icon', hidden: true })
  const none = el('span', 'hint', 'None')
  const choose = button('Choose icon', 'secondary', 'ImagePlus', () => input.click())
  const remove = button('', 'ic', 'X', () => change(null))
  remove.id = 'remove-icon'
  remove.title = 'Remove icon'
  remove.setAttribute('aria-label', remove.title)
  const shortcut = button('Save shortcut', 'muted', null, async () => {
    if (await rpc('saveShortcut')) toast('Shortcut saved')
  })
  shortcut.title = 'Save a Windows shortcut with this icon'
  controls.append(input, none, preview, shortcut, choose, remove)
  function show(data) {
    none.hidden = !!data
    remove.hidden = preview.hidden = shortcut.hidden = !data
    choose.querySelector('span').textContent = data ? 'Change icon' : 'Choose icon'
    if (data) preview.src = 'data:image/x-icon;base64,' + data
    else preview.removeAttribute('src')
  }
  async function change(file) {
    if (file === undefined || choose.disabled) return
    choose.disabled = shortcut.disabled = remove.disabled = true
    try {
      const data = file ? await makeIcon(file) : null
      await rpc('setAppIcon', { data })
      current = Promise.resolve(data)
      show(data)
    } catch (e) {
      toast(e.message, true)
    } finally {
      input.value = ''
      choose.disabled = shortcut.disabled = remove.disabled = false
    }
  }
  input.onchange = () => change(input.files[0])
  // The rest of Appearance accepts wallpaper drops.
  row.ondrop = (event) => {
    event.preventDefault()
    event.stopPropagation()
    change(event.dataTransfer.files[0])
  }
  show(null)
  current ??= rpc('getAppIcon')
  current.then(show)
  return controls
}
