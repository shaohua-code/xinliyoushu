const MAX_SIZE = 60 * 1024

function canvasNode() {
  return new Promise((resolve, reject) => {
    wx.createSelectorQuery()
      .select('#portraitCanvas')
      .fields({ node: true })
      .exec((rows) => {
        if (rows && rows[0] && rows[0].node) resolve(rows[0].node)
        else reject(new Error('无法打开画布'))
      })
  })
}

function encode(canvas, size, quality) {
  return new Promise((resolve, reject) => {
    wx.canvasToTempFilePath({
      canvas,
      x: 0,
      y: 0,
      width: size,
      height: size,
      destWidth: size,
      destHeight: size,
      fileType: 'jpg',
      quality,
      success({ tempFilePath }) {
        wx.getFileSystemManager().readFile({
          filePath: tempFilePath,
          encoding: 'base64',
          success: (res) => resolve({ data: res.data, preview: tempFilePath }),
          fail: reject,
        })
      },
      fail: reject,
    })
  })
}

async function thumbnail(location) {
  const canvas = await canvasNode()
  const image = canvas.createImage()
  await new Promise((resolve, reject) => {
    image.onload = resolve
    image.onerror = reject
    image.src = location
  })
  const side = Math.min(image.width, image.height)
  if (!side) throw new Error('图片无效')
  for (const size of [192, 128, 96]) {
    canvas.width = canvas.height = size
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, size, size)
    ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size)
    const copy = await encode(canvas, size, size === 192 ? 0.86 : 0.74)
    if (copy.data && copy.data.length <= (MAX_SIZE * 4) / 3) return copy
  }
  throw new Error('图片过大')
}

module.exports = thumbnail
