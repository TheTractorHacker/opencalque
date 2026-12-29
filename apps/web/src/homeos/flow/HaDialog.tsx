import { useEffect } from 'react'
import { t } from '../../i18n'
import { Modal } from '../../Modal'
import { platform } from '../../platform'
import { HomeAssistant } from '../HomeAssistant'
import { loadDatasets } from '../state'

/** The connection to Home Assistant, over the flow simulation, with where its token is made. */
export function HaDialog({ onClose }: { onClose: () => void }) {
  // What a sync adds to must be known, or it would make a second dataset.
  useEffect(() => void loadDatasets(), [])
  return (
    <Modal label={t('Connect to Home Assistant')} className="flow-ha" onClose={onClose}>
      <header>
        <h2>{t('Connect to Home Assistant')}</h2>
        <button className="text-button" onClick={onClose}>
          {t('Done')}
        </button>
      </header>
      {platform.homeAssistant && (
        <section>
          <h3>{t('Get an access token')}</h3>
          <ol className="flow-steps">
            <li>{t('In Home Assistant, press your name at the bottom of the side bar.')}</li>
            <li>{t('Open the Security tab and find Long-lived access tokens, at the bottom.')}</li>
            <li>{t('Press Create token, give it a name you will know, and copy it. Home Assistant shows it only once.')}</li>
            <li>{t('Below, enter the address of Home Assistant and paste the token. Press Save, then Test the connection.')}</li>
          </ol>
          <p className="hint">{t('A token can do whatever its user can; this app only reads. Deleting it in Home Assistant takes it back.')}</p>
        </section>
      )}
      <HomeAssistant />
    </Modal>
  )
}
