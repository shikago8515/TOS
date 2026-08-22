import { readonly, ref, type DeepReadonly, type Ref } from 'vue'

const passwordFormRequestVersion = ref(0)
let consumedPasswordFormRequestVersion = 0

export function requestProfilePasswordForm(): number {
  passwordFormRequestVersion.value += 1
  return passwordFormRequestVersion.value
}

export function useProfilePasswordFormRequest(): DeepReadonly<Ref<number>> {
  return readonly(passwordFormRequestVersion)
}

export function consumeProfilePasswordFormRequest(requestVersion: number): boolean {
  if (requestVersion <= consumedPasswordFormRequestVersion) return false
  consumedPasswordFormRequestVersion = requestVersion
  return true
}
