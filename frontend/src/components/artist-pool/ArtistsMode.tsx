import { useCallback, useEffect, useState } from 'react'
import {
  fetchArtistWatchlist,
  addArtist,
  patchArtist,
  deleteArtist,
  importArtists,
  type ArtistWatchEntry,
} from '../../api'
import Spinner from '../Spinner'
import { useToast } from '../../hooks/useToast'

export default function ArtistsMode() {
  const { toast } = useToast()
  const [artists, setArtists] = useState<ArtistWatchEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [newName, setNewName] = useState('')
  const [showImport, setShowImport] = useState(false)
  const [importText, setImportText] = useState('')
  const [query, setQuery] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const d = await fetchArtistWatchlist()
      setArtists(d.artists)
    } catch (e) {
      toast(e instanceof Error ? e.message : '加载失败', 'error')
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => { load() }, [load])

  const handleAdd = async () => {
    const name = newName.trim()
    if (!name) return
    try {
      await addArtist(name)
      setNewName('')
      toast(`已添加 ${name}`, 'success')
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : '添加失败', 'error')
    }
  }

  const handleToggle = async (a: ArtistWatchEntry) => {
    try {
      await patchArtist(a.name, { enabled: !a.enabled })
      setArtists(prev => prev.map(x => x.name === a.name ? { ...x, enabled: a.enabled ? 0 : 1 } : x))
    } catch (e) {
      toast(e instanceof Error ? e.message : '更新失败', 'error')
    }
  }

  const handleDelete = async (a: ArtistWatchEntry) => {
    if (!window.confirm(`从清单删除 ${a.name}？(池里已爬的图不会删)`)) return
    try {
      await deleteArtist(a.name)
      setArtists(prev => prev.filter(x => x.name !== a.name))
      toast(`已删除 ${a.name}`, 'success')
    } catch (e) {
      toast(e instanceof Error ? e.message : '删除失败', 'error')
    }
  }

  const handleImport = async () => {
    if (!importText.trim()) return
    try {
      const r = await importArtists(importText)
      toast(`导入 ${r.imported} 个画师`, 'success')
      setImportText('')
      setShowImport(false)
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : '导入失败', 'error')
    }
  }

  const filtered = artists.filter(a => !query || a.name.toLowerCase().includes(query.toLowerCase()))

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input
          value={newName}
          onChange={e => setNewName(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && handleAdd()}
          placeholder="新画师名 (booru 规范名)"
          className="w-56 rounded-ed-sm border border-[var(--line)] bg-[var(--bg-soft)] px-2 py-1.5 text-sm text-[var(--text)] placeholder:text-[var(--muted)]"
        />
        <button onClick={handleAdd} className="press rounded-ed-sm border border-[rgb(var(--accent-rgb)/0.40)] bg-[var(--accent-soft)] px-3 py-1.5 text-sm text-[var(--accent)]">
          添加
        </button>
        <button onClick={() => setShowImport(v => !v)} className="press rounded-ed-sm border border-[var(--line)] bg-ed-surface px-3 py-1.5 text-sm text-[var(--muted)] hover:text-[var(--text)]">
          批量导入
        </button>
        <input
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="搜索清单…"
          className="ml-auto w-40 rounded-ed-sm border border-[var(--line)] bg-[var(--bg-soft)] px-2 py-1.5 text-sm text-[var(--text)] placeholder:text-[var(--muted)]"
        />
      </div>

      {showImport && (
        <div className="mb-4 rounded-ed-md border border-[var(--line)] bg-ed-surface p-3">
          <p className="micro-label mb-2 text-[var(--muted)]">每行一个：<code>画师名</code> 或 <code>画师名,liked数</code>，# 开头为注释</p>
          <textarea
            value={importText}
            onChange={e => setImportText(e.target.value)}
            rows={6}
            className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--bg-soft)] p-2 font-mono text-xs text-[var(--text)]"
            placeholder={'sincos,66\nningen_mame,56\nkani_biimu,54'}
          />
          <div className="mt-2 flex gap-2">
            <button onClick={handleImport} className="press rounded-ed-sm border border-[rgb(var(--accent-rgb)/0.40)] bg-[var(--accent-soft)] px-3 py-1 text-sm text-[var(--accent)]">导入</button>
            <button onClick={() => setShowImport(false)} className="press rounded-ed-sm border border-[var(--line)] px-3 py-1 text-sm text-[var(--muted)]">取消</button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex h-48 items-center justify-center"><Spinner /></div>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map(a => (
            <div key={a.name} className={`flex items-center gap-3 rounded-ed-md border px-3 py-2 ${a.enabled ? 'border-[var(--line)] bg-ed-surface' : 'border-[var(--line)] bg-ed-surface opacity-60'}`}>
              {a.cover_thumb_url ? (
                <img src={a.cover_thumb_url} alt="" className="h-12 w-12 rounded-ed-sm object-cover" loading="lazy" />
              ) : (
                <div className="flex h-12 w-12 items-center justify-center rounded-ed-sm bg-[var(--bg-soft)] text-[10px] text-[var(--muted)]">无图</div>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-[var(--text)]" title={a.name}>{a.name}</div>
                <div className="micro-label text-[var(--muted)]">
                  喜欢 <span className="numeric">{a.liked_count}</span>
                  {a.pooled > 0 && <> · 池内 <span className="numeric">{a.pooled}</span>{a.pool_liked > 0 && <> (♥<span className="numeric">{a.pool_liked}</span>)</>}</>}
                  {a.last_ingested && <> · {a.last_ingested.slice(0, 10)}</>}
                </div>
              </div>
              <button
                onClick={() => handleToggle(a)}
                className={`press rounded-ed-sm border px-2 py-1 text-[11px] ${a.enabled ? 'border-[rgb(var(--success-rgb)/0.4)] text-[var(--success)]' : 'border-[var(--line)] text-[var(--muted)]'}`}
                title={a.enabled ? '点击暂停该画师' : '点击启用该画师'}
              >
                {a.enabled ? '启用' : '停用'}
              </button>
              <button
                onClick={() => handleDelete(a)}
                className="press rounded-ed-sm border border-[var(--line)] px-2 py-1 text-[11px] text-[var(--muted)] hover:border-[rgb(var(--danger-rgb)/0.4)] hover:text-[var(--danger)]"
              >
                删
              </button>
            </div>
          ))}
        </div>
      )}

      <p className="micro-label mt-4 text-[var(--muted)]">
        共 <span className="numeric">{filtered.length}</span> / <span className="numeric">{artists.length}</span> 个画师 ·
        agent 爬取时按此清单轮询（enabled=1 的）
      </p>
    </div>
  )
}
