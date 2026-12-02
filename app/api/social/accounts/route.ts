import { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { requireAdminAuth, verifyAdminAuth } from '@/utils/auth';
import { query } from '@/lib/db';

export const dynamic = 'force-dynamic';

// GET all social accounts
export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    // `?all=1` (solo admin) include i profili nascosti: serve al pannello.
    const wantAll = params.get('all') === '1';
    if (wantAll) {
      const authResult = await verifyAdminAuth(request);
      if (!authResult.isValid) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
    }

    const rows = await query(
      'SELECT * FROM social_accounts ORDER BY sort_order ASC'
    );
    const visible = wantAll
      ? rows
      : rows.filter(
          (row) =>
            (row as { is_active?: boolean | null }).is_active === null ||
            !!(row as { is_active?: boolean | null }).is_active
        );
    return NextResponse.json(visible);
  } catch (error) {
    console.error('Error fetching social accounts:', error);
    return NextResponse.json(
      { error: 'Failed to fetch social accounts' },
      { status: 500 }
    );
  }
}

// POST a new social account
async function handlePOST(request: Request) {
  const body = await request.json();

  try {
    const data = await query(
      `INSERT INTO social_accounts
         (platform, label, url, followers, sort_order, is_active)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [
        body.platform,
        body.label,
        body.url,
        body.followers ?? null,
        body.sort_order || 0,
        body.is_active !== undefined ? body.is_active : true,
      ]
    );
    return NextResponse.json(data[0], { status: 201 });
  } catch (error) {
    console.error('Error creating social account:', error);
    return NextResponse.json(
      { error: 'Failed to create social account' },
      { status: 500 }
    );
  }
}

// PUT update a social account
async function handlePUT(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  const body = await request.json();

  // Senza id ma con `accounts`: sostituzione completa dell'elenco.
  // Il pannello social salva così (aggiunte, rimozioni e riordino in
  // un'unica operazione atomica dal punto di vista della UI).
  if (!id) {
    if (!Array.isArray(body?.accounts)) {
      return NextResponse.json({ error: 'ID is required' }, { status: 400 });
    }

    const accounts = body.accounts as {
      platform?: unknown;
      label?: unknown;
      url?: unknown;
      followers?: unknown;
      is_active?: unknown;
    }[];

    for (const account of accounts) {
      if (
        typeof account?.platform !== 'string' ||
        !account.platform.trim() ||
        typeof account?.url !== 'string'
      ) {
        return NextResponse.json(
          { error: 'Ogni profilo richiede piattaforma e URL' },
          { status: 400 }
        );
      }
    }

    try {
      await query('DELETE FROM social_accounts');
      for (let i = 0; i < accounts.length; i++) {
        const account = accounts[i];
        await query(
          `INSERT INTO social_accounts
             (platform, label, url, followers, sort_order, is_active)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            String(account.platform).trim(),
            typeof account.label === 'string' ? account.label : '',
            String(account.url).trim(),
            typeof account.followers === 'string' ? account.followers : null,
            i,
            account.is_active === undefined ? true : !!account.is_active,
          ]
        );
      }

      const data = await query(
        'SELECT * FROM social_accounts ORDER BY sort_order ASC'
      );
      return NextResponse.json(data);
    } catch (error) {
      console.error('Error replacing social accounts:', error);
      return NextResponse.json(
        { error: 'Failed to save social accounts' },
        { status: 500 }
      );
    }
  }

  try {
    const data = await query(
      `UPDATE social_accounts
       SET platform = $1, label = $2, url = $3, followers = $4,
           sort_order = $5, is_active = $6
       WHERE id = $7 RETURNING *`,
      [
        body.platform,
        body.label,
        body.url,
        body.followers ?? null,
        body.sort_order,
        body.is_active,
        id,
      ]
    );
    if (!data[0]) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    return NextResponse.json(data[0]);
  } catch (error) {
    console.error('Error updating social account:', error);
    return NextResponse.json(
      { error: 'Failed to update social account' },
      { status: 500 }
    );
  }
}

// DELETE a social account
async function handleDELETE(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');

  if (!id) {
    return NextResponse.json({ error: 'ID is required' }, { status: 400 });
  }

  try {
    await query('DELETE FROM social_accounts WHERE id = $1', [id]);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting social account:', error);
    return NextResponse.json(
      { error: 'Failed to delete social account' },
      { status: 500 }
    );
  }
}

// Export handlers with admin auth check for write operations
export const POST = (request: NextRequest) =>
  requireAdminAuth(handlePOST)(request);

export const PUT = (request: NextRequest) =>
  requireAdminAuth(handlePUT)(request);

export const DELETE = (request: NextRequest) =>
  requireAdminAuth(handleDELETE)(request);
