import { describe, it, expect, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { server } from '../test/handlers'
import { ToastProvider } from '../hooks/useToast'
import { ComfyUIProvider } from '../hooks/useComfyUI'
import ComfyUIModal from '../components/comfyui/ComfyUIModal'
import SendToComfyButton from '../components/comfyui/SendToComfyButton'

function renderWithComfy(ui: React.ReactNode) {
  return render(
    <ToastProvider>
      <ComfyUIProvider>
        {ui}
        <ComfyUIModal />
      </ComfyUIProvider>
    </ToastProvider>,
  )
}

describe('ComfyUI integration UI', () => {
  it('opens ComfyUI modal from SendToComfyButton with pre-filled prompt and workflow', async () => {
    renderWithComfy(
      <SendToComfyButton
        imageSource={{ kind: 'crawler', file_path: 'downloads/test1.jpg' }}
        previewUrl="/images/downloads/test1.jpg"
        sourceLabel="Pixiv · 100"
        prompt="1girl, silver hair"
      />,
    )

    fireEvent.click(screen.getByText('同词生图'))

    expect(await screen.findByText('ComfyUI 生成工作台')).toBeInTheDocument()
    const promptInput = await screen.findByLabelText('正向提示词 (Prompt)')
    expect(promptInput).toHaveValue('1girl, silver hair')
  })

  it('allows adding a LAN ComfyUI server address and testing connection', async () => {
    const updateSpy = vi.fn()
    server.use(
      http.post('/api/comfyui/config', async ({ request }) => {
        const body = (await request.json()) as {
          endpoints: { id: string; name: string; url: string }[]
          active_endpoint_id: string
        }
        updateSpy(body)
        return HttpResponse.json({
          active_endpoint_id: body.active_endpoint_id,
          endpoints: body.endpoints.map(ep => ({
            ...ep,
            scope: ep.url.includes('192.168.') ? 'lan' : 'local',
          })),
          default_workflow_id: 'img2img',
          default_checkpoint: '',
          default_upscale_model: '',
          default_negative_prompt: '',
          builtin_workflows: [
            { id: 'img2img', name: '图生图重绘', description: '', mode: 'img2img', builtin: true, requires_image: true },
          ],
          custom_workflows: [],
        })
      }),
    )

    renderWithComfy(
      <SendToComfyButton
        imageSource={{ kind: 'crawler', file_path: 'downloads/test1.jpg' }}
        previewUrl="/images/downloads/test1.jpg"
        prompt="sunset"
      />,
    )

    fireEvent.click(screen.getByText('发送到 ComfyUI 生成'))
    await screen.findByText('ComfyUI 生成工作台')

    fireEvent.click(screen.getByRole('button', { name: /服务器地址/ }))

    fireEvent.change(await screen.findByLabelText('名称'), { target: { value: '内网 5090' } })
    fireEvent.change(screen.getByLabelText(/地址/), { target: { value: 'http://192.168.1.50:8188' } })
    fireEvent.click(screen.getByRole('button', { name: /添加服务器/ }))

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledTimes(1)
    })
    expect(await screen.findByText('内网 5090')).toBeInTheDocument()
    expect(screen.getByText('http://192.168.1.50:8188')).toBeInTheDocument()
  })

  it('submits a generation job and shows live result preview', async () => {
    const generateSpy = vi.fn()
    server.use(
      http.post('/api/comfyui/generate', async ({ request }) => {
        const body = await request.json()
        generateSpy(body)
        return HttpResponse.json({
          prompt_id: 'job-123',
          endpoint_id: 'local',
          endpoint_url: 'http://127.0.0.1:8188',
          workflow_id: 'img2img',
          workflow_name: '图生图重绘',
          prompt: '1girl, blue sky',
          source_label: 'Pixiv · 100',
          seed: 999,
          checkpoint: 'illustrious_v1.safetensors',
          uploaded_image: 'sieve_test1.jpg',
          status: 'completed',
          queue_position: null,
          outputs: [
            {
              filename: 'out_00001_.png',
              subfolder: '',
              type: 'output',
              view_url: '/api/comfyui/view?endpoint_id=local&filename=out_00001_.png&subfolder=&type=output',
            },
          ],
          error: null,
          created_at: Date.now() / 1000,
        })
      }),
    )

    renderWithComfy(
      <SendToComfyButton
        imageSource={{ kind: 'crawler', file_path: 'downloads/test1.jpg' }}
        previewUrl="/images/downloads/test1.jpg"
        sourceLabel="Pixiv · 100"
        prompt="1girl, blue sky"
      />,
    )

    fireEvent.click(screen.getByText('图生图'))
    const dialog = await screen.findByRole('dialog', { name: 'ComfyUI 生成工作台' })

    fireEvent.click(await within(dialog).findByRole('button', { name: /发送到 .* 生成/ }))

    await waitFor(() => {
      expect(generateSpy).toHaveBeenCalledTimes(1)
    })
    expect(await screen.findByText(/生成完成（1 张）/)).toBeInTheDocument()
    expect(screen.getByAltText('out_00001_.png')).toBeInTheDocument()
  })

  it('shows error and retry button when config fails to load instead of spinning forever', async () => {
    let attempts = 0
    server.use(
      http.get('/api/comfyui/config', () => {
        attempts += 1
        if (attempts === 1) {
          return new HttpResponse('<!doctype html><html></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          })
        }
        return HttpResponse.json({
          active_endpoint_id: 'local',
          endpoints: [{ id: 'local', name: '本机 ComfyUI', url: 'http://127.0.0.1:8188', scope: 'local' }],
          default_workflow_id: 'img2img',
          default_checkpoint: '',
          default_upscale_model: '',
          default_negative_prompt: '',
          builtin_workflows: [
            { id: 'img2img', name: '图生图重绘', description: '', mode: 'img2img', builtin: true, requires_image: true },
          ],
          custom_workflows: [],
        })
      }),
    )

    renderWithComfy(
      <SendToComfyButton
        imageSource={{ kind: 'crawler', file_path: 'downloads/test1.jpg' }}
        previewUrl="/images/downloads/test1.jpg"
      />,
    )

    fireEvent.click(screen.getByText('发送到 ComfyUI 生成'))
    expect(await screen.findByText(/请重启 Sieve 后端服务后重试/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByLabelText('正向提示词 (Prompt)')).toBeInTheDocument()
  })
})
