import { NextRequest, NextResponse } from "next/server";
import { query } from "../../../lib/db";
import { verifyAdminAuth } from "../../utils/auth";

/**
 * Brani standalone: righe di `tracks` con album_id NULL.
 *
 * - GET pubblico: restituisce i brani pubblicati (per il player e la
 *   pagina Musica). `?all=1` richiede il token admin e include le bozze.
 * - POST admin: crea un nuovo brano non legato a un album.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const wantAll = params.get("all") === "1";
    const standalone = params.get("standalone") === "1";

    if (wantAll) {
      const authResult = await verifyAdminAuth(request);
      if (!authResult.isValid) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
    }

    const where = standalone ? "WHERE album_id IS NULL" : "";
    const rows = await query(
      `SELECT * FROM tracks ${where} ORDER BY track_number ASC, created_at ASC`
    );
    const visible = wantAll
      ? rows
      : rows.filter((r) => (r as { published?: boolean }).published !== false);

    return NextResponse.json(visible);
  } catch (error) {
    console.error("Error fetching tracks:", error);
    return NextResponse.json(
      { error: "Failed to fetch tracks" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const authResult = await verifyAdminAuth(request);
    if (!authResult.isValid) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title) {
      return NextResponse.json(
        { error: "Il titolo del brano è obbligatorio" },
        { status: 400 }
      );
    }

    const duration = Number(body.duration);
    const rows = await query(
      `INSERT INTO tracks
         (album_id, title, subtitle, cover_url, year, mood, duration,
          track_number, audio_url, lyrics, published)
       VALUES (NULL, $1, $2, $3, $4, $5, $6, 0, $7, $8, $9)
       RETURNING *`,
      [
        title,
        typeof body.subtitle === "string" ? body.subtitle : null,
        typeof body.cover_url === "string" ? body.cover_url : null,
        typeof body.year === "string" ? body.year : null,
        typeof body.mood === "string" ? body.mood : null,
        Number.isFinite(duration) ? Math.max(0, Math.round(duration)) : null,
        typeof body.audio_url === "string" ? body.audio_url : null,
        typeof body.lyrics === "string" ? body.lyrics : null,
        body.published === undefined ? true : !!body.published,
      ]
    );

    return NextResponse.json(rows[0], { status: 201 });
  } catch (error) {
    console.error("Error creating track:", error);
    return NextResponse.json(
      { error: "Failed to create track" },
      { status: 500 }
    );
  }
}
