import { useState, type ReactNode } from 'react';
import { useAnalytics, useResetClicks, useUndoClickReset, type Period } from "@/hooks/useAnalytics";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { BarChart3, RefreshCw, RotateCcw } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useToast } from "@/hooks/use-toast";

const PERIOD_LABEL: Record<Exclude<Period, 'all'>, string> = { '1d': '1 hari', '7d': '7 hari', '30d': '30 hari' };

const wibFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const formatWib = (iso: string) => `${wibFormatter.format(new Date(iso))} WIB`;

function StatCard({ title, value, isLoading, footer }: {
  title: string;
  value: number | undefined;
  isLoading: boolean;
  footer?: ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">
          {isLoading ? <div className="h-8 w-24 bg-muted rounded animate-pulse" /> : value?.toLocaleString() || 0}
        </div>
        {footer}
      </CardContent>
    </Card>
  );
}

export function AnalyticsTab() {
  const { toast } = useToast();
  const [period, setPeriod] = useState<Period>('all');
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const { data: analytics, isLoading, isFetching, refetch } = useAnalytics(period);
  const resetClicks = useResetClicks();
  const undoReset = useUndoClickReset();

  const handlePeriodChange = (value: Period) => {
    if (value) setPeriod(value);
  };

  const handleReset = () => {
    resetClicks.mutate(undefined, {
      onSuccess: (data) => toast({
        title: 'Total klik direset',
        description: `${data.clicks_before.toLocaleString()} klik sebelumnya tetap tersimpan.`,
      }),
      onError: (error) => toast({ variant: 'destructive', title: 'Gagal mereset klik', description: error.message }),
    });
  };

  const handleUndo = () => {
    undoReset.mutate(undefined, {
      onSuccess: () => toast({ title: 'Reset dibatalkan' }),
      onError: (error) => toast({ variant: 'destructive', title: 'Gagal membatalkan reset', description: error.message }),
    });
  };

  const lastReset = analytics?.lastReset ?? null;
  const clicksFooter = lastReset && (
    <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
      <p>
        {analytics?.clicksSince
          ? `Dihitung sejak ${formatWib(analytics.clicksSince)}`
          : `Reset terakhir ${formatWib(lastReset.reset_at)}`}
      </p>
      <button
        type="button"
        className="underline underline-offset-2 hover:text-foreground disabled:opacity-50"
        onClick={() => setConfirmUndo(true)}
        disabled={undoReset.isPending}
      >
        Batalkan reset terakhir
      </button>
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup type="single" value={period} onValueChange={handlePeriodChange} aria-label="Select period">
          <ToggleGroupItem value="1d" aria-label="Last 1 day">1D</ToggleGroupItem>
          <ToggleGroupItem value="7d" aria-label="Last 7 days">7D</ToggleGroupItem>
          <ToggleGroupItem value="30d" aria-label="Last 30 days">30D</ToggleGroupItem>
          <ToggleGroupItem value="all" aria-label="All time">All</ToggleGroupItem>
        </ToggleGroup>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCw className={`h-4 w-4 mr-2 ${isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => setConfirmReset(true)}
            disabled={isLoading || resetClicks.isPending}
          >
            <RotateCcw className="h-4 w-4 mr-2" />
            Reset Total Klik
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <StatCard
          title={period === 'all' ? 'Total Products' : `Produk Baru (${PERIOD_LABEL[period]})`}
          value={analytics?.totalProducts}
          isLoading={isLoading}
        />
        <StatCard
          title="Total Affiliate Clicks"
          value={analytics?.totalClicks}
          isLoading={isLoading}
          footer={clicksFooter}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center">
            <BarChart3 className="h-5 w-5 text-violet mr-2" />
            Top 10 Most Clicked Products
          </CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="space-y-2">
              {[...Array(5)].map((_, i) => <div key={i} className="h-10 bg-muted rounded animate-pulse" />)}
            </div>
          ) : analytics?.topProducts && analytics.topProducts.length > 0 ? (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[80px]">Rank</TableHead>
                    <TableHead>Product Name</TableHead>
                    <TableHead className="text-right">Total Clicks</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {analytics.topProducts.map((product, index) => (
                    <TableRow key={product.product_id}>
                      <TableCell className="font-medium">#{index + 1}</TableCell>
                      <TableCell>{product.product_name}</TableCell>
                      <TableCell className="text-right font-bold">{product.click_count.toLocaleString()}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className="text-center py-16 text-muted-foreground">
              <BarChart3 className="h-16 w-16 mx-auto mb-4" />
              <p>{analytics?.clicksSince ? 'Belum ada klik sejak reset.' : 'No click data available for this period.'}</p>
            </div>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={confirmReset} onOpenChange={setConfirmReset}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset total klik?</AlertDialogTitle>
            <AlertDialogDescription>
              Total Affiliate Clicks dan Top 10 akan dihitung dari nol mulai sekarang. Data klik lama tetap tersimpan,
              dan reset ini bisa dibatalkan.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Batal</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { setConfirmReset(false); handleReset(); }}
            >
              Reset
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmUndo} onOpenChange={setConfirmUndo}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Batalkan reset terakhir?</AlertDialogTitle>
            <AlertDialogDescription>
              Total klik kembali dihitung sejak{' '}
              {lastReset?.previous_reset_at ? formatWib(lastReset.previous_reset_at) : 'awal pencatatan'}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Batal</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setConfirmUndo(false); handleUndo(); }}>
              Ya, Batalkan
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
