import { build } from 'esbuild'
import { Resvg } from '@resvg/resvg-js'
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs'
import { iconSizes, packIcon } from '../ui/ico.js'
import { landscape } from './landscape.mjs'

mkdirSync('ui/build', { recursive: true })
copyFileSync(
  'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
  'ui/build/inter.woff2',
)
writeFileSync('ui/build/dusk.svg', landscape())
// A transparent icon keeps Windows from substituting its generic application image.
const blank = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"/>'
const pngs = iconSizes.map((size) =>
  new Resvg(blank, { fitTo: { mode: 'width', value: size } }).render().asPng(),
)
writeFileSync('ui/build/icon.ico', packIcon(pngs))
await build({
  entryPoints: ['ui/app.js'],
  bundle: true,
  format: 'iife',
  target: 'chrome116',
  minify: true,
  legalComments: 'eof',
  outfile: 'ui/build/app.js',
})
