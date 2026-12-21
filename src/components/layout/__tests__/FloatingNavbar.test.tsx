import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { FloatingNavbar } from "../FloatingNavbar";

const mockUseLocation = vi.fn(() => ({ pathname: "/books/book-123/dashboard" }));

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    className,
    params,
    ...props
  }: {
    children: React.ReactNode;
    to: string;
    className?: string;
    params?: Record<string, string>;
  }) => {
    const resolvedHref = params?.bookId
      ? to.replace("$bookId", params.bookId)
      : to;
    return (
      <a href={resolvedHref} className={className} {...props}>
        {children}
      </a>
    );
  },
  useLocation: () => mockUseLocation(),
}));

describe("FloatingNavbar", () => {
  it("renders the 5 navigation items including Akun in the center and a separate floating Add Transaction FAB", () => {
    mockUseLocation.mockReturnValue({
      pathname: "/books/book-123/dashboard",
    });
    const onAdd = vi.fn();
    render(<FloatingNavbar bookId="book-123" onAddTransaction={onAdd} />);

    // Verify nav accessibility
    const nav = screen.getByRole("navigation", { name: "Navigasi Buku" });
    expect(nav).toBeInTheDocument();

    // Verify 5 navigation items in order inside the nav pill
    const navLinks = Array.from(nav.querySelectorAll("a"));
    expect(navLinks.map((a) => a.textContent)).toEqual([
      "Home",
      "Transaksi",
      "Akun",
      "Laporan",
      "Anggaran",
    ]);
    expect(navLinks[2]).toHaveAttribute("href", "/books/book-123/accounts");

    // Verify the floating + FAB sits outside the nav pill
    const fabButton = screen.getByTestId("fab-add-transaction");
    expect(fabButton).toBeInTheDocument();
    expect(nav.contains(fabButton)).toBe(false);
    expect(fabButton).toHaveAttribute("aria-label", "Tambah Transaksi Baru");
    expect(fabButton.className).toContain("floating-navbar-fab");
    expect(fabButton.className).toContain("pointer-events-auto");
    expect(fabButton.className).toContain("h-14");
    expect(fabButton.className).toContain("w-14");
    expect(fabButton.className).toContain("bg-cta-surface");
    expect(fabButton.className).toContain("text-cta-foreground");

    // Click FAB button
    fireEvent.click(fabButton);
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("applies active styles and aria-current indicator to the active route item including Akun", () => {
    mockUseLocation.mockReturnValue({
      pathname: "/books/book-123/accounts",
    });

    render(<FloatingNavbar bookId="book-123" onAddTransaction={vi.fn()} />);

    const accountsLink = screen.getByText("Akun").closest("a");
    expect(accountsLink).toHaveAttribute("href", "/books/book-123/accounts");
    expect(accountsLink).toHaveAttribute("aria-current", "page");
    expect(accountsLink?.className).toContain("text-foreground");

    const homeLink = screen.getByText("Home").closest("a");
    expect(homeLink).not.toHaveAttribute("aria-current");
    expect(homeLink?.className).toContain("text-muted-foreground");

    expect(screen.getByTestId("fab-add-transaction")).toBeInTheDocument();
  });

  it.each([
    "/books/book-123/settings",
    "/books/book-123/sync",
    "/books/book-123/backup",
    "/books/book-123/categories",
  ])("hides the Add Transaction FAB on secondary route %s", (pathname) => {
    mockUseLocation.mockReturnValue({ pathname });

    render(<FloatingNavbar bookId="book-123" onAddTransaction={vi.fn()} />);

    expect(screen.getByRole("navigation", { name: "Navigasi Buku" })).toBeInTheDocument();
    expect(screen.queryByTestId("fab-add-transaction")).not.toBeInTheDocument();
  });

  it("uses Neutral Zinc capsule dock tokens on navigation container and links", () => {
    mockUseLocation.mockReturnValue({
      pathname: "/books/book-123/transactions",
    });

    render(<FloatingNavbar bookId="book-123" onAddTransaction={vi.fn()} />);

    const nav = screen.getByRole("navigation", { name: "Navigasi Buku" });
    expect(nav.className).toContain("floating-navbar-pill");
    expect(nav.className).toContain("bg-dock");
    expect(nav.className).toContain("border-border");
    expect(nav.className).toContain("rounded-full");

    const txLink = screen.getByText("Transaksi").closest("a");
    expect(txLink?.className).toContain("text-foreground");

    const homeLink = screen.getByText("Home").closest("a");
    expect(homeLink?.className).toContain("text-muted-foreground");
  });
});

