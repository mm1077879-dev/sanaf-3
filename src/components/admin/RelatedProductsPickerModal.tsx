import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, formatBdt } from '../../lib/api.ts';
import type { Product } from '../../types/domain.ts';
import { Modal } from '../ui/Modal.tsx';
import { SafeImage } from '../ui/SafeImage.tsx';

export const MAX_RELATED_PRODUCT_SELECTIONS = 12;

interface RelatedProductsPickerModalProps {
  open: boolean;
  onClose: () => void;
  currentProductId?: string | null;
  selectedIds: string[];
  maxSelections?: number;
  onConfirm: (nextIds: string[], resolvedProducts: Record<string, Product>) => void;
}

export function RelatedProductsPickerModal({
  open,
  onClose,
  currentProductId = null,
  selectedIds,
  maxSelections = MAX_RELATED_PRODUCT_SELECTIONS,
  onConfirm,
}: RelatedProductsPickerModalProps) {
  const [searchInput, setSearchInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [catalogProducts, setCatalogProducts] = useState<Product[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [loadingSelected, setLoadingSelected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [draftIds, setDraftIds] = useState<string[]>([]);
  const [productCache, setProductCache] = useState<Record<string, Product>>({});

  // Sync draft selections and reset filters cleanly each time the picker opens
  useEffect(() => {
    if (!open) return;

    const cleanInitial = Array.from(
      new Set(
        selectedIds.filter((id) => Boolean(id) && (!currentProductId || id !== currentProductId))
      )
    ).slice(0, maxSelections);

    setDraftIds(cleanInitial);
    setSearchInput('');
    setAppliedQuery('');
    setPage(1);
    setError(null);

    if (cleanInitial.length === 0) {
      setLoadingSelected(false);
      return;
    }

    let active = true;
    setLoadingSelected(true);
    apiRequest<{ products: Product[] }>('/api/catalog/products/by-ids', {
      method: 'POST',
      body: JSON.stringify({ ids: cleanInitial }),
    })
      .then((res) => {
        if (!active) return;
        const map: Record<string, Product> = {};
        for (const item of res.products || []) {
          if (item && item._id && (!currentProductId || item._id !== currentProductId)) {
            map[item._id] = item;
          }
        }
        setProductCache((prev) => ({ ...prev, ...map }));
      })
      .catch(() => {
        // Ignore hydration errors; existing IDs remain preserved in draftIds
      })
      .finally(() => {
        if (active) setLoadingSelected(false);
      });

    return () => {
      active = false;
    };
  }, [open, selectedIds, currentProductId, maxSelections]);

  // Debounce search query changes while resetting to page 1
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      setAppliedQuery((prev) => {
        const next = searchInput.trim();
        if (prev !== next) {
          setPage(1);
        }
        return next;
      });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [open, searchInput]);

  // Query server-side paginated published products across the complete catalog
  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoadingCatalog(true);
    setError(null);

    const params = new URLSearchParams({
      status: 'published',
      page: String(page),
      limit: '12',
    });
    if (appliedQuery) {
      params.set('q', appliedQuery);
    }
    if (currentProductId) {
      params.set('excludeId', currentProductId);
    }

    apiRequest<{
      products: Product[];
      total?: number;
      page?: number;
      totalPages?: number;
    }>(`/api/catalog/admin/products?${params.toString()}`)
      .then((res) => {
        if (!active) return;
        const list = (res.products || []).filter(
          (item) =>
            item &&
            item._id &&
            item.status === 'published' &&
            (!currentProductId || item._id !== currentProductId)
        );
        setCatalogProducts(list);
        setTotal(typeof res.total === 'number' ? res.total : list.length);
        setTotalPages(Math.max(1, res.totalPages || 1));
        setProductCache((prev) => {
          const next = { ...prev };
          for (const item of list) {
            next[item._id] = item;
          }
          return next;
        });
      })
      .catch((err) => {
        if (!active) return;
        setCatalogProducts([]);
        setError(err instanceof Error ? err.message : 'Unable to load catalog products.');
      })
      .finally(() => {
        if (active) setLoadingCatalog(false);
      });

    return () => {
      active = false;
    };
  }, [open, page, appliedQuery, currentProductId]);

  const atLimit = draftIds.length >= maxSelections;

  const toggleProduct = (product: Product) => {
    if (product.status !== 'published') return;
    if (currentProductId && product._id === currentProductId) return;

    setProductCache((prev) => ({ ...prev, [product._id]: product }));
    setDraftIds((prev) => {
      if (prev.includes(product._id)) {
        return prev.filter((id) => id !== product._id);
      }
      if (prev.length >= maxSelections) {
        return prev;
      }
      return [...prev, product._id];
    });
  };

  const removeSelected = (id: string) => {
    setDraftIds((prev) => prev.filter((item) => item !== id));
  };

  const moveSelected = (index: number, delta: -1 | 1) => {
    setDraftIds((prev) => {
      const targetIndex = index + delta;
      if (targetIndex < 0 || targetIndex >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(targetIndex, 0, moved);
      return next;
    });
  };

  const selectedSummaries = useMemo(
    () =>
      draftIds.map((id) => ({
        id,
        product: productCache[id] || null,
      })),
    [draftIds, productCache]
  );

  const handleConfirm = () => {
    onConfirm(draftIds, productCache);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Select Related Products"
      description="Search across the entire published catalog by title or SKU. Selections are preserved across pages in order."
      maxWidthClass="max-w-4xl"
    >
      <div className="space-y-4">
        {/* Search Bar + Counter */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search published products by title or SKU..."
              aria-label="Search published products by title or SKU"
              className="w-full h-10 pl-9 pr-9 rounded-lg border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#16A34A]"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setAppliedQuery('');
                  setPage(1);
                }}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`px-2.5 py-1 rounded-lg text-xs font-bold tabular-nums ${
                atLimit
                  ? 'bg-amber-50 text-amber-800 border border-amber-200'
                  : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
              }`}
            >
              {draftIds.length} / {maxSelections} selected
            </span>
          </div>
        </div>

        {/* Selected Items Strip */}
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-bold text-slate-800">
              Selected Related Products ({draftIds.length})
            </p>
            {draftIds.length > 0 && (
              <button
                type="button"
                onClick={() => setDraftIds([])}
                className="text-[11px] font-semibold text-red-600 hover:underline"
              >
                Clear All
              </button>
            )}
          </div>

          {loadingSelected && draftIds.length > 0 && selectedSummaries.some((s) => !s.product) ? (
            <p className="text-[11px] text-slate-500">Loading selected products...</p>
          ) : draftIds.length === 0 ? (
            <p className="text-[11px] text-slate-500">
              No manual related products selected yet. Storefront will use automatic category, brand, and domain matching.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto pr-1">
              {selectedSummaries.map(({ id, product }, index) => (
                <div
                  key={id}
                  className="flex items-center justify-between gap-2 p-2 rounded-lg bg-white border border-slate-200 min-w-0"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="text-[10px] font-mono font-bold text-slate-400 w-4 shrink-0 text-center">
                      {index + 1}
                    </span>
                    <SafeImage
                      src={product?.images?.[0]?.url}
                      alt={product?.name || 'Selected product'}
                      className="w-9 h-9 rounded-md object-cover bg-slate-100 border border-slate-200 shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 truncate">
                        {product?.name || `Product (${id.slice(-6)})`}
                      </p>
                      <div className="flex items-center gap-1.5 text-[10px] text-slate-500 font-mono">
                        <span>{product?.sku || id}</span>
                        {product?.status && (
                          <span className="px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 font-sans font-bold uppercase text-[9px]">
                            {product.status}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={index === 0}
                      onClick={() => moveSelected(index, -1)}
                      aria-label={`Move ${product?.name || 'product'} earlier`}
                      className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-30"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={index === draftIds.length - 1}
                      onClick={() => moveSelected(index, 1)}
                      aria-label={`Move ${product?.name || 'product'} later`}
                      className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-30"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeSelected(id)}
                      aria-label={`Remove ${product?.name || 'product'}`}
                      className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Paginated Catalog Results */}
        {error ? (
          <div className="py-8 text-center rounded-xl border border-red-200 bg-red-50 text-xs text-red-700">
            {error}
          </div>
        ) : loadingCatalog ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="h-16 rounded-xl bg-slate-100 animate-pulse" />
            ))}
          </div>
        ) : catalogProducts.length === 0 ? (
          <div className="py-10 text-center rounded-xl border border-slate-200 bg-slate-50">
            <p className="text-xs font-bold text-slate-700">No published products matched your search</p>
            <p className="text-[11px] text-slate-500 mt-1">
              Only published catalog products other than the current product are eligible.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-72 overflow-y-auto pr-1">
            {catalogProducts.map((prod) => {
              const selected = draftIds.includes(prod._id);
              const disabled = !selected && atLimit;
              const stockAvail =
                typeof prod.availableStock === 'number'
                  ? prod.availableStock
                  : Math.max(0, (prod.stockOnHand || 0) - (prod.reservedStock || 0));

              return (
                <button
                  key={prod._id}
                  type="button"
                  disabled={disabled}
                  onClick={() => toggleProduct(prod)}
                  className={`flex items-center justify-between gap-2.5 p-2.5 rounded-xl border text-left transition-colors min-w-0 ${
                    selected
                      ? 'border-[#16A34A] bg-emerald-50/70'
                      : disabled
                      ? 'border-slate-200 bg-slate-50 opacity-50 cursor-not-allowed'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <SafeImage
                      src={prod.images?.[0]?.url}
                      alt={prod.name}
                      className="w-11 h-11 rounded-lg object-cover bg-slate-100 border border-slate-200 shrink-0"
                    />
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-xs font-bold text-slate-900 truncate">{prod.name}</p>
                      <p className="text-[11px] text-slate-500 font-mono truncate">
                        {prod.sku} · {formatBdt(prod.effectivePrice || prod.basePrice)}
                      </p>
                      <div className="flex items-center gap-1.5">
                        <span className="px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 text-[9px] font-bold uppercase">
                          {prod.status}
                        </span>
                        <span
                          className={`text-[10px] font-semibold ${
                            stockAvail > 0 || prod.allowBackorders
                              ? 'text-slate-500'
                              : 'text-amber-700'
                          }`}
                        >
                          {stockAvail > 0
                            ? `${stockAvail} in stock`
                            : prod.allowBackorders
                            ? 'Backorder'
                            : 'Out of stock'}
                        </span>
                      </div>
                    </div>
                  </div>
                  <span
                    className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                      selected
                        ? 'bg-[#16A34A] text-white'
                        : 'border border-slate-300 bg-white text-transparent'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5" />
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Pagination Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs text-slate-600">
          <span>
            Page <strong>{page}</strong> of <strong>{totalPages}</strong> ({total} eligible published products)
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page <= 1 || loadingCatalog}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={page >= totalPages || loadingCatalog}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            className="px-5 py-2 rounded-lg bg-[#16A34A] hover:bg-emerald-700 text-white text-xs font-bold"
          >
            Apply Related Products ({draftIds.length})
          </button>
        </div>
      </div>
    </Modal>
  );
}
