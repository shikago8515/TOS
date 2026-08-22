<template>
  <div class="hd-skeleton-wrapper" aria-busy="true" aria-live="polite">
    <!-- 1. Header Skeleton -->
    <div class="hd-skeleton-header">
      <div class="hd-skeleton-line hd-skeleton-line--title" />
      <div class="hd-skeleton-filters">
        <div class="hd-skeleton-pill" />
        <div class="hd-skeleton-pill" />
        <div class="hd-skeleton-pill" />
        <div class="hd-skeleton-btn" />
      </div>
    </div>

    <!-- 2. Compact KPI Summary Skeleton (5 single-row tiles) -->
    <div class="hd-skeleton-kpi">
      <div class="hd-skeleton-hero-card" />
      <div v-for="i in 4" :key="i" class="hd-skeleton-tile" />
    </div>

    <!-- 3. Personnel Live Board Skeleton -->
    <div class="hd-skeleton-people">
      <div class="hd-skeleton-panel-head" />
      <div class="hd-skeleton-people-list">
        <div v-for="i in 5" :key="i" class="hd-skeleton-people-row" />
      </div>
    </div>

    <!-- 4. Quick Launch Skeleton -->
    <div class="hd-skeleton-quick">
      <div class="hd-skeleton-panel-head" />
      <div class="hd-skeleton-quick-grid">
        <div v-for="i in 6" :key="i" class="hd-skeleton-quick-card" />
      </div>
    </div>

    <!-- 5. Primary Grid Skeleton -->
    <div class="hd-dashboard-grid hd-dashboard-grid--primary">
      <div class="hd-skeleton-card hd-skeleton-card--trend" />
      <div class="hd-skeleton-card hd-skeleton-card--ranking" />
    </div>

    <!-- 6. Table Skeleton -->
    <div class="hd-skeleton-table" />
  </div>
</template>

<script setup lang="ts">
// Skeleton Placeholder for TOS Home Dashboard
</script>
