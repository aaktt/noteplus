export const iconSizes = [16, 24, 32, 48, 64, 128, 256]

// The ICO directory precedes the PNG data. Each entry stores a byte offset
// from the start of the file, and Windows encodes a 256 px side as zero.
export function packIcon(pngs) {
  if (pngs.length !== iconSizes.length) throw new Error('Missing icon sizes.')
  let offset = 6 + 16 * pngs.length
  const bytes = new Uint8Array(pngs.reduce((size, png) => size + png.length, offset))
  const header = new DataView(bytes.buffer)
  header.setUint16(2, 1, true)
  header.setUint16(4, pngs.length, true)
  pngs.forEach((png, i) => {
    const entry = 6 + i * 16
    bytes[entry] = bytes[entry + 1] = iconSizes[i] % 256
    header.setUint16(entry + 4, 1, true)
    header.setUint16(entry + 6, 32, true)
    header.setUint32(entry + 8, png.length, true)
    header.setUint32(entry + 12, offset, true)
    bytes.set(png, offset)
    offset += png.length
  })
  return bytes
}
