import { useState, type ChangeEvent } from 'react'
import {
  deleteComfyWorkflow,
  saveComfyWorkflow,
  type ComfyConfig,
  type ComfyWorkflowDef,
} from '../../api'
import { IconPlus, IconSave, IconTrash, IconWorkflow } from '../icons'

interface WorkflowsTabProps {
  config: ComfyConfig
  onConfigChange: (cfg: ComfyConfig) => void
  onToast: (msg: string, kind?: 'success' | 'error' | 'info' | 'warning') => void
}

const SAMPLE_CUSTOM_WORKFLOW = JSON.stringify(
  {
    '1': {
      class_type: 'CheckpointLoaderSimple',
      inputs: { ckpt_name: '{{checkpoint}}' },
    },
    '2': {
      class_type: 'CLIPTextEncode',
      inputs: { text: 'masterpiece, best quality, {{prompt}}', clip: ['1', 1] },
    },
    '3': {
      class_type: 'CLIPTextEncode',
      inputs: { text: '{{negative_prompt}}', clip: ['1', 1] },
    },
    '4': {
      class_type: 'LoadImage',
      inputs: { image: '{{image}}' },
    },
    '5': {
      class_type: 'VAEEncode',
      inputs: { pixels: ['4', 0], vae: ['1', 2] },
    },
    '6': {
      class_type: 'KSampler',
      inputs: {
        seed: '{{seed}}',
        steps: '{{steps}}',
        cfg: '{{cfg}}',
        sampler_name: '{{sampler}}',
        scheduler: '{{scheduler}}',
        denoise: '{{denoise}}',
        model: ['1', 0],
        positive: ['2', 0],
        negative: ['3', 0],
        latent_image: ['5', 0],
      },
    },
    '7': {
      class_type: 'VAEDecode',
      inputs: { samples: ['6', 0], vae: ['1', 2] },
    },
    '8': {
      class_type: 'SaveImage',
      inputs: { filename_prefix: 'sieve_custom', images: ['7', 0] },
    },
  },
  null,
  2,
)

const PLACEHOLDER_TOKENS = [
  '{{prompt}}',
  '{{negative_prompt}}',
  '{{image}}',
  '{{seed}}',
  '{{steps}}',
  '{{cfg}}',
  '{{denoise}}',
  '{{width}}',
  '{{height}}',
  '{{checkpoint}}',
  '{{sampler}}',
  '{{scheduler}}',
  '{{batch_size}}',
  '{{upscale_by}}',
  '{{upscale_model}}',
]

export default function WorkflowsTab({ config, onConfigChange, onToast }: WorkflowsTabProps) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [mode, setMode] = useState<'img2img' | 'txt2img' | 'upscale'>('img2img')
  const [autoPatch, setAutoPatch] = useState(true)
  const [jsonText, setJsonText] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const resetForm = () => {
    setEditingId(null)
    setName('')
    setDescription('')
    setMode('img2img')
    setAutoPatch(true)
    setJsonText('')
    setError(null)
  }

  const handleEdit = (wf: ComfyWorkflowDef) => {
    setEditingId(wf.id)
    setName(wf.name)
    setDescription(wf.description)
    setMode(wf.mode)
    setAutoPatch(wf.auto_patch ?? true)
    setJsonText(JSON.stringify(wf.workflow_json ?? {}, null, 2))
    setError(null)
  }

  const handleFileImport = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const content = String(reader.result ?? '')
      setJsonText(content)
      if (!name.trim()) {
        setName(file.name.replace(/\.json$/i, '').slice(0, 64))
      }
      setError(null)
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  const handleSave = async () => {
    if (!name.trim()) {
      setError('请填写工作流名称')
      return
    }
    let parsed: Record<string, unknown>
    try {
      const raw = JSON.parse(jsonText)
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        setError('JSON 根节点必须是对象（ComfyUI API 格式）')
        return
      }
      parsed = raw as Record<string, unknown>
    } catch (e) {
      setError(`JSON 解析失败: ${e instanceof Error ? e.message : String(e)}`)
      return
    }

    setSaving(true)
    setError(null)
    try {
      const res = await saveComfyWorkflow({
        id: editingId ?? undefined,
        name: name.trim(),
        description: description.trim(),
        mode,
        auto_patch: autoPatch,
        workflow_json: parsed,
      })
      onConfigChange(res.config)
      resetForm()
      onToast(editingId ? '自定义工作流已更新' : '自定义工作流已保存', 'success')
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (wf: ComfyWorkflowDef) => {
    setSaving(true)
    try {
      const res = await deleteComfyWorkflow(wf.id)
      onConfigChange(res.config)
      if (editingId === wf.id) resetForm()
      onToast(`已删除工作流「${wf.name}」`, 'info')
    } catch (e) {
      onToast(e instanceof Error ? e.message : '删除失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      {/* Built-in workflows */}
      <div className="space-y-2">
        <div className="micro-label">内置工作流 ({config.builtin_workflows.length})</div>
        <div className="grid gap-2 sm:grid-cols-2">
          {config.builtin_workflows.map(wf => (
            <div key={wf.id} className="rounded-ed-lg border border-[var(--line)] bg-ed-surface p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-[var(--text)]">{wf.name}</span>
                <span className="rounded-full border border-[var(--line)] px-2 py-0.5 text-[10px] text-[var(--muted)]">
                  内置 · {wf.requires_image ? '需源图' : '纯文本'}
                </span>
              </div>
              <p className="mt-1 text-xs leading-5 text-[var(--muted)]">{wf.description}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Custom workflows */}
      <div className="space-y-2">
        <div className="micro-label">自定义工作流 ({config.custom_workflows.length})</div>
        {config.custom_workflows.length === 0 ? (
          <div className="rounded-ed-lg border border-dashed border-[var(--line)] p-4 text-center text-xs text-[var(--muted)]">
            还没有导入自定义工作流。可在下方导入 ComfyUI 的「Save (API Format)」JSON（支持 Flux / Illustrious / NoobAI / LoRA / ControlNet 等任意节点图）。
          </div>
        ) : (
          <div className="space-y-2">
            {config.custom_workflows.map(wf => (
              <div key={wf.id} className="rounded-ed-lg border border-[var(--line)] bg-ed-surface p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <IconWorkflow className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span className="text-sm font-medium text-[var(--text)]">{wf.name}</span>
                      <span className="rounded-full border border-[var(--line)] px-2 py-0.5 text-[10px] text-[var(--muted)]">
                        {wf.mode} · {wf.meta?.node_count ?? 0} 节点
                      </span>
                      {wf.requires_image && (
                        <span className="rounded-full border border-[rgb(var(--info-rgb)/0.35)] bg-[var(--info-soft)] px-2 py-0.5 text-[10px] text-[var(--info)]">
                          上传源图
                        </span>
                      )}
                    </div>
                    {wf.description && (
                      <p className="mt-1 text-xs text-[var(--muted)]">{wf.description}</p>
                    )}
                    {wf.meta && wf.meta.placeholders.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {wf.meta.placeholders.map(p => (
                          <code
                            key={p}
                            className="rounded bg-black/25 px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent)]"
                          >
                            {`{{${p}}}`}
                          </code>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleEdit(wf)}
                      className="btn px-2.5 py-1 text-xs"
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleDelete(wf)}
                      aria-label={`删除工作流 ${wf.name}`}
                      className="btn px-2 py-1 text-xs text-[var(--muted)] hover:border-[rgb(var(--danger-rgb)/0.40)] hover:text-[var(--danger)]"
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Add / edit custom workflow form */}
      <div className="rounded-ed-lg border border-[var(--line)] bg-ed-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-[var(--text)]">
            {editingId ? '编辑自定义工作流' : '导入 / 新建自定义工作流（ComfyUI API Format JSON）'}
          </span>
          <div className="flex items-center gap-2">
            <label className="btn cursor-pointer px-2.5 py-1 text-xs">
              选择 .json 文件
              <input type="file" accept=".json,application/json" onChange={handleFileImport} className="hidden" />
            </label>
            <button
              type="button"
              onClick={() => {
                setJsonText(SAMPLE_CUSTOM_WORKFLOW)
                if (!name.trim()) setName('示例自定义图生图')
                setError(null)
              }}
              className="btn px-2.5 py-1 text-xs"
            >
              填入模板示例
            </button>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs text-[var(--muted)] hover:text-[var(--text)]"
              >
                取消编辑
              </button>
            )}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="comfy-wf-name" className="micro-label block mb-1">
              工作流名称
            </label>
            <input
              id="comfy-wf-name"
              type="text"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="例如：Illustrious 精修 / Flux 文生图"
              className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-3 py-1.5 text-sm text-[var(--text)] focus:border-[var(--line-strong)] focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="comfy-wf-mode" className="micro-label block mb-1">
              类型
            </label>
            <select
              id="comfy-wf-mode"
              value={mode}
              onChange={e => setMode(e.target.value as 'img2img' | 'txt2img' | 'upscale')}
              className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-3 py-1.5 text-sm text-[var(--text)] focus:border-[var(--line-strong)] focus:outline-none"
            >
              <option value="img2img">图生图 (Img2Img)</option>
              <option value="txt2img">文生图 (Txt2Img)</option>
              <option value="upscale">放大 / 修复 (Upscale)</option>
            </select>
          </div>
          <div>
            <label htmlFor="comfy-wf-desc" className="micro-label block mb-1">
              备注说明（可选）
            </label>
            <input
              id="comfy-wf-desc"
              type="text"
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="例如：带细节 LoRA + 2x 高清修复"
              className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-3 py-1.5 text-sm text-[var(--text)] focus:border-[var(--line-strong)] focus:outline-none"
            />
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-[var(--muted)]">
          <input
            type="checkbox"
            checked={autoPatch}
            onChange={e => setAutoPatch(e.target.checked)}
            className="rounded border-[var(--line)]"
          />
          <span>自动注入源图到首个 LoadImage 节点并自动随机化 KSampler 种子（即使未写占位符也能直接用）</span>
        </label>

        <div>
          <label htmlFor="comfy-wf-json" className="micro-label block mb-1">
            ComfyUI API JSON
          </label>
          <textarea
            id="comfy-wf-json"
            rows={8}
            value={jsonText}
            onChange={e => setJsonText(e.target.value)}
            placeholder='粘贴 ComfyUI 「Save (API Format)」导出的 JSON...'
            className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] p-3 font-mono text-xs text-[var(--text)] placeholder:text-[rgb(var(--muted-rgb)/0.50)] focus:border-[var(--line-strong)] focus:outline-none"
          />
        </div>

        <div className="rounded-ed-sm border border-[var(--line)] bg-black/20 p-2.5 text-[11px] text-[var(--muted)]">
          <span className="font-medium text-[var(--text)]">可用占位符：</span>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {PLACEHOLDER_TOKENS.map(tok => (
              <code key={tok} className="rounded bg-black/30 px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent)]">
                {tok}
              </code>
            ))}
          </div>
        </div>

        {error && (
          <div className="rounded-ed-sm border border-[rgb(var(--danger-rgb)/0.35)] bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
            {error}
          </div>
        )}

        <button
          type="button"
          disabled={saving}
          onClick={handleSave}
          className="btn btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs disabled:opacity-50"
        >
          {editingId ? <IconSave className="h-3.5 w-3.5" /> : <IconPlus className="h-3.5 w-3.5" />}
          <span>{saving ? '保存中…' : editingId ? '更新工作流' : '保存工作流'}</span>
        </button>
      </div>
    </div>
  )
}
