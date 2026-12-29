/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
// Draws build/icon.svg into every icon file the app needs. Run: npx electron scripts/make-icons.cjs
// Uses the installed Electron only. Optional argument: a folder for a preview sheet.
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('fs')
const { join } = require('path')

const root = join(__dirname, '..')
const svg = readFileSync(join(root, 'build/icon.svg'), 'utf8')
const preview =
  process.argv[2] && !process.argv[2].endsWith('.cjs') ? process.argv[2] : process.argv[3]

function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(images.length, 4)
  let offset = head.length
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i
    head.writeUInt8(size % 256, at)
    head.writeUInt8(size % 256, at + 1)
    head.writeUInt16LE(1, at + 4)
    head.writeUInt16LE(32, at + 6)
    head.writeUInt32LE(png.length, at + 8)
    head.writeUInt32LE(offset, at + 12)
    offset += png.length
  })
  return Buffer.concat([head, ...images.map((x) => x.png)])
}

function icns(parts) {
  const chunks = parts.map(([type, png]) => {
    const h = Buffer.alloc(8)
    h.write(type, 0, 'ascii')
    h.writeUInt32BE(png.length + 8, 4)
    return Buffer.concat([h, png])
  })
  const body = Buffer.concat(chunks)
  const h = Buffer.alloc(8)
  h.write('icns', 0, 'ascii')
  h.writeUInt32BE(body.length + 8, 4)
  return Buffer.concat([h, body])
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false })
  await win.loadURL('data:text/html,<meta charset=utf-8>')
  const draw = async (size) => {
    const url = await win.webContents.executeJavaScript(`(async () => {
      const img = new Image()
      img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))}
      await img.decode()
      const c = document.createElement('canvas')
      c.width = c.height = ${size}
      const g = c.getContext('2d')
      g.imageSmoothingQuality = 'high'
      g.drawImage(img, 0, 0, ${size}, ${size})
      return c.toDataURL('image/png')
    })()`)
    return Buffer.from(url.split(',')[1], 'base64')
  }
  const png = {}
  for (const s of [16, 20, 24, 32, 40, 48, 64, 128, 256, 512, 1024]) png[s] = await draw(s)
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
  writeFileSync(join(root, 'build/icon.ico'), ico(sizes.map((size) => ({ size, png: png[size] }))))
  writeFileSync(join(root, 'build/icon.png'), png[512])
  writeFileSync(join(root, 'resources/icon.png'), png[512])
  writeFileSync(
    join(root, 'build/icon.icns'),
    icns([
      ['ic07', png[128]],
      ['ic08', png[256]],
      ['ic09', png[512]],
      ['ic10', png[1024]]
    ])
  )
  if (preview) for (const s of [16, 32, 48, 256]) writeFileSync(join(preview, `${s}.png`), png[s])
  app.quit()
})
