import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, FileSpreadsheet, TriangleAlert, Upload } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useSchedulerAccounts } from "@/hooks/useScheduler";
import { useCreateVideoContent, useProductFocus, uploadVideoToCloudinary } from "@/hooks/useVideoContent";
import { captionForRow, detectLayout, extractEntries, matchBulk, type BulkRow, type ColumnMapping, type SheetLayout, type SheetRows } from "@/lib/bulkImport";
import { describeError, isSheetFile, linkTermBag, readSheetFile, runPool, UPLOAD_CONCURRENCY } from "@/lib/uploadDesk";
import { buildAngleCode, buildLinkLine } from "@root/lib/postText";
import type { Product } from "@/types";

type RowStatus = { status: 'uploading' | 'saving' | 'saved' | 'error'; progress: number; error: string | null };

// Frozen at the first "Kirim": retrying a failed row must reuse the same batch,
// buy-line term and angle code, or a retried angle 7 would come out of order
// and under a different batch than the angles around it.
interface Batch {
  id: string;
  startedAt: string;
  laneId: string;
  showCode: boolean;
  terms: Record<number, string>;
  codes: Record<number, string>;
}

const NONE = '__none__';

interface BulkUploadDialogProps {
  product: Product;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// Many angles of ONE product: numbered videos (1.mp4 ... 50.mp4) + a caption
// sheet with matching numbers. Every video goes into one account's lane --
// mandatory, because 50 near-identical videos in the shared pool would be
// spread over every account in the category, which is what gets related
// accounts flagged (see lib/scheduler/videoPool.ts).
export function BulkUploadDialog({ product, open, onOpenChange }: BulkUploadDialogProps) {
  const { toast } = useToast();
  const createVideoContent = useCreateVideoContent();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const affiliateUrl = product.affiliate_url ?? '';

  const [videos, setVideos] = useState<File[]>([]);
  const [sheet, setSheet] = useState<{ name: string; rows: SheetRows; layout: SheetLayout } | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({ no: null, caption: null, hashtags: null });
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [laneId, setLaneId] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [initials, setInitials] = useState('AGL');
  const [dragging, setDragging] = useState(false);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [rowState, setRowState] = useState<Record<number, RowStatus>>({});
  const [sending, setSending] = useState(false);

  const { data: accountsData } = useSchedulerAccounts();
  const accounts = (accountsData?.items ?? []).filter((a) => a.is_active && a.category === product.category);
  const { data: focusData } = useProductFocus(product.id);
  const otherFocus = (focusData?.items ?? []).filter((f) => f.scheduler_account_id !== laneId);

  const reset = () => {
    setVideos([]);
    setSheet(null);
    setMapping({ no: null, caption: null, hashtags: null });
    setEdits({});
    setLaneId(null);
    setShowCode(false);
    setInitials('AGL');
    setBatch(null);
    setRowState({});
  };

  // Closing mid-send would orphan uploads; the browser tab is guarded too.
  useEffect(() => {
    if (!sending) return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [sending]);

  const initialsValid = buildAngleCode(initials, 1) !== null;
  const locked = batch !== null;

  const entries = useMemo(() => {
    if (!sheet) return [];
    return extractEntries(sheet.rows, { ...sheet.layout, mapping }).map((e) =>
      e.no !== null && edits[e.no] !== undefined ? { ...e, text: edits[e.no] } : e
    );
  }, [sheet, mapping, edits]);

  const match = useMemo(
    () =>
      matchBulk(videos, entries, {
        affiliateUrl,
        angleCodeFor: showCode && initialsValid ? (no) => buildAngleCode(initials, no)! : null,
      }),
    [videos, entries, affiliateUrl, showCode, initials, initialsValid]
  );
  const sendable = match.rows.filter((r) => r.blocking.length === 0);
  const failed = match.rows.filter((r) => rowState[r.no]?.status === 'error');
  const saved = Object.values(rowState).filter((s) => s.status === 'saved').length;

  const addFiles = async (list: FileList | File[]) => {
    const files = Array.from(list);
    const sheets = files.filter(isSheetFile);
    const vids = files.filter((f) => f.type.startsWith('video/'));
    const ignored = files.length - sheets.length - vids.length;

    if (vids.length > 0) {
      // Same name dropped again replaces the earlier file rather than doubling it.
      setVideos((prev) => [...prev.filter((p) => !vids.some((v) => v.name === p.name)), ...vids]);
    }
    if (sheets.length > 0) {
      const file = sheets[sheets.length - 1];
      try {
        const rows = await readSheetFile(file);
        const layout = detectLayout(rows);
        setSheet({ name: file.name, rows, layout });
        setMapping(layout.mapping);
        setEdits({});
      } catch (error) {
        toast({ variant: 'destructive', title: 'File caption tidak terbaca', description: describeError(error) });
      }
    }
    if (ignored > 0) {
      toast({ title: `${ignored} file dilewati`, description: 'Hanya video, .csv, dan .xlsx yang dipakai.' });
    }
  };

  const setRow = (no: number, patch: Partial<RowStatus>) =>
    setRowState((prev) => ({ ...prev, [no]: { ...(prev[no] ?? { status: 'uploading', progress: 0, error: null }), ...patch } }));

  const send = async (rows: BulkRow<File>[]) => {
    let b = batch;
    if (!b) {
      if (!laneId) return;
      const ordered = [...rows].sort((a, z) => a.no - z.no);
      const terms: Record<number, string> = {};
      const codes: Record<number, string> = {};
      // Terms drawn in angle order: consecutive angles publish back to back on
      // the same account, and the bag guarantees neighbours never share a term.
      for (const r of ordered) {
        terms[r.no] = linkTermBag.next();
        codes[r.no] = buildAngleCode(initials, r.no)!;
      }
      b = { id: crypto.randomUUID(), startedAt: new Date().toISOString(), laneId, showCode, terms, codes };
      setBatch(b);
    }
    const frozen = b;

    setSending(true);
    await runPool(rows, UPLOAD_CONCURRENCY, async (row) => {
      if (!row.file || row.text === null) return;
      setRow(row.no, { status: 'uploading', progress: 0, error: null });
      try {
        const uploaded = await uploadVideoToCloudinary(row.file, product.category, (p) => setRow(row.no, { progress: p }));
        setRow(row.no, { status: 'saving' });
        const code = frozen.codes[row.no];
        const { caption, hashtags } = captionForRow(row.text, frozen.showCode ? code : null);
        await createVideoContent.mutateAsync({
          product_id: product.id,
          category: product.category,
          subcategory: product.subcategory,
          caption,
          hashtags,
          video_url: uploaded.secure_url,
          cloudinary_public_id: uploaded.public_id,
          storage_account_id: uploaded.storage_account_id,
          scheduler_account_id: frozen.laneId,
          link_line: buildLinkLine(frozen.terms[row.no], affiliateUrl),
          angle_code: code,
          upload_batch_id: frozen.id,
          angle_no: row.no,
          batch_started_at: frozen.startedAt,
        });
        setRow(row.no, { status: 'saved' });
      } catch (error) {
        setRow(row.no, { status: 'error', error: describeError(error) });
      }
    });
    setSending(false);
  };

  const close = (next: boolean) => {
    if (sending) return;
    onOpenChange(next);
    if (!next) reset();
  };

  const statusCell = (row: BulkRow<File>) => {
    const s = rowState[row.no];
    if (s?.status === 'saved') return <span className="text-emerald flex items-center gap-1"><CheckCircle2 className="h-3.5 w-3.5" /> Tersimpan</span>;
    if (s?.status === 'uploading' || s?.status === 'saving') {
      return (
        <div className="space-y-1 w-24">
          <Progress value={s.status === 'saving' ? 100 : s.progress} />
          <span className="text-muted-foreground">{s.status === 'saving' ? 'Menyimpan...' : `${s.progress}%`}</span>
        </div>
      );
    }
    if (s?.status === 'error') return <span className="text-destructive">{s.error}</span>;
    if (row.blocking.length > 0) return <span className="text-destructive">{row.blocking.join(' · ')}</span>;
    return (
      <span className="space-y-0.5 block">
        <span className="text-emerald block">Siap</span>
        {row.warnings.map((w) => (
          <span key={w} className="text-amber-600 block">{w}</span>
        ))}
      </span>
    );
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Upload Massal</DialogTitle>
          <DialogDescription className="line-clamp-2">{product.product_name}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          {/* Files */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="video/*,.csv,.xlsx"
            className="hidden"
            onChange={(e) => {
              if (e.target.files) void addFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <div
            role="button"
            tabIndex={0}
            className={`rounded border-2 border-dashed p-4 text-center transition-colors ${
              dragging ? 'border-primary bg-primary/5' : 'border-muted-foreground/30'
            } ${locked ? 'pointer-events-none opacity-60' : 'cursor-pointer hover:border-primary'}`}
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
              void addFiles(e.dataTransfer.files);
            }}
          >
            <p className="flex items-center justify-center gap-1 font-medium">
              <Upload className="h-4 w-4" /> Tarik semua video + file caption (.csv / .xlsx) ke sini
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              Nama video harus nomor saja (1.mp4, 2.mp4, ...). File caption cukup berisi kolom nomor dan caption + 5 hashtag; link beli ditambahkan otomatis.
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              {videos.length} video{sheet ? ` · ${sheet.name} (${entries.length} baris)` : ' · file caption belum ada'}
            </p>
          </div>

          {/* Column mapping */}
          {sheet && (
            <div className="rounded border p-3 space-y-2">
              <p className="text-xs font-medium flex items-center gap-1">
                <FileSpreadsheet className="h-3.5 w-3.5" /> Kolom di {sheet.name}
                {!sheet.layout.hasHeader && <span className="text-amber-600 font-normal"> -- judul kolom tidak dikenali, cek pilihan di bawah</span>}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(['no', 'caption', 'hashtags'] as const).map((role) => (
                  <div key={role} className="space-y-1">
                    <Label className="text-xs">{role === 'no' ? 'Nomor' : role === 'caption' ? 'Caption' : 'Hashtag (opsional)'}</Label>
                    <Select
                      value={mapping[role] === null ? NONE : String(mapping[role])}
                      onValueChange={(v) => setMapping((m) => ({ ...m, [role]: v === NONE ? null : Number(v) }))}
                      disabled={locked}
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>-- tidak ada --</SelectItem>
                        {sheet.layout.columns.map((c, i) => (
                          <SelectItem key={i} value={String(i)}>{c}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
            </div>
          )}

          {(match.unrecognizedFiles.length > 0 || match.unnumberedEntries.length > 0) && (
            <div className="rounded border border-amber-300 bg-amber-50 dark:bg-amber-950/20 p-2 text-xs text-amber-700 space-y-1">
              {match.unrecognizedFiles.length > 0 && (
                <p>Nama video tidak dikenali (harus nomor saja): {match.unrecognizedFiles.map((f) => f.name).join(', ')}</p>
              )}
              {match.unnumberedEntries.length > 0 && <p>{match.unnumberedEntries.length} baris caption tanpa nomor yang terbaca.</p>}
            </div>
          )}

          {/* Preview */}
          {match.rows.length > 0 && (
            <div className="rounded border max-h-[40vh] overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-muted">
                  <tr className="text-left">
                    <th className="p-2 w-12">No</th>
                    <th className="p-2 w-28">Video</th>
                    <th className="p-2">Caption</th>
                    <th className="p-2 w-44">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {match.rows.map((row) => (
                    <tr key={row.no} className="border-t align-top">
                      <td className="p-2 font-medium">{row.no}</td>
                      <td className="p-2 break-all">{row.file?.name ?? <span className="text-muted-foreground">--</span>}</td>
                      <td className="p-2">
                        {row.text === null ? (
                          <span className="text-muted-foreground">--</span>
                        ) : (
                          <Textarea
                            className="text-xs min-h-[60px]"
                            value={row.text}
                            disabled={locked}
                            onChange={(e) => setEdits((prev) => ({ ...prev, [row.no]: e.target.value }))}
                          />
                        )}
                      </td>
                      <td className="p-2">{statusCell(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Options */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label className="text-xs">Wadah akun (wajib)</Label>
              {accounts.length === 0 ? (
                <p className="text-xs text-destructive">
                  Belum ada akun scheduler aktif untuk kategori &quot;{product.category}&quot;. Upload massal butuh satu akun tujuan.
                </p>
              ) : (
                <Select value={laneId ?? ''} onValueChange={setLaneId} disabled={locked}>
                  <SelectTrigger>
                    <SelectValue placeholder="Pilih akun" />
                  </SelectTrigger>
                  <SelectContent>
                    {accounts.map((a) => (
                      <SelectItem key={a.id} value={a.id}>{a.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <p className="text-[11px] text-muted-foreground">Semua video hanya diposting akun ini, berurutan sesuai nomor.</p>
              {laneId && otherFocus.length > 0 && (
                <p className="text-[11px] text-amber-600 flex items-start gap-1">
                  <TriangleAlert className="h-3.5 w-3.5 shrink-0 mt-px" />
                  <span>
                    Produk ini sudah jadi fokus {otherFocus.map((f) => `${f.label} (${f.count} video)`).join(', ')}. Menaruhnya di dua akun bikin
                    kontennya mirip antar-akun -- lanjutkan hanya kalau memang disengaja.
                  </span>
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Kode angle</Label>
              <div className="flex items-center gap-2">
                <Input
                  className="w-24 uppercase"
                  value={initials}
                  maxLength={5}
                  disabled={locked}
                  onChange={(e) => setInitials(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                />
                <span className="text-xs text-muted-foreground">{initialsValid ? `${buildAngleCode(initials, 1)}, ${buildAngleCode(initials, 2)}, ...` : '2-5 huruf/angka'}</span>
              </div>
              <div className="flex items-center gap-2">
                <Switch id="show-angle-code" checked={showCode} onCheckedChange={setShowCode} disabled={locked} />
                <Label htmlFor="show-angle-code" className="text-xs cursor-pointer">Tampilkan kode di awal caption</Label>
              </div>
              <p className="text-[11px] text-muted-foreground">Kode selalu tersimpan dan muncul di Dashboard, walaupun tidak ditampilkan.</p>
            </div>
          </div>
        </div>

        <DialogFooter className="items-center gap-2 sm:justify-between">
          <p className="text-xs text-muted-foreground">
            {batch
              ? `${saved} dari ${Object.keys(batch.terms).length} tersimpan${failed.length ? ` · ${failed.length} gagal` : ''}`
              : `${sendable.length} dari ${match.rows.length} akan dikirim`}
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => close(false)} disabled={sending}>
              {batch && !sending ? 'Tutup' : 'Batal'}
            </Button>
            {batch ? (
              failed.length > 0 && (
                <Button type="button" onClick={() => void send(failed)} disabled={sending}>
                  Ulangi yang gagal ({failed.length})
                </Button>
              )
            ) : (
              <Button
                type="button"
                onClick={() => void send(sendable)}
                disabled={sending || !laneId || !initialsValid || sendable.length === 0}
              >
                Kirim {sendable.length} video
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
