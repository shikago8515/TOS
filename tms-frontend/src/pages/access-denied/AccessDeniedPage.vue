<template>
  <main class="access-denied-page">
    <AccessDeniedCard @back="goBack" />
  </main>
</template>

<script setup lang="ts">
import { useRouter } from 'vue-router'

import { useAuthStore } from '../../app/stores/authStore'
import AccessDeniedCard from './components/AccessDeniedCard.vue'

const router = useRouter()
const authStore = useAuthStore()

function goBack(): void {
  void router.replace(authStore.defaultRoute)
}
</script>

<style scoped>
.access-denied-page {
  min-height: 100%;
  display: grid;
  place-items: center;
  padding: 24px;
}
</style>
