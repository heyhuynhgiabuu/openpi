/* @refresh reload */
import { render } from '@solidjs/web'
import App from './App'
import { WebBootstrap } from './components/web/WebBootstrap'
import './styles/main.css'
import '@xterm/xterm/css/xterm.css'

const root = document.getElementById('root')
if (!root) throw new Error('Root element not found')

const isElectron = typeof window !== 'undefined' && typeof window.openpi !== 'undefined'

render(() => (isElectron ? <App /> : <WebBootstrap />), root)
