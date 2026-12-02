/**
 * Sincronizzazione dell'admin della SPA con il database del sito.
 *
 * La SPA ha due modi di funzionare:
 *  · locale  — tutto in localStorage (funziona senza server, ma i dati
 *               vivono solo in questo browser);
 *  · server  — connesso a /api/admin, gli album vengono scritti nel
 *               PostgreSQL e letti da tutti i visitatori.
 *
 * Questo modulo parla con le API Next usando lo stesso token JWT del
 * pannello admin del sito (endpoint /api/admin/login).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { getFile, getFileName } from "./media";
import {
  KIND_TO_DB,
  mapAccounts,
  mapAlbums,
  mapDates,
  mapImages,
  mapPosts,
  mapStandaloneTracks,
  type ApiAlbum,
  type ApiImage,
  type ApiSiteContentResponse,
  type ApiSiteSettingsResponse,
  type ApiSocialAccount,
} from "./backend";
import type {
  EventItem,
  Format,
  GalleryItem,
  Message,
  Order,
  OrderLine,
  Product,
  SiteData,
  SocialPost,
  SocialProfile,
  Track,
} from "./data";

/** Avanzamento di un'operazione mostrato nel pannello. */
export interface SaveProgress {
  label: string;
  percent?: number;
}
export type ProgressFn = (progress: SaveProgress) => void;

const TOKEN_KEY = "nocturne.admin.token";
const USER_KEY = "nocturne.admin.user";
/** Evento emesso quando la sessione cambia: i pannelli si aggiornano. */
const SESSION_EVENT = "nocturne.admin.session";

export interface AdminSession {
  token: string;
  email: string;
}

/* ── sessione ────────────────────────────────────────────────────────────── */

export function getSession(): AdminSession | null {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const email = localStorage.getItem(USER_KEY);
    return token && email ? { token, email } : null;
  } catch {
    return null;
  }
}

export function setSession(s: AdminSession | null) {
  try {
    if (s) {
      localStorage.setItem(TOKEN_KEY, s.token);
      localStorage.setItem(USER_KEY, s.email);
    } else {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
    }
  } catch {
    /* storage non disponibile */
  }
  // Avvisa i pannelli: lo stato "collegato" cambia senza ricaricare.
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SESSION_EVENT));
}

/** Sessione admin come hook: si aggiorna da sola a ogni login/logout. */
export function useAdminSession(): AdminSession | null {
  const [session, setSessionState] = useState<AdminSession | null>(getSession);
  useEffect(() => {
    const h = () => setSessionState(getSession());
    window.addEventListener(SESSION_EVENT, h);
    return () => window.removeEventListener(SESSION_EVENT, h);
  }, []);
  return session;
}

/** Login admin: POST /api/admin/login → token JWT. */
export async function login(email: string, password: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const r = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: body.error || `Login fallito (${r.status})` };
    setSession({ token: body.access_token, email: body.user?.email ?? email });
    return { ok: true };
  } catch {
    return { ok: false, error: "Server non raggiungibile." };
  }
}

export function logout() {
  setSession(null);
}

function authHeaders(): Record<string, string> {
  const s = getSession();
  return s ? { "Content-Type": "application/json", Authorization: `Bearer ${s.token}` } : { "Content-Type": "application/json" };
}

/* ── upload ──────────────────────────────────────────────────────────────── */

/**
 * Carica un file su /api/upload e restituisce l'URL pubblico.
 * `fileType`: "audio" (master), "image" (galleria), "album" (copertina).
 */
export async function uploadFile(file: Blob, fileName: string, fileType: "audio" | "image" | "album" | "video"): Promise<string> {
  const s = getSession();
  if (!s) throw new Error("Sessione admin assente.");
  const fd = new FormData();
  fd.append("fileType", fileType);
  fd.append("file", new File([file], fileName, { type: file.type || "application/octet-stream" }));
  const r = await fetch("/api/upload", { method: "POST", headers: { Authorization: `Bearer ${s.token}` }, body: fd });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `Upload fallito (${r.status})`);
  return body.fileUrl as string;
}

/**
 * Risolve un riferimento media ("idb:xxx", "asset:hero", URL) in un URL
 * pubblico caricabile. Gli idb: sono i file nel browser: prima vanno
 * letti da IndexedDB e poi caricati sul server.
 */
export async function resolveMediaUrl(ref: string, fileType: "audio" | "image" | "album" | "video"): Promise<string> {
  if (!ref) return "";
  if (ref.startsWith("http://") || ref.startsWith("https://") || ref.startsWith("/uploads/")) return ref;
  if (ref.startsWith("idb:")) {
    const blob = await getFile(ref);
    if (!blob) throw new Error(`File non trovato nel browser: ${ref}`);
    // Si usa il nome originale del file (es. "brano.mp3"), non un nome
    // generico: il visitatore vede il file vero quando lo scarica.
    const original = await getFileName(ref);
    const ext = fileType === "audio" ? "mp3" : fileType === "video" ? "mp4" : "jpg";
    const name = original || `file-${Date.now()}.${ext}`;
    return uploadFile(blob, name, fileType);
  }
  // "asset:xxx" → immagine inclusa nel bundle: non caricabile, si lascia.
  return "";
}

/* ── album ───────────────────────────────────────────────────────────────── */

/** Un id del database è un uuid: lo usiamo per distinguere i brani già salvati. */
const isDbId = (id: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

/** Un riferimento utilizzabile sul sito pubblico (URL o file già caricato). */
const isPublicRef = (ref: string): boolean =>
  !!ref && (ref.startsWith("http://") || ref.startsWith("https://") || ref.startsWith("/uploads/"));

/** Payload del prodotto della SPA → corpo della API album. */
function toApiBody(p: Product, tracks: Track[]) {
  const albumTracks = p.trackIds
    .map((id) => tracks.find((t) => t.id === id))
    .filter(Boolean)
    .map((t) => {
      // L'id del database può essere diverso dall'id locale del pannello:
      // si usa `dbId` quando presente.
      const dbId = t!.dbId || (isDbId(t!.id) ? t!.id : "");
      return {
        ...(dbId ? { id: dbId } : {}),
        title: t!.title,
        subtitle: t!.subtitle || "",
        cover_url: t!.cover || "",
        year: t!.year || "",
        mood: t!.mood || "",
        duration: t!.durationSec,
        audioUrl: t!.audio || "",
        lyrics: t!.story || "",
        published: t!.published !== false,
      };
    });

  // Solo i formati attivi finiscono in shop_config: è la lista che il
  // visitatore vede nello shop.
  const formats = p.formats
    .filter((f) => f.enabled !== false)
    .map((f) => ({
      id: f.id,
      kind: KIND_TO_DB[f.kind],
      label: f.label,
      price: f.price,
      pwyw: f.pwyw,
      min: f.min,
      stock: f.stock,
      // "asset:xxx" non è un indirizzo pubblico: non viene salvato.
      file: f.file && !f.file.startsWith("asset:") ? f.file : undefined,
    }));

  return {
    title: p.title,
    description: p.description,
    year: Number(p.year) || undefined,
    release_date: p.year ? `${p.year}-01-01` : undefined,
    // Le copertine "asset:xxx" sono immagini incluse nel bundle della SPA:
    // non sono indirizzi pubblici, quindi non vengono mandate al database.
    cover_url: isPublicRef(p.cover) ? p.cover : undefined,
    genre: "Jazz Fusion",
    is_featured: p.featured,
    published: p.published,
    shop_config: formats.length ? { formats, paymentLink: p.paymentLink || undefined } : null,
    tracks: albumTracks,
  };
}

/**
 * Crea o aggiorna un album nel database.
 * Restituisce l'id dell'album (nuovo o esistente).
 */
export async function saveProduct(
  p: Product,
  tracks: Track[],
  onProgress?: ProgressFn
): Promise<{ ok: boolean; id?: string; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const body = toApiBody(p, tracks);

    // Conteggio dei file da caricare, per mostrare un avanzamento reale.
    const audioUploads = body.tracks.filter((t) => t.audioUrl.startsWith("idb:")).length;
    const coverUpload = p.cover && p.cover.startsWith("idb:") ? 1 : 0;
    const formatUploads =
      body.shop_config?.formats?.filter((f) => !!f.file && f.file.startsWith("idb:")).length ?? 0;
    const total = Math.max(1, audioUploads + coverUpload + formatUploads);
    let done = 0;
    const tick = (label: string) => {
      done += 1;
      onProgress?.({ label, percent: Math.min(85, Math.round((done / total) * 85)) });
    };

    // I file audio dei brani devono essere URL pubblici: se sono ancora
    // nel browser (idb:) li carichiamo adesso, uno alla volta, così il
    // pannello può mostrare a che punto siamo.
    for (let i = 0; i < body.tracks.length; i++) {
      const t = body.tracks[i];
      if (t.audioUrl.startsWith("idb:")) {
        onProgress?.({ label: `Carico l'audio ${i + 1} di ${audioUploads}…` });
        t.audioUrl = await resolveMediaUrl(t.audioUrl, "audio");
        tick(`Audio ${done} di ${total} caricato`);
      }
    }

    if (p.cover && p.cover.startsWith("idb:")) {
      onProgress?.({ label: "Carico la copertina…" });
      body.cover_url = await resolveMediaUrl(p.cover, "album");
      tick("Copertina caricata");
    }

    // I formati digitali hanno un file di consegna: idb: → upload.
    if (body.shop_config?.formats) {
      for (let i = 0; i < body.shop_config.formats.length; i++) {
        const f = body.shop_config.formats[i];
        if (f.file && f.file.startsWith("idb:")) {
          onProgress?.({ label: `Carico il file del formato ${i + 1}…` });
          const url = await resolveMediaUrl(f.file, "audio");
          f.file = url || undefined;
          tick(`File del formato ${done} di ${total} caricato`);
        }
      }
    }

    onProgress?.({ label: p.dbId ? "Aggiorno l'album nel database…" : "Creo l'album nel database…", percent: 90 });

    if (p.dbId) {
      const r = await fetch(`/api/albums/${p.dbId}`, {
        method: "PUT",
        headers: authHeaders(),
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        return { ok: false, error: err.error || `Aggiornamento fallito (${r.status})` };
      }
      return { ok: true, id: p.dbId };
    }

    const r = await fetch("/api/albums", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      return { ok: false, error: err.error || `Creazione fallita (${r.status})` };
    }
    const created = await r.json();
    return { ok: true, id: created?.id };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Salvataggio fallito" };
  }
}

/** Elimina un album dal database. */
export async function deleteProduct(id: string): Promise<{ ok: boolean; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const r = await fetch(`/api/albums/${id}`, { method: "DELETE", headers: authHeaders() });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      return { ok: false, error: err.error || `Eliminazione fallita (${r.status})` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Eliminazione fallita" };
  }
}

/* ── galleria ────────────────────────────────────────────────────────────── */

const DB_CATEGORIES = new Set(["LIVE", "STUDIO", "BACKSTAGE"]);

/** Le categorie del database sono fissate; le altre diventano LIVE. */
function galleryCategory(category: string): "LIVE" | "STUDIO" | "BACKSTAGE" {
  const value = category.trim().toUpperCase();
  if (DB_CATEGORIES.has(value)) return value as "LIVE" | "STUDIO" | "BACKSTAGE";
  if (value.includes("STUDIO")) return "STUDIO";
  if (value.includes("BACKSTAGE")) return "BACKSTAGE";
  return "LIVE";
}

/**
 * Crea o aggiorna un elemento della galleria.
 *
 * Le miniature rimaste nel browser (`idb:`) vengono caricate sul server
 * prima della scrittura. Per YouTube la miniatura può anche essere
 * generata dal server quando non ne è stata caricata una.
 */
export async function saveGalleryItem(item: GalleryItem): Promise<{ ok: boolean; id?: string; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };

  const title = item.caption.trim();
  if (!title) return { ok: false, error: "Inserisci un titolo per l'elemento." };

  const videoUrl = (item.videoUrl || "").trim();
  const isVideo = item.type === "video" || !!videoUrl;
  if (isVideo && !videoUrl) {
    return { ok: false, error: "Inserisci il link del video (YouTube, Vimeo o file diretto)." };
  }

  try {
    let src = (item.src || "").trim();
    if (src.startsWith("idb:")) {
      src = await resolveMediaUrl(src, "image");
    }
    if (!isPublicRef(src) && src !== "") {
      return { ok: false, error: "Carica la miniatura su Internet: le immagini incluse nel pannello non sono pubbliche." };
    }
    if (!src && !isVideo) {
      return { ok: false, error: "Carica una miniatura per la foto." };
    }

    const body = {
      // Se manca, il server la ricava dal video (YouTube/Vimeo). Se già
      // esiste, non la sovrascriviamo con una miniatura vuota.
      ...(src ? { src } : {}),
      title,
      description: "",
      category: galleryCategory(item.category),
      date: item.date || new Date().toISOString().slice(0, 10),
      type: isVideo ? "video" : "image",
      video_url: isVideo ? videoUrl : null,
    };

    const url = item.dbId ? `/api/gallery/images/${item.dbId}` : "/api/gallery/images";
    const r = await fetch(url, {
      method: item.dbId ? "PATCH" : "POST",
      headers: authHeaders(),
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      return { ok: false, error: err.error || `Salvataggio fallito (${r.status})` };
    }

    const result = await r.json().catch(() => ({}));
    return { ok: true, id: item.dbId || result?.id || result?.image?.id };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Salvataggio fallito" };
  }
}

/** Elimina un elemento della galleria dal database. */
export async function deleteGalleryItem(id: string): Promise<{ ok: boolean; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const r = await fetch(`/api/gallery/images/${id}`, { method: "DELETE", headers: authHeaders() });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      return { ok: false, error: err.error || `Eliminazione fallita (${r.status})` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Eliminazione fallita" };
  }
}

/**
 * Porta nel pannello gli elementi già presenti nel database.
 *
 * Gli elementi locali restano prioritari: vengono completati soltanto
 * con i campi mancanti. Quelli che esistono solo sul server vengono
 * aggiunti alla lista.
 */
export async function pullGalleryFromServer(
  local: GalleryItem[]
): Promise<{ ok: boolean; gallery?: GalleryItem[]; error?: string }> {
  try {
    const r = await fetch("/api/gallery/images?all=1", { cache: "no-store" });
    if (!r.ok) return { ok: false, error: `Lettura dal server fallita (${r.status})` };
    const rows = (await r.json()) as ApiImage[];
    const remote = mapImages(Array.isArray(rows) ? rows : []);
    const merged = [...local];

    for (const item of remote) {
      const index = merged.findIndex(
        (x) => (item.dbId && x.dbId === item.dbId) || (item.dbId && x.id === item.dbId)
      );
      if (index >= 0) {
        const current = merged[index];
        merged[index] = {
          ...current,
          src: current.src || item.src,
          caption: current.caption || item.caption,
          category: current.category || item.category,
          type: (current.videoUrl || current.type === "video") ? "video" : current.type || item.type,
          videoUrl: current.videoUrl || item.videoUrl,
          date: current.date || item.date,
          dbId: item.dbId || current.dbId,
        };
      } else {
        merged.push(item);
      }
    }

    return { ok: true, gallery: merged };
  } catch {
    return { ok: false, error: "Server non raggiungibile." };
  }
}

/** Scarica dal server gli album (per la vista admin). */
export async function fetchAlbums(): Promise<{ ok: boolean; albums?: any[]; error?: string }> {
  try {
    const r = await fetch("/api/albums?all=1", { cache: "no-store", headers: authHeaders() });
    if (!r.ok) return { ok: false, error: ` caricamento fallito (${r.status})` };
    return { ok: true, albums: await r.json() };
  } catch {
    return { ok: false, error: "Server non raggiungibile." };
  }
}

/* ── media nei contenuti ─────────────────────────────────────────────────── */

/**
 * I file caricati dal pannello vivono in IndexedDB (`idb:`): prima di
 * scrivere contenuti o post nel database vanno portati sul server,
 * altrimenti i visitatori vedrebbero un riferimento che non esiste.
 */

/** Tipo di upload dedotto dal nome del campo (image, videoUrl, audio…). */
function mediaKindFor(key: string): "image" | "audio" | "album" | "video" {
  const k = key.toLowerCase();
  if (k.includes("audio")) return "audio";
  if (k.includes("video")) return "video";
  if (k.includes("cover") || k === "album") return "album";
  return "image";
}

/** Numero di riferimenti `idb:` presenti in un valore annidato. */
function countMediaRefs(value: unknown): number {
  if (typeof value === "string") return value.startsWith("idb:") ? 1 : 0;
  if (Array.isArray(value)) return value.reduce<number>((n, v) => n + countMediaRefs(v), 0);
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).reduce<number>((n, v) => n + countMediaRefs(v), 0);
  }
  return 0;
}

interface MediaContext {
  total: number;
  done: number;
  onProgress?: ProgressFn;
}

/**
 * Sostituisce ogni `idb:` con l'URL pubblico, caricando i file uno alla
 * volta. Il valore restituito è quello da salvare nel database.
 */
async function resolveMediaDeep<T>(value: T, ctx: MediaContext, keyHint = ""): Promise<T> {
  if (typeof value === "string") {
    if (!value.startsWith("idb:")) return value;
    const kind = mediaKindFor(keyHint);
    const label = kind === "audio" ? "audio" : kind === "video" ? "video" : "immagine";
    const percent = Math.round((ctx.done / Math.max(1, ctx.total)) * 85);
    ctx.onProgress?.({ label: `Carico ${label} ${ctx.done + 1} di ${ctx.total}…`, percent });
    const url = await resolveMediaUrl(value, kind);
    ctx.done += 1;
    return (url || value) as unknown as T;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) out.push(await resolveMediaDeep(item, ctx, keyHint));
    return out as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = await resolveMediaDeep(item, ctx, key);
    }
    return out as unknown as T;
  }
  return value;
}

async function prepareForSave<T>(value: T, label: string, onProgress?: ProgressFn): Promise<T> {
  const total = countMediaRefs(value);
  onProgress?.({ label: total > 0 ? `${label}: ${total} file da caricare…` : label, percent: total > 0 ? 5 : 40 });
  const prepared = await resolveMediaDeep(value, { total, done: 0, onProgress });
  onProgress?.({ label: "Scrivo nel database…", percent: 92 });
  return prepared;
}

/* ── contenuti della home e impostazioni ─────────────────────────────────── */

export async function fetchSiteContent(): Promise<{
  ok: boolean;
  content?: Record<string, unknown> | null;
  error?: string;
}> {
  try {
    const r = await fetch("/api/site-content", { cache: "no-store" });
    if (!r.ok) return { ok: false, error: `Lettura dei contenuti fallita (${r.status})` };
    const body = (await r.json()) as ApiSiteContentResponse;
    return { ok: true, content: body.content ?? null };
  } catch {
    return { ok: false, error: "Server non raggiungibile." };
  }
}

export async function saveSiteContent(
  content: SiteData["content"],
  onProgress?: ProgressFn
): Promise<{ ok: boolean; data?: SiteData["content"]; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const prepared = await prepareForSave(content, "Preparo i contenuti", onProgress);
    const r = await fetch("/api/site-content", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ content: prepared }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: body.error || `Salvataggio fallito (${r.status})` };
    return { ok: true, data: (body.content ?? prepared) as SiteData["content"] };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Salvataggio fallito" };
  }
}

export async function fetchSiteSettings(): Promise<{
  ok: boolean;
  settings?: Record<string, unknown> | null;
  api?: Record<string, unknown> | null;
  error?: string;
}> {
  try {
    const r = await fetch("/api/site-settings", { cache: "no-store" });
    if (!r.ok) return { ok: false, error: `Lettura delle impostazioni fallita (${r.status})` };
    const body = (await r.json()) as ApiSiteSettingsResponse;
    return { ok: true, settings: body.settings ?? null, api: body.api ?? null };
  } catch {
    return { ok: false, error: "Server non raggiungibile." };
  }
}

/** Impostazioni generali senza la password locale del pannello. */
export type SiteSettingsInput = Omit<SiteData["settings"], "adminPassword">;

export async function saveSiteSettings(
  payload: { settings?: SiteSettingsInput; api?: SiteData["api"] },
  onProgress?: ProgressFn
): Promise<{
  ok: boolean;
  data?: { settings?: SiteSettingsInput; api?: SiteData["api"] };
  error?: string;
}> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    // La password del pannello è una credenziale locale: non va nel database.
    let settings: SiteSettingsInput | undefined;
    if (payload.settings) {
      const clean = { ...(payload.settings as Record<string, unknown>) };
      delete clean.adminPassword;
      settings = clean as SiteSettingsInput;
    }
    const preparedSettings = settings
      ? await prepareForSave(settings, "Preparo le impostazioni", onProgress)
      : undefined;
    const preparedApi = payload.api
      ? await prepareForSave(payload.api, "Preparo la configurazione API", onProgress)
      : undefined;

    const r = await fetch("/api/site-settings", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ settings: preparedSettings, api: preparedApi }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: body.error || `Salvataggio fallito (${r.status})` };
    return {
      ok: true,
      data: {
        ...(preparedSettings ? { settings: preparedSettings } : {}),
        ...(preparedApi ? { api: preparedApi } : {}),
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Salvataggio fallito" };
  }
}

/* ── eventi ──────────────────────────────────────────────────────────────── */

export async function fetchTourDates(): Promise<{ ok: boolean; events?: EventItem[]; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const r = await fetch("/api/tour-dates?all=1", { cache: "no-store", headers: authHeaders() });
    if (!r.ok) return { ok: false, error: `Lettura delle date fallita (${r.status})` };
    const rows = await r.json();
    return { ok: true, events: mapDates(Array.isArray(rows) ? rows : []) };
  } catch {
    return { ok: false, error: "Server non raggiungibile." };
  }
}

export async function saveTourDates(
  events: EventItem[],
  onProgress?: ProgressFn
): Promise<{ ok: boolean; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    onProgress?.({ label: "Salvo le date nel database…", percent: 40 });
    const rows = events.map((e) => ({
      date: e.date,
      title: e.title,
      venue: e.venue,
      city: e.city,
      time: e.time,
      ticket_url: e.ticketUrl,
      note: e.note,
      published: e.published,
    }));
    const r = await fetch("/api/tour-dates", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(rows),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: body.error || `Salvataggio fallito (${r.status})` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Salvataggio fallito" };
  }
}

/* ── social ──────────────────────────────────────────────────────────────── */

export async function fetchSocialAccounts(): Promise<{
  ok: boolean;
  socials?: SocialProfile[];
  error?: string;
}> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const r = await fetch("/api/social/accounts?all=1", { cache: "no-store", headers: authHeaders() });
    if (!r.ok) return { ok: false, error: `Lettura dei profili fallita (${r.status})` };
    const rows = (await r.json()) as ApiSocialAccount[];
    return { ok: true, socials: mapAccounts(Array.isArray(rows) ? rows : []) };
  } catch {
    return { ok: false, error: "Server non raggiungibile." };
  }
}

export async function saveSocialAccounts(
  profiles: SocialProfile[],
  onProgress?: ProgressFn
): Promise<{ ok: boolean; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    onProgress?.({ label: "Salvo i profili social…", percent: 40 });
    const accounts = profiles.map((p) => ({
      platform: p.platform,
      label: p.handle,
      url: p.url,
      followers: p.followers,
      is_active: p.enabled,
    }));
    const r = await fetch("/api/social/accounts", {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify({ accounts }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: body.error || `Salvataggio fallito (${r.status})` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Salvataggio fallito" };
  }
}

export async function fetchSocialPosts(): Promise<{
  ok: boolean;
  posts?: SocialPost[];
  error?: string;
}> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const r = await fetch("/api/social/posts?all=1", { cache: "no-store", headers: authHeaders() });
    if (!r.ok) return { ok: false, error: `Lettura dei post fallita (${r.status})` };
    const rows = await r.json();
    return { ok: true, posts: mapPosts(Array.isArray(rows) ? rows : []) };
  } catch {
    return { ok: false, error: "Server non raggiungibile." };
  }
}

export async function saveSocialPosts(
  posts: SocialPost[],
  onProgress?: ProgressFn
): Promise<{ ok: boolean; data?: SocialPost[]; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const prepared = await prepareForSave(
      posts.map((p, index) => ({
        ...(p.raw ?? {}),
        platform: p.platform,
        post_type: "image",
        title: p.text,
        caption: null,
        image_url: p.image,
        // La miniatura del pannello è l'immagine stessa: senza questo,
        // una vecchia thumbnail avrebbe la priorità sul sito pubblico.
        thumbnail_url: null,
        external_url: p.url,
        date_text: p.date,
        sort_order: index,
        is_published: true,
      })),
      "Preparo i post",
      onProgress
    );
    const r = await fetch("/api/social/posts", {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify({ posts: prepared }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: body.error || `Salvataggio fallito (${r.status})` };
    const data = Array.isArray(body) ? mapPosts(body) : undefined;
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Salvataggio fallito" };
  }
}

/* ── brani standalone ────────────────────────────────────────────────────── */

export async function fetchStandaloneTracks(): Promise<{
  ok: boolean;
  tracks?: Track[];
  error?: string;
}> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const r = await fetch("/api/tracks?standalone=1&all=1", { cache: "no-store", headers: authHeaders() });
    if (!r.ok) return { ok: false, error: `Lettura dei brani fallita (${r.status})` };
    const rows = await r.json();
    return { ok: true, tracks: mapStandaloneTracks(Array.isArray(rows) ? rows : []) };
  } catch {
    return { ok: false, error: "Server non raggiungibile." };
  }
}

/** Crea o aggiorna un brano non legato a un album. */
export async function saveStandaloneTrack(
  track: Track,
  onProgress?: ProgressFn
): Promise<{ ok: boolean; data?: Track; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const total = (track.audio.startsWith("idb:") ? 1 : 0) + (track.cover.startsWith("idb:") ? 1 : 0);
    let done = 0;
    const tick = (label: string) => {
      done += 1;
      onProgress?.({ label, percent: Math.min(85, Math.round((done / Math.max(1, total)) * 85)) });
    };

    let audio = track.audio;
    if (audio.startsWith("idb:")) {
      onProgress?.({ label: "Carico l'audio…" });
      audio = await resolveMediaUrl(audio, "audio");
      tick("Audio caricato");
    }
    let cover = track.cover;
    if (cover.startsWith("idb:")) {
      onProgress?.({ label: "Carico la copertina…" });
      cover = await resolveMediaUrl(cover, "album");
      tick("Copertina caricata");
    }

    onProgress?.({ label: track.dbId ? "Aggiorno il brano…" : "Creo il brano…", percent: 92 });
    const payload = {
      title: track.title,
      subtitle: track.subtitle || null,
      cover_url: cover || null,
      year: track.year || null,
      mood: track.mood || null,
      duration: track.durationSec,
      audio_url: audio || null,
      lyrics: track.story || null,
      published: track.published !== false,
    };
    const r = await fetch(track.dbId ? `/api/tracks/${track.dbId}` : "/api/tracks", {
      method: track.dbId ? "PUT" : "POST",
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: body.error || `Salvataggio fallito (${r.status})` };
    const saved = mapStandaloneTracks([body])[0];
    return { ok: true, data: saved ? { ...saved, id: track.id } : { ...track, audio, cover } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Salvataggio fallito" };
  }
}

export async function deleteStandaloneTrack(dbId: string): Promise<{ ok: boolean; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const r = await fetch(`/api/tracks/${dbId}`, { method: "DELETE", headers: authHeaders() });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      return { ok: false, error: err.error || `Eliminazione fallita (${r.status})` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Eliminazione fallita" };
  }
}

/* ── ordini e messaggi (solo admin) ──────────────────────────────────────── */

interface ApiOrderItemRow {
  album_id?: string | null;
  album_title?: string | null;
  format?: string | null;
  quantity?: number | null;
  price?: number | null;
}

interface ApiOrderRow {
  id: string;
  customer_email?: string | null;
  customer_name?: string | null;
  shipping_address?: unknown;
  total_amount?: number | null;
  status?: string | null;
  created_at?: string | null;
  order_items?: ApiOrderItemRow[];
}

interface ApiMessageRow {
  id: string;
  name?: string | null;
  email?: string | null;
  request_type?: string | null;
  message?: string | null;
  event_date?: string | null;
  status?: string | null;
  created_at?: string | null;
}

const ORDER_STATUS_FROM_DB: Record<string, Order["status"]> = {
  pending: "nuovo",
  paid: "pagato",
  shipped: "spedito",
  cancelled: "annullato",
};

const ORDER_STATUS_TO_DB: Record<Order["status"], string> = {
  nuovo: "pending",
  pagato: "paid",
  spedito: "shipped",
  annullato: "cancelled",
};

const ORDER_FORMAT_LABEL: Record<string, string> = {
  digital: "Download digitale",
  flac: "Lossless",
  cd: "CD",
  vinyl: "Vinile",
  tape: "Musicassetta",
};

const ORDER_FORMAT_KIND: Record<string, OrderLine["kind"]> = {
  digital: "digital",
  flac: "flac",
  cd: "cd",
  vinyl: "vinyl",
  tape: "cassette",
};

/** shipping_address può essere jsonb (oggetto) o testo: → indirizzo leggibile. */
function formatAddress(value: unknown): string {
  if (!value) return "";
  let obj: unknown = value;
  if (typeof value === "string") {
    try {
      obj = JSON.parse(value);
    } catch {
      return value;
    }
  }
  if (!obj || typeof obj !== "object") return "";
  const a = obj as Record<string, unknown>;
  const str = (key: string) => (typeof a[key] === "string" ? (a[key] as string) : "");
  return [
    str("line1"),
    str("line2"),
    [str("postal_code"), str("city")].filter(Boolean).join(" "),
    [str("state"), str("country")].filter(Boolean).join(", "),
  ]
    .filter(Boolean)
    .join("\n");
}

export function mapOrders(rows: ApiOrderRow[]): Order[] {
  return rows.map((row) => {
    const lines: OrderLine[] = (row.order_items ?? []).map((item, index) => {
      const format = (item.format || "").toLowerCase();
      return {
        productId: item.album_id || "",
        formatId: item.album_id ? `${item.album_id}-${format || index}` : `item-${index}`,
        title: item.album_title || "Album",
        label: ORDER_FORMAT_LABEL[format] || format || "Formato",
        kind: ORDER_FORMAT_KIND[format] || "digital",
        qty: Number(item.quantity) || 1,
        unit: (Number(item.price) || 0) / 100,
      };
    });
    const total = (Number(row.total_amount) || 0) / 100;
    const itemsTotal = lines.reduce((sum, line) => sum + line.unit * line.qty, 0);
    const email = row.customer_email || "";
    return {
      id: `ORD-${row.id.slice(0, 6).toUpperCase()}`,
      dbId: row.id,
      date: row.created_at || new Date().toISOString(),
      name: row.customer_name || email.split("@")[0] || "Cliente",
      email,
      address: formatAddress(row.shipping_address),
      notes: "",
      lines,
      shipping: Math.max(0, Math.round((total - itemsTotal) * 100) / 100),
      total,
      method: "Stripe",
      status: ORDER_STATUS_FROM_DB[row.status || ""] || "nuovo",
    };
  });
}

export function mapMessages(rows: ApiMessageRow[]): Message[] {
  return rows.map((row) => ({
    id: `MSG-${row.id.slice(0, 6).toUpperCase()}`,
    dbId: row.id,
    date: row.created_at || new Date().toISOString(),
    name: row.name || "Senza nome",
    email: row.email || "",
    topic: row.request_type || "Contatto",
    eventDate: row.event_date || "",
    body: row.message || "",
    read: (row.status || "new") !== "new",
  }));
}

export async function fetchOrders(): Promise<{ ok: boolean; orders?: Order[]; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const r = await fetch("/api/admin/orders", { cache: "no-store", headers: authHeaders() });
    if (!r.ok) return { ok: false, error: `Lettura degli ordini fallita (${r.status})` };
    const rows = await r.json();
    return { ok: true, orders: mapOrders(Array.isArray(rows) ? rows : []) };
  } catch {
    return { ok: false, error: "Server non raggiungibile." };
  }
}

export async function updateOrderStatus(
  dbId: string,
  status: Order["status"]
): Promise<{ ok: boolean; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const r = await fetch(`/api/admin/orders/${dbId}`, {
      method: "PATCH",
      headers: authHeaders(),
      body: JSON.stringify({ status: ORDER_STATUS_TO_DB[status] }),
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      return { ok: false, error: err.error || `Aggiornamento fallito (${r.status})` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Aggiornamento fallito" };
  }
}

export async function deleteOrder(dbId: string): Promise<{ ok: boolean; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const r = await fetch(`/api/admin/orders/${dbId}`, { method: "DELETE", headers: authHeaders() });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      return { ok: false, error: err.error || `Eliminazione fallita (${r.status})` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Eliminazione fallita" };
  }
}

export async function fetchMessages(): Promise<{ ok: boolean; messages?: Message[]; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const r = await fetch("/api/admin/messages", { cache: "no-store", headers: authHeaders() });
    if (!r.ok) return { ok: false, error: `Lettura dei messaggi fallita (${r.status})` };
    const rows = await r.json();
    return { ok: true, messages: mapMessages(Array.isArray(rows) ? rows : []) };
  } catch {
    return { ok: false, error: "Server non raggiungibile." };
  }
}

export async function updateMessageRead(
  dbId: string,
  read: boolean
): Promise<{ ok: boolean; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const r = await fetch(`/api/admin/messages/${dbId}`, {
      method: "PATCH",
      headers: authHeaders(),
      body: JSON.stringify({ read }),
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      return { ok: false, error: err.error || `Aggiornamento fallito (${r.status})` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Aggiornamento fallito" };
  }
}

export async function deleteMessage(dbId: string): Promise<{ ok: boolean; error?: string }> {
  if (!getSession()) return { ok: false, error: "Sessione admin assente." };
  try {
    const r = await fetch(`/api/admin/messages/${dbId}`, { method: "DELETE", headers: authHeaders() });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      return { ok: false, error: err.error || `Eliminazione fallita (${r.status})` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Eliminazione fallita" };
  }
}

/* ── salvataggio automatico ──────────────────────────────────────────────── */

export type SaveState =
  | { kind: "idle" }
  | { kind: "saving"; label: string; percent?: number }
  | { kind: "saved"; text: string }
  | { kind: "error"; text: string };

interface AutoSaveOptions<T> {
  value: T;
  /** false finché i dati del server non sono stati caricati. */
  ready: boolean;
  save: (value: T, onProgress: ProgressFn) => Promise<{ ok: boolean; error?: string; data?: T }>;
  /** Applica il valore "ripulito" dal server (es. idb: → URL). */
  apply?: (value: T) => void;
  delay?: number;
  successText?: string;
}

/**
 * Salva nel database poco dopo ogni modifica (debounce).
 *
 * Non scrive nulla al primo render: la prima firma osservata è la
 * fotografia dei dati già presenti nel server, quindi non viene
 * risalvata. Se una modifica arriva mentre un salvataggio è in corso,
 * viene accodata e salvata appena possibile.
 */
export function useAutoSave<T>({
  value,
  ready,
  save,
  apply,
  delay = 900,
  successText = "Modifiche salvate nel database.",
}: AutoSaveOptions<T>) {
  const [state, setState] = useState<SaveState>({ kind: "idle" });
  const valueRef = useRef(value);
  const readyRef = useRef(ready);
  const saveRef = useRef(save);
  const applyRef = useRef(apply);
  const lastSaved = useRef<string | null>(null);
  const running = useRef(false);
  const timer = useRef<number | null>(null);

  valueRef.current = value;
  readyRef.current = ready;
  saveRef.current = save;
  applyRef.current = apply;

  const signature = JSON.stringify(value);

  const flush = useCallback(async () => {
    if (!readyRef.current) return;
    if (running.current) {
      timer.current = window.setTimeout(() => void flush(), 400);
      return;
    }
    const payload = valueRef.current;
    const sig = JSON.stringify(payload);
    if (lastSaved.current === sig) return;

    running.current = true;
    setState({ kind: "saving", label: "Salvo nel database…" });
    const res = await saveRef.current(payload, (progress) =>
      setState({ kind: "saving", label: progress.label, percent: progress.percent })
    );
    running.current = false;

    if (!res.ok) {
      setState({ kind: "error", text: res.error ?? "Salvataggio non riuscito." });
      return;
    }

    const saved = res.data === undefined ? payload : res.data;
    lastSaved.current = JSON.stringify(saved);
    if (res.data !== undefined) applyRef.current?.(res.data);
    setState({ kind: "saved", text: successText });

    // Modifiche arrivate durante il salvataggio: si riparte.
    if (JSON.stringify(valueRef.current) !== lastSaved.current) {
      timer.current = window.setTimeout(() => void flush(), 300);
    }
  }, [successText]);

  useEffect(() => {
    if (!ready) {
      setState({ kind: "idle" });
      lastSaved.current = null;
      return;
    }
    if (lastSaved.current === null) {
      // Prima fotografia: è ciò che c'è già nel database.
      lastSaved.current = signature;
      return;
    }
    if (signature === lastSaved.current) return;

    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), delay);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, ready, delay]);

  return { state, retry: () => void flush(), saveNow: () => void flush() };
}

/* ── import dal server ────────────────────────────────────────────────────── */

/** Normalizza un titolo per il confronto (minuscole, spazi compattati). */
const normTitle = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Porta nel pannello admin gli album che stanno già nel database.
 *
 * Serve a due cose:
 *  · mostrare all'admin gli album pubblicati dal pannello Next;
 *  · associare a ogni prodotto locale il suo id del database, così il
 *    pulsante "Salva" aggiorna l'album esistente invece di crearne uno
 *    identico.
 *
 * I prodotti locali senza corrispondenza restano: sono bozze dell'admin.
 */
export async function pullFromServer(
  products: Product[],
  tracks: Track[]
): Promise<{ ok: boolean; products?: Product[]; tracks?: Track[]; error?: string }> {
  try {
    const r = await fetch("/api/albums?all=1", { cache: "no-store", headers: authHeaders() });
    if (!r.ok) return { ok: false, error: `Lettura dal server fallita (${r.status})` };
    const rows = (await r.json()) as ApiAlbum[];
    const remote = mapAlbums(Array.isArray(rows) ? rows : []);

    // --- brani: riusa quelli locali con lo stesso id o titolo -----------
    const localTracks = [...tracks];
    const trackById = new Map(localTracks.map((t) => [t.id, t]));
    const trackByTitle = new Map(localTracks.map((t) => [normTitle(t.title), t]));
    /** id remoto → id locale (così i producti restano coerenti) */
    const idMap = new Map<string, string>();

    for (const rt of remote.tracks) {
      const existing = trackById.get(rt.id) ?? trackByTitle.get(normTitle(rt.title));
      if (existing) {
        const merged: Track = {
          ...existing,
          title: rt.title,
          subtitle: rt.subtitle || existing.subtitle,
          durationSec: rt.durationSec || existing.durationSec,
          cover: rt.cover || existing.cover,
          audio: rt.audio || existing.audio,
          story: rt.story || existing.story,
          year: rt.year || existing.year,
          published: rt.published,
        };
        const i = localTracks.findIndex((t) => t.id === existing.id);
        if (i >= 0) localTracks[i] = merged;
        idMap.set(rt.id, merged.id);
      } else {
        localTracks.push(rt);
        idMap.set(rt.id, rt.id);
      }
    }

    // --- prodotti: abbina per id del database o per titolo -------------
    const localProducts = [...products];
    for (const rp of remote.products) {
      const i = localProducts.findIndex(
        (p) =>
          (rp.dbId && p.dbId === rp.dbId) ||
          (p.dbId === undefined && normTitle(p.title) === normTitle(rp.title))
      );
      const trackIds = rp.trackIds.map((id) => idMap.get(id) ?? id);
      if (i >= 0) {
        localProducts[i] = {
          ...localProducts[i],
          dbId: rp.dbId ?? localProducts[i].dbId,
          title: rp.title,
          year: rp.year || localProducts[i].year,
          cover: rp.cover || localProducts[i].cover,
          description: rp.description,
          trackIds,
          formats: rp.formats,
          downloadUrl: rp.downloadUrl || localProducts[i].downloadUrl,
          paymentLink: rp.paymentLink || localProducts[i].paymentLink,
          featured: rp.featured,
          published: rp.published,
        };
      } else {
        localProducts.push({ ...rp, trackIds });
      }
    }

    return { ok: true, products: localProducts, tracks: localTracks };
  } catch {
    return { ok: false, error: "Server non raggiungibile." };
  }
}

/** Riepilogo dei formati attivi, per l'anteprima in admin. */
export function formatSummary(f: Format): string {
  if (f.enabled === false) return "disattivato";
  if (f.pwyw) return `offerta libera (min ${f.min} €)`;
  return `${f.price} €`;
}
