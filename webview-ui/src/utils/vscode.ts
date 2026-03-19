import { VSCodeMessage } from '../types'

declare global {
  interface Window {
    acquireVsCodeApi(): {
      postMessage: (message: any) => void
      getState: () => any
      setState: (state: any) => void
    }
  }
}

let vscodeApi: ReturnType<typeof window.acquireVsCodeApi> | null = null

export function useVSCodeAPI() {
  if (!vscodeApi) {
    vscodeApi = window.acquireVsCodeApi()
  }
  return vscodeApi
}

export function sendMessage(type: string, data?: any) {
  const vscode = useVSCodeAPI()
  vscode.postMessage({ type, ...data })
}

export function onMessage(callback: (message: VSCodeMessage) => void) {
  window.addEventListener('message', (event) => {
    callback(event.data as VSCodeMessage)
  })
}