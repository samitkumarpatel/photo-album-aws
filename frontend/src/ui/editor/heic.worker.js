import createLibheif from 'libheif-js/libheif-wasm/libheif-bundle.mjs'

// Decodes in a worker: a phone photo takes about a second, which would freeze the page.
self.onmessage = async ({ data: { bytes, displayP3 } }) => {
  try {
    const libheif = createLibheif()
    const images = new libheif.HeifDecoder().decode(new Uint8Array(bytes))
    const image = images.find(candidate => candidate.is_primary()) || images[0]
    if (!image) throw new Error('No image in file')
    const width = image.get_width(), height = image.get_height()
    const pixels = new ImageData(width, height, { colorSpace: displayP3 ? 'display-p3' : 'srgb' })
    await new Promise((resolve, reject) => image.display(pixels, result => result ? resolve() : reject(new Error('Could not decode HEIC'))))
    const canvas = new OffscreenCanvas(width, height)
    canvas.getContext('2d').putImageData(pixels, 0, 0)
    self.postMessage({ blob: await canvas.convertToBlob({ type: 'image/jpeg', quality: .95 }) })
  } catch (error) {
    self.postMessage({ error: error?.message || 'Could not decode HEIC' })
  }
}
