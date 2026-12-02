import { useMemo, useState } from 'react';
import { Search, SlidersHorizontal, RotateCcw } from 'lucide-react';
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useItemOptionsByCategory } from "@/hooks/useProductQueries";
import { useCategoryContext } from "@/context/CategoryContext";
import { getCommission } from "@/lib/utils";
import type { Product } from "@/types";

// The upload desk's product filter: search + kategori/subkategori/item +
// harga/komisi range. Same rules the old Content Generator product picker
// applied -- moved here unchanged so the filter the admin already knows keeps
// working while the cards around it changed.
export function useProductFilters(products: Product[] | undefined) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<string | undefined>(undefined);
  const [subcategory, setSubcategory] = useState<string | undefined>(undefined);
  const [item, setItem] = useState<string | undefined>(undefined);
  const [priceMin, setPriceMin] = useState('');
  const [priceMax, setPriceMax] = useState('');
  const [commissionMin, setCommissionMin] = useState('');
  const [commissionMax, setCommissionMax] = useState('');

  const reset = () => {
    setCategory(undefined);
    setSubcategory(undefined);
    setItem(undefined);
    setPriceMin('');
    setPriceMax('');
    setCommissionMin('');
    setCommissionMax('');
  };

  const filtered = useMemo(() => {
    let result = products || [];
    if (search) result = result.filter((p) => p.product_name.toLowerCase().includes(search.toLowerCase()));
    if (category) result = result.filter((p) => p.category === category);
    if (subcategory) result = result.filter((p) => p.subcategory === subcategory);
    if (item) result = result.filter((p) => p.item === item);
    if (priceMin) result = result.filter((p) => Number(p.price) >= Number(priceMin));
    if (priceMax) result = result.filter((p) => Number(p.price) <= Number(priceMax));
    if (commissionMin) result = result.filter((p) => getCommission(p) >= Number(commissionMin));
    if (commissionMax) result = result.filter((p) => getCommission(p) <= Number(commissionMax));
    return result;
  }, [products, search, category, subcategory, item, priceMin, priceMax, commissionMin, commissionMax]);

  return {
    filtered,
    // Changes whenever the result set can change -- the grid resets its page on it.
    key: [search, category, subcategory, item, priceMin, priceMax, commissionMin, commissionMax].join('|'),
    state: { search, category, subcategory, item, priceMin, priceMax, commissionMin, commissionMax },
    set: { setSearch, setCategory, setSubcategory, setItem, setPriceMin, setPriceMax, setCommissionMin, setCommissionMax },
    reset,
  };
}

export type ProductFilters = ReturnType<typeof useProductFilters>;

export function ProductFilterBar({ filters }: { filters: ProductFilters }) {
  const [showFilters, setShowFilters] = useState(false);
  const { state, set, reset } = filters;
  const { hierarchy, isLoading: isCategoryLoading } = useCategoryContext();
  const { data: itemOptions } = useItemOptionsByCategory(state.category, state.subcategory);
  const subcategories = state.category ? Array.from(hierarchy.get(state.category) || []).sort() : [];

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            className="pl-9"
            placeholder="Cari produk..."
            value={state.search}
            onChange={(e) => set.setSearch(e.target.value)}
          />
        </div>
        <Button type="button" variant="outline" onClick={() => setShowFilters((v) => !v)}>
          <SlidersHorizontal className="h-4 w-4 mr-1" /> Filter
        </Button>
      </div>

      {showFilters && (
        <div className="border rounded-lg p-3 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <Select
              value={state.category ?? 'all'}
              onValueChange={(v) => {
                set.setCategory(v === 'all' ? undefined : v);
                set.setSubcategory(undefined);
                set.setItem(undefined);
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Kategori" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Semua Kategori</SelectItem>
                {!isCategoryLoading &&
                  Array.from(hierarchy.keys()).sort().map((c) => (
                    <SelectItem key={c} value={c}>{c}</SelectItem>
                  ))}
              </SelectContent>
            </Select>

            <Select
              value={state.subcategory ?? 'all'}
              onValueChange={(v) => {
                set.setSubcategory(v === 'all' ? undefined : v);
                set.setItem(undefined);
              }}
              disabled={!state.category}
            >
              <SelectTrigger>
                <SelectValue placeholder="Subkategori" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Semua Subkategori</SelectItem>
                {subcategories.map((s) => (
                  <SelectItem key={s} value={s}>{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={state.item ?? 'all'}
              onValueChange={(v) => set.setItem(v === 'all' ? undefined : v)}
              disabled={!itemOptions || itemOptions.length === 0}
            >
              <SelectTrigger>
                <SelectValue placeholder="Item" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Semua Item</SelectItem>
                {itemOptions?.map(({ value }) => (
                  <SelectItem key={value} value={value}>{value}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Input type="number" placeholder="Harga min" value={state.priceMin} onChange={(e) => set.setPriceMin(e.target.value)} />
            <Input type="number" placeholder="Harga max" value={state.priceMax} onChange={(e) => set.setPriceMax(e.target.value)} />
            <Input type="number" placeholder="Komisi min" value={state.commissionMin} onChange={(e) => set.setCommissionMin(e.target.value)} />
            <Input type="number" placeholder="Komisi max" value={state.commissionMax} onChange={(e) => set.setCommissionMax(e.target.value)} />
          </div>

          <Button type="button" variant="ghost" size="sm" onClick={reset}>
            <RotateCcw className="h-3.5 w-3.5 mr-1" /> Reset Filter
          </Button>
        </div>
      )}
    </div>
  );
}
