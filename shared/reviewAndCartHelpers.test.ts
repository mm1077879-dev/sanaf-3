import assert from 'node:assert/strict';
import test from 'node:test';
import {
  countWords,
  formatReviewPreview,
  MAX_REVIEW_CHARS,
  MAX_REVIEW_WORDS,
  MIN_REVIEW_CHARS,
  validateReviewComment,
} from './productDetailHelpers.ts';
import cartReducer, {
  addGuestCartItem,
  clearGuestCart,
  setCartDrawerOpen,
} from '../src/features/cart/cartSlice.ts';
import {
  CART_FLY_ARRIVED_EVENT,
  computeCartFlyTransform,
  triggerProductCartFly,
} from '../src/lib/cartFly.ts';

function makeWords(count: number, prefix = 'word'): string {
  return Array.from({ length: count }, (_, idx) => `${prefix}${idx + 1}`).join(' ');
}

test('formatReviewPreview handles 20, 50, 100, and 500-word reviews without mutating original text', () => {
  const review20 = makeWords(20);
  const res20 = formatReviewPreview(review20, 50);
  assert.equal(res20.isTruncated, false);
  assert.equal(res20.wordCount, 20);
  assert.equal(res20.preview, review20);

  const review50 = makeWords(50);
  const res50 = formatReviewPreview(review50, 50);
  assert.equal(res50.isTruncated, false);
  assert.equal(res50.wordCount, 50);
  assert.equal(res50.preview, review50);

  const review100 = makeWords(100);
  const copyBefore100 = `${review100}`;
  const res100 = formatReviewPreview(review100, 50);
  assert.equal(res100.isTruncated, true);
  assert.equal(res100.wordCount, 100);
  assert.equal(res100.preview.endsWith('...'), true);
  assert.equal(res100.preview.slice(0, -3).trim().split(/\s+/).length, 50);
  assert.equal(review100, copyBefore100);

  const review500 = makeWords(500);
  const res500 = formatReviewPreview(review500, 50);
  assert.equal(res500.isTruncated, true);
  assert.equal(res500.wordCount, 500);
  assert.equal(res500.preview.slice(0, -3).trim().split(/\s+/).length, 50);
});

test('formatReviewPreview preserves Bengali and mixed English Unicode sequences cleanly', () => {
  const banglaWords = [
    'অসাধারণ',
    'মানের',
    'পণ্য,',
    'ডেলিভারি',
    'খুবই',
    'দ্রুত',
    'ছিল।',
    'সাউন্ড',
    'কোয়ালিটি',
    'এবং',
    'বিল্ড',
    'ফিনিশিং',
    'সত্যিই',
    'প্রিমিয়াম।',
    'দাম',
    'অনুযায়ী',
    'সেরা',
    'পছন্দ',
    'হয়েছে,',
    'সবাইকে',
    'রিকমেন্ড',
    'করছি।',
    'ব্যাটারি',
    'ব্যাকআপ',
    'অনেক',
    'ভালো',
    'এবং',
    'আরামদায়ক',
    'ফিট।',
    'একদম',
    'অরিজিনাল',
    'প্রোডাক্ট',
    'প্যাকেজিংও',
    'দারুণ',
    'ছিল।',
    'পুনরায়',
    'অর্ডার',
    'করব',
    'অবশ্যই',
    'ধন্যবাদ',
    'টিম',
    'নোভারা',
    'কমার্সকে',
    'এত',
    'সুন্দর',
    'সার্ভিস',
    'দেওয়ার',
    'জন্য',
    'সবসময়',
    'পাশে',
    'থাকুন',
    'ভবিষ্যতেও',
    'আরও',
    'কিনব।',
  ].join(' ');

  const mixed = `Best value product!\n\n${banglaWords}`;
  const res = formatReviewPreview(mixed, 50);

  assert.equal(res.isTruncated, true);
  assert.equal(res.wordCount, 57);
  // Ensure truncation does not introduce replacement chars (\uFFFD) and ends cleanly after ellipsis
  assert.equal(res.preview.includes('\uFFFD'), false);
  assert.equal(res.preview.endsWith('...'), true);
  assert.ok(res.preview.startsWith('Best value product!\n\nঅসাধারণ'));
});

test('computeCartFlyTransform calculates vector and bounded scale toward responsive target', () => {
  const transform = computeCartFlyTransform(
    { left: 100, top: 500, width: 200, height: 200 },
    { left: 1200, top: 20, width: 40, height: 40 }
  );
  // Source center (200, 600) -> Target center (1220, 40)
  assert.equal(transform.deltaX, 1020);
  assert.equal(transform.deltaY, -560);
  assert.ok(transform.targetScale >= 0.14 && transform.targetScale <= 0.28);
});

test('cartSlice keeps drawer closed on addGuestCartItem, handles rapid clicks & stock caps, and preserves explicit open', () => {
  let state = cartReducer(undefined, clearGuestCart());
  assert.equal(state.drawerOpen, false);

  const sampleItem = {
    productId: 'prod-1',
    variantId: null,
    slug: 'sony-xm5',
    sku: 'SONY-XM5',
    name: 'Sony WH-1000XM5',
    variantTitle: null,
    selectedOptions: {},
    imageUrl: '/assets/sony.png',
    quantity: 1,
    unitPrice: 35000,
    originalPrice: 40000,
    availableStock: 3,
    lowStockThreshold: 2,
    allowBackorders: false,
    maxOrderQuantity: 2,
    ratingAverage: 4.9,
    ratingCount: 12,
    codEligible: true,
  };

  state = cartReducer(state, addGuestCartItem(sampleItem));
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].quantity, 1);
  assert.equal(state.drawerOpen, false);

  // Rapid repeated clicks increment quantity up to cap without duplicate cart lines
  state = cartReducer(state, addGuestCartItem(sampleItem));
  state = cartReducer(state, addGuestCartItem(sampleItem));
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].quantity, 2);
  assert.equal(state.drawerOpen, false);

  // Explicit Open Cart still works
  state = cartReducer(state, setCartDrawerOpen(true));
  assert.equal(state.drawerOpen, true);

  // add_if_absent preserves existing item without incrementing quantity; set overwrites exact quantity bounded by stock cap
  state = cartReducer(state, clearGuestCart());
  state = cartReducer(state, addGuestCartItem({ ...sampleItem, mode: 'add_if_absent' }));
  state = cartReducer(state, addGuestCartItem({ ...sampleItem, mode: 'add_if_absent' }));
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].quantity, 1);

  state = cartReducer(state, addGuestCartItem({ ...sampleItem, quantity: 2, mode: 'set' }));
  assert.equal(state.items[0].quantity, 2);
});

test('triggerProductCartFly handles missing DOM/images gracefully and respects prefers-reduced-motion', () => {
  // Without DOM, gracefully no-ops and returns false
  assert.equal(triggerProductCartFly({ imageUrl: 'https://cdn.example/a.jpg' }), false);

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevCustomEvent = globalThis.CustomEvent;

  try {
    let arrivedEvents = 0;
    const appendedNodes: Array<{ remove: () => void; style: Record<string, string> }> = [];
    const targetButton = {
      getBoundingClientRect: () => ({ left: 1000, top: 20, width: 40, height: 40 }),
    };

    class FakeCustomEvent {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    }

    (globalThis as unknown as Record<string, unknown>).CustomEvent = FakeCustomEvent;
    (globalThis as unknown as Record<string, unknown>).window = {
      matchMedia: () => ({ matches: true }),
      dispatchEvent: (ev: { type: string }) => {
        if (ev.type === CART_FLY_ARRIVED_EVENT) arrivedEvents += 1;
        return true;
      },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      requestAnimationFrame: (cb: () => void) => cb(),
    };
    (globalThis as unknown as Record<string, unknown>).document = {
      querySelectorAll: () => [targetButton],
      querySelector: () => null,
      createElement: () => {
        const node = {
          src: '',
          alt: '',
          referrerPolicy: '',
          style: {} as Record<string, string>,
          setAttribute: () => {},
          remove: () => {},
        };
        return node;
      },
      body: {
        appendChild: (n: { remove: () => void; style: Record<string, string> }) => {
          appendedNodes.push(n);
        },
      },
    };

    // Reduced motion enabled: skips flying image clone, still emits arrival feedback
    const ranFullFly = triggerProductCartFly({
      sourceRect: { left: 100, top: 400, width: 150, height: 150 },
      imageUrl: 'https://cdn.example/product.jpg',
    });
    assert.equal(ranFullFly, false);
    assert.equal(appendedNodes.length, 0);
    assert.equal(arrivedEvents, 1);

    // Reduced motion disabled + missing source image: gracefully skips clone without error
    (globalThis.window as unknown as { matchMedia: () => { matches: boolean } }).matchMedia = () => ({
      matches: false,
    });
    const ranWithoutImg = triggerProductCartFly({ sourceRect: null, imageUrl: '' });
    assert.equal(ranWithoutImg, false);
    assert.equal(appendedNodes.length, 0);
    assert.equal(arrivedEvents, 2);

    // Reduced motion disabled + valid source rect & image: creates clone and cleans up on animation finish
    const animHooks: { onfinish: (() => void) | null } = { onfinish: null };
    (globalThis.document as unknown as { createElement: () => Record<string, unknown> }).createElement = () => {
      let removed = false;
      const node = {
        src: '',
        alt: '',
        referrerPolicy: '',
        style: {} as Record<string, string>,
        removed: () => removed,
        setAttribute: () => {},
        remove: () => {
          removed = true;
        },
        animate: () => {
          const anim = {
            set onfinish(fn: (() => void) | null) {
              animHooks.onfinish = fn;
            },
            oncancel: null,
          };
          return anim;
        },
      };
      return node;
    };

    const ranWithImg = triggerProductCartFly({
      sourceRect: { left: 100, top: 400, width: 150, height: 150 },
      imageUrl: 'https://cdn.example/product.jpg',
    });
    assert.equal(ranWithImg, true);
    assert.equal(appendedNodes.length, 1);
    const clonedNode = appendedNodes[0] as unknown as { removed: () => boolean };
    assert.equal(clonedNode.removed(), false);
    assert.ok(animHooks.onfinish);
    animHooks.onfinish();
    assert.equal(clonedNode.removed(), true);
  } finally {
    (globalThis as unknown as { window: unknown }).window = prevWindow;
    (globalThis as unknown as { document: unknown }).document = prevDocument;
    (globalThis as unknown as { CustomEvent: unknown }).CustomEvent = prevCustomEvent;
  }
});

test('countWords & validateReviewComment enforce genuine 500-word Unicode-safe boundaries', () => {
  assert.equal(countWords(''), 0);
  assert.equal(countWords('   \t\n  '), 0);
  assert.equal(countWords('one\t\ttwo\n\nthree   four!'), 4);
  assert.equal(
    countWords('অসাধারণ   মানের\tপণ্য\nডেলিভারি খুবই দ্রুত ছিল।'),
    7
  );

  // Whitespace-only & short reviews rejected cleanly
  assert.equal(validateReviewComment('   \n\t   ').valid, false);
  assert.equal(validateReviewComment('Too short').valid, false);
  assert.equal(validateReviewComment(null).valid, false);

  // Exact 500 English words (> 1500 characters) is accepted
  const fiveHundredWords = Array.from({ length: MAX_REVIEW_WORDS }, (_, i) => `good${i + 1}`).join(' ');
  assert.ok(fiveHundredWords.length > 1500 && fiveHundredWords.length <= MAX_REVIEW_CHARS);
  const ok500 = validateReviewComment(`   ${fiveHundredWords}   `);
  assert.equal(ok500.valid, true);
  assert.equal(ok500.wordCount, MAX_REVIEW_WORDS);
  assert.equal(ok500.trimmed, fiveHundredWords);

  // 501 words rejected
  const over500 = validateReviewComment(`${fiveHundredWords} extra`);
  assert.equal(over500.valid, false);
  assert.equal(over500.wordCount, 501);
  assert.ok(over500.error?.includes('500 words'));

  // Exact 500 Bengali words accepted; 501 rejected
  const bangla500 = Array.from({ length: 500 }, (_, i) => `মানসম্মত${i + 1}`).join(' ');
  assert.equal(validateReviewComment(bangla500).valid, true);
  assert.equal(validateReviewComment(`${bangla500} অতিরিক্ত`).valid, false);

  // Storage cap safety (MAX_REVIEW_CHARS = 6000, MIN_REVIEW_CHARS = 10)
  assert.equal(MIN_REVIEW_CHARS, 10);
  assert.equal(MAX_REVIEW_CHARS, 6000);
  assert.equal(validateReviewComment('x'.repeat(MAX_REVIEW_CHARS + 1)).valid, false);
});

test('formatReviewPreview defaults to 20 words and appends ellipsis only when truncated', () => {
  const exact20 = makeWords(20);
  const resExact = formatReviewPreview(exact20);
  assert.equal(resExact.isTruncated, false);
  assert.equal(resExact.wordCount, 20);
  assert.equal(resExact.preview, exact20);

  const twentyOne = `${exact20}, word21.`;
  const res21 = formatReviewPreview(twentyOne);
  assert.equal(res21.isTruncated, true);
  assert.equal(res21.wordCount, 21);
  assert.equal(res21.preview, `${exact20}...`);

  // Bengali 21 words defaults to 20 words + ellipsis without breaking Unicode characters
  const bn21 = Array.from({ length: 21 }, (_, i) => `অসাধারণ_${i + 1}`).join(' ');
  const resBn = formatReviewPreview(bn21);
  assert.equal(resBn.isTruncated, true);
  assert.equal(resBn.wordCount, 21);
  assert.equal(resBn.preview.includes('\uFFFD'), false);
  assert.equal(resBn.preview.endsWith('অসাধারণ_20...'), true);
});

