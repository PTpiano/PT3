import { NextRequest, NextResponse } from "next/server";
import { getSetting, setSetting } from "../../../lib/settings";
import { verifyAdminAuth } from "../../utils/auth";

/**
 * Contenuti narrativi della home (hero, manifesto, capitoli, progetti,
 * CTA, bio). Prima vivevano solo nel localStorage dell'admin: ora sono
 * salvati nella tabella `settings` e letti da tutti i visitatori.
 */

const KEY = "site-content";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const content = await getSetting<Record<string, unknown>>(KEY);
    return NextResponse.json({ content });
  } catch (error) {
    console.error("Error fetching site content:", error);
    return NextResponse.json(
      { error: "Failed to fetch site content" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const authResult = await verifyAdminAuth(request);
    if (!authResult.isValid) {
      return NextResponse.json(
        { error: "Unauthorized. Admin access required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const content =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as { content?: unknown }).content ?? body
        : null;

    if (!content || typeof content !== "object" || Array.isArray(content)) {
      return NextResponse.json(
        { error: "Invalid content payload" },
        { status: 400 }
      );
    }

    await setSetting(KEY, content);
    return NextResponse.json({ success: true, content });
  } catch (error) {
    console.error("Error saving site content:", error);
    return NextResponse.json(
      { error: "Failed to save site content" },
      { status: 500 }
    );
  }
}
