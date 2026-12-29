import { executeById } from '../commands'
import { t } from '../i18n'
import { Modal } from '../Modal'
import { Tabs } from '../ui'
import { useWindows } from '../windows'
import { CablesTab } from './CablesTab'
import { DevicesTab } from './DevicesTab'
import { HistoryTab } from './HistoryTab'
import { HvacTab } from './HvacTab'
import { SimulationTab } from './SimulationTab'
import { useHomeos, type HomeosTab } from './state'

const close = () => {
  useHomeos.setState({ assistantFirst: false })
  useWindows.setState({ homeosOpen: false })
}

export function HomeosWindow() {
  const open = useWindows((s) => s.homeosOpen)
  if (!open) return null
  return <Open />
}

function Open() {
  const tab = useHomeos((s) => s.tab)
  return (
    <Modal label={t('HomeOS planner')} className="homeos" onClose={close}>
      <header>
        <h2>{t('HomeOS planner')}</h2>
        <div className="homeos-actions">
          <button className="pill" title={t('Adds the layers that are missing. Nothing on the drawing is moved.')} onClick={() => executeById('homeos.layers')}>
            {t('Add the HomeOS planning layers')}
          </button>
          <button className="text-button" onClick={close}>
            {t('Done')}
          </button>
        </div>
      </header>
      <Tabs<HomeosTab>
        label={t('HomeOS planner')}
        value={tab}
        onChange={(tab) => useHomeos.setState({ tab, assistantFirst: false })}
        options={[
          { value: 'cables', label: t('Cables') },
          { value: 'devices', label: t('Devices') },
          { value: 'history', label: t('History') },
          { value: 'hvac', label: t('HVAC estimate') },
          { value: 'simulation', label: t('Simulation') },
        ]}
      />
      <div className="homeos-body" role="tabpanel" key={tab}>
        {tab === 'cables' ? <CablesTab /> : tab === 'devices' ? <DevicesTab /> : tab === 'history' ? <HistoryTab /> : tab === 'hvac' ? <HvacTab /> : <SimulationTab />}
      </div>
    </Modal>
  )
}
