/* @refresh reload */
import { render } from '@solidjs/web'
import { WebBootstrap } from './components/web/WebBootstrap'
import './styles/main.css'
import '@xterm/xterm/css/xterm.css'

const root = document.getElementById('root')
if (!root) throw new Error('Root element not found')

render(() => <WebBootstrap />, root)
