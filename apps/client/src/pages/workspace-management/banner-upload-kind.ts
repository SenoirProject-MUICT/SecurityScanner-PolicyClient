import type { PictureKind } from '@/components/picture-upload/picture-upload-window'

/** The minimum size a banner picture must have. One shared object so an effect that depends on it stays stable. */
export const BANNER_MINIMUM = { width: 600, height: 260 }

/** Zentra saves the wide picture up to 1200 wide and the small one at 192 × 192, so up to twice that is sent. */
export function workspaceBannerKind(t: (key: string) => string): PictureKind {
  return {
    title: t('workspace.bannerUpload.title'),
    saveLabel: t('workspace.bannerUpload.saveLabel'),
    minimum: BANNER_MINIMUM,
    className: 'pic-banner',
    frames: [
      { key: 'wide', name: t('workspace.bannerUpload.wideName'), label: t('workspace.bannerUpload.wideLabel'), shownOn: t('workspace.bannerUpload.wideShown'), shape: 'rect', margin: { desktop: 20, phone: 8 }, output: { width: 2400, height: 1050 }, sharp: { width: 600, height: 260 } },
      { key: 'icon', name: t('workspace.bannerUpload.smallName'), label: t('workspace.bannerUpload.smallLabel'), shownOn: t('workspace.bannerUpload.smallShown'), shape: 'square', follows: 'wide', margin: { desktop: 8, phone: 7 }, output: { width: 384, height: 384 }, sharp: { width: 192, height: 192 } },
    ],
  }
}
