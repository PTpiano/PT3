import { NextRequest, NextResponse } from "next/server";
import { query } from "../../../lib/db";
import { verifyAdminAuth } from "../../utils/auth";

interface TourDate {
  id?: string;
  date: string;
  title?: string;
  venue?: string;
  city?: string;
  time?: string;
  ticketUrl?: string;
  ticket_url?: string;
  note?: string;
  published?: boolean;
}

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    // `?all=1` (solo admin) include le date in bozza: serve al pannello.
    const wantAll = params.get("all") === "1";
    if (wantAll) {
      const authResult = await verifyAdminAuth(request);
      if (!authResult.isValid) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
    }

    const rows = await query<{
      id: string;
      date: string;
      title: string | null;
      venue: string;
      city: string;
      time: string;
      ticket_link: string | null;
      note: string | null;
      published: boolean | null;
    }>(`SELECT * FROM tour_dates ORDER BY date ASC`);

    const visible = wantAll
      ? rows
      : rows.filter((item) => item.published === null || !!item.published);

    const formatted = visible.map((item) => ({
      id: item.id,
      date: item.date,
      title: item.title ?? "",
      venue: item.venue,
      city: item.city,
      time: item.time,
      // Nuovo nome usato dalla SPA; `ticketLink` resta per compatibilità.
      ticket_url: item.ticket_link,
      ticketLink: item.ticket_link,
      note: item.note ?? "",
      published: item.published === null ? true : !!item.published,
    }));
    return NextResponse.json(formatted);
  } catch (error) {
    console.error("Error reading tour dates:", error);
    return NextResponse.json(
      { error: "Failed to read tour dates" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const authResult = await verifyAdminAuth(request);
  if (!authResult.isValid) {
    return NextResponse.json(
      { error: "Unauthorized. Admin access required." },
      { status: 401 }
    );
  }

  const dates: TourDate[] = await request.json().catch(() => null);

  if (!Array.isArray(dates)) {
    return NextResponse.json(
      { error: "Data must be an array of tour dates" },
      { status: 400 }
    );
  }

  // Validazione prima di toccare la tabella: un dato non valido non deve
  // lasciare il calendario svuotato a metà.
  for (const d of dates) {
    if (!d || typeof d.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) {
      return NextResponse.json(
        { error: "Ogni data deve essere nel formato YYYY-MM-DD" },
        { status: 400 }
      );
    }
  }

  try {
    // Sostituzione completa: svuota e reinserisci (come faceva con Supabase)
    await query(`DELETE FROM tour_dates`);

    for (const d of dates) {
      await query(
        `INSERT INTO tour_dates
           (date, title, venue, city, time, ticket_link, note, published)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          d.date,
          typeof d.title === "string" ? d.title : "",
          typeof d.venue === "string" ? d.venue : "",
          typeof d.city === "string" ? d.city : "",
          typeof d.time === "string" ? d.time : "",
          typeof d.ticket_url === "string"
            ? d.ticket_url
            : typeof d.ticketUrl === "string"
              ? d.ticketUrl
              : null,
          typeof d.note === "string" ? d.note : null,
          d.published === undefined ? true : !!d.published,
        ]
      );
    }

    return NextResponse.json({ success: true, source: "postgres" });
  } catch (error) {
    console.error("Error saving tour dates:", error);
    return NextResponse.json(
      { error: "Failed to save tour dates" },
      { status: 500 }
    );
  }
}
