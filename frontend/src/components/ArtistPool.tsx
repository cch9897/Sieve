import { useState } from 'react'
import SubTabs from './SubTabs'
import BrowseMode from './artist-pool/BrowseMode'
import LabelMode from './artist-pool/LabelMode'
import ArtistsMode from './artist-pool/ArtistsMode'
import StatsMode from './artist-pool/StatsMode'

export type ArtistPoolTab = 'browse' | 'label' | 'artists' | 'stats'

const TABS: { key: ArtistPoolTab; label: string }[] = [
  { key: 'browse', label: '浏览' },
  { key: 'label', label: '打标' },
  { key: 'artists', label: '画师清单' },
  { key: 'stats', label: '统计' },
]

export default function ArtistPool() {
  const [tab, setTab] = useState<ArtistPoolTab>('browse')

  return (
    <div className="mx-auto max-w-7xl px-4 py-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <SubTabs value={tab} options={TABS} onChange={setTab} ariaLabel="画师定向爬取" />
        <div className="micro-label text-[var(--muted)]">定向爬取池 · 独立于主图库</div>
      </div>

      <div hidden={tab !== 'browse'}><BrowseMode /></div>
      <div hidden={tab !== 'label'}><LabelMode active={tab === 'label'} /></div>
      {tab === 'artists' && <ArtistsMode />}
      {tab === 'stats' && <StatsMode />}
    </div>
  )
}
