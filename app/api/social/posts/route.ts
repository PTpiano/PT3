import { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { requireAdminAuth, verifyAdminAuth } from '@/utils/auth';
import { query } from '@/lib/db';

export const dynamic = 'force-dynamic';

// GET all social posts
export async function GET(request: NextRequest) {
  try {
    // `?all=1` (solo admin) include i post non pubblicati: serve al pannello.
    const wantAll = request.nextUrl.searchParams.get('all') === '1';
    if (wantAll) {
      const authResult = await verifyAdminAuth(request);
      if (!authResult.isValid) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
    }

    const rows = await query(
      'SELECT * FROM social_posts ORDER BY sort_order ASC, created_at DESC'
    );
    const data = wantAll
      ? rows
      : rows.filter(
          (row) =>
            (row as { is_published?: boolean | null }).is_published === null ||
            !!(row as { is_published?: boolean | null }).is_published
        );
    return NextResponse.json(data);
  } catch (error) {
    console.error('Error fetching social posts:', error);
    return NextResponse.json(
      { error: 'Failed to fetch social posts' },
      { status: 500 }
    );
  }
}

// POST a new social post
async function handlePOST(request: Request) {
  const body = await request.json();

  try {
    const data = await query(
      `INSERT INTO social_posts (
         platform, post_type, title, caption, image_url, thumbnail_url,
         video_url, external_url, likes, comments, views, duration,
         date_text, sort_order, is_published
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [
        body.platform,
        body.post_type,
        body.title ?? null,
        body.caption ?? null,
        body.image_url ?? null,
        body.thumbnail_url ?? null,
        body.video_url ?? null,
        body.external_url ?? null,
        body.likes || 0,
        body.comments || 0,
        body.views ?? null,
        body.duration ?? null,
        body.date_text ?? null,
        body.sort_order || 0,
        body.is_published !== undefined ? body.is_published : true,
      ]
    );
    return NextResponse.json(data[0], { status: 201 });
  } catch (error) {
    console.error('Error creating social post:', error);
    return NextResponse.json(
      { error: 'Failed to create social post' },
      { status: 500 }
    );
  }
}

// PUT update a social post
async function handlePUT(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  const body = await request.json();

  if (!id) {
    // Senza id ma con `posts`: sostituzione completa (pannello social).
    if (!Array.isArray(body?.posts)) {
      return NextResponse.json({ error: 'ID is required' }, { status: 400 });
    }

    const posts = body.posts as Record<string, unknown>[];

    for (const post of posts) {
      if (typeof post?.platform !== 'string' || !post.platform.trim()) {
        return NextResponse.json(
          { error: 'Ogni post richiede una piattaforma' },
          { status: 400 }
        );
      }
    }

    try {
      await query('DELETE FROM social_posts');
      for (let i = 0; i < posts.length; i++) {
        const post = posts[i];
        await query(
          `INSERT INTO social_posts (
             platform, post_type, title, caption, image_url, thumbnail_url,
             video_url, external_url, likes, comments, views, duration,
             date_text, sort_order, is_published
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            String(post.platform).trim(),
            typeof post.post_type === 'string' ? post.post_type : 'image',
            typeof post.title === 'string' ? post.title : null,
            typeof post.caption === 'string' ? post.caption : null,
            typeof post.image_url === 'string' ? post.image_url : null,
            typeof post.thumbnail_url === 'string' ? post.thumbnail_url : null,
            typeof post.video_url === 'string' ? post.video_url : null,
            typeof post.external_url === 'string' ? post.external_url : null,
            Number(post.likes) || 0,
            Number(post.comments) || 0,
            typeof post.views === 'string' ? post.views : null,
            typeof post.duration === 'string' ? post.duration : null,
            typeof post.date_text === 'string' ? post.date_text : null,
            i,
            post.is_published === undefined ? true : !!post.is_published,
          ]
        );
      }

      const data = await query(
        'SELECT * FROM social_posts ORDER BY sort_order ASC, created_at DESC'
      );
      return NextResponse.json(data);
    } catch (error) {
      console.error('Error replacing social posts:', error);
      return NextResponse.json(
        { error: 'Failed to save social posts' },
        { status: 500 }
      );
    }
  }

  try {
    const data = await query(
      `UPDATE social_posts SET
         platform = $1, post_type = $2, title = $3, caption = $4,
         image_url = $5, thumbnail_url = $6, video_url = $7, external_url = $8,
         likes = $9, comments = $10, views = $11, duration = $12,
         date_text = $13, sort_order = $14, is_published = $15
       WHERE id = $16 RETURNING *`,
      [
        body.platform,
        body.post_type,
        body.title ?? null,
        body.caption ?? null,
        body.image_url ?? null,
        body.thumbnail_url ?? null,
        body.video_url ?? null,
        body.external_url ?? null,
        body.likes ?? 0,
        body.comments ?? 0,
        body.views ?? null,
        body.duration ?? null,
        body.date_text ?? null,
        body.sort_order ?? 0,
        body.is_published ?? true,
        id,
      ]
    );
    if (!data[0]) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    return NextResponse.json(data[0]);
  } catch (error) {
    console.error('Error updating social post:', error);
    return NextResponse.json(
      { error: 'Failed to update social post' },
      { status: 500 }
    );
  }
}

// DELETE a social post
async function handleDELETE(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');

  if (!id) {
    return NextResponse.json({ error: 'ID is required' }, { status: 400 });
  }

  try {
    await query('DELETE FROM social_posts WHERE id = $1', [id]);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting social post:', error);
    return NextResponse.json(
      { error: 'Failed to delete social post' },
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
