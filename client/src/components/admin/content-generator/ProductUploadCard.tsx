import { useRef, useState } from 'react';
import { Copy, Layers, Lock, RefreshCw, Send, Sparkles, Upload, X, CheckCircle2 } from 'lucide-react';
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import { useToast } from "@/hooks/use-toast";
import { useGenerateCaption } from "@/hooks/useCaptionGenerator";
import { formatPrice, getCommission } from "@/lib/utils";
import { describeError, linkTermBag } from "@/lib/uploadDesk";
import {
  REQUIRED_HASHTAGS,
  THREADS_MAX_CHARS,
  buildLinkLine,
  composePostText,
  joinCaptionAndHashtags,
  splitCaptionAndHashtags,
} from "@root/lib/postText";
import type { Product } from "@/types";

// One product's in-progress upload. Lives in the tab, keyed by product id, so
// it survives filter changes and paging -- a card that scrolls out of the
// filter keeps its video and caption.
export interface CardDraft {
  /** The rotated lead-in for this upload's buy line ("Checkout Murah"). */
  term: string;
  file: File | null;
  /** Caption + hashtags, exactly as typed or generated. */
  text: string;
  status: 'idle' | 'uploading' | 'saving' | 'sent' | 'error';
  progress: number;
  error: string | null;
}

export function emptyDraft(term: string): CardDraft {
  return { term, file: null, text: '', status: 'idle', progress: 0, error: null };
}

// Applies a change on top of the LATEST draft, never a snapshot: a caption
// generate can take seconds, and merging its result into the draft as it was
// at click time would silently drop a video dropped in the meantime.
export function mergeDraft(base: CardDraft, patch: Partial<CardDraft>): CardDraft {
  // Any edit after a send (or a failed send) starts a new upload.
  const status = patch.status ?? (base.status === 'sent' || base.status === 'error' ? 'idle' : base.status);
  return { ...base, error: null, ...patch, status };
}

// Same rule the save API applies to the buy line, so a card is never open for
// a link the server will then refuse.
export function hasAffiliateLink(product: Product): boolean {
  return /^https?:\/\/\S+$/i.test(product.affiliate_url?.trim() ?? '');
}

// What the card would send, and what still stands in the way. The same checks
// gate the card's own button and the tab's "Kirim Semua".
export function checkDraft(product: Product, draft: CardDraft) {
  const linkLine = buildLinkLine(draft.term, product.affiliate_url ?? '');
  const { caption, hashtags } = splitCaptionAndHashtags(draft.text);
  const threadsLength = composePostText({ caption, hashtags, linkLine }, 'threads').length;
  const problems: string[] = [];
  if (!hasAffiliateLink(product)) problems.push('Link affiliate belum ada');
  if (!draft.file) problems.push('Pilih video');
  if (!caption) problems.push('Caption kosong');
  if (hashtags.length !== REQUIRED_HASHTAGS) problems.push(`Hashtag harus ${REQUIRED_HASHTAGS}`);
  if (threadsLength > THREADS_MAX_CHARS) problems.push('Terlalu panjang untuk Threads');
  return { linkLine, caption, hashtags, threadsLength, problems };
}

export function isBusy(draft: CardDraft | undefined): boolean {
  return draft?.status === 'uploading' || draft?.status === 'saving';
}

interface ProductUploadCardProps {
  product: Product;
  draft: CardDraft | undefined;
  /** Merged into the latest draft by the tab (see mergeDraft); `fallbackTerm`
   *  seeds the draft when this is the card's first change. */
  onChange: (patch: Partial<CardDraft>, fallbackTerm: string) => void;
  onSend: () => void;
  onBulk: () => void;
}

export function ProductUploadCard({ product, draft, onChange, onSend, onBulk }: ProductUploadCardProps) {
  const { toast } = useToast();
  const generateCaption = useGenerateCaption();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  // Drawn once per mount; only kept once the admin actually starts on the card.
  const [localTerm] = useState(() => linkTermBag.next());

  const current = draft ?? emptyDraft(localTerm);
  const locked = !hasAffiliateLink(product);
  const busy = isBusy(current);
  const check = checkDraft(product, current);

  const update = (patch: Partial<CardDraft>) => onChange(patch, localTerm);

  const pickFile = (files: FileList | null) => {
    const file = files ? Array.from(files).find((f) => f.type.startsWith('video/')) : undefined;
    if (!file) {
      toast({ variant: 'destructive', title: 'File tidak valid', description: 'Pilih file video (mp4, mov, dll).' });
      return;
    }
    update({ file });
  };

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: 'Disalin', description: label });
    } catch {
      toast({ variant: 'destructive', title: 'Gagal menyalin', description: 'Browser menolak akses clipboard.' });
    }
  };

  const handleGenerate = () => {
    generateCaption.mutate(
      { productId: product.id, currentCaption: check.caption, currentHashtags: check.hashtags },
      {
        onSuccess: (data) => {
          update({ text: joinCaptionAndHashtags(data.caption, data.hashtags) });
          if (data.warnings.length > 0) {
            toast({ title: 'Caption dibuat, cek catatan', description: data.warnings.join(' ') });
          }
        },
        onError: (error) => toast({ variant: 'destructive', title: 'Gagal generate caption', description: describeError(error) }),
      }
    );
  };

  return (
    <Card className={locked ? 'opacity-75' : undefined}>
      <CardContent className="p-3 space-y-3">
        {/* Product */}
        <div className="flex gap-3">
          {product.image_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={product.image_url} alt={product.product_name} className="w-16 h-16 object-cover rounded shrink-0" loading="lazy" />
          ) : (
            <div className="w-16 h-16 rounded bg-muted shrink-0" />
          )}
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-start gap-1">
              <p className="text-sm font-medium line-clamp-2 flex-1" title={product.product_name}>{product.product_name}</p>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-6 w-6 shrink-0"
                title="Salin nama produk"
                onClick={() => copy(product.product_name, 'Nama produk')}
              >
                <Copy className="h-3.5 w-3.5" />
              </Button>
            </div>
            {product.product_id && <p className="text-xs text-muted-foreground truncate">ID: {product.product_id}</p>}
            <p className="text-xs text-muted-foreground">Harga: {formatPrice(product.price)}</p>
            <p className="text-xs text-emerald">Komisi: {formatPrice(getCommission(product))}</p>
          </div>
        </div>

        {locked ? (
          <div className="rounded border border-dashed bg-muted/50 p-3 text-xs text-muted-foreground flex items-center gap-2">
            <Lock className="h-4 w-4 shrink-0" />
            {product.affiliate_url?.trim()
              ? 'Link affiliate tidak valid (harus diawali https://). Perbaiki di Product Management.'
              : 'Link affiliate belum ada. Isi dulu di Product Management, baru bisa upload.'}
          </div>
        ) : (
          <>
            {/* Video */}
            <input
              ref={fileInputRef}
              type="file"
              accept="video/*"
              className="hidden"
              onChange={(e) => {
                pickFile(e.target.files);
                e.target.value = '';
              }}
            />
            <div
              role="button"
              tabIndex={0}
              className={`rounded border-2 border-dashed p-3 text-center text-xs transition-colors ${
                dragging ? 'border-primary bg-primary/5' : 'border-muted-foreground/30'
              } ${busy ? 'pointer-events-none opacity-60' : 'cursor-pointer hover:border-primary'}`}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                pickFile(e.dataTransfer.files);
              }}
            >
              {current.file ? (
                <div className="flex items-center justify-center gap-2">
                  <span className="truncate max-w-[16rem]">{current.file.name}</span>
                  <span className="text-muted-foreground shrink-0">({(current.file.size / (1024 * 1024)).toFixed(1)} MB)</span>
                  {!busy && (
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-destructive"
                      title="Hapus video"
                      onClick={(e) => {
                        e.stopPropagation();
                        update({ file: null });
                      }}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ) : (
                <span className="text-muted-foreground flex items-center justify-center gap-1">
                  <Upload className="h-3.5 w-3.5" /> Tarik video ke sini, atau klik untuk pilih
                </span>
              )}
            </div>

            {/* Caption */}
            <div className="rounded border">
              <div className="flex items-center gap-1 border-b bg-muted/40 px-2 py-1">
                <p className="text-xs font-medium truncate flex-1" title={check.linkLine}>{check.linkLine}</p>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 shrink-0"
                  title="Ganti istilah"
                  disabled={busy}
                  onClick={() => update({ term: linkTermBag.next() })}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </div>
              <Textarea
                className="border-0 rounded-none focus-visible:ring-0 text-sm min-h-[110px]"
                placeholder={`Tulis caption + ${REQUIRED_HASHTAGS} hashtag, atau klik Generate AI`}
                value={current.text}
                disabled={busy}
                onChange={(e) => update({ text: e.target.value })}
              />
              <div className="flex flex-wrap items-center gap-2 border-t px-2 py-1.5">
                <span className={`text-[11px] ${check.hashtags.length === REQUIRED_HASHTAGS ? 'text-muted-foreground' : 'text-destructive'}`}>
                  Hashtag {check.hashtags.length}/{REQUIRED_HASHTAGS}
                </span>
                <span className={`text-[11px] ${check.threadsLength > THREADS_MAX_CHARS ? 'text-destructive' : 'text-muted-foreground'}`}>
                  Threads {check.threadsLength}/{THREADS_MAX_CHARS}
                </span>
                <div className="ml-auto flex gap-1">
                  <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={handleGenerate} disabled={busy || generateCaption.isPending}>
                    <Sparkles className="h-3.5 w-3.5 mr-1" /> {generateCaption.isPending ? 'Membuat...' : 'Generate AI'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    disabled={!check.caption}
                    onClick={() => copy(composePostText({ caption: check.caption, hashtags: check.hashtags, linkLine: check.linkLine }, 'threads'), 'Caption lengkap dengan link')}
                  >
                    <Copy className="h-3.5 w-3.5 mr-1" /> Salin
                  </Button>
                </div>
              </div>
            </div>
          </>
        )}

        {busy && (
          <div className="space-y-1">
            <Progress value={current.status === 'saving' ? 100 : current.progress} />
            <p className="text-[11px] text-muted-foreground">
              {current.status === 'saving' ? 'Menyimpan ke Video Library...' : `${current.progress}% terupload...`}
            </p>
          </div>
        )}
        {current.status === 'sent' && (
          <p className="text-[11px] text-emerald flex items-center gap-1">
            <CheckCircle2 className="h-3.5 w-3.5" /> Terkirim ke Video Library. Bisa upload video berikutnya.
          </p>
        )}
        {current.status === 'error' && current.error && <p className="text-[11px] text-destructive">{current.error}</p>}

        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" className="flex-1" onClick={onBulk} disabled={locked || busy}>
            <Layers className="h-3.5 w-3.5 mr-1" /> Upload Massal
          </Button>
          <Button
            type="button"
            size="sm"
            className="flex-1"
            onClick={onSend}
            disabled={locked || busy || generateCaption.isPending || check.problems.length > 0}
            title={check.problems.join(' · ') || undefined}
          >
            <Send className="h-3.5 w-3.5 mr-1" /> Kirim
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
