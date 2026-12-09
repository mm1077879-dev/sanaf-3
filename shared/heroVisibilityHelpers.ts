export type CmsLoadState = 'loading' | 'loaded' | 'error';

export interface SlideshowStatus {
  state: CmsLoadState;
  hasActiveSlides: boolean;
}

export const INITIAL_SLIDESHOW_STATUS: SlideshowStatus = {
  state: 'loading',
  hasActiveSlides: false,
};

export function shouldRenderLegacyCartHero(
  slideshow: SlideshowStatus,
  bannerState: CmsLoadState,
  banner: { isEnabled?: boolean } | null | undefined
): boolean {
  if (slideshow.state !== 'loaded' || slideshow.hasActiveSlides) return false;
  if (bannerState !== 'loaded' || !banner) return false;
  return banner.isEnabled !== false;
}

export function shouldRenderLegacyCheckoutHero(
  slideshow: SlideshowStatus,
  bannerState: CmsLoadState,
  banner: { enabled?: boolean } | null | undefined
): boolean {
  if (slideshow.state !== 'loaded' || slideshow.hasActiveSlides) return false;
  if (bannerState !== 'loaded' || !banner) return false;
  return banner.enabled !== false;
}

export function shouldRenderLegacyWishlistHero(
  slideshow: SlideshowStatus,
  wishlistCmsState: CmsLoadState,
  activeSlidesCount: number
): boolean {
  if (slideshow.state !== 'loaded' || slideshow.hasActiveSlides) return false;
  if (wishlistCmsState !== 'loaded') return false;
  return activeSlidesCount > 0;
}

export function shouldRenderLegacyHomepageHero(
  slideshow: SlideshowStatus,
  bannersState: CmsLoadState,
  hasDynamicTopSlider: boolean,
  cmsState: CmsLoadState,
  activeHeroSlidesCount: number
): boolean {
  if (slideshow.state !== 'loaded' || slideshow.hasActiveSlides) return false;
  if (bannersState !== 'loaded' || hasDynamicTopSlider) return false;
  if (cmsState !== 'loaded') return false;
  return activeHeroSlidesCount > 0;
}

export function shouldRenderSrOnlyPageHeading(
  slideshow: SlideshowStatus,
  otherStates: CmsLoadState[],
  hasVisibleHero: boolean
): boolean {
  if (hasVisibleHero) return false;
  if (slideshow.state === 'loading' || slideshow.hasActiveSlides) return false;
  return otherStates.every((state) => state !== 'loading');
}
