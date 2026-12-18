// Settings App (página de configuração dentro do app Zepp, no celular).
// Guarda só a URL do invoice-server. Desde 2026-12-17 a chave da carteira é gerada e guardada no
// relógio (utils/wallet.js): o celular não recebe, não guarda e não digita chave nenhuma.
import { SETTINGS_KEY_URL } from '../shared/config.js'

const LABEL_STYLE = { fontSize: '13px', color: '#666', marginTop: '16px' }
const INPUT_SUBSTYLE = { color: '#333', fontSize: '14px' }
const DANGER_BUTTON = {
  fontSize: '12px',
  borderRadius: '30px',
  background: '#D85E33',
  color: 'white',
  marginTop: '8px',
}

AppSettingsPage({
  build(props) {
    const storage = props.settingsStorage
    const url = storage.getItem(SETTINGS_KEY_URL) || ''

    return View({ style: { padding: '12px 20px' } }, [
      TextInput({
        label: 'URL do invoice-server',
        placeholder: 'https://seu-projeto.vercel.app',
        value: url,
        maxLength: 300,
        subStyle: INPUT_SUBSTYLE,
        onChange: (val) => storage.setItem(SETTINGS_KEY_URL, String(val || '').trim()),
      }),
      Text(
        { style: LABEL_STYLE },
        'A carteira é criada no relógio (Carteira e medições). O endereço aparece na tela do relógio.'
      ),
      Button({
        label: 'Limpar URL',
        style: DANGER_BUTTON,
        onClick: () => storage.setItem(SETTINGS_KEY_URL, ''),
      }),
    ])
  },
})
