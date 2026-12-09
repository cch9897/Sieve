import { useEffect, useState } from 'react'
import { useFocusTrap } from '../hooks/useFocusTrap'

const SHORTCUT_GROUPS = [
  {
    title: '导航',
    items: [
      { key: 'G', desc: '切到图库' },
      { key: 'N', desc: '切到小说' },
      { key: 'D', desc: '切到标注' },
      { key: 'B', desc: '切到 Danbooru' },
      { key: 'A', desc: '切到画师' },
      { key: 'M', desc: '切到 MOSS 标注对照' },
      { key: 'S', desc: '切到统计' },
    ],
  },
  {
    title: '图库',
    items: [
      { key: 'F', desc: '展开/收起筛选（图库）/ 专注模式（标注）' },
      { key: 'J / K', desc: '下一页 / 上一页（分页模式）' },
    ],
  },
  {
    title: '灯箱',
    items: [
      { key: 'Z', desc: '灯箱内缩放图片' },
      { key: '← / →', desc: '灯箱上一张 / 下一张' },
      { key: 'C', desc: '灯箱内复制小图' },
      { key: 'Esc', desc: '关闭灯箱或返回' },
    ],
  },
  {
    title: '其他',
    items: [
      { key: '?', desc: '打开快捷键帮助' },
    ],
  },
]

function KeyCap({ keys }: { keys: string }) {
  const parts = keys.split(' / ')
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {parts.map((part, i) => (
        <span key={part} className="inline-flex items-center gap-1">
          <kbd className="kbd">{part}</kbd>
          {i < parts.length - 1 && <span aria-hidden="true" className="text-[10px] text-ed-muted">/</span>}
        </span>
      ))}
    </span>
  )
}

export default function KeyboardShortcuts() {
  const [open, setOpen] = useState(false)
  const trapRef = useFocusTrap(open)

  useEffect(() => {
    const onOpen = (_e: Event) => { setOpen(true) }
    window.addEventListener('booru-shortcuts-open', onOpen)
    return () => window.removeEventListener('booru-shortcuts-open', onOpen)
  }, [])

  // Escape closes the modal (the app-level shortcut handler intentionally
  // ignores keys while a modal dialog is open).
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  // Lock background scroll while the modal is open, matching the lightbox.
  useEffect(() => {
    if (!open) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [open])

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="fixed bottom-6 left-6 z-40 hidden items-center gap-1.5 rounded-ed-md border border-[var(--line)] bg-[var(--panel)] px-3 py-2 text-xs text-[var(--muted)] shadow-[var(--shadow-md)] backdrop-blur-md transition-colors duration-[var(--dur-2)] hover:bg-[var(--surface)] hover:text-[var(--text)] md:inline-flex"
        title="快捷键帮助"
      >
        <kbd className="kbd">?</kbd>
        <span>快捷键</span>
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-label="快捷键" onClick={() => setOpen(false)}>
          <div
            ref={trapRef}
            className="lightbox-in w-full max-w-lg editorial-panel rounded-ed-lg p-5 shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-[var(--text)] editorial-title">快捷键</h3>
              <button
                onClick={() => setOpen(false)}
                aria-label="关闭"
                className="btn px-3 py-1.5 text-sm text-[var(--muted)] hover:text-[var(--text)]"
              >
                关闭
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {SHORTCUT_GROUPS.map(group => (
                <section key={group.title}>
                  <div className="micro-label">{group.title}</div>
                  <div className="mt-2 space-y-2">
                    {group.items.map(item => (
                      <div key={item.key} className="flex items-center justify-between gap-4 rounded-ed-md border border-[var(--line)] bg-[var(--surface)] px-3 py-2">
                        <span className="text-sm text-[var(--muted)]">{item.desc}</span>
                        <KeyCap keys={item.key} />
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
