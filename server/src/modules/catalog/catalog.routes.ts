import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { z } from 'zod';
import { resolveEffectiveUnitPrice } from '../../../../shared/pricing.ts';
import { parseSafeProductVideoUrl } from '../../../../shared/productDetailHelpers.ts';
import { userHasEffectivePermission } from '../../services/rbac.service.ts';
import {
  escapeRegex,
  isSafeDestinationUrl,
  parseCsvLine,
  sanitizeCsvCell,
} from '../../../../shared/security.ts';
import { calculateAvailableProductStock } from '../../../../shared/wishlistHelpers.ts';
import { requireDatabase } from '../../database/connection.ts';
import {
  optionalAuth,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../../middleware/auth.middleware.ts';
import { asyncHandler } from '../../middleware/error.middleware.ts';
import { recordAuditLog } from '../../services/audit.service.ts';
import { destroyCloudinaryAssetIfUnused } from '../../services/cloudinary.service.ts';
import {
  AttributeGroupModel,
  BrandModel,
  CategoryModel,
  CollectionModel,
  computeMaterializedProductFields,
  ProductModel,
} from './catalog.model.ts';
import { InventoryMovementModel } from '../inventory/inventory.model.ts';
import { OrderModel } from '../orders/order.model.ts';
import { ProductQuestionModel } from '../reviews/qa.model.ts';
import { invalidateNavigationCache } from '../navigation/navigation.cache.ts';
import { clearAllSearchCaches, executeSmartSearch } from '../search/search.service.ts';
import {
  getCachedSearch,
  getSearchCacheKey,
  setCachedSearch,
} from '../search/search.cache.ts';
import {
  buildCatalogCursorFromProduct,
  buildMongoKeysetCondition,
  clampCatalogPageSize,
  decodeCatalogCursor,
  getMongoSortSpec,
  normalizeCatalogSortMode,
} from '../../../../shared/paginationHelpers.ts';
import {
  buildExpandedQuery,
  generateProductSlug,
  normalizeSearchText,
} from '../../../../shared/searchHelpers.ts';
import {
  computeProductSearchFields,
  loadActiveSearchSynonyms,
  resolveProductSearchRefs,
  syncProductsForBrand,
  syncProductsForCategory,
} from './productSearchIndex.ts';
import { toPatchSchema } from '../../utils/zodPartial.ts';
import { SearchConfigModel } from '../search/search.model.ts';

const router = Router();
router.use(requireDatabase);

const publicCatalogSearchLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Math.max(20, Number(process.env.SEARCH_RATE_LIMIT_MAX || 180)),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many search requests. Please wait a moment and try again.' },
});

const publicCatalogListLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Math.max(100, Number(process.env.CATALOG_LIST_RATE_LIMIT_MAX || 400)),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many catalog requests. Please slow down and try again.' },
});

function parseCatalogStrictNumber(raw: unknown, field: string, maxVal?: number): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw Object.assign(new Error(`Invalid ${field} parameter.`), { statusCode: 400 });
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || (maxVal !== undefined && n > maxVal)) {
    throw Object.assign(new Error(`Invalid ${field} parameter.`), { statusCode: 400 });
  }
  return n;
}

function parseCatalogStrictPositiveInt(raw: unknown, field: string): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw Object.assign(new Error(`Invalid ${field} parameter.`), { statusCode: 400 });
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw Object.assign(new Error(`Invalid ${field} parameter.`), { statusCode: 400 });
  }
  return n;
}

async function hasCatalogMaterializedFilterCoverage(): Promise<boolean> {
  if (!mongoose.connection?.db) return false;
  const cacheKey = getSearchCacheKey('mat_filter_coverage');
  const cached = getCachedSearch<boolean>(cacheKey);
  if (cached !== null) return cached;
  try {
    const missing = await ProductModel.exists({ effectivePrice: { $exists: false } });
    const covered = !missing;
    setCachedSearch(cacheKey, covered, 60 * 1000);
    return covered;
  } catch {
    return false;
  }
}

router.use((req, res, next) => {
  if (req.method !== 'GET' && req.path.startsWith('/admin')) {
    res.on('finish', () => {
      if (res.statusCode < 400) {
        invalidateNavigationCache();
        clearAllSearchCaches();
      }
    });
  }
  next();
});

const assetSchema = z.object({
  publicId: z.string().min(1),
  url: z
    .string()
    .trim()
    .min(1)
    .refine((v) => isSafeDestinationUrl(v, { allowRelative: true }), 'Invalid media asset URL'),
  width: z.number().optional(),
  height: z.number().optional(),
  format: z.string().optional(),
  alt: z.string().optional(),
});

const specificationGroupSchema = z.object({
  groupTitle: z.string().trim().min(1).max(80),
  items: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(80),
        value: z.string().trim().min(1).max(300),
      })
    )
    .default([]),
});

const variantInputSchema = z.object({
  _id: z.string().optional(),
  sku: z.string().trim().min(2).max(60),
  title: z.string().trim().min(1).max(100),
  options: z.record(z.string(), z.string()).default({}),
  price: z.number().min(0).nullable().optional(),
  stockOnHand: z.number().int().min(0).default(0),
  lowStockThreshold: z.number().int().min(0).default(5),
  image: assetSchema.nullable().optional(),
  isActive: z.boolean().default(true),
});

const productSchema = z.object({
  name: z.string().trim().min(2).max(160),
  slug: z.string().trim().max(180).toLowerCase().optional(),
  sku: z.string().trim().min(2).max(60).toUpperCase(),
  barcode: z.string().trim().max(60).optional(),
  brandId: z.string().nullable().optional(),
  categoryId: z.string().min(1),
  subcategoryId: z.string().nullable().optional(),
  categoryDomain: z
    .enum(['electronics', 'beauty', 'books', 'home_lifestyle', 'fashion', 'general'])
    .default('general'),
  shortDescription: z.string().trim().max(320).optional(),
  description: z.string().trim().min(10).max(8000),
  features: z.array(z.string().trim()).default([]),
  attributes: z.record(z.string(), z.string()).default({}),
  specificationGroups: z.array(specificationGroupSchema).default([]),
  bilingualKeywords: z.array(z.string().trim()).default([]),
  basePrice: z.number().min(0),
  purchasePrice: z.number().min(0).nullable().optional(),
  costPrice: z.number().min(0).nullable().optional(),
  salePrice: z.number().min(0).nullable().optional(),
  flashSalePrice: z.number().min(0).nullable().optional(),
  flashSaleStart: z.string().datetime().nullable().optional(),
  flashSaleEnd: z.string().datetime().nullable().optional(),
  stockOnHand: z.number().int().min(0).default(0),
  lowStockThreshold: z.number().int().min(0).default(5),
  allowBackorders: z.boolean().default(false),
  maxOrderQuantity: z.number().int().min(1).max(50).default(10),
  variants: z.array(variantInputSchema).default([]),
  images: z.array(assetSchema).default([]),
  videoUrl: z
    .string()
    .trim()
    .max(500)
    .refine(
      (val) => !val || parseSafeProductVideoUrl(val).valid,
      'Video URL must be a valid YouTube, Vimeo, or direct .mp4/.webm/.ogg video link.'
    )
    .optional(),
  videoThumbnail: assetSchema.nullable().optional(),
  status: z.enum(['draft', 'published', 'archived']).default('draft'),
  isFeatured: z.boolean().default(false),
  isBestSeller: z.boolean().default(false),
  isNewArrival: z.boolean().default(false),
  warrantyInfo: z.string().trim().max(500).optional(),
  returnPolicyInfo: z.string().trim().max(500).optional(),
  shippingInfo: z.string().trim().max(1000).optional(),
  deliveryNotes: z.string().trim().max(500).optional(),
  codEligible: z.boolean().default(true),
  relatedProductIds: z
    .array(z.string().trim().refine((id) => mongoose.Types.ObjectId.isValid(id), 'Invalid related product ID'))
    .max(12)
    .default([]),
  seoTitle: z.string().trim().max(140).optional(),
  seoDescription: z.string().trim().max(260).optional(),
  metaKeywords: z.array(z.string().trim()).default([]),
  canonicalUrl: z
    .string()
    .trim()
    .max(300)
    .refine(
      (val) => !val || isSafeDestinationUrl(val, { allowRelative: true, allowEmpty: true }),
      'Canonical URL must be a valid path or http(s) URL.'
    )
    .optional(),
  ogImage: assetSchema.nullable().optional(),
});

function computePricingAndStockFields(product: Record<string, unknown>) {
  const now = new Date();
  const basePrice = Number(product.basePrice || 0);
  const pricing = resolveEffectiveUnitPrice(
    {
      basePrice,
      salePrice: product.salePrice as number | null | undefined,
      flashSalePrice: product.flashSalePrice as number | null | undefined,
      flashSaleStart: product.flashSaleStart as Date | null | undefined,
      flashSaleEnd: product.flashSaleEnd as Date | null | undefined,
    },
    now
  );

  const variants = Array.isArray(product.variants)
    ? (product.variants as Array<{ isActive?: boolean; stockOnHand?: number; reservedStock?: number }>)
    : [];
  const totalAvailable = calculateAvailableProductStock({
    stockOnHand: Number(product.stockOnHand || 0),
    reservedStock: Number(product.reservedStock || 0),
    variants,
  });

  return {
    effectivePrice: pricing.unitPrice,
    originalPrice: pricing.originalPrice,
    discountPercent: pricing.discountPercent,
    isFlashSaleActive: pricing.isFlashSaleActive,
    availableStock: totalAvailable,
  };
}

export function formatProductForAdmin(product: Record<string, unknown>) {
  const computed = computePricingAndStockFields(product);
  const {
    searchTokens: _searchTokens,
    searchNormalizedText: _searchNormalizedText,
    nameBn: _deprecatedNameBn,
    __v: _v,
    ...adminProduct
  } = product;

  return {
    ...adminProduct,
    ...computed,
  };
}

export function formatProductForStorefront(product: Record<string, unknown>) {
  const computed = computePricingAndStockFields(product);
  const {
    searchTokens: _searchTokens,
    searchNormalizedText: _searchNormalizedText,
    nameBn: _deprecatedNameBn,
    purchasePrice: _purchasePrice,
    costPrice: _costPrice,
    backInStockSubscribers: _subscribers,
    __v: _v,
    ...publicProduct
  } = product;

  return {
    ...publicProduct,
    ...computed,
  };
}

// Public: Categories & Brands & Collections
router.get(
  '/categories',
  optionalAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const canViewAll =
      req.query.all === 'true' && (await userHasEffectivePermission(req.user, 'catalog:read'));
    const filter = canViewAll ? {} : { isActive: true };
    const categories = await CategoryModel.find(filter).sort({ displayOrder: 1, name: 1 }).lean();
    res.json({ categories });
  })
);

router.get(
  '/brands',
  optionalAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const canViewAll =
      req.query.all === 'true' && (await userHasEffectivePermission(req.user, 'catalog:read'));
    const filter = canViewAll ? {} : { isActive: true };
    const brands = await BrandModel.find(filter).sort({ name: 1 }).lean();
    res.json({ brands });
  })
);

router.get(
  '/collections',
  asyncHandler(async (_req, res) => {
    const rawCollections = await CollectionModel.find({ isActive: true })
      .sort({ displayOrder: 1 })
      .populate({ path: 'productIds', match: { status: 'published' } })
      .lean();
    const collections = rawCollections.map((col) => ({
      ...col,
      productIds: Array.isArray(col.productIds)
        ? col.productIds.map((p: unknown) =>
            p && typeof p === 'object' && '_id' in p
              ? formatProductForStorefront(p as Record<string, unknown>)
              : p
          )
        : [],
    }));
    res.json({ collections });
  })
);

// Public: Bounded Cross-Lingual Autocomplete Suggestions
router.get(
  '/search/suggestions',
  publicCatalogSearchLimiter,
  asyncHandler(async (req, res) => {
    if (req.query.q !== undefined && typeof req.query.q !== 'string') {
      res.status(400).json({ error: 'Invalid search query parameter.' });
      return;
    }
    if (typeof req.query.q === 'string' && req.query.q.length > 300) {
      res.status(400).json({ error: 'Search query exceeds maximum allowed length.' });
      return;
    }
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
    const requestedLimit = parseCatalogStrictPositiveInt(req.query.limit, 'limit') || 0;
    const result = await executeSmartSearch({
      q,
      mode: 'suggestions',
      limit: requestedLimit > 0 ? requestedLimit : undefined,
      logAnalytics: false,
    });

    res.json({
      suggestions: result.suggestions,
      popularSearches: result.popularSearches,
      total: result.total,
      queryMeta: result.queryMeta,
    });
  })
);

// Public: Product Listing, Category, Brand & Search Results with Cursor & Offset Pagination
router.get(
  '/products',
  publicCatalogListLimiter,
  optionalAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (req.query.q !== undefined && typeof req.query.q !== 'string') {
      res.status(400).json({ error: 'Invalid search query parameter.' });
      return;
    }
    if (typeof req.query.q === 'string' && req.query.q.length > 300) {
      res.status(400).json({ error: 'Search query exceeds maximum allowed length.' });
      return;
    }

    const cursorParam = typeof req.query.cursor === 'string' ? req.query.cursor.trim() : undefined;
    const page = parseCatalogStrictPositiveInt(req.query.page, 'page') || 1;
    const rawLimitParam = req.query.limit !== undefined && req.query.limit !== ''
      ? parseCatalogStrictPositiveInt(req.query.limit, 'limit')
      : undefined;
    const limit = clampCatalogPageSize(rawLimitParam ?? undefined, Boolean(cursorParam));
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
    const categorySlug = typeof req.query.category === 'string' ? req.query.category.trim().slice(0, 100) : '';
    const brandSlug = typeof req.query.brand === 'string' ? req.query.brand.trim().slice(0, 100) : '';
    const tab = typeof req.query.tab === 'string' ? req.query.tab : 'all';
    const minPrice = parseCatalogStrictNumber(req.query.minPrice, 'minPrice');
    const maxPrice = parseCatalogStrictNumber(req.query.maxPrice, 'maxPrice');
    if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
      res.status(400).json({ error: 'minPrice cannot exceed maxPrice.' });
      return;
    }
    const minRating = parseCatalogStrictNumber(req.query.minRating, 'minRating', 5);
    const inStockOnly = req.query.inStock === 'true';
    const onSaleOnly = req.query.onSale === 'true' || tab === 'on_sale';
    const featuredOnly = req.query.featured === 'true';
    const topRatedOnly = req.query.topRated === 'true' || tab === 'top_rated';
    const rawSort =
      typeof req.query.sort === 'string' && req.query.sort
        ? req.query.sort
        : tab === 'best_seller'
        ? 'best_selling'
        : tab === 'top_rated'
        ? 'top_rated'
        : tab === 'new_arrivals'
        ? 'newest'
        : q
        ? 'relevance'
        : 'featured';
    const sort = rawSort;
    const includeAllStatus =
      req.query.includeAll === 'true' &&
      (await userHasEffectivePermission(req.user, 'catalog:read'));

    if (q) {
      const smartResult = await executeSmartSearch({
        q,
        mode: 'products',
        page,
        limit,
        cursor: cursorParam,
        categorySlug,
        brandSlug,
        minPrice,
        maxPrice,
        minRating,
        inStockOnly,
        onSaleOnly,
        featuredOnly,
        topRatedOnly,
        sort,
        includeAllStatus,
        logAnalytics: true,
      });

      res.json({
        products: smartResult.products,
        total: smartResult.total,
        page: smartResult.page,
        totalPages: smartResult.totalPages,
        nextCursor: smartResult.nextCursor,
        hasMore: smartResult.hasMore,
        queryMeta: smartResult.queryMeta,
      });
      return;
    }

    const now = new Date();
    const filter: Record<string, unknown> = includeAllStatus ? {} : { status: 'published' };
    const andClauses: Record<string, unknown>[] = [];

    if (categorySlug) {
      const category = await CategoryModel.findOne({ slug: categorySlug }).lean();
      if (category) {
        const subCategories = await CategoryModel.find({ parentId: category._id }).select('_id').lean();
        const catIds = [category._id, ...subCategories.map((c) => c._id)];
        andClauses.push({ $or: [{ categoryId: { $in: catIds } }, { subcategoryId: { $in: catIds } }] });
      } else {
        res.json({ products: [], total: 0, page, totalPages: 0, nextCursor: null, hasMore: false });
        return;
      }
    }

    if (brandSlug) {
      const brand = await BrandModel.findOne({ slug: brandSlug }).lean();
      if (brand) {
        filter.brandId = brand._id;
      } else {
        res.json({ products: [], total: 0, page, totalPages: 0, nextCursor: null, hasMore: false });
        return;
      }
    }

    const useIndexedFilters = await hasCatalogMaterializedFilterCoverage();

    if (useIndexedFilters) {
      if (minPrice !== null && Number.isFinite(minPrice)) {
        andClauses.push({ effectivePrice: { $gte: minPrice } });
      }
      if (maxPrice !== null && Number.isFinite(maxPrice)) {
        andClauses.push({ effectivePrice: { $lte: maxPrice } });
      }
      if (minRating !== null && Number.isFinite(minRating)) {
        filter.ratingAverage = { $gte: minRating };
      }
      if (featuredOnly) {
        filter.isFeatured = true;
      }
      if (topRatedOnly) {
        filter.ratingCount = { $gt: 0 };
      }
      if (onSaleOnly) {
        filter.isOnSale = true;
      }
      if (inStockOnly) {
        filter.hasAvailableStock = true;
      }
    } else {
      const effectivePriceExpr = {
        $let: {
          vars: {
            flashActive: {
              $and: [
                { $ne: ['$flashSalePrice', null] },
                { $gt: ['$flashSalePrice', 0] },
                { $lt: ['$flashSalePrice', '$basePrice'] },
                { $or: [{ $eq: ['$flashSaleStart', null] }, { $lte: ['$flashSaleStart', now] }] },
                { $or: [{ $eq: ['$flashSaleEnd', null] }, { $gte: ['$flashSaleEnd', now] }] },
              ],
            },
            saleActive: {
              $and: [
                { $ne: ['$salePrice', null] },
                { $gt: ['$salePrice', 0] },
                { $lt: ['$salePrice', '$basePrice'] },
              ],
            },
          },
          in: {
            $cond: [
              '$$flashActive',
              '$flashSalePrice',
              { $cond: ['$$saleActive', '$salePrice', '$basePrice'] },
            ],
          },
        },
      };

      if (minPrice !== null && Number.isFinite(minPrice)) {
        andClauses.push({ $expr: { $gte: [effectivePriceExpr, minPrice] } });
      }
      if (maxPrice !== null && Number.isFinite(maxPrice)) {
        andClauses.push({ $expr: { $lte: [effectivePriceExpr, maxPrice] } });
      }
      if (minRating !== null && Number.isFinite(minRating)) {
        filter.ratingAverage = { $gte: minRating };
      }
      if (featuredOnly) {
        filter.isFeatured = true;
      }
      if (topRatedOnly) {
        filter.ratingCount = { $gt: 0 };
      }
      if (onSaleOnly) {
        andClauses.push({
          $or: [
            {
              $expr: {
                $and: [
                  { $ne: ['$salePrice', null] },
                  { $gt: ['$salePrice', 0] },
                  { $lt: ['$salePrice', '$basePrice'] },
                ],
              },
            },
            {
              flashSalePrice: { $ne: null, $gt: 0 },
              $and: [
                { $expr: { $lt: ['$flashSalePrice', '$basePrice'] } },
                { $or: [{ flashSaleStart: null }, { flashSaleStart: { $lte: now } }] },
                { $or: [{ flashSaleEnd: null }, { flashSaleEnd: { $gte: now } }] },
              ],
            },
          ],
        });
      }
      if (inStockOnly) {
        andClauses.push({
          $expr: {
            $let: {
              vars: {
                activeVariants: {
                  $filter: {
                    input: { $ifNull: ['$variants', []] },
                    as: 'v',
                    cond: { $ne: ['$$v.isActive', false] },
                  },
                },
              },
              in: {
                $cond: [
                  { $gt: [{ $size: '$$activeVariants' }, 0] },
                  {
                    $gt: [
                      {
                        $size: {
                          $filter: {
                            input: '$$activeVariants',
                            as: 'av',
                            cond: {
                              $gt: [
                                {
                                  $subtract: [
                                    { $ifNull: ['$$av.stockOnHand', 0] },
                                    { $ifNull: ['$$av.reservedStock', 0] },
                                  ],
                                },
                                0,
                              ],
                            },
                          },
                        },
                      },
                      0,
                    ],
                  },
                  {
                    $gt: [
                      {
                        $subtract: [
                          { $ifNull: ['$stockOnHand', 0] },
                          { $ifNull: ['$reservedStock', 0] },
                        ],
                      },
                      0,
                    ],
                  },
                ],
              },
            },
          },
        });
      }
    }

    const isBestSellerQuery = tab === 'best_seller' || sort === 'best_selling';
    let orderSalesMap = new Map<string, number>();

    if (isBestSellerQuery) {
      const salesCacheKey = getSearchCacheKey('best_seller_order_map');
      let cachedSales = getCachedSearch<Array<[string, number]>>(salesCacheKey);
      if (!cachedSales) {
        const aggregatedSales = await OrderModel.aggregate<{
          _id: mongoose.Types.ObjectId;
          totalUnits: number;
        }>([
          {
            $match: {
              orderStatus: { $in: ['confirmed', 'processing', 'packed', 'shipped', 'delivered'] },
              paymentStatus: { $ne: 'failed' },
            },
          },
          { $unwind: '$items' },
          {
            $group: {
              _id: '$items.productId',
              totalUnits: { $sum: '$items.quantity' },
            },
          },
          { $match: { totalUnits: { $gt: 0 } } },
          { $sort: { totalUnits: -1 } },
          { $limit: 200 },
        ]);
        cachedSales = aggregatedSales.map((row) => [String(row._id), Number(row.totalUnits || 0)]);
        setCachedSearch(salesCacheKey, cachedSales, 45 * 1000);
      }

      orderSalesMap = new Map(cachedSales);

      if (tab === 'best_seller') {
        const orderProductIds = cachedSales
          .map(([id]) => id)
          .filter((id) => mongoose.Types.ObjectId.isValid(id))
          .map((id) => new mongoose.Types.ObjectId(id));
        andClauses.push({
          $or: [
            { isBestSeller: true },
            { salesCount: { $gt: 0 } },
            ...(orderProductIds.length > 0 ? [{ _id: { $in: orderProductIds } }] : []),
          ],
        });
      }
    }

    if (andClauses.length > 0) {
      filter.$and = andClauses;
    }

    const sortMode = normalizeCatalogSortMode(sort, false);
    const sortStage = getMongoSortSpec(sortMode);
    const decodedCursor = cursorParam ? decodeCatalogCursor(cursorParam, sortMode) : null;

    const queryFilter: Record<string, unknown> = { ...filter };
    if (decodedCursor) {
      const keysetCondition = buildMongoKeysetCondition(
        decodedCursor,
        (id) => new mongoose.Types.ObjectId(id)
      );
      queryFilter.$and = [...andClauses, keysetCondition];
    }

    const countCacheKey = getSearchCacheKey(
      'catalog_count',
      JSON.stringify([
        categorySlug,
        brandSlug,
        tab,
        minPrice ?? '',
        maxPrice ?? '',
        minRating ?? '',
        inStockOnly,
        onSaleOnly,
        featuredOnly,
        topRatedOnly,
        includeAllStatus,
      ])
    );

    const cachedCount = decodedCursor ? getCachedSearch<number>(countCacheKey) : null;

    const skipOffset = decodedCursor ? 0 : (page - 1) * limit;
    let queryChain = ProductModel.find(queryFilter)
      .populate('brandId', 'name slug')
      .populate('categoryId', 'name slug nameBn')
      .populate('subcategoryId', 'name slug')
      .sort(sortStage);

    if (skipOffset > 0) {
      queryChain = queryChain.skip(skipOffset);
    }

    let finalQueryChain = queryChain.limit(limit + 1);
    if (typeof (finalQueryChain as unknown as { maxTimeMS?: (ms: number) => unknown }).maxTimeMS === 'function') {
      finalQueryChain = (finalQueryChain as unknown as { maxTimeMS: (ms: number) => typeof finalQueryChain }).maxTimeMS(3500);
    }

    const [docs, countedTotal] = await Promise.all([
      finalQueryChain.lean(),
      cachedCount !== null ? Promise.resolve(cachedCount) : ProductModel.countDocuments(filter),
    ]);

    if (cachedCount === null) {
      setCachedSearch(countCacheKey, countedTotal, 30 * 1000);
    }

    const rawList = docs as unknown as Record<string, unknown>[];
    const hasMore = rawList.length > limit;
    const pageDocs = (hasMore ? rawList.slice(0, limit) : rawList).map((obj) => {
      if (!isBestSellerQuery || orderSalesMap.size === 0) return obj;
      const effectiveUnits = Math.max(
        Number(obj.salesCount || 0),
        orderSalesMap.get(String(obj._id)) || 0
      );
      return effectiveUnits !== Number(obj.salesCount || 0)
        ? { ...obj, salesCount: effectiveUnits }
        : obj;
    });

    const nextCursor =
      hasMore && pageDocs.length > 0
        ? buildCatalogCursorFromProduct(pageDocs[pageDocs.length - 1], sortMode)
        : null;

    const total = countedTotal;
    const products = pageDocs.map((p) => formatProductForStorefront(p));

    res.json({
      products,
      total,
      page,
      totalPages: Math.ceil(total / limit),
      nextCursor,
      hasMore,
    });
  })
);

// Public: Batch fetch published products by IDs (used to hydrate guest wishlist)
router.post(
  '/products/by-ids',
  publicCatalogListLimiter,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      ids: z.array(z.string().trim().min(1)).max(100),
    });
    const parsed = schema.parse(req.body);
    const validIds = Array.from(
      new Set(parsed.ids.filter((id) => mongoose.Types.ObjectId.isValid(id)))
    );
    if (validIds.length === 0) {
      res.json({ products: [] });
      return;
    }

    const rawProducts = await ProductModel.find({
      _id: { $in: validIds },
      status: 'published',
    })
      .populate('brandId', 'name slug')
      .populate('categoryId', 'name slug nameBn')
      .lean();

    const byId = new Map(
      rawProducts.map((p) => [
        String(p._id),
        formatProductForStorefront(p as unknown as Record<string, unknown>),
      ])
    );

    const ordered = validIds
      .map((id) => byId.get(id))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));

    res.json({ products: ordered });
  })
);

function extractEntityIdString(ref: unknown): string | null {
  if (!ref) return null;
  if (typeof ref === 'object' && '_id' in ref) {
    const nested = (ref as { _id?: unknown })._id;
    return nested ? String(nested) : null;
  }
  const str = String(ref);
  return mongoose.Types.ObjectId.isValid(str) ? str : null;
}

function toObjectId(id: string): mongoose.Types.ObjectId {
  return new mongoose.Types.ObjectId(id);
}

function isDocAvailableForStorefront(doc: Record<string, unknown>): boolean {
  if (doc.allowBackorders === true) return true;
  const variants = Array.isArray(doc.variants)
    ? (doc.variants as Array<{ isActive?: boolean; stockOnHand?: number; reservedStock?: number }>)
    : [];
  const avail = calculateAvailableProductStock({
    stockOnHand: Number(doc.stockOnHand || 0),
    reservedStock: Number(doc.reservedStock || 0),
    variants,
  });
  return avail > 0 || doc.hasAvailableStock === true;
}

function isRelatedCandidateEligible(
  doc: Record<string, unknown>,
  activeCategoryIds: Set<string>,
  activeBrandIds: Set<string>,
  outOfStockBehavior: 'show' | 'demote' | 'hide'
): boolean {
  if (doc.status !== 'published') return false;

  const categoryId = extractEntityIdString(doc.categoryId);
  if (!categoryId || !activeCategoryIds.has(categoryId)) return false;
  if (
    doc.categoryId &&
    typeof doc.categoryId === 'object' &&
    'isActive' in doc.categoryId &&
    (doc.categoryId as { isActive?: boolean }).isActive === false
  ) {
    return false;
  }

  const subcategoryId = extractEntityIdString(doc.subcategoryId);
  if (subcategoryId) {
    if (!activeCategoryIds.has(subcategoryId)) return false;
    if (
      doc.subcategoryId &&
      typeof doc.subcategoryId === 'object' &&
      'isActive' in doc.subcategoryId &&
      (doc.subcategoryId as { isActive?: boolean }).isActive === false
    ) {
      return false;
    }
  }

  const brandId = extractEntityIdString(doc.brandId);
  if (brandId) {
    if (!activeBrandIds.has(brandId)) return false;
    if (
      doc.brandId &&
      typeof doc.brandId === 'object' &&
      'isActive' in doc.brandId &&
      (doc.brandId as { isActive?: boolean }).isActive === false
    ) {
      return false;
    }
  }

  if (outOfStockBehavior === 'hide' && !isDocAvailableForStorefront(doc)) {
    return false;
  }

  return true;
}

function compareRelatedCandidates(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  outOfStockBehavior: 'show' | 'demote' | 'hide'
): number {
  if (outOfStockBehavior !== 'show') {
    const availA = isDocAvailableForStorefront(a) ? 1 : 0;
    const availB = isDocAvailableForStorefront(b) ? 1 : 0;
    if (availB !== availA) return availB - availA;
  }

  const featA = a.isFeatured ? 1 : 0;
  const featB = b.isFeatured ? 1 : 0;
  if (featB !== featA) return featB - featA;

  const salesDiff = Number(b.salesCount || 0) - Number(a.salesCount || 0);
  if (salesDiff !== 0) return salesDiff;

  const ratingDiff = Number(b.ratingAverage || 0) - Number(a.ratingAverage || 0);
  if (ratingDiff !== 0) return ratingDiff;

  return String(a._id || '').localeCompare(String(b._id || ''));
}

async function resolveRelatedProducts(
  product: {
    _id: mongoose.Types.ObjectId | string;
    categoryId?: unknown;
    subcategoryId?: unknown;
    brandId?: unknown;
    categoryDomain?: string;
    relatedProductIds?: unknown[];
  },
  limit = 8
) {
  const safeLimit = Math.min(12, Math.max(1, Math.floor(limit)));
  const seenIds = new Set<string>([String(product._id)]);
  const results: Record<string, unknown>[] = [];

  const manualIds: string[] = [];
  if (Array.isArray(product.relatedProductIds)) {
    const seenManual = new Set<string>();
    for (const raw of product.relatedProductIds) {
      const id = extractEntityIdString(raw);
      if (id && !seenIds.has(id) && !seenManual.has(id)) {
        seenManual.add(id);
        manualIds.push(id);
      }
    }
  }

  const [activeCategories, activeBrands, searchConfig, manualDocs] = await Promise.all([
    CategoryModel.find({ isActive: true }).select('_id isActive').lean(),
    BrandModel.find({ isActive: true }).select('_id isActive').lean(),
    typeof SearchConfigModel?.findOne === 'function'
      ? SearchConfigModel.findOne({ key: 'primary' })
          .select('engine.outOfStockBehavior')
          .lean()
          .catch(() => null)
      : Promise.resolve(null),
    manualIds.length > 0
      ? ProductModel.find({
          _id: { $in: manualIds.map(toObjectId) },
          status: 'published',
        })
          .populate('brandId', 'name slug')
          .populate('categoryId', 'name slug')
          .lean()
      : Promise.resolve([]),
  ]);

  const activeCategoryIds = new Set(
    (activeCategories as Array<{ _id: unknown; isActive?: boolean }>)
      .filter((c) => c && c.isActive !== false && c._id)
      .map((c) => String(c._id))
  );
  const activeBrandIds = new Set(
    (activeBrands as Array<{ _id: unknown; isActive?: boolean }>)
      .filter((b) => b && b.isActive !== false && b._id)
      .map((b) => String(b._id))
  );

  const rawBehavior = (
    searchConfig as { engine?: { outOfStockBehavior?: 'show' | 'demote' | 'hide' } } | null
  )?.engine?.outOfStockBehavior;
  const outOfStockBehavior: 'show' | 'demote' | 'hide' =
    rawBehavior === 'hide' || rawBehavior === 'show' || rawBehavior === 'demote'
      ? rawBehavior
      : 'demote';

  if (manualDocs.length > 0) {
    const byId = new Map(
      (manualDocs as unknown as Record<string, unknown>[]).map((d) => [String(d._id), d])
    );
    for (const id of manualIds) {
      if (results.length >= safeLimit) break;
      const doc = byId.get(id);
      if (
        doc &&
        !seenIds.has(String(doc._id)) &&
        isRelatedCandidateEligible(doc, activeCategoryIds, activeBrandIds, outOfStockBehavior)
      ) {
        seenIds.add(String(doc._id));
        results.push(doc);
      }
    }
  }

  const categoryIdStr = extractEntityIdString(product.categoryId);
  const subcategoryIdStr = extractEntityIdString(product.subcategoryId);
  const brandIdStr = extractEntityIdString(product.brandId);

  const isSourceCatActive = Boolean(categoryIdStr && activeCategoryIds.has(categoryIdStr));
  const isSourceSubActive = Boolean(subcategoryIdStr && activeCategoryIds.has(subcategoryIdStr));
  const isSourceBrandActive = Boolean(brandIdStr && activeBrandIds.has(brandIdStr));

  const tiers: Record<string, unknown>[] = [];
  if (isSourceCatActive && isSourceBrandActive && categoryIdStr && brandIdStr) {
    tiers.push({
      categoryId: toObjectId(categoryIdStr),
      brandId: toObjectId(brandIdStr),
    });
  }
  if (isSourceSubActive && subcategoryIdStr) {
    tiers.push({ subcategoryId: toObjectId(subcategoryIdStr) });
  }
  if (isSourceCatActive && categoryIdStr) {
    tiers.push({ categoryId: toObjectId(categoryIdStr) });
  }
  if (isSourceBrandActive && brandIdStr) {
    tiers.push({ brandId: toObjectId(brandIdStr) });
  }
  if (product.categoryDomain && product.categoryDomain !== 'general') {
    tiers.push({ categoryDomain: product.categoryDomain });
  }

  for (const tierFilter of tiers) {
    if (results.length >= safeLimit) break;
    const remaining = safeLimit - results.length;
    const fetchCap = Math.min(48, Math.max(remaining * 3, 18));

    const candidates = await ProductModel.find({
      _id: { $nin: Array.from(seenIds).map(toObjectId) },
      status: 'published',
      ...tierFilter,
    })
      .populate('brandId', 'name slug')
      .populate('categoryId', 'name slug')
      .sort({ hasAvailableStock: -1, isFeatured: -1, salesCount: -1, ratingAverage: -1, _id: 1 })
      .limit(fetchCap)
      .lean();

    const eligible = (candidates as unknown as Record<string, unknown>[])
      .filter(
        (c) =>
          c &&
          c._id &&
          !seenIds.has(String(c._id)) &&
          isRelatedCandidateEligible(c, activeCategoryIds, activeBrandIds, outOfStockBehavior)
      )
      .sort((a, b) => compareRelatedCandidates(a, b, outOfStockBehavior));

    for (const c of eligible) {
      if (results.length >= safeLimit) break;
      const cid = String(c._id);
      if (!seenIds.has(cid)) {
        seenIds.add(cid);
        results.push(c);
      }
    }
  }

  return results.map((r) => formatProductForStorefront(r));
}

// Public: Product Detail by Slug
router.get(
  '/products/:slug',
  optionalAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const product = await ProductModel.findOne({ slug: req.params.slug })
      .populate('brandId', 'name slug logo')
      .populate('categoryId', 'name slug nameBn parentId')
      .populate('subcategoryId', 'name slug')
      .lean();

    const canViewUnpublished = await userHasEffectivePermission(req.user, 'catalog:read');
    if (
      !product ||
      product.status === 'archived' ||
      (product.status !== 'published' && !canViewUnpublished)
    ) {
      res.status(404).json({ error: 'Product not found', code: 'PRODUCT_NOT_FOUND' });
      return;
    }

    const [relatedProducts, qaTotal] = await Promise.all([
      resolveRelatedProducts(product, 8),
      ProductQuestionModel.countDocuments({
        productId: product._id,
        status: 'approved',
        isPublished: true,
      }),
    ]);

    res.json({
      product: formatProductForStorefront(product as unknown as Record<string, unknown>),
      relatedProducts,
      qaTotal,
    });
  })
);

// Public: Related Products by Slug
router.get(
  '/products/:slug/related',
  asyncHandler(async (req, res) => {
    const requestedLimit = parseCatalogStrictPositiveInt(req.query.limit, 'limit');
    const limit = requestedLimit === null ? 8 : Math.min(12, Math.max(1, requestedLimit));

    const product = await ProductModel.findOne({ slug: req.params.slug, status: 'published' })
      .select('_id categoryId subcategoryId brandId categoryDomain relatedProductIds')
      .lean();
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    const relatedProducts = await resolveRelatedProducts(product, limit);
    res.json({ relatedProducts });
  })
);

// Public: Back-in-stock notification opt-in
router.post(
  '/products/:id/back-in-stock',
  optionalAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: 'Invalid product ID.' });
      return;
    }
    const email = z.string().trim().email().parse(req.body?.email || req.user?.email);
    const product = await ProductModel.findById(req.params.id);
    if (!product || product.status !== 'published') {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    const normalized = email.toLowerCase();
    if (!product.backInStockSubscribers.includes(normalized)) {
      product.backInStockSubscribers.push(normalized);
      await product.save();
    }

    res.json({ ok: true, message: 'You will be notified by email when this product is restocked.' });
  })
);

// ADMIN: Categories CRUD
router.post(
  '/admin/categories',
  requireAuth,
  requirePermission('catalog:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(80),
      nameBn: z.string().trim().max(80).optional(),
      slug: z.string().trim().min(2).max(90).toLowerCase(),
      description: z.string().trim().max(500).optional(),
      parentId: z.string().nullable().optional(),
      image: assetSchema.optional(),
      displayOrder: z.number().int().default(0),
      isActive: z.boolean().default(true),
      seoTitle: z.string().max(120).optional(),
      seoDescription: z.string().max(240).optional(),
    });
    const parsed = schema.parse(req.body);
    if (parsed.parentId && !mongoose.Types.ObjectId.isValid(parsed.parentId)) {
      res.status(400).json({ error: 'Invalid parent category ID.' });
      return;
    }
    const category = await CategoryModel.create({
      ...parsed,
      parentId: parsed.parentId || null,
    });

    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'CREATE_CATEGORY',
      resourceType: 'Category',
      resourceId: String(category._id),
      details: { name: category.name, slug: category.slug },
      ipAddress: req.ip,
    });

    res.status(201).json({ category });
  })
);

router.patch(
  '/admin/categories/:id',
  requireAuth,
  requirePermission('catalog:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: 'Invalid category ID.' });
      return;
    }
    const schema = z.object({
      name: z.string().trim().min(2).max(80).optional(),
      nameBn: z.string().trim().max(80).optional(),
      slug: z.string().trim().min(2).max(90).toLowerCase().optional(),
      description: z.string().trim().max(500).optional(),
      parentId: z.string().nullable().optional(),
      image: assetSchema.nullable().optional(),
      displayOrder: z.number().int().optional(),
      isActive: z.boolean().optional(),
      seoTitle: z.string().max(120).optional(),
      seoDescription: z.string().max(240).optional(),
    });
    const parsed = schema.parse(req.body);
    if (parsed.parentId) {
      if (!mongoose.Types.ObjectId.isValid(parsed.parentId)) {
        res.status(400).json({ error: 'Invalid parent category ID.' });
        return;
      }
      if (parsed.parentId === req.params.id) {
        res.status(400).json({ error: 'A category cannot be its own parent.' });
        return;
      }
      // Guard against circular descendant hierarchy
      const allCats = await CategoryModel.find().select('_id parentId').lean();
      const parentById = new Map(allCats.map((c) => [String(c._id), c.parentId ? String(c.parentId) : null]));
      let cursor: string | null | undefined = parsed.parentId;
      const visited = new Set<string>();
      while (cursor) {
        if (cursor === req.params.id) {
          res.status(400).json({ error: 'Circular category hierarchy detected.' });
          return;
        }
        if (visited.has(cursor)) break;
        visited.add(cursor);
        cursor = parentById.get(cursor);
      }
    }
    const existing = await CategoryModel.findById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Category not found' });
      return;
    }

    const oldPublicId = existing.image?.publicId;
    Object.assign(existing, {
      ...parsed,
      parentId: parsed.parentId === '' ? null : (parsed.parentId ?? existing.parentId),
    });
    await existing.save();

    if (
      parsed.name !== undefined ||
      parsed.nameBn !== undefined ||
      parsed.slug !== undefined ||
      parsed.isActive !== undefined
    ) {
      if (mongoose.connection?.db) {
        void syncProductsForCategory(existing._id).catch(() => 0);
      } else {
        await syncProductsForCategory(existing._id).catch(() => 0);
      }
    }

    if (oldPublicId && parsed.image?.publicId !== oldPublicId) {
      void destroyCloudinaryAssetIfUnused(oldPublicId);
    }

    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'UPDATE_CATEGORY',
      resourceType: 'Category',
      resourceId: String(existing._id),
      details: { name: existing.name, slug: existing.slug },
      ipAddress: req.ip,
    });

    clearAllSearchCaches();
    res.json({ category: existing });
  })
);

router.delete(
  '/admin/categories/:id',
  requireAuth,
  requirePermission('catalog:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: 'Invalid category ID.' });
      return;
    }
    const existing = await CategoryModel.findById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Category not found' });
      return;
    }

    const [hasChildren, hasProducts] = await Promise.all([
      CategoryModel.exists({ parentId: existing._id }),
      ProductModel.exists({
        $or: [{ categoryId: existing._id }, { subcategoryId: existing._id }],
      }),
    ]);

    if (hasChildren) {
      res.status(409).json({
        error: 'Cannot delete a category that still has subcategories. Reassign or remove child categories first.',
      });
      return;
    }
    if (hasProducts) {
      res.status(409).json({
        error: 'Cannot delete a category assigned to existing products. Reassign products or deactivate the category instead.',
      });
      return;
    }

    const oldPublicId = existing.image?.publicId;
    await existing.deleteOne();
    if (oldPublicId) {
      void destroyCloudinaryAssetIfUnused(oldPublicId);
    }

    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'DELETE_CATEGORY',
      resourceType: 'Category',
      resourceId: req.params.id,
      details: { name: existing.name, slug: existing.slug },
      ipAddress: req.ip,
    });

    res.json({ ok: true });
  })
);

// ADMIN: Brands CRUD
router.post(
  '/admin/brands',
  requireAuth,
  requirePermission('catalog:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      name: z.string().trim().min(1).max(80),
      slug: z.string().trim().min(1).max(90).toLowerCase(),
      description: z.string().trim().max(400).optional(),
      logo: assetSchema.optional(),
      isActive: z.boolean().default(true),
    });
    const parsed = schema.parse(req.body);
    const brand = await BrandModel.create(parsed);

    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'CREATE_BRAND',
      resourceType: 'Brand',
      resourceId: String(brand._id),
      details: { name: brand.name },
      ipAddress: req.ip,
    });

    res.status(201).json({ brand });
  })
);

router.patch(
  '/admin/brands/:id',
  requireAuth,
  requirePermission('catalog:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: 'Invalid brand ID.' });
      return;
    }
    const schema = z.object({
      name: z.string().trim().min(1).max(80).optional(),
      slug: z.string().trim().min(1).max(90).toLowerCase().optional(),
      description: z.string().trim().max(400).optional(),
      logo: assetSchema.nullable().optional(),
      isActive: z.boolean().optional(),
    });
    const parsed = schema.parse(req.body);
    const existing = await BrandModel.findById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Brand not found' });
      return;
    }

    const oldPublicId = existing.logo?.publicId;
    Object.assign(existing, parsed);
    await existing.save();

    if (parsed.name !== undefined || parsed.slug !== undefined || parsed.isActive !== undefined) {
      if (mongoose.connection?.db) {
        void syncProductsForBrand(existing._id).catch(() => 0);
      } else {
        await syncProductsForBrand(existing._id).catch(() => 0);
      }
    }

    if (oldPublicId && parsed.logo?.publicId !== oldPublicId) {
      void destroyCloudinaryAssetIfUnused(oldPublicId);
    }

    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'UPDATE_BRAND',
      resourceType: 'Brand',
      resourceId: String(existing._id),
      details: { name: existing.name },
      ipAddress: req.ip,
    });

    clearAllSearchCaches();
    res.json({ brand: existing });
  })
);

router.delete(
  '/admin/brands/:id',
  requireAuth,
  requirePermission('catalog:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: 'Invalid brand ID.' });
      return;
    }
    const existing = await BrandModel.findById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Brand not found' });
      return;
    }

    const hasProducts = await ProductModel.exists({ brandId: existing._id });
    if (hasProducts) {
      res.status(409).json({
        error: 'Cannot delete a brand linked to existing products. Reassign products or mark the brand hidden instead.',
      });
      return;
    }

    const oldPublicId = existing.logo?.publicId;
    await existing.deleteOne();
    if (oldPublicId) {
      void destroyCloudinaryAssetIfUnused(oldPublicId);
    }

    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'DELETE_BRAND',
      resourceType: 'Brand',
      resourceId: req.params.id,
      details: { name: existing.name, slug: existing.slug },
      ipAddress: req.ip,
    });

    res.json({ ok: true });
  })
);

// ADMIN: Products CRUD
router.get(
  '/admin/products',
  requireAuth,
  requirePermission('catalog:read'),
  asyncHandler(async (req, res) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(50, Math.max(1, Number(req.query.limit || 25)));
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
    const statusParam = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const excludeId = typeof req.query.excludeId === 'string' ? req.query.excludeId.trim() : '';

    const filter: Record<string, unknown> = {};
    if (statusParam === 'published' || statusParam === 'draft' || statusParam === 'archived') {
      filter.status = statusParam;
    }
    if (excludeId && mongoose.Types.ObjectId.isValid(excludeId)) {
      filter._id = { $ne: new mongoose.Types.ObjectId(excludeId) };
    }
    if (q) {
      const synonyms = await loadActiveSearchSynonyms();
      const expanded = buildExpandedQuery(q, synonyms);
      const terms = expanded.allCandidateTerms.filter((t) => t.length >= 2 || expanded.normalized.length === 1).slice(0, 20);
      const exactTokens = Array.from(
        new Set([
          ...terms.map((t) => normalizeSearchText(t)).filter((t) => t.length >= 2),
          ...expanded.fuzzyTokens.slice(0, 24),
        ])
      );
      const regexes = terms.map((t) => new RegExp(escapeRegex(t), 'i'));
      const prefixRegexes = terms
        .filter((t) => t.length >= 2)
        .slice(0, 6)
        .map((t) => new RegExp(`^${escapeRegex(t)}`, 'i'));
      const rawPrefix = normalizeSearchText(q).split(/\s+/)[0] || '';
      const skuPrefixRegex =
        rawPrefix.length >= 2 ? new RegExp(`^${escapeRegex(rawPrefix.toUpperCase())}`) : null;
      const directSearchRx = new RegExp(escapeRegex(q), 'i');

      const orClauses: Record<string, unknown>[] = [
        { name: directSearchRx },
        { sku: directSearchRx },
        { 'variants.sku': directSearchRx },
      ];
      if (exactTokens.length > 0) {
        orClauses.push({ searchTokens: { $in: exactTokens } });
      }
      for (const prefixRegex of prefixRegexes) {
        orClauses.push({ searchTokens: prefixRegex });
      }
      if (skuPrefixRegex) {
        orClauses.push({ sku: skuPrefixRegex });
      }

      if (regexes.length > 0) {
        const [matchedCats, matchedBrands] = await Promise.all([
          CategoryModel.find({
            $or: regexes.flatMap((regex) => [{ name: regex }, { nameBn: regex }]),
          })
            .select('_id')
            .lean()
            .catch(() => []),
          BrandModel.find({
            $or: regexes.map((regex) => ({ name: regex })),
          })
            .select('_id')
            .lean()
            .catch(() => []),
        ]);
        if (matchedCats.length > 0) {
          const catIds = matchedCats.map((c) => c._id);
          orClauses.push({ categoryId: { $in: catIds } }, { subcategoryId: { $in: catIds } });
        }
        if (matchedBrands.length > 0) {
          orClauses.push({ brandId: { $in: matchedBrands.map((b) => b._id) } });
        }
      }

      if (orClauses.length > 0) {
        filter.$or = orClauses;
      }
    }

    let adminListQuery = ProductModel.find(filter);
    if (typeof (adminListQuery as { select?: (s: string) => typeof adminListQuery }).select === 'function') {
      adminListQuery = adminListQuery.select('+purchasePrice +costPrice');
    }

    const [rawProducts, total] = await Promise.all([
      adminListQuery
        .populate('brandId', 'name slug')
        .populate('categoryId', 'name slug')
        .populate('subcategoryId', 'name slug')
        .sort({ updatedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      ProductModel.countDocuments(filter),
    ]);

    const products = (rawProducts as unknown as Record<string, unknown>[]).map((p) =>
      formatProductForAdmin(p)
    );

    res.json({ products, total, page, totalPages: Math.ceil(total / limit) });
  })
);

router.get(
  '/admin/products/:id',
  requireAuth,
  requirePermission('catalog:read'),
  asyncHandler(async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: 'Invalid product ID.' });
      return;
    }
    let detailQuery = ProductModel.findById(req.params.id);
    if (typeof (detailQuery as { select?: (s: string) => typeof detailQuery }).select === 'function') {
      detailQuery = detailQuery.select('+purchasePrice +costPrice');
    }
    const product = await detailQuery
      .populate('brandId', 'name slug')
      .populate('categoryId', 'name slug')
      .populate('subcategoryId', 'name slug')
      .lean();
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }
    const recentMovements = await InventoryMovementModel.find({ productId: product._id })
      .sort({ createdAt: -1 })
      .limit(15)
      .lean();
    res.json({
      product: formatProductForAdmin(product as unknown as Record<string, unknown>),
      recentMovements,
    });
  })
);

// ADMIN: Attribute Groups CRUD
const attributeGroupSchema = z.object({
  name: z.string().trim().min(2).max(80),
  slug: z.string().trim().min(2).max(90).toLowerCase(),
  description: z.string().trim().max(300).optional().default(''),
  attributes: z
    .array(
      z.object({
        key: z.string().trim().min(1).max(60),
        label: z.string().trim().min(1).max(80),
        type: z.enum(['text', 'number', 'select', 'color']).default('text'),
        options: z.array(z.string().trim()).default([]),
        isFilterable: z.boolean().default(true),
        isRequired: z.boolean().default(false),
      })
    )
    .default([]),
  displayOrder: z.number().int().min(0).default(0),
  isActive: z.boolean().default(true),
});

router.get(
  '/admin/attributes',
  requireAuth,
  requirePermission('catalog:read'),
  asyncHandler(async (_req, res) => {
    const rawGroups = await AttributeGroupModel.find().sort({ displayOrder: 1, name: 1 }).lean();
    const groups = rawGroups.map((grp) => ({
      ...grp,
      attributes: Array.isArray(grp.attributes) ? grp.attributes : [],
    }));
    res.json({ groups });
  })
);

router.post(
  '/admin/attributes',
  requireAuth,
  requirePermission('catalog:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = attributeGroupSchema.parse(req.body);
    const group = await AttributeGroupModel.create(parsed);
    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'CREATE_ATTRIBUTE_GROUP',
      resourceType: 'AttributeGroup',
      resourceId: String(group._id),
      details: { name: group.name, attributesCount: group.attributes.length },
      ipAddress: req.ip,
    });
    res.status(201).json({ group });
  })
);

router.patch(
  '/admin/attributes/:id',
  requireAuth,
  requirePermission('catalog:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: 'Invalid attribute group ID.' });
      return;
    }
    const parsed = toPatchSchema(attributeGroupSchema).parse(req.body);
    const updated = await AttributeGroupModel.findByIdAndUpdate(req.params.id, parsed, {
      new: true,
      runValidators: true,
    });
    if (!updated) {
      res.status(404).json({ error: 'Attribute group not found' });
      return;
    }
    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'UPDATE_ATTRIBUTE_GROUP',
      resourceType: 'AttributeGroup',
      resourceId: String(updated._id),
      details: { name: updated.name },
      ipAddress: req.ip,
    });
    res.json({ group: updated });
  })
);

router.delete(
  '/admin/attributes/:id',
  requireAuth,
  requirePermission('catalog:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: 'Invalid attribute group ID.' });
      return;
    }
    const deleted = await AttributeGroupModel.findByIdAndDelete(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Attribute group not found' });
      return;
    }
    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'DELETE_ATTRIBUTE_GROUP',
      resourceType: 'AttributeGroup',
      resourceId: String(deleted._id),
      details: { name: deleted.name },
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  })
);

async function validateProductRelationsAndIntegrity(input: {
  currentProductId?: string;
  categoryId: string;
  subcategoryId?: string | null;
  brandId?: string | null;
  sku: string;
  basePrice: number;
  salePrice?: number | null;
  flashSalePrice?: number | null;
  flashSaleStart?: string | Date | null;
  flashSaleEnd?: string | Date | null;
  relatedProductIds?: string[];
  variants?: Array<{
    _id?: string;
    sku: string;
    options?: Record<string, string>;
  }>;
}): Promise<string | null> {
  const category = await CategoryModel.findById(input.categoryId).select('_id isActive').lean();
  if (!category || !category.isActive) {
    return 'Selected category does not exist or is inactive.';
  }

  if (input.subcategoryId) {
    const sub = await CategoryModel.findById(input.subcategoryId).select('_id parentId isActive').lean();
    if (!sub || !sub.isActive) {
      return 'Selected subcategory does not exist or is inactive.';
    }
    if (String(sub.parentId || '') !== String(input.categoryId)) {
      return 'Selected subcategory does not belong to the chosen primary category.';
    }
  }

  if (input.brandId) {
    const brand = await BrandModel.findById(input.brandId).select('_id isActive').lean();
    if (!brand || !brand.isActive) {
      return 'Selected brand does not exist or is inactive.';
    }
  }

  if (input.salePrice !== undefined && input.salePrice !== null && input.salePrice > input.basePrice) {
    return 'Sale price cannot exceed the product base price.';
  }
  if (
    input.flashSalePrice !== undefined &&
    input.flashSalePrice !== null &&
    input.flashSalePrice > input.basePrice
  ) {
    return 'Flash sale price cannot exceed the product base price.';
  }
  if (input.flashSaleStart && input.flashSaleEnd) {
    const startMs = new Date(input.flashSaleStart).getTime();
    const endMs = new Date(input.flashSaleEnd).getTime();
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs <= startMs) {
      return 'Flash sale end time must be later than the start time.';
    }
  }

  if (Array.isArray(input.variants) && input.variants.length > 0) {
    const seenSkus = new Set<string>([input.sku.trim().toUpperCase()]);
    const seenOptions = new Set<string>();
    for (const v of input.variants) {
      const normalizedSku = v.sku.trim().toUpperCase();
      if (seenSkus.has(normalizedSku)) {
        return `Duplicate SKU '${normalizedSku}' detected between product or variant rows.`;
      }
      seenSkus.add(normalizedSku);

      const optionEntries = Object.entries(v.options || {})
        .map(([k, val]) => `${k.trim().toLowerCase()}=${String(val).trim().toLowerCase()}`)
        .filter((pair) => pair !== '=')
        .sort();
      if (optionEntries.length > 0) {
        const optionKey = optionEntries.join('|');
        if (seenOptions.has(optionKey)) {
          return `Duplicate variant option combination detected (${optionEntries.join(', ')}).`;
        }
        seenOptions.add(optionKey);
      }
    }
  }

  if (input.relatedProductIds !== undefined) {
    if (!Array.isArray(input.relatedProductIds)) {
      return 'Related products must be a list of product IDs.';
    }
    if (input.relatedProductIds.length > 12) {
      return 'A maximum of 12 related products can be selected.';
    }
    const seenRelated = new Set<string>();
    const normalizedIds: string[] = [];
    for (const rawId of input.relatedProductIds) {
      const id = String(rawId || '').trim();
      if (!mongoose.Types.ObjectId.isValid(id)) {
        return `Invalid related product ID '${id}'.`;
      }
      if (input.currentProductId && id === String(input.currentProductId)) {
        return 'A product cannot reference itself as a related product.';
      }
      if (seenRelated.has(id)) {
        return 'Duplicate related product selections are not allowed.';
      }
      seenRelated.add(id);
      normalizedIds.push(id);
    }

    if (normalizedIds.length > 0) {
      const publishedDocs = await ProductModel.find({
        _id: { $in: normalizedIds.map(toObjectId) },
        status: 'published',
      })
        .select('_id')
        .lean();
      const foundSet = new Set(publishedDocs.map((d) => String(d._id)));
      const invalidId = normalizedIds.find((id) => !foundSet.has(id));
      if (invalidId) {
        return 'All selected related products must exist and have published status.';
      }
    }
  }

  return null;
}

router.post(
  '/admin/products',
  requireAuth,
  requirePermission('catalog:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = productSchema.parse(req.body);
    if (!mongoose.Types.ObjectId.isValid(parsed.categoryId)) {
      res.status(400).json({ error: 'Invalid category ID.' });
      return;
    }
    if (parsed.subcategoryId && !mongoose.Types.ObjectId.isValid(parsed.subcategoryId)) {
      res.status(400).json({ error: 'Invalid subcategory ID.' });
      return;
    }
    if (parsed.brandId && !mongoose.Types.ObjectId.isValid(parsed.brandId)) {
      res.status(400).json({ error: 'Invalid brand ID.' });
      return;
    }

    const integrityError = await validateProductRelationsAndIntegrity({
      categoryId: parsed.categoryId,
      subcategoryId: parsed.subcategoryId,
      brandId: parsed.brandId,
      sku: parsed.sku,
      basePrice: parsed.basePrice,
      salePrice: parsed.salePrice,
      flashSalePrice: parsed.flashSalePrice,
      flashSaleStart: parsed.flashSaleStart,
      flashSaleEnd: parsed.flashSaleEnd,
      relatedProductIds: parsed.relatedProductIds,
      variants: parsed.variants,
    });
    if (integrityError) {
      res.status(400).json({ error: integrityError });
      return;
    }

    const resolvedSlug =
      parsed.slug && parsed.slug.replace(/[^a-z0-9-]/g, '').length >= 2
        ? parsed.slug
        : generateProductSlug(parsed.name, parsed.sku);

    const [refs, activeSynonyms] = await Promise.all([
      resolveProductSearchRefs({
        brandId: parsed.brandId,
        categoryId: parsed.categoryId,
        subcategoryId: parsed.subcategoryId,
      }),
      loadActiveSearchSynonyms(),
    ]);

    const searchIndexFields = computeProductSearchFields(
      {
        name: parsed.name,
        sku: parsed.sku,
        barcode: parsed.barcode,
        shortDescription: parsed.shortDescription,
        description: parsed.description,
        features: parsed.features,
        attributes: parsed.attributes,
        specificationGroups: parsed.specificationGroups,
        bilingualKeywords: parsed.bilingualKeywords,
        metaKeywords: parsed.metaKeywords,
        variants: parsed.variants,
      },
      refs,
      activeSynonyms
    );

    const product = await ProductModel.create({
      ...parsed,
      slug: resolvedSlug,
      brandId: parsed.brandId || null,
      subcategoryId: parsed.subcategoryId || null,
      videoThumbnail: parsed.videoThumbnail || undefined,
      ogImage: parsed.ogImage || undefined,
      variants: parsed.variants.map((v) => ({
        ...v,
        sku: v.sku.trim().toUpperCase(),
        image: v.image || undefined,
      })),
      flashSaleStart: parsed.flashSaleStart ? new Date(parsed.flashSaleStart) : null,
      flashSaleEnd: parsed.flashSaleEnd ? new Date(parsed.flashSaleEnd) : null,
      searchTokens: searchIndexFields.searchTokens,
      searchNormalizedText: searchIndexFields.searchNormalizedText,
    });

    await InventoryMovementModel.create({
      productId: product._id,
      sku: product.sku,
      type: 'initial',
      quantityDelta: product.stockOnHand,
      reservedDelta: 0,
      reason: 'Initial product creation',
      actorId: req.user!._id,
    });

    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'CREATE_PRODUCT',
      resourceType: 'Product',
      resourceId: String(product._id),
      details: { sku: product.sku, name: product.name, basePrice: product.basePrice },
      ipAddress: req.ip,
    });

    clearAllSearchCaches();
    const rawCreated =
      typeof (product as { toObject?: () => Record<string, unknown> }).toObject === 'function'
        ? (product as { toObject: () => Record<string, unknown> }).toObject()
        : (product as unknown as Record<string, unknown>);
    res.status(201).json({ product: formatProductForAdmin(rawCreated) });
  })
);

router.patch(
  '/admin/products/:id',
  requireAuth,
  requirePermission('catalog:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: 'Invalid product ID.' });
      return;
    }
    const parsed = toPatchSchema(productSchema).parse(req.body);
    if (parsed.categoryId && !mongoose.Types.ObjectId.isValid(parsed.categoryId)) {
      res.status(400).json({ error: 'Invalid category ID.' });
      return;
    }
    if (parsed.subcategoryId && !mongoose.Types.ObjectId.isValid(parsed.subcategoryId)) {
      res.status(400).json({ error: 'Invalid subcategory ID.' });
      return;
    }
    if (parsed.brandId && !mongoose.Types.ObjectId.isValid(parsed.brandId)) {
      res.status(400).json({ error: 'Invalid brand ID.' });
      return;
    }

    const existing = await ProductModel.findById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    const effectiveCategoryId = String(parsed.categoryId ?? existing.categoryId);
    const effectiveSubcategoryId =
      parsed.subcategoryId === ''
        ? null
        : parsed.subcategoryId !== undefined
        ? parsed.subcategoryId
        : existing.subcategoryId
        ? String(existing.subcategoryId)
        : null;
    const effectiveBrandId =
      parsed.brandId === ''
        ? null
        : parsed.brandId !== undefined
        ? parsed.brandId
        : existing.brandId
        ? String(existing.brandId)
        : null;

    const integrityError = await validateProductRelationsAndIntegrity({
      currentProductId: String(existing._id),
      categoryId: effectiveCategoryId,
      subcategoryId: effectiveSubcategoryId,
      brandId: effectiveBrandId,
      sku: parsed.sku ?? existing.sku,
      basePrice: parsed.basePrice ?? existing.basePrice,
      salePrice: parsed.salePrice !== undefined ? parsed.salePrice : existing.salePrice,
      flashSalePrice:
        parsed.flashSalePrice !== undefined ? parsed.flashSalePrice : existing.flashSalePrice,
      flashSaleStart:
        parsed.flashSaleStart !== undefined ? parsed.flashSaleStart : existing.flashSaleStart,
      flashSaleEnd:
        parsed.flashSaleEnd !== undefined ? parsed.flashSaleEnd : existing.flashSaleEnd,
      relatedProductIds: parsed.relatedProductIds,
      variants: parsed.variants,
    });
    if (integrityError) {
      res.status(400).json({ error: integrityError });
      return;
    }

    if (parsed.stockOnHand !== undefined && parsed.stockOnHand < existing.reservedStock) {
      res.status(400).json({
        error: `Stock on hand (${parsed.stockOnHand}) cannot be lower than reserved stock (${existing.reservedStock}).`,
      });
      return;
    }

    const existingVariantMap = new Map<string, { _id: unknown; sku: string; stockOnHand: number; reservedStock: number }>();
    for (const v of existing.variants || []) {
      existingVariantMap.set(String(v._id), {
        _id: v._id,
        sku: String(v.sku || ''),
        stockOnHand: Number(v.stockOnHand || 0),
        reservedStock: Number(v.reservedStock || 0),
      });
    }

    if (parsed.variants !== undefined) {
      const incomingIds = new Set(
        parsed.variants.map((v) => (v._id ? String(v._id) : '')).filter(Boolean)
      );
      for (const [prevId, prevVar] of existingVariantMap.entries()) {
        if (!incomingIds.has(prevId)) {
          if (prevVar.reservedStock > 0) {
            res.status(409).json({
              error: `Variant ${prevVar.sku} has ${prevVar.reservedStock} reserved unit(s). Mark it inactive instead of deleting it.`,
            });
            return;
          }
          const hasVariantOrder = await OrderModel.exists({
            'items.productId': existing._id,
            'items.variantId': prevVar._id,
          });
          if (hasVariantOrder) {
            res.status(409).json({
              error: `Variant ${prevVar.sku} is referenced by existing customer orders. Mark it inactive instead of removing it.`,
            });
            return;
          }
        }
      }
      for (const v of parsed.variants) {
        if (v._id) {
          const prevVar = existingVariantMap.get(String(v._id));
          if (prevVar && v.stockOnHand < prevVar.reservedStock) {
            res.status(400).json({
              error: `Variant ${v.sku} stock on hand (${v.stockOnHand}) cannot be lower than reserved stock (${prevVar.reservedStock}).`,
            });
            return;
          }
        }
      }
    }

    const oldImageIds: string[] = [
      ...existing.images.map((img: { publicId: string }) => img.publicId),
      ...existing.variants
        .map((v: { image?: { publicId?: string } }) => v.image?.publicId)
        .filter((id: string | undefined): id is string => Boolean(id)),
      ...(existing.videoThumbnail?.publicId ? [existing.videoThumbnail.publicId] : []),
      ...(existing.ogImage?.publicId ? [existing.ogImage.publicId] : []),
    ];
    const previousPrice = existing.basePrice;
    const previousStockOnHand = Number(existing.stockOnHand || 0);

    const resolvedPatchSlug =
      parsed.slug !== undefined
        ? parsed.slug.replace(/[^a-z0-9-]/g, '').length >= 2
          ? parsed.slug
          : generateProductSlug(parsed.name ?? existing.name, parsed.sku ?? existing.sku)
        : existing.slug;

    Object.assign(existing, {
      ...parsed,
      slug: resolvedPatchSlug,
      brandId: parsed.brandId === '' ? null : (parsed.brandId ?? existing.brandId),
      subcategoryId: parsed.subcategoryId === '' ? null : (parsed.subcategoryId ?? existing.subcategoryId),
      videoThumbnail:
        parsed.videoThumbnail !== undefined
          ? parsed.videoThumbnail || undefined
          : existing.videoThumbnail,
      ogImage: parsed.ogImage !== undefined ? parsed.ogImage || undefined : existing.ogImage,
      variants:
        parsed.variants !== undefined
          ? parsed.variants.map((v) => ({
              ...v,
              reservedStock: v._id ? existingVariantMap.get(String(v._id))?.reservedStock ?? 0 : 0,
              image: v.image || undefined,
            }))
          : existing.variants,
      flashSaleStart:
        parsed.flashSaleStart !== undefined
          ? parsed.flashSaleStart
            ? new Date(parsed.flashSaleStart)
            : null
          : existing.flashSaleStart,
      flashSaleEnd:
        parsed.flashSaleEnd !== undefined
          ? parsed.flashSaleEnd
            ? new Date(parsed.flashSaleEnd)
            : null
          : existing.flashSaleEnd,
    });

    const [refs, activeSynonyms] = await Promise.all([
      resolveProductSearchRefs({
        brandId: existing.brandId,
        categoryId: existing.categoryId,
        subcategoryId: existing.subcategoryId,
      }),
      loadActiveSearchSynonyms(),
    ]);

    const updatedSearchFields = computeProductSearchFields(
      {
        name: existing.name,
        sku: existing.sku,
        barcode: existing.barcode,
        shortDescription: existing.shortDescription,
        description: existing.description,
        features: existing.features,
        attributes: existing.attributes,
        specificationGroups: existing.specificationGroups,
        bilingualKeywords: existing.bilingualKeywords,
        metaKeywords: existing.metaKeywords,
        variants: existing.variants as unknown as Array<{
          sku?: string;
          title?: string;
          options?: Record<string, string> | Map<string, string>;
          isActive?: boolean;
        }>,
      },
      refs,
      activeSynonyms
    );

    existing.searchTokens = updatedSearchFields.searchTokens;
    existing.searchNormalizedText = updatedSearchFields.searchNormalizedText;

    await existing.save();

    if (parsed.stockOnHand !== undefined && parsed.stockOnHand !== previousStockOnHand) {
      await InventoryMovementModel.create({
        productId: existing._id,
        sku: existing.sku,
        type: 'adjustment',
        quantityDelta: parsed.stockOnHand - previousStockOnHand,
        reservedDelta: 0,
        reason: 'Product editor stock update',
        actorId: req.user!._id,
      });
    }

    if (parsed.variants !== undefined) {
      for (const nextV of existing.variants) {
        const prevV = existingVariantMap.get(String(nextV._id));
        const delta = Number(nextV.stockOnHand || 0) - (prevV?.stockOnHand ?? 0);
        if (delta !== 0) {
          await InventoryMovementModel.create({
            productId: existing._id,
            variantId: nextV._id,
            sku: nextV.sku,
            type: prevV ? 'adjustment' : 'initial',
            quantityDelta: delta,
            reservedDelta: 0,
            reason: prevV ? 'Variant stock updated in product editor' : 'New variant created',
            actorId: req.user!._id,
          });
        }
      }
    }

    const currentIds = new Set<string>([
      ...existing.images.map((i: { publicId: string }) => i.publicId),
      ...existing.variants
        .map((v: { image?: { publicId?: string } }) => v.image?.publicId)
        .filter((id: string | undefined): id is string => Boolean(id)),
      ...(existing.videoThumbnail?.publicId ? [existing.videoThumbnail.publicId] : []),
      ...(existing.ogImage?.publicId ? [existing.ogImage.publicId] : []),
    ]);

    for (const oldId of oldImageIds) {
      if (!currentIds.has(oldId)) {
        void destroyCloudinaryAssetIfUnused(oldId);
      }
    }

    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: previousPrice !== existing.basePrice ? 'UPDATE_PRODUCT_PRICE' : 'UPDATE_PRODUCT',
      resourceType: 'Product',
      resourceId: String(existing._id),
      details: { sku: existing.sku, previousPrice, newPrice: existing.basePrice },
      ipAddress: req.ip,
    });

    clearAllSearchCaches();
    const rawUpdated =
      typeof (existing as { toObject?: () => Record<string, unknown> }).toObject === 'function'
        ? (existing as { toObject: () => Record<string, unknown> }).toObject()
        : (existing as unknown as Record<string, unknown>);
    res.json({ product: formatProductForAdmin(rawUpdated) });
  })
);

router.delete(
  '/admin/products/:id',
  requireAuth,
  requirePermission('catalog:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ error: 'Invalid product ID.' });
      return;
    }

    const existing = await ProductModel.findById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    const hasOrders = await OrderModel.exists({ 'items.productId': existing._id });
    if (hasOrders) {
      res.status(409).json({
        error: 'Cannot delete a product that appears in existing customer orders. Change its status to Archived instead to preserve order history.',
      });
      return;
    }

    const assetPublicIds: string[] = [
      ...existing.images.map((img: { publicId: string }) => img.publicId),
      ...existing.variants
        .map((v: { image?: { publicId?: string } }) => v.image?.publicId)
        .filter((id: string | undefined): id is string => Boolean(id)),
      ...(existing.videoThumbnail?.publicId ? [existing.videoThumbnail.publicId] : []),
      ...(existing.ogImage?.publicId ? [existing.ogImage.publicId] : []),
    ];

    await existing.deleteOne();

    if (typeof ProductModel.updateMany === 'function') {
      await ProductModel.updateMany(
        { relatedProductIds: existing._id },
        { $pull: { relatedProductIds: existing._id } }
      );
    }

    for (const publicId of assetPublicIds) {
      if (publicId) void destroyCloudinaryAssetIfUnused(publicId);
    }

    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'DELETE_PRODUCT',
      resourceType: 'Product',
      resourceId: req.params.id,
      details: { sku: existing.sku, name: existing.name },
      ipAddress: req.ip,
    });

    clearAllSearchCaches();
    res.json({ ok: true });
  })
);

// ADMIN: Bulk CSV Export & Import
router.get(
  '/admin/products/export/csv',
  requireAuth,
  requirePermission('catalog:read'),
  asyncHandler(async (_req, res) => {
    const products = await ProductModel.find({ status: { $ne: 'archived' } })
      .populate('categoryId', 'slug')
      .populate('brandId', 'slug')
      .lean();

    const headers = ['sku', 'name', 'slug', 'categorySlug', 'brandSlug', 'basePrice', 'salePrice', 'stockOnHand', 'status'];
    const lines = [headers.join(',')];

    for (const p of products) {
      const catSlug = (p.categoryId as { slug?: string } | null)?.slug || '';
      const brSlug = (p.brandId as { slug?: string } | null)?.slug || '';
      const row = [
        sanitizeCsvCell(p.sku),
        sanitizeCsvCell(p.name),
        sanitizeCsvCell(p.slug),
        sanitizeCsvCell(catSlug),
        sanitizeCsvCell(brSlug),
        p.basePrice,
        p.salePrice ?? '',
        p.stockOnHand,
        p.status,
      ];
      lines.push(row.join(','));
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="novara-catalog-export.csv"');
    res.send(lines.join('\n'));
  })
);

router.post(
  '/admin/products/import/csv',
  requireAuth,
  requirePermission('catalog:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const csvText = z.string().min(5).max(500_000).parse(req.body?.csvText);
    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length < 2) {
      res.status(400).json({ error: 'CSV must contain a header row and at least one product row.' });
      return;
    }

    if (lines.length > 501) {
      res.status(400).json({ error: 'Bulk CSV import is bounded to 500 rows per batch.' });
      return;
    }

    const categories = await CategoryModel.find({ isActive: true }).lean();
    const brands = await BrandModel.find({ isActive: true }).lean();
    const catFullMap = new Map(categories.map((c) => [c.slug, c]));
    const brandFullMap = new Map(brands.map((b) => [b.slug, b]));
    const activeSynonyms = await loadActiveSearchSynonyms();

    const errors: Array<{ row: number; sku: string; error: string }> = [];
    let importedCount = 0;

    for (let i = 1; i < lines.length; i += 1) {
      const cols = parseCsvLine(lines[i]);
      const [sku, name, slug, categorySlug, brandSlug, basePriceStr, salePriceStr, stockStr, statusStr] = cols;
      if (!sku || !name || !categorySlug) {
        errors.push({ row: i + 1, sku: sku || '', error: 'Missing required sku, name, or categorySlug.' });
        continue;
      }
      const categoryObj = catFullMap.get(categorySlug.toLowerCase());
      const categoryId = categoryObj?._id;
      if (!categoryId) {
        errors.push({ row: i + 1, sku, error: `Unknown or inactive categorySlug: ${categorySlug}` });
        continue;
      }

      let resolvedBrandId: mongoose.Types.ObjectId | null = null;
      let matchedBrandObj: { name?: string; slug?: string } | null = null;
      if (brandSlug && brandSlug.trim()) {
        const matchedBrand = brandFullMap.get(brandSlug.trim().toLowerCase());
        if (!matchedBrand) {
          errors.push({ row: i + 1, sku, error: `Unknown or inactive brandSlug: ${brandSlug}` });
          continue;
        }
        resolvedBrandId = matchedBrand._id;
        matchedBrandObj = matchedBrand;
      }

      const basePrice = Number(basePriceStr);
      const salePrice = salePriceStr ? Number(salePriceStr) : null;
      const stockOnHand = stockStr ? Number(stockStr) : 0;
      if (!Number.isFinite(basePrice) || basePrice < 0) {
        errors.push({ row: i + 1, sku, error: 'Invalid basePrice.' });
        continue;
      }
      if (salePrice !== null && (!Number.isFinite(salePrice) || salePrice <= 0 || salePrice > basePrice)) {
        errors.push({ row: i + 1, sku, error: 'Invalid salePrice (must be > 0 and <= basePrice).' });
        continue;
      }
      if (!Number.isFinite(stockOnHand) || stockOnHand < 0) {
        errors.push({ row: i + 1, sku, error: 'Invalid stockOnHand (must be >= 0).' });
        continue;
      }

      const resolvedSlug =
        slug && slug.replace(/[^a-z0-9-]/gi, '').length >= 2
          ? slug.toLowerCase()
          : generateProductSlug(name, sku);
      const descriptionText = `${name} — Imported via NOVARA bulk catalog import.`;
      const searchIndexFields = computeProductSearchFields(
        {
          name,
          sku: sku.toUpperCase(),
          description: descriptionText,
        },
        {
          brand: matchedBrandObj,
          category: categoryObj,
          subcategory: null,
        },
        activeSynonyms
      );

      try {
        const mat = computeMaterializedProductFields({
          basePrice,
          salePrice,
          stockOnHand: Math.floor(stockOnHand),
          reservedStock: 0,
        });
        const created = await ProductModel.create({
          sku: sku.toUpperCase(),
          name,
          slug: resolvedSlug,
          categoryId,
          brandId: resolvedBrandId,
          description: descriptionText,
          basePrice,
          salePrice,
          effectivePrice: mat.effectivePrice,
          isOnSale: mat.isOnSale,
          hasAvailableStock: mat.hasAvailableStock,
          stockOnHand: Math.floor(stockOnHand),
          status: statusStr === 'published' ? 'published' : 'draft',
          searchTokens: searchIndexFields.searchTokens,
          searchNormalizedText: searchIndexFields.searchNormalizedText,
        });
        await InventoryMovementModel.create({
          productId: created._id,
          sku: created.sku,
          type: 'initial',
          quantityDelta: created.stockOnHand,
          reservedDelta: 0,
          reason: 'Bulk CSV catalog import',
          actorId: req.user!._id,
        });
        importedCount += 1;
      } catch (err) {
        errors.push({
          row: i + 1,
          sku,
          error: err instanceof Error ? err.message : 'Duplicate SKU or slug.',
        });
      }
    }

    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'BULK_CSV_IMPORT',
      resourceType: 'Product',
      details: { importedCount, errorCount: errors.length },
      ipAddress: req.ip,
    });

    clearAllSearchCaches();
    res.json({ importedCount, errorCount: errors.length, errors });
  })
);

export default router;
