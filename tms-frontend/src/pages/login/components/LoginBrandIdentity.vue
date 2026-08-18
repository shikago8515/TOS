<template>
  <div class="login-brand-identity" aria-label="TOS Trade Operations System">
    <span class="login-brand-identity__mark"><TosBrandLogo /></span>
    <span class="login-brand-identity__copy">
      <strong>TOS</strong>
      <small>TRADE OPERATIONS SYSTEM</small>
    </span>
  </div>
</template>

<script setup lang="ts">
import TosBrandLogo from '../../../shared/ui/TosBrandLogo.vue'
</script>

<style scoped>
.login-brand-identity {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  width: max-content;
}

.login-brand-identity__mark {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  flex: 0 0 42px;
  border-radius: 10px;
  background: linear-gradient(145deg, #5b85f8 0%, #3c6fec 58%, #178f91 100%);
  color: #ffffff;
  box-shadow: 0 10px 24px rgba(49, 95, 213, 0.24);
}

.login-brand-identity__mark :deep(svg) {
  width: 25px;
  height: 25px;
}

.login-brand-identity__copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.login-brand-identity__copy strong {
  color: #202b40;
  font-size: 22px;
  font-weight: 800;
  line-height: 1;
  letter-spacing: 0.02em;
}

.login-brand-identity__copy small {
  margin-top: 5px;
  color: #7c8aa6;
  font-family: "Cascadia Code", "SFMono-Regular", Consolas, monospace;
  font-size: 8px;
  font-weight: 650;
  letter-spacing: 0.12em;
}

:global(html.dark .login-brand-identity__copy strong) {
  color: #edf4ff;
}

:global(html.dark .login-brand-identity__copy small) {
  color: #7788a6;
}

@media (max-width: 560px) {
  .login-brand-identity__mark {
    width: 38px;
    height: 38px;
    flex-basis: 38px;
  }

  .login-brand-identity__copy strong {
    font-size: 20px;
  }

  .login-brand-identity__copy small {
    display: none;
  }
}
</style>
