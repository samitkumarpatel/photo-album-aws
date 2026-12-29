/*
 * HEIC for browsers that can't open it (everything except Safari). Grids and the viewer use the server's WebP
 * renditions; this is for the places that need the original's pixels, such as the editor.
 */

const BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1'])
const ascii = (bytes, at) => String.fromCharCode(...bytes.subarray(at, at + 4))

/** Looks at the file's ftyp box, because the stored content type comes from the uploader. */
export function isHeic(bytes) {
  return bytes.length >= 12 && ascii(bytes, 4) === 'ftyp' && BRANDS.has(ascii(bytes, 8))
}

/** iPhones tag photos with the Display P3 profile. The decoder drops it, and colors would look dull without it. */
export function isDisplayP3(bytes) {
  const name = 'Display P3'
  const end = Math.min(bytes.length, 1 << 20) - name.length * 2
  for (let at = 0; at <= end; at++) {
    // ICC profiles store the name as UTF-16BE.
    let i = 0
    while (i < name.length && bytes[at + i * 2] === 0 && bytes[at + i * 2 + 1] === name.charCodeAt(i)) i++
    if (i === name.length) return true
  }
  return false
}

/** Returns a full-size JPEG of a HEIC blob, or null when the blob is something else. */
export async function heicToJpeg(blob, signal) {
  if (!isHeic(new Uint8Array(await blob.slice(0, 12).arrayBuffer()))) return null
  const bytes = await blob.arrayBuffer()
  const displayP3 = isDisplayP3(new Uint8Array(bytes))
  signal?.throwIfAborted()
  // The decoder is about 2 MB, so it is only downloaded here.
  const worker = new Worker(new URL('./heic.worker.js', import.meta.url), { type: 'module' })
  let abort
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(new DOMException('Photo loading cancelled', 'AbortError'))
      signal?.addEventListener('abort', abort, { once: true })
      worker.onmessage = ({ data }) => data.blob ? resolve(data.blob) : reject(new Error(data.error))
      worker.onerror = () => reject(new Error('Could not load the HEIC decoder'))
      worker.postMessage({ bytes, displayP3 }, [bytes])
    })
  } finally {
    signal?.removeEventListener('abort', abort)
    worker.terminate()
  }
}
