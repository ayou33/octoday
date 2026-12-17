import { tr } from '../i18n/index.ts'
import { createPortal } from 'react-dom'
import { Dialog } from '../components/ui.tsx'

/** Modal preview shared by the editor and the read-only renderer. */
export function RichImagePreview({ src, onClose }: { src: string | null; onClose: () => void }) {
  if (!src) return null
  return createPortal(
    <Dialog title={tr('richText.imagePreview')} note={tr('richText.pressEscToClose')} wide onClose={onClose}>
      <div className="rich-image-preview"><img src={src} alt={tr('richText.taskImagePreview')} /></div>
    </Dialog>,
    document.body,
  )
}
