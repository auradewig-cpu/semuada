import { useEffect, useMemo, useRef, useState } from 'react';
import { Send, Sparkles } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useProducts } from "@/hooks/useProductQueries";
import { useCreateVideoContent, uploadVideoToCloudinary } from "@/hooks/useVideoContent";
import { describeError, linkTermBag, runPool, UPLOAD_CONCURRENCY } from "@/lib/uploadDesk";
import { ProductFilterBar, useProductFilters } from "@/components/admin/content-generator/ProductFilterBar";
import {
  ProductUploadCard,
  checkDraft,
  emptyDraft,
  isBusy,
  mergeDraft,
  type CardDraft,
} from "@/components/admin/content-generator/ProductUploadCard";
import { BulkUploadDialog } from "@/components/admin/content-generator/BulkUploadDialog";
import type { Product } from "@/types";

const PAGE_SIZE = 24;

// The upload desk: filter products, drop a video and a caption on as many
// cards as you like, send them all to the Video Library -- each into the
// shared pool of its own category. Bulk angles of one product go through the
// card's "Upload Massal" instead.
export function ContentGeneratorTab() {
  const { toast } = useToast();
  const { data: products, isLoading } = useProducts();
  const filters = useProductFilters(products);
  const createVideoContent = useCreateVideoContent();

  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [drafts, setDrafts] = useState<Record<string, CardDraft>>({});
  const [bulkProduct, setBulkProduct] = useState<Product | null>(null);
  const [sendingAll, setSendingAll] = useState(false);

  // Sends read the draft as it is at that moment, not as it was when the
  // callback was created.
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;

  useEffect(() => setVisibleCount(PAGE_SIZE), [filters.key]);

  const productsById = useMemo(() => new Map((products ?? []).map((p) => [p.id, p])), [products]);

  const patchDraft = (productId: string, patch: Partial<CardDraft>, fallbackTerm: string) =>
    setDrafts((prev) => ({ ...prev, [productId]: mergeDraft(prev[productId] ?? emptyDraft(fallbackTerm), patch) }));

  // Ready drafts across ALL products, not just the filtered ones -- a card
  // filtered out of view still holds its video and is still sent.
  const readyIds = Object.entries(drafts)
    .filter(([id, d]) => {
      const p = productsById.get(id);
      return p && !isBusy(d) && d.status !== 'sent' && checkDraft(p, d).problems.length === 0;
    })
    .map(([id]) => id);
  const busyCount = Object.values(drafts).filter(isBusy).length;
  const unsent = Object.values(drafts).some((d) => isBusy(d) || (d.file && d.status !== 'sent'));

  // A dropped video lives only in this tab's memory; leaving loses it.
  useEffect(() => {
    if (!unsent) return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [unsent]);

  const sendOne = async (productId: string): Promise<boolean> => {
    const product = productsById.get(productId);
    const draft = draftsRef.current[productId];
    if (!product || !draft || isBusy(draft)) return false;
    const check = checkDraft(product, draft);
    if (check.problems.length > 0 || !draft.file) return false;

    patchDraft(productId, { status: 'uploading', progress: 0 }, draft.term);
    try {
      const uploaded = await uploadVideoToCloudinary(draft.file, product.category, (progress) =>
        patchDraft(productId, { status: 'uploading', progress }, draft.term)
      );
      patchDraft(productId, { status: 'saving' }, draft.term);
      await createVideoContent.mutateAsync({
        product_id: product.id,
        category: product.category,
        subcategory: product.subcategory,
        caption: check.caption,
        hashtags: check.hashtags,
        video_url: uploaded.secure_url,
        cloudinary_public_id: uploaded.public_id,
        storage_account_id: uploaded.storage_account_id,
        // Single uploads go to the category's shared pool.
        scheduler_account_id: null,
        link_line: check.linkLine,
      });
      // Fresh card for the next video of this product, with the next term.
      setDrafts((prev) => ({ ...prev, [productId]: { ...emptyDraft(linkTermBag.next()), status: 'sent' } }));
      return true;
    } catch (error) {
      patchDraft(productId, { status: 'error', error: describeError(error) }, draft.term);
      return false;
    }
  };

  const handleSendOne = async (productId: string) => {
    const ok = await sendOne(productId);
    if (ok) toast({ title: 'Berhasil', description: 'Video tersimpan ke Video Library.' });
  };

  const handleSendAll = async () => {
    const ids = [...readyIds];
    setSendingAll(true);
    let succeeded = 0;
    await runPool(ids, UPLOAD_CONCURRENCY, async (id) => {
      if (await sendOne(id)) succeeded++;
    });
    setSendingAll(false);
    const failed = ids.length - succeeded;
    toast({
      variant: failed > 0 ? 'destructive' : undefined,
      title: failed > 0 ? `${failed} video gagal dikirim` : 'Semua terkirim',
      description: `${succeeded} dari ${ids.length} video tersimpan ke Video Library.${failed > 0 ? ' Lihat pesan di kartunya.' : ''}`,
    });
  };

  const visible = filters.filtered.slice(0, visibleCount);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center">
            <Sparkles className="h-4 w-4 mr-2" />
            Content Generator
          </CardTitle>
          <CardDescription>
            Pilih produk, taruh videonya, isi caption + 5 hashtag (ketik sendiri atau Generate AI), lalu kirim. Video masuk Video Library sesuai kategori produknya. Link beli otomatis ditaruh di baris paling atas.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ProductFilterBar filters={filters} />
        </CardContent>
      </Card>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Memuat produk...</p>
      ) : filters.filtered.length === 0 ? (
        <p className="text-sm text-muted-foreground">Tidak ada produk ditemukan.</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Menampilkan {visible.length} dari {filters.filtered.length} produk
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {visible.map((product) => (
              <ProductUploadCard
                key={product.id}
                product={product}
                draft={drafts[product.id]}
                onChange={(patch, fallbackTerm) => patchDraft(product.id, patch, fallbackTerm)}
                onSend={() => void handleSendOne(product.id)}
                onBulk={() => setBulkProduct(product)}
              />
            ))}
          </div>
          {visible.length < filters.filtered.length && (
            <div className="flex justify-center">
              <Button type="button" variant="outline" onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}>
                Muat lagi
              </Button>
            </div>
          )}
        </>
      )}

      {(readyIds.length > 0 || busyCount > 0) && (
        <div className="sticky bottom-0 z-10 -mx-1 border-t bg-background/95 backdrop-blur px-3 py-2 flex items-center justify-between gap-2 rounded-t">
          <p className="text-sm">
            <span className="font-medium">{readyIds.length} siap dikirim</span>
            {busyCount > 0 && <span className="text-muted-foreground"> · {busyCount} sedang diupload</span>}
          </p>
          <Button type="button" onClick={() => void handleSendAll()} disabled={sendingAll || readyIds.length === 0}>
            <Send className="h-4 w-4 mr-1" /> Kirim Semua
          </Button>
        </div>
      )}

      {bulkProduct && (
        <BulkUploadDialog
          product={bulkProduct}
          open
          onOpenChange={(open) => {
            if (!open) setBulkProduct(null);
          }}
        />
      )}
    </div>
  );
}
