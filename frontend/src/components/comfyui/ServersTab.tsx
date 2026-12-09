import { useState } from 'react'
import {
  testComfyConnection,
  updateComfyConfig,
  type ComfyConfig,
  type ComfyEndpoint,
  type ComfyEndpointScope,
  type ComfyTestResult,
} from '../../api'
import { IconBolt, IconCheck, IconExternalLink, IconPlus, IconSave, IconServer, IconTrash } from '../icons'

interface ServersTabProps {
  config: ComfyConfig
  onConfigChange: (cfg: ComfyConfig) => void
  onToast: (msg: string, kind?: 'success' | 'error' | 'info' | 'warning') => void
}

const SCOPE_BADGE: Record<ComfyEndpointScope, { label: string; cls: string }> = {
  local: {
    label: '本机',
    cls: 'border-[rgb(var(--success-rgb)/0.35)] bg-[var(--success-soft)] text-[var(--success)]',
  },
  lan: {
    label: '内网',
    cls: 'border-[rgb(var(--purple-rgb)/0.35)] bg-[var(--purple-soft)] text-[var(--purple)]',
  },
  remote: {
    label: '远程',
    cls: 'border-[rgb(var(--info-rgb)/0.35)] bg-[var(--info-soft)] text-[var(--info)]',
  },
}

export default function ServersTab({ config, onConfigChange, onToast }: ServersTabProps) {
  const [nameInput, setNameInput] = useState('')
  const [urlInput, setUrlInput] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<Record<string, ComfyTestResult>>({})
  const [formError, setFormError] = useState<string | null>(null)

  const handleEdit = (ep: ComfyEndpoint) => {
    setEditingId(ep.id)
    setNameInput(ep.name)
    setUrlInput(ep.url)
    setFormError(null)
  }

  const handleCancelEdit = () => {
    setEditingId(null)
    setNameInput('')
    setUrlInput('')
    setFormError(null)
  }

  const handleSaveEndpoint = async () => {
    const name = nameInput.trim()
    const url = urlInput.trim()
    if (!name) {
      setFormError('请输入服务器名称（例如：内网 5090）')
      return
    }
    if (!url) {
      setFormError('请输入 ComfyUI 地址（例如：http://192.168.1.50:8188）')
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      let nextEndpoints: { id: string; name: string; url: string }[]
      let nextActive = config.active_endpoint_id
      if (editingId) {
        nextEndpoints = config.endpoints.map(ep =>
          ep.id === editingId ? { id: ep.id, name, url } : { id: ep.id, name: ep.name, url: ep.url },
        )
      } else {
        const newId = `lan_${Date.now().toString(36)}`
        nextEndpoints = [
          ...config.endpoints.map(ep => ({ id: ep.id, name: ep.name, url: ep.url })),
          { id: newId, name, url },
        ]
        nextActive = newId
      }
      const updated = await updateComfyConfig({
        endpoints: nextEndpoints,
        active_endpoint_id: nextActive,
      })
      onConfigChange(updated)
      handleCancelEdit()
      onToast(editingId ? '已更新 ComfyUI 服务器地址' : '已添加并切换到新 ComfyUI 服务器', 'success')
    } catch (e) {
      setFormError(e instanceof Error ? e.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const handleSetActive = async (id: string) => {
    setSaving(true)
    try {
      const updated = await updateComfyConfig({ active_endpoint_id: id })
      onConfigChange(updated)
      onToast('已切换默认 ComfyUI 服务器', 'success')
    } catch (e) {
      onToast(e instanceof Error ? e.message : '切换失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (ep: ComfyEndpoint) => {
    if (config.endpoints.length <= 1) {
      onToast('至少需要保留一个服务器地址', 'warning')
      return
    }
    setSaving(true)
    try {
      const remaining = config.endpoints
        .filter(item => item.id !== ep.id)
        .map(item => ({ id: item.id, name: item.name, url: item.url }))
      const nextActive =
        config.active_endpoint_id === ep.id ? remaining[0].id : config.active_endpoint_id
      const updated = await updateComfyConfig({
        endpoints: remaining,
        active_endpoint_id: nextActive,
      })
      onConfigChange(updated)
      if (editingId === ep.id) handleCancelEdit()
      onToast(`已移除服务器「${ep.name}」`, 'info')
    } catch (e) {
      onToast(e instanceof Error ? e.message : '删除失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleTest = async (ep: ComfyEndpoint) => {
    setTestingId(ep.id)
    try {
      const res = await testComfyConnection({ endpoint_id: ep.id })
      setTestResults(prev => ({ ...prev, [ep.id]: res }))
    } catch (e) {
      setTestResults(prev => ({
        ...prev,
        [ep.id]: {
          ok: false,
          endpoint_id: ep.id,
          url: ep.url,
          error: e instanceof Error ? e.message : '测试失败',
        },
      }))
    } finally {
      setTestingId(null)
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-ed-lg border border-[var(--line)] bg-ed-surface p-4 text-xs text-[var(--muted)]">
        <div className="flex items-center gap-2 font-medium text-[var(--text)]">
          <IconServer className="h-4 w-4 text-[var(--accent)]" />
          <span>支持本机与内网 ComfyUI 服务器</span>
        </div>
        <p className="mt-1.5 leading-5">
          所有请求均由 Sieve 后端转发，无需担心浏览器跨域（CORS）限制。若要连接局域网/Tailscale 内网主机，请确保远端 ComfyUI 启动时带有{' '}
          <code className="rounded bg-black/30 px-1.5 py-0.5 font-mono text-[11px] text-[var(--text)]">
            --listen 0.0.0.0 --port 8188
          </code>
          。
        </p>
      </div>

      {/* Configured endpoints list */}
      <div className="space-y-2.5">
        <div className="micro-label">已配置的服务器 ({config.endpoints.length})</div>
        {config.endpoints.map(ep => {
          const isActive = ep.id === config.active_endpoint_id
          const badge = SCOPE_BADGE[ep.scope] ?? SCOPE_BADGE.remote
          const test = testResults[ep.id]
          const isTesting = testingId === ep.id

          return (
            <div
              key={ep.id}
              className={[
                'rounded-ed-lg border p-3.5 transition-colors',
                isActive
                  ? 'border-[rgb(var(--accent-rgb)/0.50)] bg-[var(--accent-soft)]'
                  : 'border-[var(--line)] bg-ed-surface',
              ].join(' ')}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-sm text-[var(--text)]">{ep.name}</span>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] ${badge.cls}`}>
                      {badge.label}
                    </span>
                    {isActive && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)]/20 px-2 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                        <IconCheck className="h-3 w-3" /> 当前默认
                      </span>
                    )}
                  </div>
                  <div className="mt-1 break-all font-mono text-xs text-[var(--muted)]">{ep.url}</div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {!isActive && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleSetActive(ep.id)}
                      className="btn px-2.5 py-1 text-xs"
                    >
                      设为默认
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isTesting}
                    onClick={() => handleTest(ep)}
                    className="btn inline-flex items-center gap-1 px-2.5 py-1 text-xs"
                  >
                    <IconBolt className="h-3 w-3" />
                    {isTesting ? '测试中…' : '测试连接'}
                  </button>
                  <a
                    href={ep.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn inline-flex items-center gap-1 px-2 py-1 text-xs"
                    title="在新标签页打开 ComfyUI WebUI"
                  >
                    <IconExternalLink className="h-3 w-3" />
                  </a>
                  <button
                    type="button"
                    onClick={() => handleEdit(ep)}
                    className="btn px-2.5 py-1 text-xs"
                  >
                    编辑
                  </button>
                  {config.endpoints.length > 1 && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleDelete(ep)}
                      aria-label={`删除 ${ep.name}`}
                      className="btn px-2 py-1 text-xs text-[var(--muted)] hover:border-[rgb(var(--danger-rgb)/0.40)] hover:text-[var(--danger)]"
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {test && (
                <div
                  className={[
                    'mt-2.5 rounded-ed-sm border px-3 py-2 text-xs',
                    test.ok
                      ? 'border-[rgb(var(--success-rgb)/0.35)] bg-[var(--success-soft)] text-[var(--success)]'
                      : 'border-[rgb(var(--danger-rgb)/0.35)] bg-[var(--danger-soft)] text-[var(--danger)]',
                  ].join(' ')}
                >
                  {test.ok ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>✓ 连接成功</span>
                      {test.device_name && <span>GPU: {test.device_name}</span>}
                      {test.vram_total_mb ? (
                        <span className="numeric">
                          显存: {test.vram_free_mb ?? '?'} / {test.vram_total_mb} MB 可用
                        </span>
                      ) : null}
                      {test.comfyui_version && <span>v{test.comfyui_version}</span>}
                      <span className="numeric">
                        队列: 运行 {test.queue_running ?? 0} · 等待 {test.queue_pending ?? 0}
                      </span>
                    </div>
                  ) : (
                    <span>✕ {test.error || '连接失败'}</span>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {/* Add / edit server form */}
      <div className="rounded-ed-lg border border-[var(--line)] bg-ed-surface p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-[var(--text)]">
            {editingId ? '编辑服务器地址' : '添加新服务器（本机 / 局域网 / Tailscale）'}
          </span>
          {editingId && (
            <button
              type="button"
              onClick={handleCancelEdit}
              className="text-xs text-[var(--muted)] hover:text-[var(--text)]"
            >
              取消编辑
            </button>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="comfy-ep-name" className="micro-label block mb-1">
              名称
            </label>
            <input
              id="comfy-ep-name"
              type="text"
              value={nameInput}
              onChange={e => setNameInput(e.target.value)}
              placeholder="例如：内网 5090 主机"
              className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-3 py-1.5 text-sm text-[var(--text)] placeholder:text-[rgb(var(--muted-rgb)/0.50)] focus:border-[var(--line-strong)] focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="comfy-ep-url" className="micro-label block mb-1">
              地址（IP / 主机名 + 端口）
            </label>
            <input
              id="comfy-ep-url"
              type="text"
              value={urlInput}
              onChange={e => setUrlInput(e.target.value)}
              placeholder="http://192.168.1.50:8188 或 gpu-server:8188"
              className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-3 py-1.5 font-mono text-sm text-[var(--text)] placeholder:text-[rgb(var(--muted-rgb)/0.50)] focus:border-[var(--line-strong)] focus:outline-none"
            />
          </div>
        </div>

        {formError && (
          <div className="rounded-ed-sm border border-[rgb(var(--danger-rgb)/0.35)] bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
            {formError}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={handleSaveEndpoint}
            className="btn btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs disabled:opacity-50"
          >
            {editingId ? <IconSave className="h-3.5 w-3.5" /> : <IconPlus className="h-3.5 w-3.5" />}
            <span>{saving ? '保存中…' : editingId ? '保存修改' : '添加服务器'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setNameInput('本机 ComfyUI')
              setUrlInput('http://127.0.0.1:8188')
              setFormError(null)
            }}
            className="btn px-2.5 py-1.5 text-xs"
          >
            填入本机默认
          </button>
          <button
            type="button"
            onClick={() => {
              setNameInput('内网 ComfyUI')
              setUrlInput('http://192.168.1.100:8188')
              setFormError(null)
            }}
            className="btn px-2.5 py-1.5 text-xs"
          >
            填入内网示例
          </button>
        </div>
      </div>
    </div>
  )
}
