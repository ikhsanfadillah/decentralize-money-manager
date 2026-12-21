import * as React from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Clock,
  Cloud,
  CloudOff,
  Copy,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Laptop,
  Pencil,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import {
  bookQueryKeys,
  useBookFinance,
  useBookSyncEvents,
} from "../../hooks/useBookFinance";
import {
  tauriApi,
  resolvePeerDisplayName,
  type InviteResponse,
  type PeerInfo,
} from "../../lib/tauri-api";
import {
  getStoredVaultPasscode,
  setStoredVaultPasscode,
} from "../../lib/sync-vault-engine";
import { isTauriRuntime } from "../../lib/platform";
import { pushToast } from "../../lib/toast";
import { formatDateTime, formatRelativeTime } from "../../lib/date";

export interface SyncPageProps {
  bookId: string;
}

export const SyncPage: React.FC<SyncPageProps> = ({ bookId }) => {
  const isDesktop = isTauriRuntime();
  const queryClient = useQueryClient();
  const syncStatus = useBookSyncEvents(bookId);
  const { peersQuery, setPeerCustomAliasMutation } = useBookFinance({ bookId });

  const [editingPeer, setEditingPeer] = React.useState<PeerInfo | null>(null);
  const [customAliasInput, setCustomAliasInput] = React.useState("");
  const [activeSyncLink, setActiveSyncLink] =
    React.useState<InviteResponse | null>(null);
  const [isQrRevealed, setIsQrRevealed] = React.useState(false);
  const [showRecoveryToken, setShowRecoveryToken] = React.useState(false);
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  const isEphemeralLink = Boolean(
    activeSyncLink && !activeSyncLink.is_permanent
  );

  React.useEffect(() => {
    if (!isEphemeralLink) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isEphemeralLink, activeSyncLink]);

  const linkRemainingSecs = React.useMemo(() => {
    if (!isEphemeralLink || !activeSyncLink?.expires_at) return null;
    return Math.ceil((new Date(activeSyncLink.expires_at).getTime() - nowMs) / 1000);
  }, [isEphemeralLink, activeSyncLink, nowMs]);

  const isLinkExpired = linkRemainingSecs !== null && linkRemainingSecs <= 0;
  const formattedCountdown = React.useMemo(() => {
    if (linkRemainingSecs === null) return "";
    const clamped = Math.max(0, linkRemainingSecs);
    const m = Math.floor(clamped / 60);
    const s = clamped % 60;
    return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }, [linkRemainingSecs]);

  // Optional deployment passcode state (Hybrid anti-abuse)
  const [passcodeInput, setPasscodeInput] = React.useState(() =>
    getStoredVaultPasscode()
  );
  const [showPasscodeForm, setShowPasscodeForm] = React.useState(false);

  const vaultHealthQuery = useQuery({
    queryKey: ["syncVault", "health"],
    queryFn: () => tauriApi.checkVaultHealth(),
    enabled: !isDesktop,
    staleTime: 60_000,
  });

  const vaultEnabled = syncStatus.vault_enabled ?? true;
  const pendingOps = syncStatus.pending_ops ?? 0;
  const needsMigrationPrompt = Boolean(
    !isDesktop && syncStatus.needs_migration_prompt
  );
  const needsPasscode =
    syncStatus.error_code === "PASSCODE_REQUIRED" ||
    syncStatus.error_code === "PASSCODE_INVALID" ||
    Boolean(vaultHealthQuery.data?.passcode_required);

  // Auto-hide Sync Link / QR secret when tab goes to background or loses focus
  React.useEffect(() => {
    const handleVisibilityOrBlur = () => {
      if (document.visibilityState === "hidden") {
        setIsQrRevealed(false);
      }
    };
    const handleWindowBlur = () => {
      setIsQrRevealed(false);
    };

    document.addEventListener("visibilitychange", handleVisibilityOrBlur);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityOrBlur);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, []);

  const toggleVaultMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      tauriApi.setVaultSyncEnabled(bookId, enabled),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({
        queryKey: bookQueryKeys.syncStatus(bookId),
      });
      pushToast(
        updated.enabled
          ? "Sinkronisasi diaktifkan"
          : "Buku hanya disimpan di perangkat ini",
        { variant: updated.enabled ? "success" : "info" }
      );
    },
    onError: (err: unknown) => {
      pushToast(
        err instanceof Error
          ? err.message
          : "Gagal mengubah status sinkronisasi",
        { variant: "error" }
      );
    },
  });

  const dismissPromptMutation = useMutation({
    mutationFn: () => tauriApi.dismissVaultMigrationPrompt(bookId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: bookQueryKeys.syncStatus(bookId),
      });
      pushToast("Buku tetap hanya disimpan di perangkat ini", {
        variant: "info",
      });
    },
  });

  const manualSyncMutation = useMutation({
    mutationFn: () => tauriApi.triggerManualSync(bookId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: bookQueryKeys.syncStatus(bookId),
      });
      void queryClient.invalidateQueries({
        queryKey: bookQueryKeys.peers(bookId),
      });
      pushToast("Sinkronisasi selesai", { variant: "success" });
    },
    onError: (err: unknown) => {
      pushToast(
        err instanceof Error ? err.message : "Sinkronisasi gagal",
        { variant: "error" }
      );
    },
  });

  const createSyncLinkMutation = useMutation({
    mutationFn: () => tauriApi.createInvite(bookId),
    onSuccess: (link) => {
      setActiveSyncLink(link);
      setIsQrRevealed(true);
      void queryClient.invalidateQueries({
        queryKey: bookQueryKeys.syncStatus(bookId),
      });
      pushToast("Kode & QR siap digunakan", { variant: "success" });
    },
    onError: (err: unknown) => {
      pushToast(
        err instanceof Error ? err.message : "Gagal membuat kode undangan",
        { variant: "error" }
      );
    },
  });

  const handleOpenAliasModal = (peer: PeerInfo) => {
    setEditingPeer(peer);
    setCustomAliasInput(peer.custom_alias ?? "");
  };

  const handleSaveAlias = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPeer) return;
    const trimmed = customAliasInput.trim();
    try {
      await setPeerCustomAliasMutation.mutateAsync({
        nodeId: editingPeer.node_id,
        customAlias: trimmed || null,
      });
      pushToast("Nama panggilan perangkat berhasil disimpan", {
        variant: "success",
      });
      setEditingPeer(null);
    } catch (err: unknown) {
      pushToast(
        err instanceof Error ? err.message : "Gagal menyimpan nama alias",
        { variant: "error" }
      );
    }
  };

  const handleResetAlias = async () => {
    if (!editingPeer) return;
    try {
      await setPeerCustomAliasMutation.mutateAsync({
        nodeId: editingPeer.node_id,
        customAlias: null,
      });
      pushToast("Nama perangkat dikembalikan ke nama bawaan", {
        variant: "success",
      });
      setEditingPeer(null);
    } catch (err: unknown) {
      pushToast(
        err instanceof Error ? err.message : "Gagal mereset alias",
        { variant: "error" }
      );
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      pushToast(`${label} berhasil disalin`, { variant: "success" });
    } catch {
      pushToast(`Gagal menyalin ${label}`, { variant: "error" });
    }
  };

  const handleSavePasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    setStoredVaultPasscode(passcodeInput);
    pushToast("Kode akses disimpan", { variant: "success" });
    if (vaultEnabled) {
      manualSyncMutation.mutate();
    }
  };

  const peers = peersQuery.data ?? [];

  const statusMeta = React.useMemo(() => {
    if (!vaultEnabled) {
      return {
        dotClass: "bg-zinc-400",
        title: "Hanya di Perangkat Ini",
        subtitle: "Data tidak disinkronkan ke perangkat lain.",
      };
    }
    if (syncStatus.state === "syncing") {
      return {
        dotClass: "bg-primary animate-pulse",
        title: "Menyinkronkan...",
        subtitle:
          pendingOps > 0
            ? `Mengirim ${pendingOps} perubahan...`
            : "Memeriksa pembaruan terbaru...",
      };
    }
    if (
      syncStatus.error_code === "PASSCODE_REQUIRED" ||
      syncStatus.error_code === "PASSCODE_INVALID"
    ) {
      return {
        dotClass: "bg-amber-400",
        title: "Butuh Kode Akses",
        subtitle:
          syncStatus.error_message ||
          "Masukkan kode akses untuk melanjutkan sinkronisasi.",
      };
    }
    if (syncStatus.error_code === "OFFLINE") {
      return {
        dotClass: "bg-amber-400",
        title: "Sedang Offline",
        subtitle:
          pendingOps > 0
            ? `${pendingOps} perubahan akan dikirim otomatis saat online.`
            : "Perubahan akan dikirim otomatis saat kembali online.",
      };
    }
    if (syncStatus.state === "error") {
      return {
        dotClass: "bg-rose-500",
        title: "Kendala Sinkronisasi",
        subtitle:
          syncStatus.error_message ||
          "Gagal terhubung. Akan mencoba lagi otomatis.",
      };
    }
    if (pendingOps > 0) {
      return {
        dotClass: "bg-amber-400",
        title: `${pendingOps} perubahan menunggu dikirim`,
        subtitle: "Perubahan akan dikirim secara otomatis.",
      };
    }
    return {
      dotClass: "bg-emerald-500",
      title: "Tersinkronisasi",
      subtitle: syncStatus.last_synced_at
        ? `Terakhir sinkron ${formatRelativeTime(syncStatus.last_synced_at)} (${formatDateTime(syncStatus.last_synced_at)})`
        : "Siap disinkronkan dengan perangkat lain.",
    };
  }, [vaultEnabled, syncStatus, pendingOps]);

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
              Sinkronisasi Antar-Perangkat
            </h1>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Gunakan buku yang sama di HP dan laptop tanpa harus online
              bersamaan.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="btn-manual-sync"
            disabled={!vaultEnabled || manualSyncMutation.isPending}
            onClick={() => manualSyncMutation.mutate()}
            className="nav-touch-item inline-flex h-8 items-center gap-1.5 rounded-full bg-cta-surface px-3.5 text-xs font-semibold text-cta-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${
                manualSyncMutation.isPending || syncStatus.state === "syncing"
                  ? "animate-spin"
                  : ""
              }`}
            />
            <span>Sync Sekarang</span>
          </button>

          <Link
            to="/books/$bookId/backup"
            params={{ bookId }}
            className="nav-touch-item inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-black/[0.04] px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted dark:bg-white/[0.06]"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-primary" />
            <span>Cadangkan</span>
          </Link>
        </div>
      </div>

      {/* 1-Time Migration Banner for Legacy OPFS Books (Q16-A) */}
      {needsMigrationPrompt && (
        <div
          data-testid="vault-migration-banner"
          className="glass-card border border-primary/40 bg-primary/[0.06] p-4 sm:p-5"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-cta-surface text-cta-foreground">
                <Cloud className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-xs font-bold text-foreground sm:text-sm">
                  Aktifkan Sinkronisasi untuk Buku Ini?
                </h2>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  Gunakan buku ini di HP atau laptop lain secara otomatis.
                </p>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={dismissPromptMutation.isPending}
                onClick={() => dismissPromptMutation.mutate()}
                className="nav-touch-item h-9 rounded-full border border-border bg-black/[0.04] px-3.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground dark:bg-white/[0.06]"
              >
                Biarkan Lokal Saja
              </button>
              <button
                type="button"
                data-testid="btn-enable-vault-migration"
                disabled={toggleVaultMutation.isPending}
                onClick={() => toggleVaultMutation.mutate(true)}
                className="nav-touch-item h-9 rounded-full bg-cta-surface px-4 text-xs font-semibold text-cta-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {toggleVaultMutation.isPending
                  ? "Mengaktifkan..."
                  : "Aktifkan Sinkronisasi"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left Column: Vault Status + Sync Link & QR */}
        <div className="space-y-4 lg:col-span-7">
          {/* Vault Status & Local-Only Toggle */}
          <div className="glass-card space-y-3.5 p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-border bg-black/[0.04] text-primary dark:bg-white/[0.06]">
                  {vaultEnabled ? (
                    <Cloud className="h-5 w-5" />
                  ) : (
                    <CloudOff className="h-5 w-5 text-muted-foreground" />
                  )}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 rounded-full ${statusMeta.dotClass}`}
                    />
                    <h2 className="text-xs font-bold text-foreground sm:text-sm">
                      {statusMeta.title}
                    </h2>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    {statusMeta.subtitle}
                  </p>
                </div>
              </div>

              {!isDesktop && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={vaultEnabled}
                  aria-label="Aktifkan sinkronisasi"
                  data-testid="toggle-vault-sync"
                  disabled={toggleVaultMutation.isPending}
                  onClick={() => toggleVaultMutation.mutate(!vaultEnabled)}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                    vaultEnabled
                      ? "border-primary bg-primary"
                      : "border-border bg-black/15 dark:bg-white/15"
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                      vaultEnabled ? "translate-x-5" : "translate-x-1"
                    }`}
                  />
                </button>
              )}
            </div>
          </div>

          {/* Pairing Code & QR Section */}
          <div className="glass-card space-y-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 text-xs font-bold text-foreground sm:text-sm">
                  <QrCode className="h-4 w-4 text-primary" />
                  <span>Hubungkan Perangkat Lain</span>
                </h2>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  Buat kode atau QR sekali pakai untuk membuka buku ini di HP
                  atau laptop lain. Berlaku 3 menit.
                </p>
              </div>

              <button
                type="button"
                data-testid="btn-generate-sync-link"
                disabled={createSyncLinkMutation.isPending}
                onClick={() => createSyncLinkMutation.mutate()}
                className="nav-touch-item inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-cta-surface px-4 text-xs font-semibold text-cta-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <QrCode className="h-3.5 w-3.5" />
                <span>
                  {createSyncLinkMutation.isPending
                    ? "Menyiapkan..."
                    : activeSyncLink
                      ? "Buat Kode Baru"
                      : "Buat Kode & QR"}
                </span>
              </button>
            </div>

            {activeSyncLink && (
              <div className="space-y-3 rounded-2xl border border-border bg-black/[0.03] p-4 dark:bg-white/[0.04]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {isEphemeralLink ? (
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                        isLinkExpired
                          ? "border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-400"
                          : "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                      }`}
                    >
                      <Clock className="h-3 w-3" />
                      <span>
                        {isLinkExpired
                          ? "Kode Kedaluwarsa — Buat Baru"
                          : `Berlaku ${formattedCountdown} (1× pakai)`}
                      </span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 className="h-3 w-3" />
                      <span>Sync Link Permanen</span>
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={() => setIsQrRevealed((prev) => !prev)}
                    className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    {isQrRevealed ? (
                      <>
                        <EyeOff className="h-3.5 w-3.5" />
                        <span>Sembunyikan</span>
                      </>
                    ) : (
                      <>
                        <Eye className="h-3.5 w-3.5" />
                        <span>Tampilkan Kode &amp; QR</span>
                      </>
                    )}
                  </button>
                </div>

                {isQrRevealed ? (
                  <div className="flex flex-col items-center gap-3 py-2">
                    {activeSyncLink.pairing_code && (
                      <div className="flex flex-col items-center gap-1">
                        <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                          Ketik di perangkat lain (perhatikan huruf besar/kecil)
                        </span>
                        <div
                          data-testid="pairing-code-display"
                          className={`select-all rounded-2xl border border-primary/30 bg-primary/10 px-6 py-2.5 font-mono text-3xl font-bold tracking-[0.28em] text-foreground ${
                            isLinkExpired ? "opacity-40 line-through" : ""
                          }`}
                        >
                          {activeSyncLink.pairing_code}
                        </div>
                      </div>
                    )}

                    <div
                      className={`rounded-2xl bg-white p-3.5 shadow-sm ${
                        isLinkExpired ? "opacity-30" : ""
                      }`}
                    >
                      <QRCodeSVG
                        value={
                          activeSyncLink.invite_url || activeSyncLink.qr_json
                        }
                        size={176}
                        level="M"
                      />
                    </div>

                    <p className="break-all text-center font-mono text-[11px] text-muted-foreground">
                      {activeSyncLink.invite_url || activeSyncLink.qr_json}
                    </p>

                    <div className="flex w-full flex-wrap items-center justify-center gap-2">
                      {activeSyncLink.pairing_code && (
                        <button
                          type="button"
                          disabled={isLinkExpired}
                          onClick={() =>
                            void handleCopyText(
                              activeSyncLink.pairing_code!,
                              "Kode Pairing"
                            )
                          }
                          className="nav-touch-item inline-flex h-9 items-center gap-1.5 rounded-full bg-cta-surface px-4 text-xs font-semibold text-cta-foreground hover:opacity-90 disabled:opacity-50"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          <span>Salin Kode</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isLinkExpired}
                        onClick={() =>
                          void handleCopyText(
                            activeSyncLink.invite_url || activeSyncLink.qr_json,
                            "Link Pendek"
                          )
                        }
                        className="nav-touch-item inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-black/[0.04] px-3.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50 dark:bg-white/[0.06]"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        <span>Salin Link Pendek</span>
                      </button>
                    </div>

                    {activeSyncLink.token && (
                      <div className="w-full border-t border-border/60 pt-2.5 text-center">
                        <button
                          type="button"
                          onClick={() => setShowRecoveryToken((v) => !v)}
                          className="text-[11px] font-medium text-muted-foreground hover:text-foreground hover:underline"
                        >
                          {showRecoveryToken
                            ? "Sembunyikan Link Darurat Permanen"
                            : "Link Darurat Permanen"}
                        </button>

                        {showRecoveryToken && (
                          <div className="mt-2.5 flex flex-col items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
                            <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">
                              Siapa pun yang memiliki link ini dapat membuka
                              buku ini. Simpan di tempat aman.
                            </p>
                            <button
                              type="button"
                              onClick={() =>
                                void handleCopyText(
                                  activeSyncLink.recovery_url ||
                                    activeSyncLink.token!,
                                  "Link Darurat"
                                )
                              }
                              className="nav-touch-item inline-flex h-8 items-center gap-1.5 rounded-full border border-amber-500/40 bg-background/80 px-3.5 text-[11px] font-semibold text-foreground hover:bg-background"
                            >
                              <Copy className="h-3 w-3" />
                              <span>Salin Link Darurat</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                    <EyeOff className="h-5 w-5" />
                    <p>Kode &amp; QR disembunyikan otomatis demi privasi.</p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Connected Devices + Optional Access Code */}
        <div className="space-y-4 lg:col-span-5">
          {/* Connected Devices List */}
          <div className="glass-card space-y-3.5 p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-xs font-bold text-foreground sm:text-sm">
                <Laptop className="h-4 w-4 text-primary" />
                <span>Perangkat Terhubung</span>
              </h2>
              <span className="rounded-full border border-border bg-black/[0.04] px-2.5 py-0.5 font-mono text-[10px] font-semibold text-muted-foreground dark:bg-white/[0.06]">
                {peers.length} Perangkat Lain
              </span>
            </div>

            {peers.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-border/80 bg-black/[0.02] p-5 text-center dark:bg-white/[0.02]">
                <Info className="mx-auto h-5 w-5 text-muted-foreground" />
                <p className="mt-2 text-xs font-medium text-foreground">
                  Belum ada perangkat lain terhubung
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Buat kode atau QR di samping untuk menyambungkan HP atau
                  laptop lain.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {peers.map((peer) => {
                  const displayName = resolvePeerDisplayName(peer);
                  return (
                    <div
                      key={peer.node_id}
                      className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-black/[0.03] p-3 dark:bg-white/[0.04]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-black/[0.04] text-primary dark:bg-white/[0.06]">
                          <Laptop className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-foreground">
                            {displayName}
                          </p>
                          {peer.last_seen_at && (
                            <p className="mt-0.5 text-[10px] text-muted-foreground">
                              Aktif {formatRelativeTime(peer.last_seen_at)}
                            </p>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        data-testid={`btn-edit-alias-${peer.node_id}`}
                        aria-label={`Ubah nama ${displayName}`}
                        onClick={() => handleOpenAliasModal(peer)}
                        className="nav-touch-item inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-black/[0.04] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground dark:bg-white/[0.06]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Access Code Card (shown only when required by server) */}
          {!isDesktop && (needsPasscode || showPasscodeForm) && (
            <div className="glass-card space-y-3 p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-xs font-bold text-foreground sm:text-sm">
                  <KeyRound className="h-4 w-4 text-primary" />
                  <span>Kode Akses Sinkronisasi</span>
                </h2>
                {!needsPasscode && (
                  <button
                    type="button"
                    onClick={() => setShowPasscodeForm(false)}
                    className="text-[11px] font-medium text-primary hover:underline"
                  >
                    Tutup
                  </button>
                )}
              </div>

              <form
                onSubmit={(e) => void handleSavePasscode(e)}
                className="space-y-2.5"
              >
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  Masukkan kode akses dari pengelola server untuk melanjutkan
                  sinkronisasi.
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    value={passcodeInput}
                    onChange={(e) => setPasscodeInput(e.target.value)}
                    placeholder="Masukkan kode akses..."
                    className="h-10 flex-1 rounded-xl border border-border bg-black/[0.04] px-3 text-base text-foreground placeholder:text-muted-foreground/60 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary dark:bg-white/[0.06]"
                  />
                  <button
                    type="submit"
                    className="nav-touch-item h-10 shrink-0 rounded-full bg-cta-surface px-4 text-xs font-semibold text-cta-foreground hover:opacity-90"
                  >
                    Simpan
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </div>

      {/* Edit Peer Custom Alias Modal */}
      {editingPeer && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-peer-alias-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
        >
          <div className="floating-surface w-full max-w-sm rounded-3xl border border-border p-5">
            <div className="flex items-center justify-between border-b border-border/70 pb-3">
              <h3
                id="edit-peer-alias-title"
                className="text-sm font-semibold text-foreground"
              >
                Ubah Nama Panggilan Perangkat
              </h3>
              <button
                type="button"
                aria-label="Tutup"
                onClick={() => setEditingPeer(null)}
                className="rounded-full border border-border p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleSaveAlias(e)}
              className="mt-4 space-y-4"
            >
              <div>
                <label
                  htmlFor="peer-alias-input"
                  className="mb-1.5 block text-xs font-medium text-muted-foreground"
                >
                  Nama Panggilan
                </label>
                <input
                  id="peer-alias-input"
                  type="text"
                  value={customAliasInput}
                  onChange={(e) => setCustomAliasInput(e.target.value)}
                  placeholder={editingPeer.device_name || "Contoh: HP Pasangan"}
                  maxLength={64}
                  autoFocus
                  className="flex h-10 w-full rounded-xl border border-border bg-black/[0.04] px-3 py-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary dark:bg-white/[0.06]"
                />
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-3">
                <button
                  type="button"
                  onClick={() => void handleResetAlias()}
                  className="inline-flex items-center gap-1 rounded-full border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Reset</span>
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingPeer(null)}
                    className="rounded-full border border-border px-3.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={setPeerCustomAliasMutation.isPending}
                    className="rounded-full bg-cta-surface px-4 py-1.5 text-xs font-semibold text-cta-foreground hover:opacity-90 disabled:opacity-50"
                  >
                    Simpan
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
