import { createRouter, createWebHashHistory } from 'vue-router'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/',
      name: 'chat',
      component: () => import('./components/ChatInterface.vue')
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('./components/SettingsPanel.vue')
    }
  ]
})

export default router