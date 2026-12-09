import assert from 'node:assert/strict';
import test from 'node:test';
import {
  INITIAL_SLIDESHOW_STATUS,
  shouldRenderLegacyCartHero,
  shouldRenderLegacyCheckoutHero,
  shouldRenderLegacyHomepageHero,
  shouldRenderLegacyWishlistHero,
  shouldRenderSrOnlyPageHeading,
} from './heroVisibilityHelpers.ts';

test('never renders legacy CartHeroBanner while slideshow or cart banner is loading or on error', () => {
  const activeBanner = { isEnabled: true };

  // Scenario A/initial load: slideshow loading -> must NOT flash CartHeroBanner
  assert.equal(shouldRenderLegacyCartHero(INITIAL_SLIDESHOW_STATUS, 'loaded', activeBanner), false);
  // Cart banner still loading -> must NOT render CartHeroBanner
  assert.equal(
    shouldRenderLegacyCartHero({ state: 'loaded', hasActiveSlides: false }, 'loading', activeBanner),
    false
  );
  // Slideshow API error -> must NOT guess and flash legacy fallback
  assert.equal(
    shouldRenderLegacyCartHero({ state: 'error', hasActiveSlides: false }, 'loaded', activeBanner),
    false
  );
  // Scenario A: PageSlideshow active -> legacy suppressed
  assert.equal(
    shouldRenderLegacyCartHero({ state: 'loaded', hasActiveSlides: true }, 'loaded', activeBanner),
    false
  );
  // Scenario C: Neither active (banner is null or disabled) -> nothing rendered
  assert.equal(
    shouldRenderLegacyCartHero({ state: 'loaded', hasActiveSlides: false }, 'loaded', null),
    false
  );
  assert.equal(
    shouldRenderLegacyCartHero(
      { state: 'loaded', hasActiveSlides: false },
      'loaded',
      { isEnabled: false }
    ),
    false
  );
  // Scenario B: PageSlideshow disabled AND Admin CartHeroBanner active -> render legacy
  assert.equal(
    shouldRenderLegacyCartHero({ state: 'loaded', hasActiveSlides: false }, 'loaded', activeBanner),
    true
  );
});

test('never renders legacy CheckoutHeroBanner while loading, disabled, errored, or when slideshow is active', () => {
  assert.equal(
    shouldRenderLegacyCheckoutHero(INITIAL_SLIDESHOW_STATUS, 'loaded', { enabled: true }),
    false
  );
  assert.equal(
    shouldRenderLegacyCheckoutHero({ state: 'loaded', hasActiveSlides: false }, 'loading', { enabled: true }),
    false
  );
  assert.equal(
    shouldRenderLegacyCheckoutHero({ state: 'loaded', hasActiveSlides: true }, 'loaded', { enabled: true }),
    false
  );
  assert.equal(
    shouldRenderLegacyCheckoutHero({ state: 'loaded', hasActiveSlides: false }, 'loaded', null),
    false
  );
  assert.equal(
    shouldRenderLegacyCheckoutHero({ state: 'loaded', hasActiveSlides: false }, 'loaded', { enabled: false }),
    false
  );
  assert.equal(
    shouldRenderLegacyCheckoutHero({ state: 'error', hasActiveSlides: false }, 'loaded', { enabled: true }),
    false
  );
  assert.equal(
    shouldRenderLegacyCheckoutHero({ state: 'loaded', hasActiveSlides: false }, 'loaded', { enabled: true }),
    true
  );
});

test('never renders legacy WishlistHeroSlideshow while loading, errored, empty, or when PageSlideshow is active', () => {
  assert.equal(shouldRenderLegacyWishlistHero(INITIAL_SLIDESHOW_STATUS, 'loaded', 2), false);
  assert.equal(
    shouldRenderLegacyWishlistHero({ state: 'loaded', hasActiveSlides: false }, 'loading', 2),
    false
  );
  assert.equal(
    shouldRenderLegacyWishlistHero({ state: 'loaded', hasActiveSlides: true }, 'loaded', 2),
    false
  );
  assert.equal(
    shouldRenderLegacyWishlistHero({ state: 'loaded', hasActiveSlides: false }, 'loaded', 0),
    false
  );
  assert.equal(
    shouldRenderLegacyWishlistHero({ state: 'loaded', hasActiveSlides: false }, 'error', 2),
    false
  );
  assert.equal(
    shouldRenderLegacyWishlistHero({ state: 'loaded', hasActiveSlides: false }, 'loaded', 2),
    true
  );
});

test('never renders legacy Homepage hero until slideshow, dynamic banners, and CMS shell all settle', () => {
  assert.equal(
    shouldRenderLegacyHomepageHero(INITIAL_SLIDESHOW_STATUS, 'loaded', false, 'loaded', 2),
    false
  );
  assert.equal(
    shouldRenderLegacyHomepageHero({ state: 'loaded', hasActiveSlides: false }, 'loading', false, 'loaded', 2),
    false
  );
  assert.equal(
    shouldRenderLegacyHomepageHero({ state: 'loaded', hasActiveSlides: false }, 'loaded', false, 'loading', 2),
    false
  );
  assert.equal(
    shouldRenderLegacyHomepageHero({ state: 'loaded', hasActiveSlides: true }, 'loaded', false, 'loaded', 2),
    false
  );
  assert.equal(
    shouldRenderLegacyHomepageHero({ state: 'loaded', hasActiveSlides: false }, 'loaded', true, 'loaded', 2),
    false
  );
  assert.equal(
    shouldRenderLegacyHomepageHero({ state: 'loaded', hasActiveSlides: false }, 'loaded', false, 'loaded', 0),
    false
  );
  assert.equal(
    shouldRenderLegacyHomepageHero({ state: 'loaded', hasActiveSlides: false }, 'loaded', false, 'loaded', 2),
    true
  );
});

test('renders accessible sr-only page heading only after all hero sources settle without visible hero', () => {
  assert.equal(shouldRenderSrOnlyPageHeading(INITIAL_SLIDESHOW_STATUS, ['loaded'], false), false);
  assert.equal(
    shouldRenderSrOnlyPageHeading({ state: 'loaded', hasActiveSlides: false }, ['loading'], false),
    false
  );
  assert.equal(
    shouldRenderSrOnlyPageHeading({ state: 'loaded', hasActiveSlides: true }, ['loaded'], false),
    false
  );
  assert.equal(
    shouldRenderSrOnlyPageHeading({ state: 'loaded', hasActiveSlides: false }, ['loaded'], true),
    false
  );
  assert.equal(
    shouldRenderSrOnlyPageHeading({ state: 'loaded', hasActiveSlides: false }, ['loaded'], false),
    true
  );
  assert.equal(
    shouldRenderSrOnlyPageHeading({ state: 'error', hasActiveSlides: false }, ['error'], false),
    true
  );
});
