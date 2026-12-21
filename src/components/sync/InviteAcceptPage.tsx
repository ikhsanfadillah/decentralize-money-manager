import * as React from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Cloud,
  RefreshCw,
  ShieldCheck,
  Users,
} from "lucide-react";
import { tauriApi, type BookKind } from "../../lib/tauri-api";
import { extractPairingCode } from "../../lib/sync-vault-crypto";
import { decodeInviteToken, type InviteTokenPayload } from "../../lib/web-core";
import { pushToast } from "../../lib/toast";

export interface InviteAcceptPageProps {
  pairingCode?: string;
}

function formatCountdown(remainingSecs: number): string {
  const clamped = Math.max(0, Math.floor(remainingSecs));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

export const InviteAcceptPage: React.FC<InviteAcceptPageProps> = ({
  pairingCode,
}) => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const search = useSearch({ strict: false }) as { d?: string };

  const [rawInput] = React.useState<string>(() => {
    if (pairingCode && pairingCode.trim().length > 0) {
      return pairingCode.trim();
    }
    if (search?.d && typeof search.d === "string" && search.d.trim().length > 0) {
      return search.d.trim();
    }
    if (typeof window !== "undefined" && window.location.hash.includes("d=")) {
      try {
        const qIdx = window.location.hash.indexOf("?");
        if (qIdx >= 0) {
          const params = new URLSearchParams(window.location.hash.slice(qIdx));
          const val = params.get("d");
          if (val) return val.trim();
        }
      } catch {
        // Ignore
      }
    }
    return "";
  });

  const [parsedPayload, setParsedPayload] =
    React.useState<InviteTokenPayload | null>(null);
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  const isEphemeralPairing = Boolean(
    parsedPayload && !parsedPayload.is_permanent
  );

  React.useEffect(() => {
    if (!isEphemeralPairing) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isEphemeralPairing]);

  React.useEffect(() => {
    let cancelled = false;

    if (!rawInput) {
      pushToast("Link atau kode pairing tidak valid", {
        variant: "error",
      });
      void navigate({ to: "/" });
      return;
    }

    const resolve = async () => {
      try {
        const shortCode = extractPairingCode(rawInput);
        if (shortCode) {
          const resolved = await tauriApi.resolvePairingCode(shortCode);
          if (!cancelled) {
            setParsedPayload(resolved.payload);
          }
          return;
        }
        const decoded = decodeInviteToken(rawInput);
        if (!cancelled) {
          setParsedPayload(decoded);
        }
      } catch (err: unknown) {
        if (cancelled) return;
        const msg =
          err instanceof Error
            ? err.message
            : "Kode pairing tidak ditemukan atau sudah kedaluwarsa";
        pushToast("Kode pairing tidak valid", {
          description: msg,
          variant: "error",
        });
        void navigate({ to: "/" });
      }
    };

    void resolve();
    return () => {
      cancelled = true;
    };
  }, [rawInput, navigate]);

  const booksQuery = useQuery({
    queryKey: ["books"],
    queryFn: () => tauriApi.listBooks(),
  });

  const existingBook = React.useMemo(() => {
    if (!parsedPayload || !booksQuery.data) return null;
    return booksQuery.data.find((b) => b.id === parsedPayload.book_id) ?? null;
  }, [parsedPayload, booksQuery.data]);

  const remainingSecs = React.useMemo(() => {
    if (!isEphemeralPairing || !parsedPayload?.expires_at) return null;
    return Math.ceil((new Date(parsedPayload.expires_at).getTime() - nowMs) / 1000);
  }, [isEphemeralPairing, parsedPayload, nowMs]);

  const isExpired = remainingSecs !== null && remainingSecs <= 0;

  const joinMutation = useMutation({
    mutationFn: async () => {
      if (!parsedPayload) throw new Error("Kode pairing belum siap");
      const kind = (parsedPayload.book_kind || "PERSONAL") as BookKind;
      return await tauriApi.joinBookFromInvite(rawInput, kind);
    },
    onSuccess: (meta) => {
      void queryClient.invalidateQueries({ queryKey: ["books"] });
      pushToast(`Berhasil bergabung ke Book '${meta.name}'!`, {
        variant: "success",
      });
      void navigate({
        to: "/books/$bookId/dashboard",
        params: { bookId: meta.id },
      });
    },
    onError: (err: unknown) => {
      const msg =
        err instanceof Error ? err.message : "Gagal memproses kode pairing";
      pushToast("Gagal bergabung ke Book", {
        description: msg,
        variant: "error",
      });
    },
  });

  const handleOpenExistingBook = () => {
    if (!existingBook) return;
    void navigate({
      to: "/books/$bookId/dashboard",
      params: { bookId: existingBook.id },
    });
  };

  const handleResyncExistingBook = async () => {
    if (!existingBook) return;
    try {
      await tauriApi.triggerManualSync(existingBook.id);
      pushToast("Sinkronisasi Sync Vault selesai", { variant: "info" });
      void navigate({
        to: "/books/$bookId/dashboard",
        params: { bookId: existingBook.id },
      });
    } catch {
      handleOpenExistingBook();
    }
  };

  if (!parsedPayload) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center p-4">
        <div className="glass-card flex flex-col items-center gap-3 px-8 py-6 text-muted-foreground">
          <RefreshCw className="h-7 w-7 animate-spin text-primary" />
          <p className="text-sm font-medium text-foreground">
            Memvalidasi kode pairing...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="animate-page-in mx-auto flex min-h-[75vh] w-full max-w-lg items-center justify-center p-4">
      <div className="glass-card w-full p-6 sm:p-8">
        {existingBook ? (
          <div className="flex flex-col items-center text-center">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-8 w-8" />
            </div>

            <span className="mb-2 inline-flex items-center rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
              Book Sudah Terdaftar
            </span>

            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              {existingBook.name}
            </h1>

            <p className="mt-2 text-sm text-muted-foreground">
              Book keuangan ini sudah tersimpan di perangkat Anda. Anda dapat
              langsung membukanya atau menarik pembaruan terbaru dari Sync
              Vault.
            </p>

            <div className="mt-6 flex w-full flex-col gap-3">
              <button
                type="button"
                onClick={handleOpenExistingBook}
                className="nav-touch-item flex w-full items-center justify-center gap-2 rounded-full bg-cta-surface px-5 py-3 text-sm font-semibold text-cta-foreground transition-opacity hover:opacity-90 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary"
              >
                <BookOpen className="h-4 w-4" />
                Buka Book Sekarang
              </button>

              <button
                type="button"
                onClick={handleResyncExistingBook}
                className="nav-touch-item flex w-full items-center justify-center gap-2 rounded-full border border-border bg-black/[0.04] px-5 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-muted dark:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary"
              >
                <RefreshCw className="h-4 w-4" />
                Tarik Pembaruan &amp; Buka
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col">
            <div className="mb-5 flex items-center justify-between border-b border-border/70 pb-4">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-cta-surface text-cta-foreground">
                  <Cloud className="h-5 w-5" />
                </div>
                <div>
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-primary">
                    Sync Vault · End-to-End Encrypted
                  </span>
                  <h2 className="text-lg font-bold tracking-tight text-foreground">
                    Gabung ke Book Keuangan
                  </h2>
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-primary/30 bg-primary/10 p-4">
              <span className="text-xs text-muted-foreground">Nama Book:</span>
              <p className="mt-0.5 text-xl font-bold text-foreground">
                {parsedPayload.book_name}
              </p>
              {isEphemeralPairing && remainingSecs !== null ? (
                <div
                  className={`mt-2 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
                    isExpired
                      ? "border-rose-500/40 bg-rose-500/15 text-rose-600 dark:text-rose-400"
                      : "border-primary/35 bg-black/[0.05] text-primary dark:bg-white/[0.06]"
                  }`}
                >
                  <Clock className="h-3 w-3" />
                  <span>
                    {isExpired
                      ? "Kode kedaluwarsa"
                      : `Berlaku ${formatCountdown(remainingSecs)} lagi (1× pakai)`}
                  </span>
                </div>
              ) : (
                <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-3 w-3" />
                  <span>Token Pemulihan Permanen</span>
                </div>
              )}
            </div>

            <div className="contrast-card mt-4 flex items-start gap-3 p-3.5 text-xs text-white/85">
              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white text-zinc-950">
                <ShieldCheck className="h-4 w-4" />
              </div>
              <span className="leading-relaxed">
                Seluruh transaksi diunduh dari Sync Vault dan didekripsi lokal
                di perangkat Anda menggunakan{" "}
                <strong className="text-amber-300">Book Key</strong>. Server
                tidak dapat membaca catatan keuangan Anda.
              </span>
            </div>

            <div className="mt-6 flex flex-col gap-2.5">
              <button
                type="button"
                disabled={joinMutation.isPending || isExpired}
                onClick={() => joinMutation.mutate()}
                className="nav-touch-item flex w-full items-center justify-center gap-2 rounded-full bg-cta-surface px-5 py-3 text-sm font-semibold text-cta-foreground transition-opacity hover:opacity-90 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary disabled:opacity-50"
              >
                {joinMutation.isPending ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    Mengunduh &amp; Mendekripsi Data...
                  </>
                ) : (
                  <>
                    <Users className="h-4 w-4" />
                    Gabung ke Book Ini
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={joinMutation.isPending}
                onClick={() => void navigate({ to: "/" })}
                className="w-full rounded-full py-2.5 text-center text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                Batal
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
