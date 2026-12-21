import * as React from "react";
import { Link, Outlet, useLocation } from "@tanstack/react-router";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import { Settings, Sparkles } from "lucide-react";
import { type BookMetadata } from "../../lib/tauri-api";
import { useBookFinance, useBookSyncEvents } from "../../hooks/useBookFinance";
import { useAiStore } from "../../stores/ai-store";
import { useUiStore } from "../../stores/ui-store";
import { AiByokConfigDrawer } from "../ai/AiByokConfigDrawer";
import { AiCopilotDrawer } from "../ai/AiCopilotDrawer";
import { TransactionDialog } from "../transactions/TransactionDialog";
import Logo from "../ui/Logo";
import { FloatingNavbar } from "./FloatingNavbar";

export interface BookLayoutProps {
  bookId: string;
  bookMeta: BookMetadata;
}

export const BookLayout: React.FC<BookLayoutProps> = ({
  bookId,
  bookMeta,
}) => {
  const location = useLocation();
  useBookSyncEvents(bookId);

  const shouldReduceMotion = useReducedMotion();

  React.useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [location.pathname]);

  const isNewTransactionModalOpen = useUiStore(
    (s) => s.isNewTransactionModalOpen
  );
  const setNewTransactionModalOpen = useUiStore(
    (s) => s.setNewTransactionModalOpen
  );
  const isCopilotOpen = useAiStore((s) => s.isCopilotOpen);
  const setCopilotOpen = useAiStore((s) => s.setCopilotOpen);

  const {
    accountsQuery,
    categoriesQuery,
    addTransactionMutation,
    updateTransactionMutation,
    transferBetweenBooksMutation,
  } = useBookFinance({ bookId });

  const isSettingsActive = location.pathname.endsWith("/settings");

  return (
    <div className="flex min-h-screen flex-col text-foreground">
      {/* Minimalist Top App Bar */}
      <motion.header
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{
          duration: shouldReduceMotion ? 0.08 : 0.22,
          ease: [0.22, 1, 0.36, 1],
        }}
        className="sticky top-0 z-30 border-b border-border/70 bg-dock/70 backdrop-blur-md"
      >
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          {/* Left: Brand Logo + Title & Subtitle */}
          <Link
            to="/books/$bookId/dashboard"
            params={{ bookId }}
            className="flex min-w-0 items-center gap-3 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <Logo
              className="h-8 w-8 shrink-0 text-foreground"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold leading-tight tracking-tight text-foreground sm:text-base">
                Money Manager
              </p>
              <p className="truncate text-[11px] leading-tight text-muted-foreground sm:text-xs">
                Take control of your money
              </p>
            </div>
          </Link>

          {/* Right: AI Assistant + Settings Action */}
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              data-testid="navbar-ai-copilot-toggle"
              onClick={() => setCopilotOpen(true)}
              aria-label="Buka Asisten AI"
              title="Asisten AI"
              className={`nav-touch-item inline-flex h-10 items-center gap-1.5 rounded-full px-3 transition-colors focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary ${
                isCopilotOpen
                  ? "border-transparent bg-cta-surface text-cta-foreground"
                  : "text-primary hover:bg-primary/20"
              }`}
            >
              <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="hidden text-xs font-bold sm:inline">
                Asisten AI
              </span>
            </button>

            <Link
              to="/books/$bookId/settings"
              params={{ bookId }}
              data-testid="navbar-settings-link"
              aria-label="Pengaturan"
              aria-current={isSettingsActive ? "page" : undefined}
              title="Pengaturan"
              className={`nav-touch-item inline-flex h-10 w-10 items-center justify-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary ${
                isSettingsActive
                  ? "border-transparent bg-cta-surface text-cta-foreground"
                  : " text-foreground hover:bg-black/[0.1] dark:bg-white/[0.09] dark:hover:bg-white/[0.15]"
              }`}
            >
              <Settings className="h-[18px] w-[18px]" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </motion.header>

      {/* Main Content Container: Centered Responsive Shell with Safe Dock Clearance */}
      <main
        className="mx-auto w-full max-w-5xl flex-1 px-4 pt-4 sm:px-6 sm:pt-5"
        style={{
          paddingBottom:
            "calc(10.5rem + env(safe-area-inset-bottom, 24px))",
        }}
      >
        <AnimatePresence mode="wait">
          <motion.div
            key={location.pathname}
            initial={{
              opacity: 0,
              y: shouldReduceMotion ? 0 : 6,
            }}
            animate={{
              opacity: 1,
              y: 0,
            }}
            exit={{
              opacity: 0,
              y: shouldReduceMotion ? 0 : -4,
            }}
            transition={{
              duration: shouldReduceMotion ? 0.08 : 0.22,
              ease: [0.22, 1, 0.36, 1],
            }}
            className="w-full"
          >
            <Outlet />
          </motion.div>
        </AnimatePresence>
      </main>

      {/* Floating Pill Bottom Navigation Bar (Home, Transaksi, Akun, Laporan, Anggaran) + Add Transaction FAB */}
      <FloatingNavbar
        bookId={bookId}
        onAddTransaction={() => setNewTransactionModalOpen(true)}
      />

      <TransactionDialog
        isOpen={isNewTransactionModalOpen}
        onClose={() => setNewTransactionModalOpen(false)}
        bookId={bookId}
        accounts={accountsQuery.data ?? []}
        categories={categoriesQuery.data ?? []}
        editingTx={null}
        onAddTransaction={(input) => addTransactionMutation.mutateAsync(input)}
        onUpdateTransaction={(input) =>
          updateTransactionMutation.mutateAsync(input)
        }
        onTransferBetweenBooks={(input) =>
          transferBetweenBooksMutation.mutateAsync(input)
        }
      />

      <AiCopilotDrawer bookId={bookId} bookName={bookMeta?.name} />
      <AiByokConfigDrawer />
    </div>
  );
};
