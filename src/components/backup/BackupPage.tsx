import * as React from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, ShieldCheck, Upload } from "lucide-react";
import { tauriApi } from "../../lib/tauri-api";
import { isTauriRuntime } from "../../lib/platform";
import { todayIsoDate } from "../../lib/utils";
import { bookQueryKeys } from "../../hooks/useBookFinance";
import { Input } from "../ui/input";
import {
  ButtonSlideToConfirm,
  type SlideConfirmResult,
} from "../ui/ButtonSlideToConfirm";
import { pushToast } from "../../lib/toast";

export interface BackupPageProps {
  bookId: string;
}

export const BackupPage: React.FC<BackupPageProps> = ({ bookId }) => {
  const isDesktop = isTauriRuntime();
  const queryClient = useQueryClient();

  const booksQuery = useQuery({
    queryKey: bookQueryKeys.allBooks,
    queryFn: () => tauriApi.listBooks(),
  });
  const activeBookName = React.useMemo(
    () => (booksQuery.data ?? []).find((b) => b.id === bookId)?.name ?? "",
    [booksQuery.data, bookId]
  );

  const [passphrase, setPassphrase] = React.useState("");
  const [confirmPassphrase, setConfirmPassphrase] = React.useState("");
  const [hasEditedPath, setHasEditedPath] = React.useState(false);
  const [destinationPath, setDestinationPath] = React.useState(
    () => `cadangan-buku-${todayIsoDate()}.fmm.enc`
  );
  React.useEffect(() => {
    if (hasEditedPath || !activeBookName) return;
    const slug = activeBookName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (slug) {
      setDestinationPath(`cadangan-${slug}-${todayIsoDate()}.fmm.enc`);
    }
  }, [activeBookName, hasEditedPath]);
  const [lastExportedPath, setLastExportedPath] = React.useState<string | null>(
    null
  );

  // Web mode import state
  const [importFile, setImportFile] = React.useState<File | null>(null);
  const [importPassphrase, setImportPassphrase] = React.useState("");
  const [importAsCopy, setImportAsCopy] = React.useState(false);

  const exportBackupMutation = useMutation({
    mutationFn: () =>
      tauriApi.exportBookEncrypted(
        bookId,
        passphrase,
        destinationPath.trim()
      ),
    onSuccess: (savedPath) => {
      setLastExportedPath(savedPath);
      setPassphrase("");
      setConfirmPassphrase("");
      pushToast("Cadangan berhasil disimpan", {
        description: savedPath,
        variant: "success",
      });
    },
  });

  const importBackupMutation = useMutation({
    mutationFn: async () => {
      if (!importFile) {
        throw new Error("Pilih file cadangan terlebih dahulu");
      }
      if (importPassphrase.length < 8) {
        throw new Error("Kata sandi cadangan minimal 8 karakter");
      }
      const buffer = await importFile.arrayBuffer();
      return tauriApi.importBookEncryptedBytes(
        new Uint8Array(buffer),
        importPassphrase,
        undefined,
        importAsCopy
      );
    },
    onSuccess: (restoredBook) => {
      setImportFile(null);
      setImportPassphrase("");
      setImportAsCopy(false);
      void queryClient.invalidateQueries({ queryKey: bookQueryKeys.allBooks });
      void queryClient.invalidateQueries({
        queryKey: bookQueryKeys.bookRoot(restoredBook.id),
      });
      pushToast("Cadangan berhasil dipulihkan", {
        description: `Buku "${restoredBook.name}" siap digunakan.`,
        variant: "success",
      });
    },
    onError: (err: unknown) => {
      const msg =
        err instanceof Error ? err.message : "Gagal memulihkan file cadangan";
      pushToast("Pemulihan cadangan gagal", {
        description: msg,
        variant: "error",
      });
    },
  });

  const handleSlideConfirmBackup = async (): Promise<SlideConfirmResult> => {
    if (passphrase.length < 8) {
      pushToast("Kata sandi minimal 8 karakter", {
        variant: "warning",
      });
      return { ok: false, message: "Kata sandi min. 8 karakter" };
    }
    if (passphrase !== confirmPassphrase) {
      pushToast("Konfirmasi kata sandi tidak cocok", {
        variant: "error",
      });
      return { ok: false, message: "Konfirmasi kata sandi tidak cocok" };
    }
    if (!destinationPath.trim()) {
      pushToast("Nama file cadangan tidak boleh kosong", {
        variant: "warning",
      });
      return { ok: false, message: "Nama file wajib diisi" };
    }

    try {
      await exportBackupMutation.mutateAsync();
      return { ok: true };
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Gagal menyimpan cadangan";
      pushToast("Cadangan gagal disimpan", {
        description: msg,
        variant: "error",
      });
      return { ok: false, message: "Gagal Menyimpan Cadangan" };
    }
  };

  return (
    <div className="w-full space-y-4">
      {/* Header */}
      <div className="glass-card flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            to="/books/$bookId/settings"
            params={{ bookId }}
            className="nav-touch-item inline-flex h-8 shrink-0 items-center rounded-full border border-border bg-black/[0.04] px-3 font-mono text-[11px] font-semibold text-foreground transition-colors hover:bg-muted dark:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary"
          >
            ← Pengaturan
          </Link>
          <div className="min-w-0">
            <h1 className="text-sm font-bold tracking-tight text-foreground sm:text-base">
              Cadangkan &amp; Pulihkan Data
            </h1>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Simpan salinan buku ini ke dalam satu file yang dilindungi kata
              sandi.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Link
            to="/books/$bookId/sync"
            params={{ bookId }}
            className="nav-touch-item inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-black/[0.04] px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted dark:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary"
          >
            <RefreshCw className="h-3.5 w-3.5 text-primary" />
            <span>Sinkronisasi →</span>
          </Link>
        </div>
      </div>

      {/* Backup Content Form */}
      <form
        onSubmit={(e) => e.preventDefault()}
        className="grid grid-cols-1 gap-4 lg:grid-cols-12"
      >
        {/* Information & Security Callout */}
        <div className="glass-card space-y-4 p-4 sm:p-5 lg:col-span-5">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-border bg-black/[0.04] text-primary dark:bg-white/[0.06]">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-xs font-semibold text-foreground sm:text-sm">
                Isi File Cadangan
              </h2>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                Seluruh transaksi, rekening, anggaran, dan kategori dalam buku
                ini disimpan ke dalam satu file.
              </p>
            </div>
          </div>

          <div className="contrast-card p-3.5 text-[11px] text-white/85">
            <p className="font-semibold text-amber-300">
              Penting Diingat:
            </p>
            <p className="mt-1 leading-relaxed text-white/75">
              Simpan kata sandi ini baik-baik. Kata sandi yang lupa tidak dapat
              direset.
            </p>
          </div>

          {lastExportedPath && (
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-[11px]">
              <p className="font-semibold text-emerald-600 dark:text-emerald-400">
                Ekspor Terakhir Berhasil:
              </p>
              <p className="mt-1 break-all font-mono text-[10px] text-foreground">
                {lastExportedPath}
              </p>
            </div>
          )}
        </div>

        {/* Form Fields */}
        <div className="glass-card space-y-4 p-4 sm:p-5 lg:col-span-7">
          <div>
            <label
              htmlFor="export-dest-path"
              className="mb-1.5 block text-xs font-medium text-foreground"
            >
              {isDesktop ? "Lokasi & Nama File Cadangan" : "Nama File Cadangan"}
            </label>
            <Input
              id="export-dest-path"
              value={destinationPath}
              onChange={(e) => {
                setHasEditedPath(true);
                setDestinationPath(e.target.value);
              }}
              placeholder={
                isDesktop
                  ? "Contoh: C:\\backup\\buku-utama.fmm.enc"
                  : "Contoh: buku-utama.fmm.enc"
              }
              className="font-mono"
            />
            <p className="mt-1.5 text-[10px] text-muted-foreground">
              {isDesktop
                ? "Gunakan akhiran .fmm.enc."
                : "File akan langsung diunduh ke perangkat Anda."}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="export-passphrase"
                className="mb-1.5 block text-xs font-medium text-foreground"
              >
                Kata Sandi Cadangan
              </label>
              <Input
                id="export-passphrase"
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="Min. 8 Karakter"
              />
            </div>

            <div>
              <label
                htmlFor="export-confirm-passphrase"
                className="mb-1.5 block text-xs font-medium text-foreground"
              >
                Ulangi Kata Sandi
              </label>
              <Input
                id="export-confirm-passphrase"
                type="password"
                value={confirmPassphrase}
                onChange={(e) => setConfirmPassphrase(e.target.value)}
                placeholder="Ulangi kata sandi"
              />
            </div>
          </div>

          <div className="flex items-center justify-end pt-2">
            <ButtonSlideToConfirm
              disabled={exportBackupMutation.isPending}
              label="Geser untuk Ekspor Cadangan"
              readyLabel="Lepas untuk Ekspor"
              loadingLabel="Menyimpan Cadangan..."
              successLabel="Cadangan Berhasil Diekspor!"
              onConfirm={handleSlideConfirmBackup}
            />
          </div>
        </div>
      </form>

      {!isDesktop && (
        <div className="glass-card grid grid-cols-1 gap-4 p-4 sm:p-5 lg:grid-cols-12">
          <div className="space-y-2 lg:col-span-5">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-border bg-black/[0.04] text-primary dark:bg-white/[0.06]">
                <Upload className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-xs font-semibold text-foreground sm:text-sm">
                  Pulihkan dari File Cadangan
                </h2>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  Unggah file cadangan (<code>.fmm.enc</code>) untuk memulihkan
                  buku Anda.
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-3.5 lg:col-span-7">
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="import-backup-file"
                  className="mb-1.5 block text-xs font-medium text-foreground"
                >
                  Pilih File Cadangan (.fmm.enc)
                </label>
                <Input
                  id="import-backup-file"
                  type="file"
                  accept=".enc,.fmm.enc,application/octet-stream"
                  onChange={(e) =>
                    setImportFile(e.target.files?.[0] ?? null)
                  }
                />
              </div>

              <div>
                <label
                  htmlFor="import-backup-passphrase"
                  className="mb-1.5 block text-xs font-medium text-foreground"
                >
                  Kata Sandi Pemulihan
                </label>
                <Input
                  id="import-backup-passphrase"
                  type="password"
                  value={importPassphrase}
                  onChange={(e) => setImportPassphrase(e.target.value)}
                  placeholder="Masukkan kata sandi file"
                />
              </div>
            </div>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-black/[0.02] p-3 text-xs dark:bg-white/[0.03]">
              <input
                type="checkbox"
                data-testid="checkbox-import-as-copy"
                checked={importAsCopy}
                onChange={(e) => setImportAsCopy(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
              />
              <span className="leading-relaxed">
                <strong className="text-foreground">
                  Simpan sebagai buku baru yang terpisah
                </strong>
                <span className="block text-[11px] text-muted-foreground">
                  Jika tidak dicentang, data akan digabungkan dengan buku yang
                  sudah ada.
                </span>
              </span>
            </label>

            <div className="flex items-center justify-end">
              <button
                type="button"
                disabled={
                  !importFile ||
                  importPassphrase.length < 8 ||
                  importBackupMutation.isPending
                }
                onClick={() => importBackupMutation.mutate()}
                className="nav-touch-item inline-flex h-9 items-center justify-center rounded-full bg-cta-surface px-5 text-xs font-semibold text-cta-foreground transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50"
              >
                {importBackupMutation.isPending
                  ? "Memulihkan Cadangan..."
                  : "Pulihkan Buku dari File"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

