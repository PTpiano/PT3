import { NextRequest, NextResponse } from "next/server";
import { query } from "../../../lib/db";

// POST /api/contact — pubblica: salva un messaggio dal form contatti
// nella tabella contact_messages.

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const name =
      typeof body.name === "string" ? body.name.trim().slice(0, 200) : "";
    const email =
      typeof body.email === "string" ? body.email.trim().slice(0, 320) : "";
    const message =
      typeof body.message === "string" ? body.message.trim().slice(0, 8000) : "";
    const requestType =
      typeof body.type === "string"
        ? body.type.trim().slice(0, 120)
        : typeof body.topic === "string"
          ? body.topic.trim().slice(0, 120)
          : "booking";
    const eventDate =
      typeof body.eventDate === "string" && body.eventDate.trim()
        ? body.eventDate.trim().slice(0, 10)
        : null;

    if (!name || !email || !message) {
      return NextResponse.json(
        { error: "Name, email and message are required" },
        { status: 400 }
      );
    }

    // Validazione email di base
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { error: "Invalid email address" },
        { status: 400 }
      );
    }

    const rows = await query(
      `INSERT INTO contact_messages
         (name, email, request_type, message, event_date, status)
       VALUES ($1, $2, $3, $4, $5, 'new')
       RETURNING id`,
      [name, email, requestType || "booking", message, eventDate]
    );

    return NextResponse.json({ success: true, id: rows[0]?.id });
  } catch (error) {
    console.error("Contact API error:", error);
    return NextResponse.json(
      { error: "Failed to send message" },
      { status: 500 }
    );
  }
}
