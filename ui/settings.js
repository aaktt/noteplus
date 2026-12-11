import {
  $,
  $$,
  el,
  button,
  icon,
  modal,
  promptBox,
  toast,
  rpc,
  post,
  dataURL,
  imageBlob,
} from './common.js'
import { appIconControls } from './app-icon.js'

export const defaults = {
  theme: 'dark',
  bg: 'plain',
  color: '#24242b',
  accent: '#cfb6ff',
  dim: 63,
  blur: 0,
  size: 17,
  position: 'center',
  sort: 'recent',
}
const presets = { dusk: 'Dusk', aurora: 'Tide', sand: 'Dunes' }
const isColor = (value) => /^#[0-9a-f]{6}$/i.test(value)
let custom = false,
  gif = false,
  minimized = false,
  path,
  version = 0
export const prefs = { ...defaults }
export function initPrefs(s) {
  Object.assign(prefs, defaults, s.prefs)
  custom = s.custom
  gif = s.gif
  path = s.path
  apply()
}
function backgroundURL(still = false) {
  const paused = still || prefs.animate === false || minimized || document.hidden
  return (gif && paused ? '/poster' : '/background') + '?v=' + version
}
window.noteVisibility = (hidden) => {
  if (minimized !== hidden) {
    minimized = hidden
    if (gif) apply()
  }
}
document.addEventListener('visibilitychange', () => {
  if (gif) apply()
})
// Video is decoded from the local notebook only. A blob URL supports seeking and
// exact looping without fetching the file again at each loop boundary.
let movie = null
function clearMovie() {
  if (!movie) return
  const { video, src } = movie
  movie = null
  video.pause()
  video.removeAttribute('src')
  video.load()
  video.remove()
  if (src) URL.revokeObjectURL(src)
}
function syncMovie(wall, enabled) {
  if (!enabled) {
    clearMovie()
    return
  }
  if (movie?.version !== version) {
    clearMovie()
    const video = el('video')
    video.muted = true
    video.loop = true
    video.playsInline = true
    video.disablePictureInPicture = true
    video.setAttribute('aria-hidden', 'true')
    Object.assign(video.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      objectFit: 'cover',
      pointerEvents: 'none',
    })
    wall.append(video)
    const state = (movie = { version, video })
    fetch('/background?v=' + version)
      .then((r) => {
        if(!r.ok) throw new Error('Video missing')
        return r.arrayBuffer()
      })
      .then((buffer) => {
        if (movie !== state) return
        state.src = URL.createObjectURL(new Blob([buffer], {type:'video/mp4'}))
        video.src = state.src
        playback()
      })
      .catch((e) => toast('Could not read the background video. '+e.message, true))
    video.onerror = () => {
      if (movie === state) toast('Could not play the background. Choose an H.264 MP4.', true)
    }
  }
  function playback() {
    const v = movie.video
    v.style.objectPosition = prefs.position
    if (!movie.src) return
    if (minimized || document.hidden || prefs.animate === false) v.pause()
    else if (v.paused)
      v.play().catch((e) => {
        if (e.name !== 'AbortError') toast('Playback unavailable.', true)
      })
  }
  playback()
}
async function videoPoster(file) {
  const v = el('video')
  const src = URL.createObjectURL(file)
  v.muted = true
  v.preload = 'auto'
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Video load timed out.')), 13000)
      v.onloadeddata = () => {
        clearTimeout(timer)
        resolve()
      }
      v.onerror = () => {
        clearTimeout(timer)
        reject(new Error('Choose an MP4 encoded with H.264.'))
      }
      v.src = src
    })
    return await imageBlob(v, 1920)
  } finally {
    v.removeAttribute('src')
    v.load()
    URL.revokeObjectURL(src)
  }
}
function apply() {
  const root = document.documentElement,
    light = prefs.theme === 'light'
  root.classList.toggle('light', light)
  const color = isColor(prefs.color) ? prefs.color : defaults.color
  const accent = isColor(prefs.accent) ? prefs.accent : defaults.accent
  root.style.setProperty('--accent', accent)
  const [r, g, b] = accent.match(/\w\w/g).map((v) => parseInt(v, 16))
  root.style.setProperty('--on-accent', r * 0.299 + g * 0.587 + b * 0.114 > 148 ? '#1c1528' : 'white')
  root.style.setProperty('--writing', prefs.size + 'px')
  const wall = $('#wall'),
    plain = prefs.bg === 'plain'
  root.classList.toggle('wallpaper', !plain)
  wall.style.backgroundColor = plain ? 'var(--paper)' : color
  const isVideo = prefs.bg === 'custom' && custom && gif && prefs.motionFormat === 'MP4'
  syncMovie(wall, isVideo)
  wall.style.backgroundImage = Object.hasOwn(presets, prefs.bg)
    ? 'url(/' + prefs.bg + '.svg)'
    : prefs.bg === 'custom' && custom
      ? 'url(' + backgroundURL(isVideo) + ')'
      : 'none'
  wall.style.backgroundPosition = prefs.position
  wall.style.filter = prefs.blur ? 'blur(' + prefs.blur + 'px)' : 'none'
  wall.style.inset = '-' + Math.ceil(prefs.blur * 2) + 'px'
  $('#shade').style.opacity = plain ? 0 : prefs.dim / 100
}
export const persist = () => rpc('settings', { value: prefs })
function colorOption(name, value, fn) {
  const wrap = el('label', 'color-pick')
  const input = el('input')
  input.type = 'color'
  input.value = value
  input.title = name
  const swatch = el('span')
  swatch.style.background = value
  input.oninput = () => {
    swatch.style.background = input.value
    fn(input.value)
    apply()
  }
  input.onchange = () => persist()
  wrap.append(swatch, input)
  return wrap
}
function range(label, name, min, max, unit) {
  const row = el('label', 'range')
  const input = el('input')
  const value = el('span', '', prefs[name] + unit)
  Object.assign(input, { type: 'range', min, max, value: prefs[name] })
  input.setAttribute('aria-label', label)
  input.oninput = () => {
    prefs[name] = +input.value
    value.textContent = input.value + unit
    apply()
  }
  input.onchange = () => persist()
  row.append(el('span', '', label), input, value)
  return row
}
export function settings(flush, tab = 'appearance') {
  const d = modal('Settings', 'settings')
  const tabs = el('div', 'tabs')
  const panel = el('div', 'settings-content')
  d.append(tabs, panel)
  const section = (t) => {
    tab = t
    draw()
  }
  const pick = (patch) => {
    Object.assign(prefs, patch)
    apply()
    persist()
    draw()
  }
  const line = (name, ...nodes) => {
    const row = el('div', 'setting')
    row.append(el('strong', '', name), ...nodes)
    panel.append(row)
    return row
  }
  function draw() {
    tabs.replaceChildren(
      button('Appearance', tab === 'appearance' ? 'active' : '', 'Palette', () => section('appearance')),
      button('Local data', tab === 'data' ? 'active' : '', 'HardDrive', () => section('data')),
    )
    panel.replaceChildren()
    if (tab === 'data') {
      panel.ondragover = panel.ondrop = null
      panel.append(
        el('h3', '', 'Notebook location'),
        el('p', 'path', path),
        button('Open folder', 'secondary', 'FolderOpen', () => post('reveal')),
        el('hr'),
        el('h3', '', 'Backup & restore'),
        el(
          'p',
          'hint',
          'Backups include notes, files, notebook settings and backgrounds. The app icon stays on this PC. Locked notes keep their passwords.',
        ),
      )
      const backup = button('Save a backup', 'primary', 'Download', async () => {
        backup.disabled = true
        try {
          await flush()
          const saved = await rpc('backup')
          if (saved) toast('Backup saved')
        } finally {
          backup.disabled = false
        }
      })
      const restore = button('Restore backup', 'secondary', 'RotateCcw', () => {
        promptBox('Restore a backup?', {
          description:
            'The selected backup will replace this notebook. A copy of the current notebook will be saved in your note+ folder first.',
          submit: 'Select backup',
          action: async () => {
            await flush()
            const safety = await rpc('restore')
            if (safety) location.reload()
          },
        })
      })
      const actions = el('div', 'actions')
      actions.append(backup, restore)
      panel.append(actions, el('hr'), el('small', 'hint', 'note+   ·   0.1.0   ·   Stored on this PC'))
      return
    }
    const toggle = el('div', 'toggle')
    for (const theme of ['dark', 'light'])
      toggle.append(
        button(
          theme === 'light' ? 'Light' : 'Dark',
          prefs.theme === theme ? 'active' : '',
          theme === 'light' ? 'Sun' : 'Moon',
          () => pick({ theme }),
        ),
      )
    line('Theme', toggle)
    const iconRow = line('App icon')
    iconRow.append(appIconControls(iconRow))
    const title = el('div', 'setting')
    const input = el('input')
    Object.assign(input, {
      type: 'file',
      accept: 'image/*,video/mp4,.mp4',
      id: 'background-file',
      hidden: true,
    })
    const choose = button('Image, GIF or video', 'secondary', 'ImagePlus', () => input.click())
    async function importImage(file) {
      if (!file) return
      choose.disabled = true
      try {
        // Preserve the original stream for both GIF and animated WebP. Only the poster uses Canvas.
        const head = new Uint8Array(await file.slice(0, 24).arrayBuffer())
        const signature = String.fromCharCode(...head)
        const webp =
          signature.startsWith('RIFF') && signature.slice(8, 16) === 'WEBPVP8X' && (head[20] & 2) !== 0
        const mp4 =
          signature.slice(4, 8) === 'ftyp' && (file.type === 'video/mp4' || /\.mp4$/i.test(file.name))
        const animated = mp4 || webp || /^GIF8[79]a/.test(signature)
        if (animated && file.size > 48 * 1024 * 1024)
          throw new Error('Choose an animation of 48 MB or less.')
        const still = mp4 ? await videoPoster(file) : await imageBlob(file, 3840)
        const data = await dataURL(animated ? file : still)
        const poster = animated ? await dataURL(still) : null
        await rpc('wallpaper', { data, poster })
        custom = true
        gif = animated
        version++
        pick({
          bg: 'custom',
          animate: true,
          motionFormat: mp4 ? 'MP4' : webp ? 'WebP' : 'GIF',
          dim: ['plain', 'solid'].includes(prefs.bg) ? 63 : prefs.dim,
        })
      } catch (e) {
        toast(e.message || 'Could not load this image.', true)
      } finally {
        choose.disabled = false
      }
    }
    input.onchange = () => importImage(input.files[0])
    panel.ondragover = (e) => e.preventDefault()
    panel.ondrop = (e) => {
      e.preventDefault()
      importImage(e.dataTransfer.files[0])
    }
    title.append(el('strong', '', 'Background'), choose, input)
    panel.append(title)
    const thumbnails = el('div', 'backgrounds')
    const options = {
      plain: 'Default',
      ...presets,
      ...(custom
        ? {
            custom: gif
              ? prefs.motionFormat === 'MP4'
                ? 'My video'
                : prefs.motionFormat === 'WebP'
                  ? 'My WebP'
                  : 'My GIF'
              : 'My image',
          }
        : {}),
    }
    for (const [name, label] of Object.entries(options)) {
      const b = button(label, prefs.bg === name ? 'selected' : '', null, () => pick({ bg: name }))
      const preview = el('div')
      if (name !== 'plain')
        preview.style.backgroundImage =
          'url(' + (name === 'custom' ? backgroundURL(true) : '/' + name + '.svg') + ')'
      else preview.append(icon('ImageOff'))
      b.prepend(preview)
      thumbnails.append(b)
    }
    panel.append(thumbnails)
    const solid = colorOption('Background colour', prefs.color, (color) => {
      prefs.color = color
      prefs.bg = 'solid'
      prefs.dim = 0
      const dim = $('#dialog input[aria-label="Shade"]')
      if (dim) {
        dim.value = 0
        dim.nextElementSibling.textContent = '0%'
      }
    })
    solid.querySelector('input').onchange = () => pick({ bg: 'solid', dim: 0 })
    const swatches = el('div', 'swatches')
    const solidButton = button('Solid colour', prefs.bg === 'solid' ? 'selected' : '', null, () =>
      pick({ bg: 'solid', dim: 0 }),
    )
    swatches.append(solidButton, solid)
    if (custom)
      swatches.append(
        button('Remove file', 'muted', null, async () => {
          await rpc('wallpaper', { data: null })
          custom = false
          gif = false
          pick({ bg: prefs.bg === 'custom' ? 'plain' : prefs.bg })
        }),
      )
    panel.append(swatches)
    if (gif && prefs.bg === 'custom') {
      const animation = el('div', 'toggle')
      for (const [label, value] of [
        ['Play', true],
        ['Pause', false],
      ]) {
        const b = button(label, (prefs.animate !== false) === value ? 'active' : '', null, () =>
          pick({ animate: value }),
        )
        b.setAttribute('aria-pressed', String((prefs.animate !== false) === value))
        animation.append(b)
      }
      line(
        prefs.motionFormat === 'MP4'
          ? 'Video playback'
          : prefs.motionFormat === 'WebP'
            ? 'Animation'
            : 'GIF playback',
        animation,
      )
    }
    if (prefs.bg !== 'plain') panel.append(range('Shade', 'dim', 0, 95, '%'))
    if (!['plain', 'solid'].includes(prefs.bg)) {
      panel.append(range('Blur', 'blur', 0, 28, 'px'))
      const positions = el('select')
      positions.setAttribute('aria-label', 'Image position')
      for (const side of ['center', 'top', 'bottom', 'left', 'right'])
        positions.add(new Option(side[0].toUpperCase() + side.slice(1), side))
      positions.value = prefs.position
      positions.onchange = () => pick({ position: positions.value })
      line('Position', positions)
    }
    const accents = el('div', 'swatches')
    for (const color of ['#cfb6ff', '#ff9cbd', '#91bcff', '#94e6ca', '#ffd27b']) {
      const b = button('', prefs.accent === color ? 'chosen' : '', null, () => pick({ accent: color }))
      b.style.backgroundColor = color
      b.title = color
      accents.append(b)
    }
    accents.append(colorOption('Custom accent', prefs.accent, (c) => (prefs.accent = c)))
    line('Accent', accents)
    panel.append(range('Text size', 'size', 13, 26, 'px'))
    const controls = el('div', 'actions')
    controls.append(
      button('Reset appearance', 'muted', 'RotateCcw', () => pick({ ...defaults, sort: prefs.sort })),
      button('Done', 'primary', null, () => {
        persist()
        d.close()
      }),
    )
    panel.append(controls)
  }
  draw()
}
