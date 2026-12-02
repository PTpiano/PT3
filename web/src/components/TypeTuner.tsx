import { useEffect, useState } from "react";
import { useAdminSession } from "@/store/sync";

type Values = { line1: number; script: number; line1X: number; scriptX: number; overlap: number; stretch: number; weight: number };

const FALLBACK: Values = { line1: 304, script: 224, line1X: 161, scriptX: 0, overlap: 1, stretch: 1, weight: 0 };

function readTransform(el: HTMLElement | null) {
  const value = el ? getComputedStyle(el).transform : "none";
  if (!value || value === "none") return { x: 0, scaleX: 1 };
  try {
    const matrix = new DOMMatrixReadOnly(value);
    return { x: matrix.e, scaleX: matrix.a || 1 };
  } catch {
    return { x: 0, scaleX: 1 };
  }
}

/** Legge i valori correnti dal titolo hero renderizzato. */
function readCurrent(): Values | null {
  const h1 = document.querySelector<HTMLElement>(".hero-title");
  if (!h1) return null;
  const script = h1.querySelector<HTMLElement>(":scope > .display-it");
  const firstLine = h1.querySelector<HTMLElement>(":scope > span:not(.display-it)");
  const line1 = parseFloat(getComputedStyle(h1).fontSize);
  const scriptSize = script ? parseFloat(getComputedStyle(script).fontSize) : NaN;
  const overlap = script ? parseFloat(getComputedStyle(script).marginTop) : NaN;
  // "Grassetto" simulato con lo stroke: il font ha un solo peso.
  const weight = script ? parseFloat(getComputedStyle(script).getPropertyValue("-webkit-text-stroke-width")) : NaN;
  const line1Transform = readTransform(firstLine);
  const scriptTransform = readTransform(script);
  return {
    line1: Math.round(Number.isFinite(line1) ? line1 : FALLBACK.line1),
    script: Math.round(Number.isFinite(scriptSize) ? scriptSize : FALLBACK.script),
    line1X: Math.round(line1Transform.x),
    scriptX: Math.round(scriptTransform.x),
    overlap: Math.round(Number.isFinite(overlap) ? overlap : FALLBACK.overlap),
    stretch: Math.round(scriptTransform.scaleX * 100) / 100,
    weight: Math.round((Number.isFinite(weight) ? weight : 0) * 100) / 100,
  };
}

function apply(v: Values | null) {
  const h1 = document.querySelector<HTMLElement>(".hero-title");
  if (!h1) return;
  const script = h1.querySelector<HTMLElement>(":scope > .display-it");
  const firstLine = h1.querySelector<HTMLElement>(":scope > span:not(.display-it)");
  if (!v) {
    h1.style.removeProperty("font-size");
    firstLine?.style.removeProperty("transform");
    if (script) {
      script.style.removeProperty("font-size");
      script.style.removeProperty("margin-top");
      script.style.removeProperty("transform");
      script.style.removeProperty("-webkit-text-stroke-width");
    }
    return;
  }
  h1.style.fontSize = `${v.line1}px`;
  if (firstLine) {
    firstLine.style.transform = v.line1X === 0 ? "" : `translateX(${v.line1X}px)`;
  }
  if (script) {
    script.style.fontSize = `${v.script}px`;
    script.style.marginTop = `${v.overlap}px`;
    const scriptTransform = [v.scriptX === 0 ? "" : `translateX(${v.scriptX}px)`, v.stretch === 1 ? "" : `scaleX(${v.stretch})`].filter(Boolean).join(" ");
    script.style.transform = scriptTransform;
    script.style.setProperty("-webkit-text-stroke-width", v.weight > 0 ? `${v.weight}px` : "");
  }
}

/**
 * Selettore visivo delle dimensioni del titolo hero.
 * Visibile in sviluppo e, in produzione, solo con sessione admin.
 */
export default function TypeTuner() {
  const session = useAdminSession();
  // In sviluppo (vite dev), con sessione admin, oppure in locale con ?tuner=1.
  // Su host pubblico il flag non basta: serve la sessione admin.
  const localHost =
    typeof location !== "undefined" &&
    /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname);
  const forced = localHost && new URLSearchParams(location.search).has("tuner");
  const enabled = import.meta.env.DEV || !!session || forced;
  const [open, setOpen] = useState(true);
  const [values, setValues] = useState<Values | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    setValues(readCurrent());
  }, [enabled]);

  useEffect(() => {
    apply(values);
  }, [values]);

  if (!enabled) return null;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="fixed bottom-4 right-4 z-[9995] rounded-full border border-white/15 bg-ink-2/95 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.16em] text-bone-dim backdrop-blur transition hover:border-amber hover:text-amber"
        aria-label="Apri selettore tipografia"
      >
        Aa px
      </button>
    );
  }

  const v = values ?? FALLBACK;
  const em = v.line1 > 0 ? (v.script / v.line1).toFixed(2) : "—";

  const row = (
    label: string,
    key: keyof Values,
    min: number,
    max: number,
    step: number,
    format: (n: number) => string,
  ) => (
    <label className="block">
      <span className="flex items-baseline justify-between gap-2">
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-bone-dim">{label}</span>
        <span className="font-mono text-[11px] tabular-nums text-amber">{format(v[key])}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={v[key]}
        onChange={(e) => setValues((prev) => ({ ...(prev ?? v), [key]: Number(e.target.value) }))}
        className="mt-1 w-full accent-[#e0a24a]"
      />
    </label>
  );

  const copy = async () => {
    const text = `line1: ${v.line1}px\nscript: ${v.script}px (${em}em)\nline1X: ${v.line1X}px\nscriptX: ${v.scriptX}px\noverlap: ${v.overlap}px\nstretch: ${v.stretch}\nweight: ${v.weight}px`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="fixed bottom-4 right-4 z-[9995] w-[276px] rounded-xl border border-white/12 bg-ink-2/95 px-4 py-3 text-bone shadow-2xl backdrop-blur">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim">Tipografia · Hero</span>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded border border-white/15 px-1.5 text-[11px] leading-5 text-bone-dim transition hover:border-amber hover:text-amber"
          aria-label="Chiudi selettore tipografia"
        >
          ×
        </button>
      </div>
      <div className="space-y-2.5">
        {row("Riga 1", "line1", 80, 460, 1, (n) => `${n} px`)}
        {row("Riga 1 · X", "line1X", -800, 800, 1, (n) => `${n} px`)}
        {row("Script", "script", 40, 420, 1, (n) => `${n} px`)}
        {row("Script · X", "scriptX", -800, 800, 1, (n) => `${n} px`)}
        {row("Sovrapposizione", "overlap", -320, 80, 1, (n) => `${n} px`)}
        {row("Estensione orizz.", "stretch", 0.5, 2, 0.01, (n) => `×${n.toFixed(2)}`)}
        {row("Spessore", "weight", 0, 8, 0.25, (n) => `${n.toFixed(2)} px`)}
      </div>
      <div className="mt-2 font-mono text-[10px] tracking-[0.08em] text-bone-dim/70">
        script = {em} em · px riferiti al desktop
      </div>
      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            apply(null);
            setValues(readCurrent());
          }}
          className="rounded border border-white/15 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-bone-dim transition hover:border-amber hover:text-amber"
        >
          Reset
        </button>
        <button
          type="button"
          onClick={copy}
          className="rounded border border-white/15 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-bone-dim transition hover:border-amber hover:text-amber"
        >
          {copied ? "Copiato" : "Copia valori"}
        </button>
      </div>
    </div>
  );
}
