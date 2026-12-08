/* @refresh reload */
import { render } from 'solid-js/web'
import App from './App'
import './styles/main.css'
import '@xterm/xterm/css/xterm.css'

const root = document.getElementById('root')
if (!root) throw new Error('Root element not found')

render(() => <App />, root)
