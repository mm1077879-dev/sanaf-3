import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose from 'mongoose';
import { signAuthToken } from '../server/src/middleware/auth.middleware.ts';
import { errorHandler } from '../server/src/middleware/error.middleware.ts';
import {
  BrandModel,
  CategoryModel,
  CollectionModel,
  ProductModel,
} from '../server/src/modules/catalog/catalog.model.ts';
import catalogRoutes from '../server/src/modules/catalog/catalog.routes.ts';
import { OrderModel } from '../server/src/modules/orders/order.model.ts';
import { ProductQuestionModel } from '../server/src/modules/reviews/qa.model.ts';
import { SearchConfigModel, SearchSynonymModel } from '../server/src/modules/search/search.model.ts';
import { AuditLogModel } from '../server/src/modules/support/support.model.ts';
import { RoleDefinitionModel, UserModel } from '../server/src/modules/users/user.model.ts';

const ADMIN_ID = '507f1f77bcf86cd799439701';

const CAT_PHONE_ID = '607f1f77bcf86cd799439711';
const SUB_ANDROID_ID = '607f1f77bcf86cd799439712';
const CAT_GAMING_ID = '607f1f77bcf86cd799439713';
const CAT_INACTIVE_ID = '607f1f77bcf86cd799439714';
const CAT_FURNITURE_ID = '607f1f77bcf86cd799439715';

const BRAND_SAMSUNG_ID = '607f1f77bcf86cd799439721';
const BRAND_SONY_ID = '607f1f77bcf86cd799439722';
const BRAND_INACTIVE_ID = '607f1f77bcf86cd799439723';
const BRAND_OAK_ID = '607f1f77bcf86cd799439724';

const P_SOURCE_ID = '607f1f77bcf86cd799439801';
const P_MANUAL_1_ID = '607f1f77bcf86cd799439802';
const P_MANUAL_2_ID = '607f1f77bcf86cd799439803';
const P_DRAFT_ID = '607f1f77bcf86cd799439804';
const P_CAT_BRAND_ID = '607f1f77bcf86cd799439805';
const P_SUBCAT_ID = '607f1f77bcf86cd799439806';
const P_CAT_ONLY_ID = '607f1f77bcf86cd799439807';
const P_BRAND_ONLY_ID = '607f1f77bcf86cd799439808';
const P_DOMAIN_ONLY_ID = '607f1f77bcf86cd799439809';
const P_INACTIVE_BRAND_ID = '607f1f77bcf86cd799439810';
const P_OUT_OF_STOCK_CAT_ID = '607f1f77bcf86cd799439811';
const P_UNRELATED_ID = '607f1f77bcf86cd799439812';
const P_ISOLATED_SOURCE_ID = '607f1f77bcf86cd799439813';

interface FakeCategory {
  _id: string;
  name: string;
  slug: string;
  isActive: boolean;
}

interface FakeBrand {
  _id: string;
  name: string;
  slug: string;
  isActive: boolean;
}

interface FakeProduct {
  _id: string;
  name: string;
  slug: string;
  sku: string;
  categoryId: FakeCategory | string | null;
  subcategoryId: FakeCategory | string | null;
  brandId: FakeBrand | string | null;
  categoryDomain: string;
  relatedProductIds: string[];
  basePrice: number;
  salePrice?: number | null;
  stockOnHand: number;
  reservedStock: number;
  allowBackorders: boolean;
  hasAvailableStock: boolean;
  variants: Array<{ sku: string; title: string; stockOnHand: number; reservedStock: number; isActive?: boolean }>;
  images: Array<{ publicId: string; url: string }>;
  status: 'published' | 'draft' | 'archived';
  isFeatured: boolean;
  salesCount: number;
  ratingAverage: number;
  ratingCount: number;
  description: string;
  updatedAt: Date;
  createdAt: Date;
  deleteOne?: () => Promise<void>;
  save?: () => Promise<FakeProduct>;
}

const categories: FakeCategory[] = [
  { _id: CAT_PHONE_ID, name: 'Smartphones', slug: 'smartphones', isActive: true },
  { _id: SUB_ANDROID_ID, name: 'Android', slug: 'android', isActive: true },
  { _id: CAT_GAMING_ID, name: 'Consoles', slug: 'consoles', isActive: true },
  { _id: CAT_INACTIVE_ID, name: 'Deprecated', slug: 'deprecated', isActive: false },
  { _id: CAT_FURNITURE_ID, name: 'Furniture', slug: 'furniture', isActive: true },
];

const brands: FakeBrand[] = [
  { _id: BRAND_SAMSUNG_ID, name: 'Samsung', slug: 'samsung', isActive: true },
  { _id: BRAND_SONY_ID, name: 'Sony', slug: 'sony', isActive: true },
  { _id: BRAND_INACTIVE_ID, name: 'OldBrand', slug: 'oldbrand', isActive: false },
  { _id: BRAND_OAK_ID, name: 'OakHome', slug: 'oakhome', isActive: true },
];

let products: FakeProduct[] = [];
let outOfStockBehavior: 'show_badge' | 'demote' | 'hide' = 'show_badge';
let updateManyCalls: Array<{ filter: unknown; update: unknown }> = [];

function catRef(id: string | null) {
  return categories.find((c) => c._id === id) || null;
}

function brandRef(id: string | null) {
  return brands.find((b) => b._id === id) || null;
}

function resetFixtures() {
  outOfStockBehavior = 'show_badge';
  updateManyCalls = [];
  const now = new Date('2026-12-01T10:00:00Z');
  products = [
    {
      _id: P_SOURCE_ID,
      name: 'Samsung Galaxy S26',
      slug: 'samsung-galaxy-s26',
      sku: 'SAM-S26',
      categoryId: catRef(CAT_PHONE_ID),
      subcategoryId: catRef(SUB_ANDROID_ID),
      brandId: brandRef(BRAND_SAMSUNG_ID),
      categoryDomain: 'electronics',
      relatedProductIds: [P_MANUAL_2_ID, P_DRAFT_ID, P_SOURCE_ID, P_MANUAL_1_ID, P_MANUAL_2_ID],
      basePrice: 95000,
      stockOnHand: 10,
      reservedStock: 0,
      allowBackorders: false,
      hasAvailableStock: true,
      variants: [],
      images: [{ publicId: 's26', url: '/assets/s26.jpg' }],
      status: 'published',
      isFeatured: true,
      salesCount: 90,
      ratingAverage: 4.9,
      ratingCount: 15,
      description: 'Flagship phone.',
      updatedAt: now,
      createdAt: now,
    },
    {
      _id: P_MANUAL_1_ID,
      name: 'Manual Pick First (Oak Lamp)',
      slug: 'manual-pick-1',
      sku: 'MAN-001',
      categoryId: catRef(CAT_FURNITURE_ID),
      subcategoryId: null,
      brandId: brandRef(BRAND_OAK_ID),
      categoryDomain: 'home',
      relatedProductIds: [],
      basePrice: 3200,
      stockOnHand: 5,
      reservedStock: 0,
      allowBackorders: false,
      hasAvailableStock: true,
      variants: [],
      images: [],
      status: 'published',
      isFeatured: false,
      salesCount: 12,
      ratingAverage: 4.5,
      ratingCount: 2,
      description: 'Manual pick 1.',
      updatedAt: now,
      createdAt: now,
    },
    {
      _id: P_MANUAL_2_ID,
      name: 'Manual Pick Second (Sony Charger)',
      slug: 'manual-pick-2',
      sku: 'MAN-002',
      categoryId: catRef(CAT_GAMING_ID),
      subcategoryId: null,
      brandId: brandRef(BRAND_SONY_ID),
      categoryDomain: 'electronics',
      relatedProductIds: [],
      basePrice: 2200,
      stockOnHand: 5,
      reservedStock: 0,
      allowBackorders: false,
      hasAvailableStock: true,
      variants: [],
      images: [],
      status: 'published',
      isFeatured: false,
      salesCount: 14,
      ratingAverage: 4.7,
      ratingCount: 4,
      description: 'Manual pick 2.',
      updatedAt: now,
      createdAt: now,
    },
    {
      _id: P_DRAFT_ID,
      name: 'Hidden Draft Phone',
      slug: 'hidden-draft-phone',
      sku: 'DRF-001',
      categoryId: catRef(CAT_PHONE_ID),
      subcategoryId: catRef(SUB_ANDROID_ID),
      brandId: brandRef(BRAND_SAMSUNG_ID),
      categoryDomain: 'electronics',
      relatedProductIds: [],
      basePrice: 50000,
      stockOnHand: 10,
      reservedStock: 0,
      allowBackorders: false,
      hasAvailableStock: true,
      variants: [],
      images: [],
      status: 'draft',
      isFeatured: true,
      salesCount: 100,
      ratingAverage: 5,
      ratingCount: 10,
      description: 'Draft product.',
      updatedAt: now,
      createdAt: now,
    },
    {
      _id: P_CAT_BRAND_ID,
      name: 'Samsung Galaxy A56',
      slug: 'samsung-galaxy-a56',
      sku: 'SAM-A56',
      categoryId: catRef(CAT_PHONE_ID),
      subcategoryId: null,
      brandId: brandRef(BRAND_SAMSUNG_ID),
      categoryDomain: 'electronics',
      relatedProductIds: [],
      basePrice: 45000,
      stockOnHand: 8,
      reservedStock: 0,
      allowBackorders: false,
      hasAvailableStock: true,
      variants: [],
      images: [],
      status: 'published',
      isFeatured: false,
      salesCount: 40,
      ratingAverage: 4.6,
      ratingCount: 5,
      description: 'Same category + brand.',
      updatedAt: now,
      createdAt: now,
    },
    {
      _id: P_SUBCAT_ID,
      name: 'Sony Android Xperia',
      slug: 'sony-android-xperia',
      sku: 'SON-XPR',
      categoryId: catRef(CAT_GAMING_ID),
      subcategoryId: catRef(SUB_ANDROID_ID),
      brandId: brandRef(BRAND_SONY_ID),
      categoryDomain: 'electronics',
      relatedProductIds: [],
      basePrice: 70000,
      stockOnHand: 4,
      reservedStock: 0,
      allowBackorders: false,
      hasAvailableStock: true,
      variants: [],
      images: [],
      status: 'published',
      isFeatured: false,
      salesCount: 20,
      ratingAverage: 4.4,
      ratingCount: 3,
      description: 'Same subcategory.',
      updatedAt: now,
      createdAt: now,
    },
    {
      _id: P_CAT_ONLY_ID,
      name: 'Generic Smartphone X',
      slug: 'generic-smartphone-x',
      sku: 'GEN-SMX',
      categoryId: catRef(CAT_PHONE_ID),
      subcategoryId: null,
      brandId: brandRef(BRAND_SONY_ID),
      categoryDomain: 'home',
      relatedProductIds: [],
      basePrice: 25000,
      stockOnHand: 6,
      reservedStock: 0,
      allowBackorders: false,
      hasAvailableStock: true,
      variants: [],
      images: [],
      status: 'published',
      isFeatured: false,
      salesCount: 30,
      ratingAverage: 4.1,
      ratingCount: 2,
      description: 'Same category only.',
      updatedAt: now,
      createdAt: now,
    },
    {
      _id: P_OUT_OF_STOCK_CAT_ID,
      name: 'Out of Stock Smartphone',
      slug: 'oos-smartphone',
      sku: 'OOS-SM1',
      categoryId: catRef(CAT_PHONE_ID),
      subcategoryId: null,
      brandId: brandRef(BRAND_SONY_ID),
      categoryDomain: 'electronics',
      relatedProductIds: [],
      basePrice: 18000,
      stockOnHand: 0,
      reservedStock: 0,
      allowBackorders: false,
      hasAvailableStock: false,
      variants: [],
      images: [],
      status: 'published',
      isFeatured: true,
      salesCount: 99,
      ratingAverage: 4.8,
      ratingCount: 12,
      description: 'Out of stock in same category.',
      updatedAt: now,
      createdAt: now,
    },
    {
      _id: P_BRAND_ONLY_ID,
      name: 'Samsung TV Mount',
      slug: 'samsung-tv-mount',
      sku: 'SAM-TVM',
      categoryId: catRef(CAT_FURNITURE_ID),
      subcategoryId: null,
      brandId: brandRef(BRAND_SAMSUNG_ID),
      categoryDomain: 'home',
      relatedProductIds: [],
      basePrice: 4000,
      stockOnHand: 7,
      reservedStock: 0,
      allowBackorders: false,
      hasAvailableStock: true,
      variants: [],
      images: [],
      status: 'published',
      isFeatured: false,
      salesCount: 15,
      ratingAverage: 4.5,
      ratingCount: 2,
      description: 'Same brand only.',
      updatedAt: now,
      createdAt: now,
    },
    {
      _id: P_DOMAIN_ONLY_ID,
      name: 'Sony PlayStation Controller',
      slug: 'sony-ps-controller',
      sku: 'SON-PSC',
      categoryId: catRef(CAT_GAMING_ID),
      subcategoryId: null,
      brandId: brandRef(BRAND_SONY_ID),
      categoryDomain: 'electronics',
      relatedProductIds: [],
      basePrice: 8500,
      stockOnHand: 11,
      reservedStock: 0,
      allowBackorders: false,
      hasAvailableStock: true,
      variants: [],
      images: [],
      status: 'published',
      isFeatured: false,
      salesCount: 25,
      ratingAverage: 4.9,
      ratingCount: 6,
      description: 'Same electronics categoryDomain.',
      updatedAt: now,
      createdAt: now,
    },
    {
      _id: P_INACTIVE_BRAND_ID,
      name: 'Inactive Brand Smartphone',
      slug: 'inactive-brand-phone',
      sku: 'OLD-SM1',
      categoryId: catRef(CAT_PHONE_ID),
      subcategoryId: null,
      brandId: brandRef(BRAND_INACTIVE_ID),
      categoryDomain: 'electronics',
      relatedProductIds: [],
      basePrice: 12000,
      stockOnHand: 5,
      reservedStock: 0,
      allowBackorders: false,
      hasAvailableStock: true,
      variants: [],
      images: [],
      status: 'published',
      isFeatured: true,
      salesCount: 50,
      ratingAverage: 4.3,
      ratingCount: 1,
      description: 'Should be excluded because brand is inactive.',
      updatedAt: now,
      createdAt: now,
    },
    {
      _id: P_UNRELATED_ID,
      name: 'Oak Dining Chair',
      slug: 'oak-dining-chair',
      sku: 'OAK-CHR',
      categoryId: catRef(CAT_FURNITURE_ID),
      subcategoryId: null,
      brandId: brandRef(BRAND_OAK_ID),
      categoryDomain: 'home',
      relatedProductIds: [],
      basePrice: 9500,
      stockOnHand: 15,
      reservedStock: 0,
      allowBackorders: false,
      hasAvailableStock: true,
      variants: [],
      images: [],
      status: 'published',
      isFeatured: true,
      salesCount: 80,
      ratingAverage: 4.9,
      ratingCount: 20,
      description: 'Unrelated furniture item.',
      updatedAt: now,
      createdAt: now,
    },
    {
      _id: P_ISOLATED_SOURCE_ID,
      name: 'Isolated Digital Voucher',
      slug: 'isolated-voucher',
      sku: 'ISO-VCH',
      categoryId: catRef(CAT_INACTIVE_ID),
      subcategoryId: null,
      brandId: brandRef(BRAND_INACTIVE_ID),
      categoryDomain: 'general',
      relatedProductIds: [],
      basePrice: 1000,
      stockOnHand: 100,
      reservedStock: 0,
      allowBackorders: false,
      hasAvailableStock: true,
      variants: [],
      images: [],
      status: 'published',
      isFeatured: false,
      salesCount: 1,
      ratingAverage: 0,
      ratingCount: 0,
      description: 'Source with inactive category/brand and general domain.',
      updatedAt: now,
      createdAt: now,
    },
  ];
}

function getIdStr(val: unknown): string | null {
  if (!val) return null;
  if (typeof val === 'object' && '_id' in val) return String((val as { _id: unknown })._id);
  return String(val);
}

function matchesFilter(doc: FakeProduct, filter: Record<string, unknown>): boolean {
  if (!filter || Object.keys(filter).length === 0) return true;
  if (Array.isArray(filter.$and)) {
    return (filter.$and as Record<string, unknown>[]).every((c) => matchesFilter(doc, c));
  }
  if (Array.isArray(filter.$or)) {
    if (!(filter.$or as Record<string, unknown>[]).some((c) => matchesFilter(doc, c))) return false;
  }

  for (const [key, cond] of Object.entries(filter)) {
    if (key === '$and' || key === '$or') continue;
    const rawVal =
      key === 'categoryId' || key === 'subcategoryId' || key === 'brandId'
        ? getIdStr(doc[key])
        : (doc as unknown as Record<string, unknown>)[key];

    if (cond instanceof RegExp) {
      if (key === 'variants.sku') {
        if (!doc.variants.some((v) => cond.test(v.sku))) return false;
      } else if (!cond.test(String(rawVal || ''))) {
        return false;
      }
      continue;
    }

    if (cond && typeof cond === 'object' && !(cond instanceof mongoose.Types.ObjectId)) {
      const op = cond as Record<string, unknown>;
      if ('$ne' in op && op.$ne !== undefined) {
        if (typeof op.$ne === 'object' && op.$ne !== null && 'equals' in op.$ne) {
          // Mongoose ObjectId
        }
        if (String(rawVal || '') === String(op.$ne)) return false;
      }
      if ('$in' in op && Array.isArray(op.$in)) {
        if (!op.$in.map(String).includes(String(rawVal || ''))) return false;
      }
      if ('$nin' in op && Array.isArray(op.$nin)) {
        if (op.$nin.map(String).includes(String(rawVal || ''))) return false;
      }
      continue;
    }

    if (String(rawVal ?? '') !== String(cond ?? '')) return false;
  }
  return true;
}

let server: ReturnType<express.Express['listen']>;
let baseUrl = '';

const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
const originals = {
  userFindById: UserModel.findById,
  roleFindOne: RoleDefinitionModel.findOne,
  categoryFind: CategoryModel.find,
  categoryFindById: CategoryModel.findById,
  brandFind: BrandModel.find,
  brandFindById: BrandModel.findById,
  collectionCountDocuments: CollectionModel.countDocuments,
  productFind: ProductModel.find,
  productFindOne: ProductModel.findOne,
  productFindById: ProductModel.findById,
  productCountDocuments: ProductModel.countDocuments,
  productUpdateMany: ProductModel.updateMany,
  productCreate: ProductModel.create,
  orderExists: OrderModel.exists,
  qaCountDocuments: ProductQuestionModel.countDocuments,
  searchConfigFindOne: SearchConfigModel.findOne,
  searchSynonymFind: SearchSynonymModel.find,
  auditCreate: AuditLogModel.create,
};

before(async () => {
  resetFixtures();
  Object.defineProperty(mongoose.connection, 'readyState', {
    configurable: true,
    get: () => 1,
  });

  (UserModel as unknown as Record<string, unknown>).findById = async (id: string) =>
    String(id) === ADMIN_ID
      ? { _id: ADMIN_ID, name: 'Admin', email: 'admin@novara.test', role: 'super_admin', isActive: true, tokenVersion: 1 }
      : null;
  (RoleDefinitionModel as unknown as Record<string, unknown>).findOne = () => ({
    lean: async () => null,
  });

  (CategoryModel as unknown as Record<string, unknown>).find = (
    filter: { isActive?: boolean; $or?: Array<Record<string, RegExp>> } = {}
  ) => {
    const list = categories.filter((c) => {
      if (typeof filter.isActive === 'boolean' && c.isActive !== filter.isActive) return false;
      if (Array.isArray(filter.$or)) {
        return filter.$or.some(
          (clause) => clause.name instanceof RegExp && clause.name.test(c.name)
        );
      }
      return true;
    });
    const chain = {
      select() { return chain; },
      lean: async () => list,
    };
    return chain;
  };
  (CategoryModel as unknown as Record<string, unknown>).findById = (id: string) => {
    const found = categories.find((c) => c._id === String(id)) || null;
    const chain = {
      select() { return chain; },
      lean: async () => found,
      then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
        Promise.resolve(found).then(resolve, reject),
    };
    return chain;
  };

  (BrandModel as unknown as Record<string, unknown>).find = (
    filter: { isActive?: boolean; $or?: Array<Record<string, RegExp>> } = {}
  ) => {
    const list = brands.filter((b) => {
      if (typeof filter.isActive === 'boolean' && b.isActive !== filter.isActive) return false;
      if (Array.isArray(filter.$or)) {
        return filter.$or.some(
          (clause) => clause.name instanceof RegExp && clause.name.test(b.name)
        );
      }
      return true;
    });
    const chain = {
      select() { return chain; },
      lean: async () => list,
    };
    return chain;
  };
  (BrandModel as unknown as Record<string, unknown>).findById = (id: string) => {
    const found = brands.find((b) => b._id === String(id)) || null;
    const chain = {
      select() { return chain; },
      lean: async () => found,
      then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
        Promise.resolve(found).then(resolve, reject),
    };
    return chain;
  };

  (CollectionModel as unknown as Record<string, unknown>).countDocuments = async () => 0;
  (OrderModel as unknown as Record<string, unknown>).exists = async () => null;
  (ProductQuestionModel as unknown as Record<string, unknown>).countDocuments = async () => 0;
  (SearchConfigModel as unknown as Record<string, unknown>).findOne = () => {
    const chain = {
      select() { return chain; },
      lean: async () => ({ engine: { outOfStockBehavior } }),
    };
    return chain;
  };
  (SearchSynonymModel as unknown as Record<string, unknown>).find = () => ({
    sort() { return { lean: async () => [] }; },
    lean: async () => [],
  });
  (AuditLogModel as unknown as Record<string, unknown>).create = async () => ({});

  (ProductModel as unknown as Record<string, unknown>).find = (filter: Record<string, unknown> = {}) => {
    let items = products.filter((p) => matchesFilter(p, filter));
    let skipN = 0;
    let limitN = items.length || 100;
    const chain = {
      populate() { return chain; },
      select() { return chain; },
      sort(sortSpec: Record<string, number> = {}) {
        if (Object.keys(sortSpec).length > 0) {
          items = [...items].sort((a, b) => {
            for (const [field, dir] of Object.entries(sortSpec)) {
              const va = Number((a as unknown as Record<string, unknown>)[field] || 0);
              const vb = Number((b as unknown as Record<string, unknown>)[field] || 0);
              if (va !== vb) return dir === -1 ? vb - va : va - vb;
            }
            return 0;
          });
        }
        return chain;
      },
      skip(n: number) {
        skipN = n;
        return chain;
      },
      limit(n: number) {
        limitN = n;
        return chain;
      },
      lean: async () => items.slice(skipN, skipN + limitN),
      then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
        Promise.resolve(items.slice(skipN, skipN + limitN)).then(resolve, reject),
    };
    return chain;
  };

  (ProductModel as unknown as Record<string, unknown>).countDocuments = async (
    filter: Record<string, unknown> = {}
  ) => products.filter((p) => matchesFilter(p, filter)).length;

  (ProductModel as unknown as Record<string, unknown>).findOne = (filter: Record<string, unknown> = {}) => {
    const found = products.find((p) => matchesFilter(p, filter)) || null;
    const chain = {
      populate() { return chain; },
      select() { return chain; },
      lean: async () => found,
      then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
        Promise.resolve(found).then(resolve, reject),
    };
    return chain;
  };

  (ProductModel as unknown as Record<string, unknown>).findById = (id: string) => {
    const found = products.find((p) => String(p._id) === String(id)) || null;
    if (found) {
      found.deleteOne = async () => {
        products = products.filter((p) => p._id !== found._id);
      };
      found.save = async () => found;
    }
    const chain = {
      populate() { return chain; },
      select() { return chain; },
      lean: async () => found,
      then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
        Promise.resolve(found).then(resolve, reject),
    };
    return chain;
  };

  (ProductModel as unknown as Record<string, unknown>).updateMany = async (
    filter: unknown,
    update: unknown
  ) => {
    updateManyCalls.push({ filter, update });
    return { modifiedCount: 1 };
  };

  (ProductModel as unknown as Record<string, unknown>).create = async (payload: Record<string, unknown>) => {
    const created: FakeProduct = {
      _id: `607f1f77bcf86cd7994399${products.length + 10}`,
      name: String(payload.name),
      slug: String(payload.slug),
      sku: String(payload.sku),
      categoryId: catRef(payload.categoryId ? String(payload.categoryId) : null),
      subcategoryId: catRef(payload.subcategoryId ? String(payload.subcategoryId) : null),
      brandId: brandRef(payload.brandId ? String(payload.brandId) : null),
      categoryDomain: String(payload.categoryDomain || 'general'),
      relatedProductIds: Array.isArray(payload.relatedProductIds)
        ? payload.relatedProductIds.map(String)
        : [],
      basePrice: Number(payload.basePrice || 0),
      stockOnHand: Number(payload.stockOnHand || 0),
      reservedStock: 0,
      allowBackorders: Boolean(payload.allowBackorders),
      hasAvailableStock: Boolean(payload.hasAvailableStock),
      variants: [],
      images: [],
      status: (payload.status as FakeProduct['status']) || 'published',
      isFeatured: false,
      salesCount: 0,
      ratingAverage: 0,
      ratingCount: 0,
      description: String(payload.description || ''),
      updatedAt: new Date(),
      createdAt: new Date(),
    };
    products.push(created);
    return created;
  };

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/catalog', catalogRoutes);
  app.use(errorHandler);

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  UserModel.findById = originals.userFindById;
  RoleDefinitionModel.findOne = originals.roleFindOne;
  CategoryModel.find = originals.categoryFind;
  CategoryModel.findById = originals.categoryFindById;
  BrandModel.find = originals.brandFind;
  BrandModel.findById = originals.brandFindById;
  CollectionModel.countDocuments = originals.collectionCountDocuments;
  ProductModel.find = originals.productFind;
  ProductModel.findOne = originals.productFindOne;
  ProductModel.findById = originals.productFindById;
  ProductModel.countDocuments = originals.productCountDocuments;
  ProductModel.updateMany = originals.productUpdateMany;
  ProductModel.create = originals.productCreate;
  OrderModel.exists = originals.orderExists;
  ProductQuestionModel.countDocuments = originals.qaCountDocuments;
  SearchConfigModel.findOne = originals.searchConfigFindOne;
  SearchSynonymModel.find = originals.searchSynonymFind;
  AuditLogModel.create = originals.auditCreate;

  if (originalReadyState) {
    Object.defineProperty(mongoose.connection, 'readyState', originalReadyState);
  } else {
    delete (mongoose.connection as unknown as Record<string, unknown>).readyState;
  }

  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

test('Dynamic related products strictly preserve priority hierarchy, block unrelated store-wide fallback, and exclude draft/inactive/self items', async () => {
  resetFixtures();

  const res = await fetch(`${baseUrl}/api/catalog/products/samsung-galaxy-s26/related`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { relatedProducts: Array<{ _id: string; slug: string }> };
  const ids = body.relatedProducts.map((p) => p._id);

  // Expected order:
  // Tier 1 (Manual in order, deduplicated, draft/self stripped): P_MANUAL_2_ID, P_MANUAL_1_ID
  // Tier 2 (Cat + Brand): P_CAT_BRAND_ID
  // Tier 3 (Subcategory): P_SUBCAT_ID
  // Tier 4 (Category, available stock first then OOS when outOfStockBehavior='show_badge'): P_CAT_ONLY_ID, P_OUT_OF_STOCK_CAT_ID
  // Tier 5 (Brand): P_BRAND_ONLY_ID
  // Tier 6 (CategoryDomain 'electronics'): P_DOMAIN_ONLY_ID
  // MUST NOT contain P_SOURCE_ID (self), P_DRAFT_ID (draft), P_INACTIVE_BRAND_ID (inactive brand), P_UNRELATED_ID (unrelated furniture)
  assert.deepEqual(ids, [
    P_MANUAL_2_ID,
    P_MANUAL_1_ID,
    P_CAT_BRAND_ID,
    P_SUBCAT_ID,
    P_CAT_ONLY_ID,
    P_OUT_OF_STOCK_CAT_ID,
    P_BRAND_ONLY_ID,
    P_DOMAIN_ONLY_ID,
  ]);
  assert.equal(ids.includes(P_UNRELATED_ID), false);
  assert.equal(ids.includes(P_DRAFT_ID), false);
  assert.equal(ids.includes(P_INACTIVE_BRAND_ID), false);
  assert.equal(ids.includes(P_SOURCE_ID), false);
  assert.equal(new Set(ids).size, ids.length);

  // Isolated source with inactive category, inactive brand, 'general' domain -> empty array [] (never random fallback)
  const isolatedRes = await fetch(`${baseUrl}/api/catalog/products/isolated-voucher/related`);
  assert.equal(isolatedRes.status, 200);
  const isolatedBody = (await isolatedRes.json()) as { relatedProducts: unknown[] };
  assert.deepEqual(isolatedBody.relatedProducts, []);

  // Storefront outOfStockBehavior = 'hide' hides OOS related candidates cleanly
  outOfStockBehavior = 'hide';
  const hiddenOosRes = await fetch(`${baseUrl}/api/catalog/products/samsung-galaxy-s26/related`);
  assert.equal(hiddenOosRes.status, 200);
  const hiddenOosBody = (await hiddenOosRes.json()) as { relatedProducts: Array<{ _id: string }> };
  assert.equal(
    hiddenOosBody.relatedProducts.some((p) => p._id === P_OUT_OF_STOCK_CAT_ID),
    false
  );
  assert.equal(hiddenOosBody.relatedProducts.length, 7);
});

test('GET /api/catalog/products/:slug/related rejects invalid limit values and bounds valid limits (1..12, default 8)', async () => {
  resetFixtures();

  for (const invalidLimit of ['abc', 'NaN', '3.5', '0', '-2']) {
    const res = await fetch(
      `${baseUrl}/api/catalog/products/samsung-galaxy-s26/related?limit=${encodeURIComponent(invalidLimit)}`
    );
    assert.equal(res.status, 400, `Limit "${invalidLimit}" must be rejected with 400`);
  }

  const limit3 = await fetch(`${baseUrl}/api/catalog/products/samsung-galaxy-s26/related?limit=3`);
  assert.equal(limit3.status, 200);
  const limit3Body = (await limit3.json()) as { relatedProducts: Array<{ _id: string }> };
  assert.deepEqual(
    limit3Body.relatedProducts.map((p) => p._id),
    [P_MANUAL_2_ID, P_MANUAL_1_ID, P_CAT_BRAND_ID]
  );

  const limit20 = await fetch(`${baseUrl}/api/catalog/products/samsung-galaxy-s26/related?limit=20`);
  assert.equal(limit20.status, 200);
  const limit20Body = (await limit20BodyJson(limit20));
  assert.ok(limit20Body.relatedProducts.length <= 12);
});

async function limit20BodyJson(res: Response) {
  return (await res.json()) as { relatedProducts: unknown[] };
}

test('Admin product validation rejects invalid relatedProductIds (self, duplicate, unpublished, >12, invalid ID) and delete cleans inbound references', async () => {
  resetFixtures();
  const adminToken = signAuthToken(ADMIN_ID, 'super_admin', 1, 3600);

  const basePayload = {
    name: 'Valid New Item',
    slug: 'valid-new-item',
    sku: 'VAL-NEW-01',
    categoryId: CAT_PHONE_ID,
    basePrice: 12000,
    stockOnHand: 5,
    status: 'published',
  };

  // Duplicate ID rejected
  const dupRes = await fetch(`${baseUrl}/api/catalog/admin/products`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ ...basePayload, relatedProductIds: [P_MANUAL_1_ID, P_MANUAL_1_ID] }),
  });
  assert.equal(dupRes.status, 400);

  // Draft target ID rejected
  const draftTargetRes = await fetch(`${baseUrl}/api/catalog/admin/products`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ ...basePayload, relatedProductIds: [P_DRAFT_ID] }),
  });
  assert.equal(draftTargetRes.status, 400);

  // Invalid ObjectId rejected
  const invalidIdRes = await fetch(`${baseUrl}/api/catalog/admin/products`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ ...basePayload, relatedProductIds: ['not-an-object-id'] }),
  });
  assert.equal(invalidIdRes.status, 400);

  // Over 12 items rejected
  const tooMany = Array.from({ length: 13 }, (_, idx) => `607f1f77bcf86cd799439${String(950 + idx)}`);
  const overLimitRes = await fetch(`${baseUrl}/api/catalog/admin/products`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ ...basePayload, relatedProductIds: tooMany }),
  });
  assert.equal(overLimitRes.status, 400);

  // Self reference on PATCH rejected
  const selfPatchRes = await fetch(`${baseUrl}/api/catalog/admin/products/${P_SOURCE_ID}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ relatedProductIds: [P_MANUAL_1_ID, P_SOURCE_ID] }),
  });
  assert.equal(selfPatchRes.status, 400);

  // Deleting P_MANUAL_1_ID triggers $pull cleanup across other products
  const delRes = await fetch(`${baseUrl}/api/catalog/admin/products/${P_MANUAL_1_ID}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(delRes.status, 200);
  assert.equal(updateManyCalls.length, 1);
  assert.deepEqual(updateManyCalls[0].update, { $pull: { relatedProductIds: P_MANUAL_1_ID } });
});

test('GET /api/catalog/admin/products supports published filter, excludeId, pagination, and title/SKU search for the picker', async () => {
  resetFixtures();
  const adminToken = signAuthToken(ADMIN_ID, 'super_admin', 1, 3600);

  const skuRes = await fetch(
    `${baseUrl}/api/catalog/admin/products?status=published&q=MAN-002&excludeId=${P_SOURCE_ID}`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  assert.equal(skuRes.status, 200);
  const skuBody = (await skuRes.json()) as { products: Array<{ _id: string; sku: string }>; total: number };
  assert.equal(skuBody.total, 1);
  assert.equal(skuBody.products[0]._id, P_MANUAL_2_ID);

  const titleRes = await fetch(
    `${baseUrl}/api/catalog/admin/products?status=published&q=Xperia&excludeId=${P_SOURCE_ID}`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  assert.equal(titleRes.status, 200);
  const titleBody = (await titleRes.json()) as { products: Array<{ _id: string; sku: string }>; total: number };
  assert.equal(titleBody.total, 1);
  assert.equal(titleBody.products[0]._id, P_SUBCAT_ID);

  // Published filter excludes draft and excludeId excludes source product
  const page1Res = await fetch(
    `${baseUrl}/api/catalog/admin/products?status=published&excludeId=${P_SOURCE_ID}&page=1&limit=4`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  assert.equal(page1Res.status, 200);
  const page1Body = (await page1Res.json()) as {
    products: Array<{ _id: string; status: string }>;
    total: number;
    totalPages: number;
  };
  assert.equal(page1Body.products.length, 4);
  assert.ok(page1Body.totalPages >= 2);
  assert.equal(page1Body.products.some((p) => p._id === P_DRAFT_ID || p._id === P_SOURCE_ID), false);
});
