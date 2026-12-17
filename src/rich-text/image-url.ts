const urls = new WeakMap<File, string>()
const registry = typeof FinalizationRegistry === 'function'
  ? new FinalizationRegistry<string>(url => URL.revokeObjectURL(url))
  : undefined

/** One object URL per pasted file, kept alive while the image value still references the file. */
export function pastedImageUrl(file: File) {
  let url = urls.get(file)
  if (!url) {
    url = URL.createObjectURL(file)
    urls.set(file, url)
    registry?.register(file, url)
  }
  return url
}
