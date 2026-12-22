import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Check,
  ChevronDown,
  Gift,
  MessageCircle,
  Package,
  PlayCircle,
  RotateCcw,
  ShoppingCart,
  Sparkles,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { listPublicProducts } from "@/lib/catalog.functions";
import { listPublicBundles, type PublicBundle } from "@/lib/bundles.functions";
import { listTrialProductIds } from "@/lib/trial.functions";
import { getWhatsAppLink } from "@/lib/whatsapp";
import { products, type Product } from "./data";
import { CheckoutModal } from "./CheckoutModal";
import { BundleCheckoutModal } from "./BundleCheckoutModal";
import { TrialModal } from "./TrialModal";
import { VideoTutorialModal } from "./VideoTutorialModal";

/**
 * Asisten rekomendasi produk (rule-based, tanpa AI, tanpa biaya per chat).
 *
 * - Harga, paket bundling, dan nilai "hemat" SELALU dari database (query yang
 *   sama dengan kartu produk dan seksi Bundling). Tidak ada angka yang di-hard-code.
 * - Fitur, deskripsi, dan video diambil dari data.ts.
 * - Tombol Beli, Coba Gratis, dan Video memakai modal yang sudah ada.
 */

type Tier = "lengkap" | "standar";
type FieldId = "jasa" | "dagang" | "manufaktur" | "konstruksi" | "stok" | "bukukas";
type Stage = "busy" | "field" | "version" | "stokType" | "bundle" | "result";
type Msg = { id: number; from: "bot" | "user"; text: string };
type Result = { product: Product; tier: Tier; subId: string | null };
type Flow = { remaining: FieldId[]; picks: Result[]; current: FieldId | null; multi: boolean };
type BundleCheckout = { id: string; name: string; items: string[]; price: number };

const FIELDS: {
  id: FieldId;
  label: string;
  productId: string;
  onlyLengkap?: boolean;
}[] = [
  { id: "jasa", label: "Jasa", productId: "jasa" },
  { id: "dagang", label: "Dagang / Toko", productId: "dagang" },
  { id: "manufaktur", label: "Manufaktur / Produksi", productId: "manufaktur" },
  { id: "konstruksi", label: "Konstruksi", productId: "kontraktor", onlyLengkap: true },
  { id: "stok", label: "Stok Barang saja", productId: "stok" },
  { id: "bukukas", label: "Hanya catat kas", productId: "bukukas", onlyLengkap: true },
];

const GREETING =
  "Halo Kak! 😊 Boleh cerita, usahanya bergerak di bidang apa? Bisa pilih lebih dari satu ya.";
const VERSION_QUESTION =
  "Apakah sudah butuh laporan keuangan lengkap (hutang piutang, arus kas, rekonsiliasi bank)?";
const STOK_VERSION_QUESTION =
  "Apakah penjualannya lewat agen, reseller, atau salesman, dan butuh invoice serta surat jalan otomatis?";
const STOK_TYPE_QUESTION = "Penjualannya dikelola lewat siapa?";
const MULTI_TEXT =
  "Wah, usahanya punya lebih dari satu bidang. Kami cek dulu paket bundling yang paling pas ya 🔎";
const RESULT_TEXT = "Ini rekomendasi yang paling cocok buat Kakak 👇";
const RESULT_MULTI_TEXT =
  "Ini pilihan program untuk tiap bidang usaha Kakak. Bandingkan fiturnya dulu ya 👇";
const BUNDLES_COLLAPSED = 2;

const formatRp = (n: number) => "Rp " + n.toLocaleString("id-ID");

/** product UUID (DB) -> keluarga produk di data.ts ("jasa", "dagang", dst.) */
const ID_TO_FAMILY: Map<string, string> = (() => {
  const map = new Map<string, string>();
  for (const p of products) {
    map.set(p.variants.lengkap.dbProductId, p.id);
    if (p.variants.standar) map.set(p.variants.standar.dbProductId, p.id);
    for (const s of p.subVariants ?? []) if (s.dbProductId) map.set(s.dbProductId, p.id);
  }
  return map;
})();

/**
 * Paket bundling yang cakupan bidangnya PERSIS sama dengan pilihan pengguna.
 * Best seller dulu, lalu dari harga termurah. Paket yang berisi produk yang
 * tidak dikenal dilewati supaya tidak salah rekomendasi.
 */
export function matchBundles(families: string[], bundles: PublicBundle[]): PublicBundle[] {
  const want = new Set(families);
  return bundles
    .filter((b) => {
      const fams = b.productIds.map((id) => ID_TO_FAMILY.get(id));
      if (fams.length === 0 || fams.some((f) => !f)) return false;
      const have = new Set(fams as string[]);
      return have.size === want.size && [...want].every((f) => have.has(f));
    })
    .sort((a, b) => Number(b.bestSeller) - Number(a.bestSeller) || a.bundlePrice - b.bundlePrice);
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function featureList(product: Product, tier: Tier, subId: string | null): string[] {
  const sub = subId ? product.subVariants?.find((s) => s.id === subId) : undefined;
  const all = sub
    ? sub.features
    : tier === "lengkap"
      ? [...product.baseFeatures, ...product.extraFeatures]
      : product.baseFeatures;
  return all.filter((f) => f.toLowerCase() !== "home");
}

// ---------- potongan tampilan kecil ----------

function Avatar() {
  return (
    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-brand text-white shadow-soft">
      <Sparkles className="h-4 w-4" aria-hidden="true" />
    </span>
  );
}

function BotBubble({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <Avatar />
      <div className="max-w-[85%] whitespace-pre-line rounded-2xl rounded-tl-md border border-brand-mint/40 bg-white px-3.5 py-2.5 text-sm leading-relaxed text-brand-navy shadow-soft">
        {children}
      </div>
    </div>
  );
}

function BonusNote() {
  return (
    <div className="flex items-start gap-2 rounded-xl bg-brand-mint/20 px-3 py-2 text-xs font-semibold text-brand-navy">
      <Gift className="mt-0.5 h-4 w-4 shrink-0 text-brand-teal" aria-hidden="true" />
      <span>
        16 Bonus Gratis
        <span className="block font-medium text-brand-navy/70">Senilai Rp1.500.000</span>
      </span>
    </div>
  );
}

/** Kartu rekomendasi satu produk, lengkap dengan modal beli / trial / video miliknya sendiri. */
function ProductCard({
  result,
  priceById,
  trialIds,
  showWhatsApp,
}: {
  result: Result;
  priceById: Map<string, number>;
  trialIds: string[];
  showWhatsApp: boolean;
}) {
  const [modal, setModal] = useState<null | "checkout" | "trial" | "video">(null);
  const { product, tier, subId } = result;
  const sub = subId ? product.subVariants?.find((s) => s.id === subId) : undefined;
  const variant =
    tier === "lengkap" ? product.variants.lengkap : (product.variants.standar ?? product.variants.lengkap);
  const dbId = sub?.dbProductId ?? variant.dbProductId;
  const tierLabel = tier === "lengkap" ? "Lengkap" : "Standar";
  const price = priceById.get(dbId) ?? null;
  const features = featureList(product, tier, subId);
  const trialEnabled = trialIds.includes(dbId);
  const subName = sub?.name ?? null;

  return (
    <>
      <div className="rounded-3xl border border-brand-mint/40 bg-white p-4 shadow-card sm:ml-10">
        <div className="flex items-start gap-3">
          <span
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br ${product.accent} text-brand-teal`}
          >
            <product.icon className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-base font-extrabold leading-tight text-brand-navy">{product.name}</p>
            <p className="mt-1 inline-block rounded-full bg-brand-teal/10 px-2.5 py-0.5 text-xs font-bold text-brand-teal">
              Versi {tierLabel}
              {subName ? ` · ${subName}` : ""}
            </p>
          </div>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-brand-navy/80">{product.description}</p>

        <ul className="mt-3 space-y-1.5">
          {features.map((f) => (
            <li key={f} className="flex items-start gap-2 text-xs font-medium text-brand-navy">
              <span className="mt-px flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-gradient-brand text-white">
                <Check className="h-2.5 w-2.5" strokeWidth={3} aria-hidden="true" />
              </span>
              <span>{f}</span>
            </li>
          ))}
        </ul>

        <div className="mt-3 border-t border-brand-mint/40 pt-3">
          {price !== null ? (
            <p className="text-3xl font-extrabold text-brand-navy">{formatRp(price)}</p>
          ) : (
            <p className="text-sm font-semibold text-brand-navy/60">Memuat harga…</p>
          )}
          <p className="text-xs font-medium text-brand-navy/70">Bayar sekali, pakai seumur hidup</p>
        </div>

        <div className="mt-3">
          <BonusNote />
        </div>

        <div className="mt-3 flex flex-col gap-2">
          <Button variant="brand" size="pill" disabled={price === null} onClick={() => setModal("checkout")}>
            <ShoppingCart className="h-4 w-4" aria-hidden="true" />
            Beli Sekarang
          </Button>
          {trialEnabled && (
            <Button variant="brandOutline" size="pill" onClick={() => setModal("trial")}>
              <Gift className="h-4 w-4" aria-hidden="true" />
              Coba Gratis Dulu
            </Button>
          )}
          <Button variant="brandOutline" size="pill" onClick={() => setModal("video")}>
            <PlayCircle className="h-4 w-4" aria-hidden="true" />
            Lihat Video Tutorial
          </Button>
          {showWhatsApp && (
            <Button variant="whatsapp" size="pill" asChild>
              <a
                href={getWhatsAppLink(`Halo, saya ingin konsultasi mengenai ${product.name} Versi ${tierLabel}.`)}
                target="_blank"
                rel="noopener noreferrer"
              >
                <MessageCircle className="h-4 w-4" aria-hidden="true" />
                Tanya via WhatsApp
              </a>
            </Button>
          )}
        </div>
      </div>

      <CheckoutModal
        open={modal === "checkout"}
        onOpenChange={(v) => setModal(v ? "checkout" : null)}
        productId={dbId}
        productName={product.name}
        tierLabel={tierLabel}
        price={price ?? 0}
      />
      {trialEnabled && (
        <TrialModal
          open={modal === "trial"}
          onOpenChange={(v) => setModal(v ? "trial" : null)}
          productId={dbId}
          productName={product.name}
          tierLabel={tierLabel}
        />
      )}
      <VideoTutorialModal
        open={modal === "video"}
        onOpenChange={(v) => setModal(v ? "video" : null)}
        productName={product.name}
        tierLabel={tierLabel}
        videoId={product.youtubeVideoId[tier]}
      />
    </>
  );
}

export function Chatbot() {

  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [typing, setTyping] = useState(false);
  const [stage, setStage] = useState<Stage>("busy");
  const [selected, setSelected] = useState<FieldId[]>([]);
  const [flow, setFlow] = useState<Flow>({ remaining: [], picks: [], current: null, multi: false });
  const [results, setResults] = useState<Result[]>([]);
  const [showMoreBundles, setShowMoreBundles] = useState(false);
  const [bundleCheckout, setBundleCheckout] = useState<BundleCheckout | null>(null);

  const idRef = useRef(0);
  const timers = useRef<number[]>([]);
  const started = useRef(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const autoRef = useRef(false);

  const { data: catalog } = useQuery({
    queryKey: ["public-products"],
    queryFn: () => listPublicProducts(),
    staleTime: 5 * 60_000,
  });
  const { data: bundleData, isError: bundlesFailed } = useQuery({
    queryKey: ["public-bundles"],
    queryFn: () => listPublicBundles(),
    staleTime: 5 * 60_000,
  });
  const { data: trialData } = useQuery({
    queryKey: ["trial-products"],
    queryFn: () => listTrialProductIds(),
    staleTime: 5 * 60_000,
  });

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((t) => window.clearTimeout(t));
  }, []);

  const later = useCallback((fn: () => void, ms: number) => {
    if (ms <= 0) {
      fn();
      return;
    }
    timers.current.push(window.setTimeout(fn, ms));
  }, []);

  const pushMessage = useCallback((from: Msg["from"], text: string) => {
    idRef.current += 1;
    const id = idRef.current;
    setMessages((prev) => [...prev, { id, from, text }]);
  }, []);

  /** Bot "mengetik" sebentar, lalu mengirim pesan dan lanjut ke tahap berikutnya. */
  const botSay = useCallback(
    (text: string, next: () => void) => {
      setStage("busy");
      setTyping(true);
      later(
        () => {
          setTyping(false);
          pushMessage("bot", text);
          next();
        },
        prefersReducedMotion() ? 0 : 700,
      );
    },
    [later, pushMessage],
  );

  const start = useCallback(() => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
    setMessages([]);
    setSelected([]);
    setFlow({ remaining: [], picks: [], current: null, multi: false });
    setResults([]);
    setShowMoreBundles(false);
    setBundleCheckout(null);
    autoRef.current = false;
    botSay(GREETING, () => setStage("field"));
  }, [botSay]);

  // Mulai percakapan saat pertama kali dibuka.
  useEffect(() => {
    if (open && !started.current) {
      started.current = true;
      start();
    }
  }, [open, start]);

  // Fokus ke panel saat dibuka, kembali ke tombol saat ditutup.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      panelRef.current?.focus();
    } else if (wasOpen.current) {
      launcherRef.current?.focus();
    }
    wasOpen.current = open;
  }, [open]);

  // Gulir otomatis (di dalam panel, bukan halaman): ke pesan terbaru, tapi untuk
  // hasil rekomendasi berhenti di AWAL hasil supaya kartu pertama tidak kepotong.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const anchor = anchorRef.current;
    if ((stage === "bundle" || stage === "result") && anchor && !typing) {
      const top =
        anchor.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 12;
      el.scrollTop = Math.max(0, top);
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, typing, stage, results]);

  const showResults = useCallback(
    (picks: Result[]) => {
      botSay(picks.length > 1 ? RESULT_MULTI_TEXT : RESULT_TEXT, () => {
        setResults(picks);
        setStage("result");
      });
    },
    [botSay],
  );

  /**
   * Tanya versi untuk bidang berikutnya. Bidang yang hanya punya satu versi
   * langsung dimasukkan tanpa ditanya. Bila semua sudah terjawab, tampilkan hasil.
   */
  const askNext = useCallback(
    (remaining: FieldId[], picks: Result[], multi: boolean, lead = "") => {
      let rest = remaining;
      let acc = picks;
      let autoNote: string | null = null;
      while (rest.length > 0) {
        const f = FIELDS.find((x) => x.id === rest[0]);
        const p = f ? products.find((pr) => pr.id === f.productId) : undefined;
        if (f && p && f.onlyLengkap) {
          acc = [...acc, { product: p, tier: "lengkap", subId: null }];
          if (!multi) {
            autoNote = `Siap, usahanya di bidang ${f.label}. Untuk bidang ini tersedia satu versi lengkap, jadi langsung kami carikan rekomendasinya ya 😊`;
          }
          rest = rest.slice(1);
        } else if (f && p) {
          break;
        } else {
          rest = rest.slice(1); // bidang tak dikenal dilewati
        }
      }

      if (rest.length === 0) {
        if (acc.length === 0) {
          botSay(MULTI_TEXT, () => setStage("bundle"));
        } else if (autoNote) {
          botSay(autoNote, () => showResults(acc));
        } else {
          showResults(acc);
        }
        return;
      }

      const field = FIELDS.find((x) => x.id === rest[0])!;
      setFlow({ remaining: rest, picks: acc, current: field.id, multi });
      const question = field.id === "stok" ? STOK_VERSION_QUESTION : VERSION_QUESTION;
      const text = multi
        ? `${lead}${field.label}: ${question}`
        : `Siap, usahanya di bidang ${field.label}. ${question}`;
      botSay(text, () => setStage("version"));
    },
    [botSay, showResults],
  );

  const startProductFlow = useCallback(
    (ids: FieldId[], lead = "") => {
      askNext(ids, [], ids.length > 1, lead);
    },
    [askNext],
  );

  const toggleField = (id: FieldId) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleNext = () => {
    const chosen = FIELDS.filter((f) => selected.includes(f.id));
    if (chosen.length === 0) return;
    pushMessage("user", chosen.map((f) => f.label).join(", "));

    if (chosen.length > 1) {
      botSay(MULTI_TEXT, () => setStage("bundle"));
      return;
    }
    startProductFlow([chosen[0].id]);
  };

  const handleVersion = (full: boolean) => {
    const field = FIELDS.find((f) => f.id === flow.current);
    const product = field ? products.find((p) => p.id === field.productId) : undefined;
    if (!field || !product) return;
    pushMessage("user", full ? "Ya, butuh lengkap" : "Cukup yang sederhana dulu");
    const rest = flow.remaining.slice(1);

    if (!full) {
      askNext(rest, [...flow.picks, { product, tier: "standar", subId: null }], flow.multi);
      return;
    }
    if (field.id === "stok") {
      botSay(STOK_TYPE_QUESTION, () => setStage("stokType"));
      return;
    }
    askNext(rest, [...flow.picks, { product, tier: "lengkap", subId: null }], flow.multi);
  };

  const handleStokType = (subId: string) => {
    const product = products.find((p) => p.id === "stok");
    const sub = product?.subVariants?.find((s) => s.id === subId);
    if (!product || !sub) return;
    pushMessage("user", sub.name);
    const rest = flow.remaining.slice(1);
    askNext(rest, [...flow.picks, { product, tier: "lengkap", subId }], flow.multi);
  };

  const goBundling = () => {
    setOpen(false);
    document.getElementById("bundling")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  // ----- harga dan nama produk dari database -----
  const priceById = new Map<string, number>();
  const nameById = new Map<string, string>();
  for (const p of catalog?.products ?? []) {
    if (!p.id) continue; // kolom view bisa bernilai null
    if (typeof p.price === "number") priceById.set(p.id, p.price);
    if (p.name) nameById.set(p.id, p.name);
  }

  // ----- data rekomendasi bundling (pilihan > 1 bidang) -----
  const selectedFields = FIELDS.filter((f) => selected.includes(f.id));
  const selectedLabels = selectedFields.map((f) => f.label).join(", ");
  const bundlesLoading = bundleData === undefined && !bundlesFailed;
  const bundleMatches =
    stage === "bundle" ? matchBundles(selectedFields.map((f) => f.productId), bundleData?.bundles ?? []) : [];
  const catalogReady = (catalog?.products ?? []).length > 0;
  const visibleBundles = showMoreBundles ? bundleMatches : bundleMatches.slice(0, BUNDLES_COLLAPSED);

  // Belum ada paket bundling yang pas -> langsung tampilkan produk per bidang (bukan ke WhatsApp).
  const startFlowRef = useRef(startProductFlow);
  startFlowRef.current = startProductFlow;
  useEffect(() => {
    if (stage !== "bundle" || typing || bundlesLoading || bundleMatches.length > 0) return;
    if (autoRef.current) return;
    autoRef.current = true;
    const chosen = FIELDS.filter((f) => selected.includes(f.id));
    startFlowRef.current(
      chosen.map((f) => f.id),
      `Belum ada paket bundling untuk kombinasi ${chosen.map((f) => f.label).join(", ")}, tapi Kakak bisa pilih program per bidang. Kita lihat satu-satu ya.\n\n`,
    );
  }, [stage, typing, bundlesLoading, bundleMatches.length, selected]);

  const showSingles = () => {
    pushMessage("user", "Lihat produk satuan dulu");
    startProductFlow(
      selectedFields.map((f) => f.id),
      "Siap, kita lihat produk per bidang.\n\n",
    );
  };

  const restart = () => {
    started.current = true;
    start();
  };

  return (
    <>
      {!open && (
        <button
          ref={launcherRef}
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Buka asisten rekomendasi produk"
          aria-expanded={false}
          className="fixed bottom-4 right-4 z-40 flex h-14 items-center gap-2.5 rounded-full bg-gradient-brand px-5 text-sm font-bold text-white shadow-glow transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-teal/40 motion-reduce:transition-none motion-reduce:hover:scale-100"
        >
          <span className="relative flex h-6 w-6 items-center justify-center">
            <span
              aria-hidden="true"
              className="absolute inset-0 animate-ping rounded-full bg-white/50 [animation-iteration-count:4] motion-reduce:animate-none"
            />
            <Sparkles className="relative h-5 w-5" aria-hidden="true" />
          </span>
          <span className="hidden sm:inline">Bantu pilih program</span>
        </button>
      )}

      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Asisten rekomendasi produk"
          tabIndex={-1}
          onKeyDown={(e) => {
            if (
              e.key === "Escape" &&
              bundleCheckout === null &&
              panelRef.current?.contains(e.target as Node)
            )
              setOpen(false);
          }}
          className="fixed bottom-4 right-4 z-40 flex h-[min(640px,calc(100dvh-6.5rem))] w-[min(400px,calc(100vw-2rem))] flex-col overflow-hidden rounded-3xl border border-brand-mint/40 bg-white shadow-glow focus:outline-none"
        >
          <header className="relative overflow-hidden bg-gradient-brand px-5 py-4 text-white">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full bg-white/25 blur-2xl"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-12 -left-6 h-24 w-24 rounded-full bg-white/20 blur-2xl"
            />
            <div className="relative flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/25 ring-1 ring-white/50">
                <Sparkles className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-base font-extrabold leading-tight">Asisten Pilih Program</p>
                <p className="text-xs font-medium text-white/90">Cari program yang pas buat usahamu</p>
              </div>
              {messages.length > 1 && (
                <button
                  type="button"
                  onClick={restart}
                  aria-label="Ulangi percakapan"
                  title="Ulangi percakapan"
                  className="rounded-full p-2 hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Tutup asisten"
                className="rounded-full p-2 hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
          </header>

          <div
            ref={bodyRef}
            className="flex-1 space-y-3 overflow-y-auto bg-gradient-to-b from-brand-mint/10 to-white px-4 py-4"
            aria-live="polite"
          >
            {messages.map((m) =>
              m.from === "bot" ? (
                <BotBubble key={m.id}>{m.text}</BotBubble>
              ) : (
                <div
                  key={m.id}
                  className="ml-auto max-w-[85%] rounded-2xl rounded-tr-md bg-gradient-brand px-3.5 py-2.5 text-sm font-medium leading-relaxed text-white shadow-soft"
                >
                  {m.text}
                </div>
              ),
            )}

            {typing && (
              <div role="status" aria-label="Asisten sedang mengetik">
                <BotBubble>
                  <span className="flex items-center gap-1 py-1">
                    {[0, 1, 2].map((i) => (
                      <span
                        key={i}
                        className="h-2 w-2 animate-bounce rounded-full bg-brand-teal/60 motion-reduce:animate-none"
                        style={{ animationDelay: `${i * 150}ms` }}
                      />
                    ))}
                  </span>
                </BotBubble>
              </div>
            )}

            {stage === "field" && !typing && (
              <div className="space-y-3 pt-1 sm:pl-10">
                <div className="flex flex-wrap gap-2">
                  {FIELDS.map((f) => {
                    const on = selected.includes(f.id);
                    const Icon = products.find((p) => p.id === f.productId)?.icon;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => toggleField(f.id)}
                        className={
                          "inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-teal " +
                          (on
                            ? "border-transparent bg-gradient-brand text-white shadow-soft"
                            : "border-brand-mint/60 bg-white text-brand-navy hover:border-brand-teal hover:bg-brand-mint/20")
                        }
                      >
                        {on ? (
                          <Check className="h-4 w-4" aria-hidden="true" />
                        ) : Icon ? (
                          <Icon className="h-4 w-4 text-brand-teal" aria-hidden="true" />
                        ) : null}
                        {f.label}
                      </button>
                    );
                  })}
                </div>
                <Button
                  variant="brand"
                  size="pill"
                  className="w-full"
                  disabled={selected.length === 0}
                  onClick={handleNext}
                >
                  {selected.length > 1 ? `Lanjut (${selected.length} bidang)` : "Lanjut"}
                </Button>
              </div>
            )}

            {stage === "version" && !typing && (
              <div className="flex flex-col gap-2 pt-1 sm:pl-10">
                <Button variant="brand" size="pill" onClick={() => handleVersion(true)}>
                  Ya, butuh lengkap
                </Button>
                <Button variant="brandOutline" size="pill" onClick={() => handleVersion(false)}>
                  Cukup yang sederhana dulu
                </Button>
              </div>
            )}

            {stage === "stokType" && !typing && (
              <div className="flex flex-col gap-2 pt-1 sm:pl-10">
                {(products.find((p) => p.id === "stok")?.subVariants ?? []).map((s) => (
                  <Button
                    key={s.id}
                    variant="brandOutline"
                    size="pill"
                    className="h-auto whitespace-normal py-2.5 text-center"
                    onClick={() => handleStokType(s.id)}
                  >
                    {s.name}
                  </Button>
                ))}
              </div>
            )}

            {stage === "bundle" && !typing && (
              <div ref={anchorRef} className="space-y-3">
                {bundlesLoading ? (
                  <BotBubble>
                    <span className="block h-4 w-40 animate-pulse rounded bg-muted motion-reduce:animate-none" />
                  </BotBubble>
                ) : bundleMatches.length > 0 ? (
                  <>
                    <BotBubble>
                      Ada paket bundling yang pas buat kombinasi <strong>{selectedLabels}</strong> 🎉
                      Lebih hemat dibanding beli satuan.
                    </BotBubble>

                    {visibleBundles.map((b) => {
                      const items = b.productIds.map((id) => nameById.get(id) ?? "—");
                      const regularTotal = b.productIds.reduce(
                        (sum, id) => sum + (priceById.get(id) ?? 0),
                        0,
                      );
                      const savings = regularTotal - b.bundlePrice;
                      const savingsPercent =
                        regularTotal > 0 ? Math.round((savings / regularTotal) * 100) : 0;
                      const ready = catalogReady && regularTotal > 0;
                      return (
                        <div
                          key={b.id}
                          className="relative rounded-3xl border border-brand-mint/40 bg-white p-4 shadow-card sm:ml-10"
                        >
                          {b.bestSeller && (
                            <div className="absolute -top-2.5 left-4 rounded-full bg-gradient-brand px-3 py-0.5 text-[11px] font-bold text-white shadow-soft">
                              ⭐ BEST SELLER
                            </div>
                          )}
                          <div className="flex items-center gap-1.5 text-brand-teal">
                            <Package className="h-4 w-4" aria-hidden="true" />
                            <span className="text-[11px] font-semibold uppercase tracking-wider">
                              Bundle
                            </span>
                          </div>
                          <p className="mt-1 text-lg font-extrabold text-brand-navy">{b.name}</p>
                          <ul className="mt-2 space-y-1">
                            {items.map((item, i) => (
                              <li
                                key={`${b.id}-${i}`}
                                className="flex items-start gap-2 text-xs font-semibold text-brand-navy"
                              >
                                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-teal" />
                                <span>{item}</span>
                              </li>
                            ))}
                          </ul>
                          <div className="mt-3 border-t border-brand-mint/40 pt-3">
                            {ready ? (
                              <>
                                <p className="text-xs font-semibold text-brand-navy/50 line-through">
                                  {formatRp(regularTotal)}
                                </p>
                                <p className="text-2xl font-extrabold text-brand-navy">
                                  {formatRp(b.bundlePrice)}
                                </p>
                                {savings > 0 && (
                                  <p className="mt-1 inline-flex items-center rounded-md bg-emerald-600 px-2 py-0.5 text-xs font-bold text-white">
                                    Hemat {formatRp(savings)} ({savingsPercent}%)
                                  </p>
                                )}
                              </>
                            ) : (
                              <p className="text-sm font-semibold text-brand-navy/60">Memuat harga…</p>
                            )}
                          </div>
                          <div className="mt-3">
                            <BonusNote />
                          </div>
                          <Button
                            variant="brand"
                            size="pill"
                            className="mt-3 w-full"
                            disabled={!ready}
                            onClick={() =>
                              setBundleCheckout({
                                id: b.id,
                                name: b.name,
                                items,
                                price: b.bundlePrice,
                              })
                            }
                          >
                            <ShoppingCart className="h-4 w-4" aria-hidden="true" />
                            Beli Paket Ini
                          </Button>
                        </div>
                      );
                    })}

                    {bundleMatches.length > BUNDLES_COLLAPSED && (
                      <button
                        type="button"
                        onClick={() => setShowMoreBundles((v) => !v)}
                        aria-expanded={showMoreBundles}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-brand-teal underline-offset-4 hover:underline sm:ml-10"
                      >
                        {showMoreBundles
                          ? "Ringkas"
                          : `Lihat ${bundleMatches.length - BUNDLES_COLLAPSED} paket lainnya`}
                        <ChevronDown
                          className={"h-3.5 w-3.5 transition-transform " + (showMoreBundles ? "rotate-180" : "")}
                          aria-hidden="true"
                        />
                      </button>
                    )}

                    <div className="flex flex-col gap-2 sm:pl-10">
                      <Button variant="brandOutline" size="pill" onClick={goBundling}>
                        Lihat Semua Paket Bundling
                      </Button>
                      <Button variant="brandOutline" size="pill" onClick={showSingles}>
                        Lihat Produk Satuan Dulu
                      </Button>
                      <a
                        href={getWhatsAppLink(
                          `Halo, usaha saya bergerak di bidang ${selectedLabels}. Saya ingin konsultasi paket bundling yang paling cocok.`,
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-center text-xs font-semibold text-brand-navy/70 underline underline-offset-4 hover:text-brand-teal"
                      >
                        Masih ragu? Konsultasi via WhatsApp
                      </a>
                    </div>
                  </>
                ) : null}
              </div>
            )}

            {stage === "result" && results.length > 0 && !typing && (
              <div ref={anchorRef} className="space-y-3">
                {results.map((r, i) => (
                  <ProductCard
                    key={`${r.product.id}-${r.tier}-${r.subId ?? ""}-${i}`}
                    result={r}
                    priceById={priceById}
                    trialIds={trialData?.ids ?? []}
                    showWhatsApp={results.length === 1}
                  />
                ))}
                {results.length > 1 && (
                  <div className="rounded-2xl border border-brand-mint/40 bg-brand-mint/20 p-3 sm:ml-10">
                    <p className="text-center text-xs font-semibold text-brand-navy">
                      Masih bingung memilih? Tanya langsung ke tim kami.
                    </p>
                    <Button variant="whatsapp" size="pill" className="mt-2 w-full" asChild>
                      <a
                        href={getWhatsAppLink(
                          `Halo, usaha saya bergerak di bidang ${selectedLabels}. Saya masih bingung memilih antara ${results
                            .map((r) => `${r.product.name} Versi ${r.tier === "lengkap" ? "Lengkap" : "Standar"}`)
                            .join(" dan ")}. Mohon dibantu rekomendasinya.`,
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <MessageCircle className="h-4 w-4" aria-hidden="true" />
                        Tanya via WhatsApp
                      </a>
                    </Button>
                  </div>
                )}
              </div>
            )}

            {(stage === "result" || stage === "bundle") && !typing && (
              <button
                type="button"
                onClick={restart}
                className="mx-auto flex items-center gap-1.5 text-xs font-semibold text-brand-navy/70 underline-offset-4 hover:text-brand-teal hover:underline"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Mulai ulang
              </button>
            )}
          </div>
        </div>
      )}

      {bundleCheckout && (
        <BundleCheckoutModal
          open={!!bundleCheckout}
          onOpenChange={(v) => {
            if (!v) setBundleCheckout(null);
          }}
          bundleId={bundleCheckout.id}
          bundleName={bundleCheckout.name}
          items={bundleCheckout.items}
          price={bundleCheckout.price}
        />
      )}
    </>
  );
}
