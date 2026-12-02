import { NextRequest, NextResponse } from "next/server";
import { getSetting, setSetting } from "../../../lib/settings";
import { verifyAdminAuth } from "../../utils/auth";

/**
 * Impostazioni generali del sito e configurazione delle API social.
 *
 * `adminPassword` è una credenziale locale del pannello: non viene mai
 * salvata né restituita dal database.
 */

const SETTINGS_KEY = "site-settings";
const API_KEY = "site-api";

export const dynamic = "force-dynamic";

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function publicSettings(value: unknown): Record<string, unknown> | null {
  if (!isObject(value)) return null;
  const { adminPassword: _adminPassword, ...rest } = value;
  return rest;
}

export async function GET() {
  try {
    const [settings, api] = await Promise.all([
      getSetting<Record<string, unknown>>(SETTINGS_KEY),
      getSetting<Record<string, unknown>>(API_KEY),
    ]);
    return NextResponse.json({
      settings: publicSettings(settings),
      api: isObject(api) ? api : null,
    });
  } catch (error) {
    console.error("Error fetching site settings:", error);
    return NextResponse.json(
      { error: "Failed to fetch site settings" },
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
    if (!isObject(body)) {
      return NextResponse.json(
        { error: "Invalid settings payload" },
        { status: 400 }
      );
    }

    const settings = publicSettings(body.settings);
    const api = isObject(body.api) ? body.api : null;

    if (!settings && !api) {
      return NextResponse.json(
        { error: "Nothing to save" },
        { status: 400 }
      );
    }

    // I valori già salvati vengono conservati: il pannello può inviare
    // solo i campi che ha modificato (la password locale non arriva qui).
    if (settings) {
      const current = await getSetting<Record<string, unknown>>(SETTINGS_KEY);
      await setSetting(SETTINGS_KEY, isObject(current) ? { ...current, ...settings } : settings);
    }
    if (api) {
      const current = await getSetting<Record<string, unknown>>(API_KEY);
      await setSetting(API_KEY, isObject(current) ? { ...current, ...api } : api);
    }

    return NextResponse.json({ success: true, settings, api });
  } catch (error) {
    console.error("Error saving site settings:", error);
    return NextResponse.json(
      { error: "Failed to save site settings" },
      { status: 500 }
    );
  }
}
