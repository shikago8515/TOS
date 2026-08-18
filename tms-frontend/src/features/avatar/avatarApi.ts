import {
  ControlPlaneHttpError,
  requestControlPlaneBlob,
  requestControlPlaneJson,
  uploadControlPlaneBlob,
} from '../../shared/api/controlPlaneClient'

export const maximumAvatarBytes = 3 * 1024 * 1024
export const acceptedAvatarTypes = ['image/png', 'image/jpeg', 'image/webp'] as const
export const avatarFileAccept = 'image/png,image/jpeg,image/jpg,image/pjpeg,image/webp,.jpg,.jpeg'
type AcceptedAvatarType = typeof acceptedAvatarTypes[number]

export async function fetchCurrentAvatar(): Promise<Blob | null> {
  try {
    return await requestControlPlaneBlob({ path: '/api/v1/profile/avatar' })
  } catch (error) {
    if (error instanceof ControlPlaneHttpError && error.status === 404) return null
    throw error
  }
}

/** 管理端读取指定账号头像；头像仍通过身份服务鉴权，不暴露 MinIO 地址。 */
export async function fetchIdentityUserAvatar(userId: string): Promise<Blob | null> {
  const normalizedUserId = userId.trim()
  if (!normalizedUserId) return null
  try {
    return await requestControlPlaneBlob({
      path: `/api/v1/admin/users/${encodeURIComponent(normalizedUserId)}/avatar`,
    })
  } catch (error) {
    if (error instanceof ControlPlaneHttpError && error.status === 404) return null
    throw error
  }
}

export async function uploadCurrentAvatar(
  file: File,
  onProgress?: (percentage: number) => void,
): Promise<void> {
  validateAvatarFile(file)
  const detectedType = await detectAvatarMimeType(file)
  if (!detectedType) throw new Error('图片实际格式仅支持 PNG、JPG、JPEG 或 WebP。')
  const uploadBlob = file.type.trim().toLowerCase() === detectedType
    ? file
    : new Blob([file], { type: detectedType })
  await uploadControlPlaneBlob({
    path: '/api/v1/profile/avatar',
    blob: uploadBlob,
    onProgress,
  })
}

export async function removeCurrentAvatar(): Promise<void> {
  await requestControlPlaneJson<void>({
    method: 'DELETE',
    path: '/api/v1/profile/avatar',
  })
}

export function validateAvatarFile(file: File): void {
  const normalizedType = normalizeAvatarMimeType(file)
  if (!acceptedAvatarTypes.includes(normalizedType as typeof acceptedAvatarTypes[number])) {
    throw new Error('头像仅支持 PNG、JPG、JPEG 或 WebP 图片。')
  }
  if (file.size <= 0) throw new Error('请选择有效的头像图片。')
  if (file.size > maximumAvatarBytes) throw new Error('头像文件不能超过 3 MB。')
}

export function normalizeAvatarMimeType(file: Pick<File, 'name' | 'type'>): string {
  const declaredType = file.type.trim().toLowerCase()
  if (declaredType === 'image/jpg' || declaredType === 'image/pjpeg') return 'image/jpeg'
  if (!declaredType || declaredType === 'application/octet-stream') {
    const extension = file.name.trim().toLowerCase().split('.').pop()
    if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg'
  }
  return declaredType
}

export async function detectAvatarMimeType(file: Blob): Promise<AcceptedAvatarType | null> {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 12
    && matchesAscii(bytes, 0, 'RIFF') && matchesAscii(bytes, 8, 'WEBP')) {
    return 'image/webp'
  }
  return null
}

function matchesAscii(bytes: Uint8Array, offset: number, expected: string): boolean {
  return Array.from(expected).every((character, index) => bytes[offset + index] === character.charCodeAt(0))
}
