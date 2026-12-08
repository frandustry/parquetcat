export function safeFileName(name: string, fallback = 'parquetcat-export'): string {
  const filtered = Array.from(name, character => {
    const code = character.codePointAt(0) ?? 0
    return code < 32 || /[\\/:*?"<>|]/.test(character) ? '_' : character
  }).join('')
  const base = filtered.replace(/^\.+/, '').trim()
  return (base || fallback).slice(0, 120)
}

export function downloadBytes(bytes: Uint8Array, fileName: string, mimeType: string): void {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const blob = new Blob([copy.buffer as ArrayBuffer], { type: mimeType })
  downloadBlob(blob, fileName)
}

export function downloadText(text: string, fileName: string, mimeType: string): void {
  const blob = new Blob([text], { type: mimeType })
  downloadBlob(blob, fileName)
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = safeFileName(fileName)
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
